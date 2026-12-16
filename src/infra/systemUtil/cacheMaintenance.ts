/**
 * 主窗口缓存自动维护（事件驱动 + 防抖冷却）。
 *
 * 启动后立即检查一次，之后不再固定周期轮询；仅在调整配置、新资源加载或切歌后
 * 按防抖与冷却间隔按需检查。关闭自动清理后不读缓存大小、不计时。手动与自动
 * 操作共用同一条串行队列，原生命令不会并发执行。
 */
export const CACHE_ACTIVITY_DEBOUNCE_MS = 15 * 1000;
export const CACHE_MIN_CHECK_INTERVAL_MS = 60 * 1000;
export const CACHE_SIZE_LIMIT_OPTIONS = [256, 512, 1024, 2048, 5120] as const;
export const DEFAULT_CACHE_SIZE_LIMIT_MB = 1024;

export interface ICacheConfigReader {
    getConfigByKey(key: string): unknown;
    onConfigUpdated(
        callback: (patch: Record<string, unknown>, config: Record<string, unknown>) => void,
    ): (() => void) | void;
}

export interface ICacheSystemApi {
    getCacheSize(): Promise<number>;
    clearCache(): Promise<void>;
}

export interface ICacheMaintenanceOptions {
    appConfig: ICacheConfigReader;
    systemUtil: ICacheSystemApi;
    /** 以下参数仅供测试替换计时器与时钟 */
    setTimeout?: (callback: () => void, delay: number) => unknown;
    clearTimeout?: (handle: unknown) => void;
    now?: () => number;
    debounceMs?: number;
    minIntervalMs?: number;
    logError?: (message: string, error: unknown) => void;
}

export interface ICacheResourceTimingLike {
    name?: string;
    initiatorType?: string;
    transferSize?: number;
}

export type CacheMaintenanceStatus =
    | { type: 'idle' }
    | { type: 'checking' }
    | { type: 'clearing'; reason: 'manual' | 'automatic' }
    | { type: 'ready' }
    | { type: 'error'; operation: 'size' | 'clear'; reason: 'manual' | 'automatic' };

export interface ICacheMaintenanceSnapshot {
    status: CacheMaintenanceStatus;
    /** 最近一次成功读取的实际大小；未知时为 null，不能当作 0 */
    lastKnownSize: number | null;
    /** 保留最近一次自动清理结果，设置页轮询后仍能展示 */
    lastAutoResult: 'cleared' | 'failed' | null;
}

type Listener = (snapshot: ICacheMaintenanceSnapshot) => void;
type PendingCheckMode = 'immediate' | 'activity' | null;

function readBoolean(value: unknown, fallback: boolean): boolean {
    return typeof value === 'boolean' ? value : fallback;
}

function readLimitMB(value: unknown): number {
    const numeric = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(numeric) || numeric <= 0) return DEFAULT_CACHE_SIZE_LIMIT_MB;
    return Math.floor(numeric);
}

/** 仅对可能写入浏览器磁盘缓存的外部网络资源活动触发后续检查 */
export function shouldNotifyCacheActivity(entry: ICacheResourceTimingLike): boolean {
    const name = entry.name ?? '';
    if (!name.startsWith('http://') && !name.startsWith('https://')) {
        return false;
    }
    if (
        name.startsWith('http://tauri.localhost/') ||
        name.startsWith('https://tauri.localhost/') ||
        name.startsWith('http://asset.localhost/') ||
        name.startsWith('https://asset.localhost/')
    ) {
        return false;
    }
    const initiator = entry.initiatorType ?? '';
    if (initiator === 'audio' || initiator === 'img' || initiator === 'media') {
        return true;
    }
    return typeof entry.transferSize === 'number' && entry.transferSize > 0;
}

export class CacheMaintenanceService {
    private readonly appConfig: ICacheConfigReader;
    private readonly systemUtil: ICacheSystemApi;
    private readonly setTimer: (callback: () => void, delay: number) => unknown;
    private readonly clearTimer: (handle: unknown) => void;
    private readonly now: () => number;
    private readonly debounceMs: number;
    private readonly minIntervalMs: number;
    private readonly logError: (message: string, error: unknown) => void;

    private readonly listeners = new Set<Listener>();
    private unsubscribeConfig: (() => void) | null = null;
    private timer: unknown = null;
    private running = false;
    private checkInFlight = false;
    private pendingCheckMode: PendingCheckMode = null;
    private lastCheckCompletedAt: number | null = null;
    private generation = 0;
    private queue: Promise<unknown> = Promise.resolve();
    private autoClearEnabled = true;
    private sizeLimitMB = DEFAULT_CACHE_SIZE_LIMIT_MB;
    private lastKnownSize: number | null = null;
    private lastAutoResult: 'cleared' | 'failed' | null = null;
    private status: CacheMaintenanceStatus = { type: 'idle' };

    constructor(options: ICacheMaintenanceOptions) {
        this.appConfig = options.appConfig;
        this.systemUtil = options.systemUtil;
        this.setTimer = options.setTimeout ?? ((callback, delay) => setTimeout(callback, delay));
        this.clearTimer =
            options.clearTimeout ??
            ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
        this.now = options.now ?? (() => Date.now());
        this.debounceMs = options.debounceMs ?? CACHE_ACTIVITY_DEBOUNCE_MS;
        this.minIntervalMs = options.minIntervalMs ?? CACHE_MIN_CHECK_INTERVAL_MS;
        this.logError = options.logError ?? ((message, error) => console.error(message, error));
        this.readSettings();
    }

    /** 启动后台维护，返回可移除订阅并取消定时器的清理函数 */
    public start(): () => void {
        if (this.running) return () => this.stop();
        this.running = true;
        this.generation += 1;
        this.readSettings();
        const unsubscribe = this.appConfig.onConfigUpdated?.((patch, config) => {
            this.handleConfigUpdate(patch, config);
        });
        this.unsubscribeConfig = typeof unsubscribe === 'function' ? unsubscribe : null;
        this.emit();
        this.requestImmediateCheck();
        return () => this.stop();
    }

    public stop(): void {
        if (!this.running) return;
        this.running = false;
        this.generation += 1;
        this.cancelTimer();
        this.unsubscribeConfig?.();
        this.unsubscribeConfig = null;
        this.checkInFlight = false;
        this.pendingCheckMode = null;
        this.status = { type: 'idle' };
        this.emit();
    }

    public subscribe(listener: Listener): () => void {
        this.listeners.add(listener);
        listener(this.getSnapshot());
        return () => this.listeners.delete(listener);
    }

    public getSnapshot(): ICacheMaintenanceSnapshot {
        return {
            status: this.status,
            lastKnownSize: this.lastKnownSize,
            lastAutoResult: this.lastAutoResult,
        };
    }

    /** 通知发生新的缓存写入或播放切歌活动，按防抖与冷却时间按需排期一次检查 */
    public notifyActivity(): void {
        if (!this.running || !this.autoClearEnabled) return;
        if (this.checkInFlight) {
            if (this.pendingCheckMode === null) {
                this.pendingCheckMode = 'activity';
            }
            return;
        }
        // 已有待执行定时器时合并本次通知，避免高频加载下无限推迟或重复创建定时器
        if (this.timer !== null) return;

        const elapsed =
            this.lastCheckCompletedAt === null
                ? this.minIntervalMs
                : Math.max(0, this.now() - this.lastCheckCompletedAt);
        const cooldownRemaining = Math.max(0, this.minIntervalMs - elapsed);
        const delay = Math.max(this.debounceMs, cooldownRemaining);
        this.scheduleCheck(delay);
    }

    /** 手动统计；失败直接 reject，不把未知大小写成 0 */
    public refreshSize(): Promise<number> {
        return this.enqueue(async () => {
            const generation = this.generation;
            this.setStatus({ type: 'checking' }, generation);
            try {
                const size = await this.readSize();
                this.lastKnownSize = size;
                this.setStatus({ type: 'ready' }, generation);
                return size;
            } catch (error) {
                this.lastKnownSize = null;
                this.setStatus({ type: 'error', operation: 'size', reason: 'manual' }, generation);
                throw error;
            }
        });
    }

    /** 手动清理；等待原生 Promise 完成后再统计实际大小 */
    public clearCache(): Promise<number | null> {
        return this.enqueue(async () => {
            const generation = this.generation;
            this.setStatus({ type: 'clearing', reason: 'manual' }, generation);
            try {
                await this.systemUtil.clearCache();
            } catch (error) {
                this.setStatus({ type: 'error', operation: 'clear', reason: 'manual' }, generation);
                throw error;
            }
            const sizeAfter = await this.tryReadSize();
            this.lastKnownSize = sizeAfter;
            this.lastCheckCompletedAt = this.now();
            this.setStatus(
                sizeAfter === null
                    ? { type: 'error', operation: 'size', reason: 'manual' }
                    : { type: 'ready' },
                generation,
            );
            return sizeAfter;
        });
    }

    /** 执行一次自动检查；测试也可直接调用 */
    public async checkNow(): Promise<void> {
        if (!this.running || !this.autoClearEnabled) return;
        await this.enqueue(async () => {
            const generation = this.generation;
            if (!this.running || !this.autoClearEnabled || generation !== this.generation) return;

            this.setStatus({ type: 'checking' }, generation);
            let size: number;
            try {
                size = await this.readSize();
            } catch (error) {
                this.lastKnownSize = null;
                this.setStatus(
                    { type: 'error', operation: 'size', reason: 'automatic' },
                    generation,
                );
                this.logError('[CacheMaintenance] Failed to read cache size:', error);
                return;
            }

            if (!this.running || !this.autoClearEnabled || generation !== this.generation) return;
            this.lastKnownSize = size;
            if (size <= this.sizeLimitMB * 1024 * 1024) {
                this.setStatus({ type: 'ready' }, generation);
                return;
            }

            this.setStatus({ type: 'clearing', reason: 'automatic' }, generation);
            try {
                await this.systemUtil.clearCache();
            } catch (error) {
                if (generation !== this.generation) return;
                this.lastAutoResult = 'failed';
                this.setStatus(
                    { type: 'error', operation: 'clear', reason: 'automatic' },
                    generation,
                );
                this.logError('[CacheMaintenance] Failed to clear cache:', error);
                return;
            }
            if (generation !== this.generation || !this.autoClearEnabled) return;
            this.lastKnownSize = await this.tryReadSize();
            if (generation !== this.generation) return;
            this.lastAutoResult = 'cleared';
            this.setStatus({ type: 'ready' }, generation);
        });
    }

    private readSize(): Promise<number> {
        return this.systemUtil.getCacheSize().then((size) => {
            if (!Number.isFinite(size) || size < 0) throw new Error('Invalid cache size');
            return size;
        });
    }

    private async tryReadSize(): Promise<number | null> {
        try {
            return await this.readSize();
        } catch (error) {
            this.logError('[CacheMaintenance] Failed to re-read cache size:', error);
            return null;
        }
    }

    private enqueue<T>(task: () => Promise<T>): Promise<T> {
        const run = this.queue.then(task);
        // 失败不能堵住后续手动/自动操作
        this.queue = run.catch((): undefined => undefined);
        return run;
    }

    private requestImmediateCheck(): void {
        if (!this.running || !this.autoClearEnabled) return;
        if (this.checkInFlight) {
            this.pendingCheckMode = 'immediate';
            return;
        }
        this.scheduleCheck(0);
    }

    private scheduleCheck(delay: number): void {
        if (!this.running || !this.autoClearEnabled || this.checkInFlight) return;
        this.cancelTimer();
        this.timer = this.setTimer(() => {
            this.timer = null;
            void this.runScheduledCheck();
        }, delay);
    }

    private async runScheduledCheck(): Promise<void> {
        if (!this.running || !this.autoClearEnabled) return;
        this.checkInFlight = true;
        try {
            await this.checkNow();
        } catch (error) {
            // checkNow 内部已处理预期错误；这里只兜底未预期异常
            this.logError('[CacheMaintenance] Scheduled cache check failed:', error);
        } finally {
            this.checkInFlight = false;
            this.lastCheckCompletedAt = this.now();
            const pendingMode = this.pendingCheckMode;
            this.pendingCheckMode = null;
            if (this.running && this.autoClearEnabled) {
                if (pendingMode === 'immediate') {
                    this.scheduleCheck(0);
                } else if (pendingMode === 'activity') {
                    this.notifyActivity();
                }
            }
        }
    }

    private cancelTimer(): void {
        if (this.timer === null) return;
        this.clearTimer(this.timer);
        this.timer = null;
    }

    private handleConfigUpdate(
        patch: Record<string, unknown>,
        config: Record<string, unknown>,
    ): void {
        if (!this.running) return;
        const nextEnabled = readBoolean(
            config['normal.autoClearCache'] ?? patch['normal.autoClearCache'],
            this.autoClearEnabled,
        );
        const nextLimit = readLimitMB(
            config['normal.cacheSizeLimitMB'] ??
                patch['normal.cacheSizeLimitMB'] ??
                this.sizeLimitMB,
        );
        const changed = nextEnabled !== this.autoClearEnabled || nextLimit !== this.sizeLimitMB;
        this.autoClearEnabled = nextEnabled;
        this.sizeLimitMB = nextLimit;
        if (!changed) return;

        // 让正在执行的旧配置检查失效；若它正在排队，requestImmediateCheck 会把新检查接到后面
        this.generation += 1;
        this.cancelTimer();
        if (!nextEnabled) {
            this.pendingCheckMode = null;
            this.status = { type: 'idle' };
            this.lastAutoResult = null;
            this.emit();
            return;
        }
        this.requestImmediateCheck();
    }

    private readSettings(): void {
        this.autoClearEnabled = readBoolean(
            this.appConfig.getConfigByKey('normal.autoClearCache'),
            true,
        );
        this.sizeLimitMB = readLimitMB(this.appConfig.getConfigByKey('normal.cacheSizeLimitMB'));
    }

    private setStatus(status: CacheMaintenanceStatus, generation: number): void {
        if (!this.running || generation !== this.generation) return;
        this.status = status;
        this.emit();
    }

    private emit(): void {
        const snapshot = this.getSnapshot();
        for (const listener of this.listeners) {
            try {
                listener(snapshot);
            } catch (error) {
                this.logError('[CacheMaintenance] Listener failed:', error);
            }
        }
    }
}

let singleton: CacheMaintenanceService | null = null;

/** 主窗口共享实例；服务生命周期由 postBootstrap 管理 */
export function getCacheMaintenanceService(deps?: {
    appConfig: ICacheConfigReader;
    systemUtil: ICacheSystemApi;
}): CacheMaintenanceService {
    if (!singleton) {
        if (!deps) throw new Error('Cache maintenance dependencies are not ready');
        singleton = new CacheMaintenanceService(deps);
    }
    return singleton;
}
