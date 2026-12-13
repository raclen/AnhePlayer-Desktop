import {
    describeLxFailure,
    throwIfLxCancelled,
    withLxTimeout,
} from '@infra/pluginManager/common/lxRuntime';

export const PLAYBACK_BUDGET_MS = 12_000;
const PREPARE_BACKUP_AT_MS = 3_500;
const TRY_BACKUP_AT_MS = 6_000;
const MIN_MEDIA_BUDGET_MS = 1_500;
const BACKUP_RESOLVE_MS = 5_000;
const BACKUP_LOAD_MS = 3_000;
const BACKUP_PRIORITY_GRACE_MS = 350;
const REFRESH_RESOLVE_MS = 1_800;
const REFRESH_BUDGET_MS = 2_500;
const MAX_PREPARING = 2;
const NETWORK_RETRY_DELAYS_MS = [1_000, 2_000, 4_000] as const;

export interface PlaybackWindow {
    signal: AbortSignal;
    deadline: number;
}

export function playbackTimeLeft(window: PlaybackWindow): number {
    return Math.max(0, Math.floor(window.deadline - performance.now()));
}

/** 子阶段不延长总期限；结束后立即取消该阶段仍在执行的请求。 */
export async function withinPlaybackWindow<T>(
    window: PlaybackWindow,
    capMs: number,
    run: (window: PlaybackWindow) => Promise<T>,
): Promise<T> {
    throwIfLxCancelled(window.signal);
    const deadline = Math.min(window.deadline, performance.now() + capMs);
    const scope = new AbortController();
    const cancel = () => scope.abort();
    window.signal.addEventListener('abort', cancel, { once: true });
    try {
        const left = playbackTimeLeft({ deadline, signal: scope.signal });
        if (!left) throw new PlaybackStartError('timeout');
        const value = await withLxTimeout(
            run({ deadline, signal: scope.signal }),
            left,
            scope.signal,
        );
        throwIfLxCancelled(scope.signal);
        if (performance.now() >= deadline) throw new PlaybackStartError('timeout');
        return value;
    } finally {
        window.signal.removeEventListener('abort', cancel);
        scope.abort();
    }
}

export interface PlaybackMediaIssue {
    kind:
        | 'media-error'
        | 'play-rejected'
        | 'startup-no-progress'
        | 'playback-stalled'
        | 'unsupported-resource'
        | 'fetch-error'
        | 'hls-error';
    code?: number;
    name?: string;
    status?: number;
    network?: boolean;
    /** 持续缺少媒体数据只说明传输待恢复，不能据此认定音源损坏。 */
    waitingForData?: boolean;
    type?: string;
    details?: string;
}

export class PlaybackStartError extends Error {
    constructor(
        public readonly kind: 'timeout' | 'no-source' | 'media' | 'blocked' | 'yielded',
        public readonly issue?: PlaybackMediaIssue,
    ) {
        super(kind);
    }
}

/** 网络故障或持续缺数据允许有限同线恢复；明确的 HTTP 拒绝、解码与脚本错误不重试。 */
export function shouldRetryPlaybackNetwork(error: unknown): boolean {
    if (error instanceof PlaybackStartError) {
        if (error.kind !== 'media') return false;
        const issue = error.issue;
        if (!issue || issue.status || issue.kind === 'unsupported-resource') return false;
        if (issue.kind === 'media-error' && issue.code && issue.code !== 2) return false;
        return (
            issue.network === true ||
            (issue.waitingForData === true &&
                (issue.kind === 'playback-stalled' || issue.kind === 'startup-no-progress'))
        );
    }
    const failure = describeLxFailure(error);
    return !failure.status && failure.code === 'network';
}

function isPlaybackTimeout(error: unknown): boolean {
    return error instanceof PlaybackStartError
        ? error.kind === 'timeout'
        : describeLxFailure(error).code === 'timeout';
}

/** 仅在播放地址可能过期或实际拉流遇到网络错误时，重取一次同源地址。 */
export function shouldRefreshPlaybackSource(error: unknown): boolean {
    if (!(error instanceof PlaybackStartError) || error.kind !== 'media') return false;
    const issue = error.issue;
    return (
        !!issue &&
        (issue.status === 401 ||
            issue.status === 403 ||
            (issue.network === true && (!issue.status || issue.status >= 500)))
    );
}

export type PlaybackSourceJob<T> = (window: PlaybackWindow) => Promise<T | null>;

type Attempt<T> =
    | { status: 'playing'; source: T }
    | { status: 'failed'; error: unknown; source?: T };
export type PlaybackRecoveryResult<T> =
    | Attempt<T>
    | { status: 'blocked' | 'cancelled' }
    | { status: 'network-failed' }
    | { status: 'timeout' };

interface PlaybackRecoveryOptions<T> {
    window: PlaybackWindow;
    /** 初次起播、恢复播放时有主源；播放中失败时直接从恢复阶段开始。 */
    primary?: PlaybackSourceJob<T>;
    failure?: { error: unknown; source?: T };
    alternatives?: (window: PlaybackWindow) => Promise<readonly PlaybackSourceJob<T>[]>;
    refresh?: (source: T, window: PlaybackWindow) => Promise<T | null>;
    /** 网络波动时优先重载同一线路；取址失败时可重新解析原来源。 */
    retryNetwork?: (source: T | undefined, window: PlaybackWindow) => Promise<T | null>;
    canRetryNetwork?: (source: T | undefined) => boolean;
    onNetworkRetry?: (attempt: number) => void;
    play: (source: T, window: PlaybackWindow) => Promise<void>;
    onFailure?: (error: unknown, source?: T) => void;
    onYieldPrimary?: () => T | undefined;
    canUse?: (source: T) => boolean;
}

/** 只预取候选地址，不创建第二条正在播放的音频流。队列顺序为同时就绪时的优先级。 */
class PreparedSources<T> {
    private jobs: readonly PlaybackSourceJob<T>[] = [];
    private loading?: Promise<void>;
    private nextIndex = 0;
    private activated = false;
    private ready = new Map<number, T>();
    private pending = new Map<number, Promise<void>>();

    constructor(
        private readonly window: PlaybackWindow,
        private readonly load: NonNullable<PlaybackRecoveryOptions<T>['alternatives']>,
        private readonly canUse: (source: T) => boolean,
    ) {}

    async prepare(): Promise<void> {
        if (this.window.signal.aborted || playbackTimeLeft(this.window) <= MIN_MEDIA_BUDGET_MS)
            return;
        this.loading ??= Promise.resolve()
            .then(
                async (): Promise<readonly PlaybackSourceJob<T>[]> =>
                    this.window.signal.aborted ? [] : this.load(this.window),
            )
            .then((jobs) => {
                this.jobs = jobs;
            })
            .catch(() => {});
        await this.loading;
        this.fill();
    }

    activate(): void {
        this.activated = true;
        void this.prepare();
    }

    async hasNext(): Promise<boolean> {
        await this.prepare();
        while (!this.window.signal.aborted) {
            for (const [index, source] of this.ready) {
                if (!this.canUse(source)) this.ready.delete(index);
            }
            if (this.ready.size) return true;
            this.fill();
            if (!this.pending.size) break;
            await Promise.race(this.pending.values());
        }
        return false;
    }

    async take(): Promise<T | undefined> {
        if (!(await this.hasNext())) return;
        const first = Math.min(...this.ready.keys());
        const earlier = [...this.pending]
            .filter(([index]) => index < first)
            .map(([, task]) => task);
        const grace = Math.min(
            BACKUP_PRIORITY_GRACE_MS,
            playbackTimeLeft(this.window) - MIN_MEDIA_BUDGET_MS,
        );
        if (earlier.length && grace > 0) {
            // 同平台/高优先级在路上时短暂等一下，但不让一个坏源阻塞其它线路。
            await Promise.race([...earlier, waitForBudgetTick(grace, this.window.signal)]);
        }
        if (this.window.signal.aborted) return;
        const [index, source] =
            [...this.ready]
                .filter(([, candidate]) => this.canUse(candidate))
                .sort(([left], [right]) => left - right)[0] ?? [];
        if (index === undefined) return;
        this.ready.delete(index);
        this.fill();
        return source;
    }

    private fill(): void {
        const limit = this.activated ? this.jobs.length : Math.min(MAX_PREPARING, this.jobs.length);
        const window = { ...this.window, deadline: this.window.deadline - MIN_MEDIA_BUDGET_MS };
        while (
            !window.signal.aborted &&
            playbackTimeLeft(window) > 0 &&
            this.nextIndex < limit &&
            this.pending.size + this.ready.size < MAX_PREPARING
        ) {
            const index = this.nextIndex++;
            const task = withinPlaybackWindow(window, BACKUP_RESOLVE_MS, this.jobs[index])
                .then((source) => {
                    if (source != null && this.canUse(source)) this.ready.set(index, source);
                })
                .catch(() => {})
                .finally(() => {
                    this.pending.delete(index);
                    this.fill();
                });
            this.pending.set(index, task);
        }
    }
}

function waitForBudgetTick(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
        if (signal.aborted || ms <= 0) {
            resolve();
            return;
        }
        const done = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', done);
            resolve();
        };
        const timer = setTimeout(done, ms);
        signal.addEventListener('abort', done, { once: true });
    });
}

export async function runPlaybackRecovery<T>(
    options: PlaybackRecoveryOptions<T>,
): Promise<PlaybackRecoveryResult<T>> {
    const requestedAt = performance.now();
    let networkFailed = false;
    try {
        return await withinPlaybackWindow(
            options.window,
            Infinity,
            async (window): Promise<PlaybackRecoveryResult<T>> => {
                const pool =
                    options.alternatives &&
                    new PreparedSources(
                        window,
                        options.alternatives,
                        options.canUse ?? (() => true),
                    );
                const tryMedia = async (
                    source: T,
                    attemptWindow: PlaybackWindow,
                    loadMs: number,
                ): Promise<Attempt<T>> => {
                    try {
                        await withinPlaybackWindow(attemptWindow, loadMs, (stage) =>
                            options.play(source, stage),
                        );
                        return { status: 'playing', source };
                    } catch (error) {
                        return { status: 'failed', error, source };
                    }
                };
                let failure: Extract<Attempt<T>, { status: 'failed' }> = {
                    status: 'failed',
                    error: new PlaybackStartError('no-source'),
                    ...options.failure,
                };
                if (options.primary) {
                    const resolvePrimary = options.primary;
                    const result = await withinPlaybackWindow(
                        window,
                        Infinity,
                        async (primaryWindow) => {
                            if (pool) {
                                void waitForBudgetTick(
                                    requestedAt + PREPARE_BACKUP_AT_MS - performance.now(),
                                    primaryWindow.signal,
                                ).then(() => {
                                    if (!primaryWindow.signal.aborted) void pool.prepare();
                                });
                            }
                            const main: Promise<Attempt<T>> = (async () => {
                                try {
                                    const source = await resolvePrimary(primaryWindow);
                                    if (source == null) throw new PlaybackStartError('no-source');
                                    return await tryMedia(source, primaryWindow, Infinity);
                                } catch (error) {
                                    return { status: 'failed', error };
                                }
                            })();
                            if (!pool) return main;
                            const yieldToBackup = async (): Promise<Attempt<T>> => {
                                await waitForBudgetTick(
                                    requestedAt + TRY_BACKUP_AT_MS - performance.now(),
                                    primaryWindow.signal,
                                );
                                if (primaryWindow.signal.aborted) return main;
                                pool.activate();
                                if (
                                    (await pool.hasNext()) &&
                                    !primaryWindow.signal.aborted &&
                                    playbackTimeLeft(window) >= MIN_MEDIA_BUDGET_MS
                                ) {
                                    return {
                                        status: 'failed',
                                        error: new PlaybackStartError('yielded'),
                                        source: options.onYieldPrimary?.(),
                                    };
                                }
                                return main;
                            };
                            return Promise.race([main, yieldToBackup()]);
                        },
                    );
                    if (result.status === 'playing') return result;
                    failure = result;
                }

                let refreshTried = false;
                let networkRetries = 0;
                for (;;) {
                    throwIfLxCancelled(window.signal);
                    if (
                        failure.error instanceof PlaybackStartError &&
                        failure.error.kind === 'blocked'
                    )
                        return { status: 'blocked' };
                    options.onFailure?.(failure.error, failure.source);
                    if (
                        options.retryNetwork &&
                        (options.canRetryNetwork?.(failure.source) ?? true) &&
                        shouldRetryPlaybackNetwork(failure.error)
                    ) {
                        networkFailed = true;
                        const delay = NETWORK_RETRY_DELAYS_MS[networkRetries];
                        // 与取址、媒体起播共用总期限，不能无限重试或耗尽后连跳整个队列。
                        if (
                            delay === undefined ||
                            playbackTimeLeft(window) <= delay + MIN_MEDIA_BUDGET_MS
                        )
                            return { status: 'network-failed' };
                        networkRetries++;
                        options.onNetworkRetry?.(networkRetries);
                        await waitForBudgetTick(delay, window.signal);
                        throwIfLxCancelled(window.signal);
                        const previous = failure.source;
                        const networkError = failure.error;
                        try {
                            const source = await options.retryNetwork(previous, window);
                            if (source == null) throw new PlaybackStartError('no-source');
                            const result = await tryMedia(source, window, BACKUP_LOAD_MS);
                            if (result.status === 'playing') return result;
                            // 已知断网后的无响应不构成坏源证据，仍受同一重试次数/期限限制。
                            failure = isPlaybackTimeout(result.error)
                                ? { ...result, error: networkError }
                                : result;
                        } catch (error) {
                            failure = {
                                status: 'failed',
                                error: isPlaybackTimeout(error) ? networkError : error,
                                source: previous,
                            };
                        }
                        continue;
                    }
                    networkFailed = false;
                    if (!pool) return failure;
                    pool.activate();
                    if (
                        !refreshTried &&
                        options.refresh &&
                        failure.source != null &&
                        shouldRefreshPlaybackSource(failure.error) &&
                        playbackTimeLeft(window) > MIN_MEDIA_BUDGET_MS
                    ) {
                        refreshTried = true;
                        const refresh = options.refresh;
                        const source = failure.source;
                        const refreshWindow = {
                            ...window,
                            deadline: Math.min(
                                window.deadline - MIN_MEDIA_BUDGET_MS,
                                performance.now() + REFRESH_BUDGET_MS,
                            ),
                        };
                        const refreshed = await withinPlaybackWindow(
                            refreshWindow,
                            REFRESH_RESOLVE_MS,
                            (stage) => refresh(source, stage),
                        ).catch((): null => null);
                        if (refreshed != null) {
                            const result = await tryMedia(refreshed, refreshWindow, BACKUP_LOAD_MS);
                            if (result.status === 'playing') return result;
                            failure = result;
                            continue;
                        }
                    }
                    const source = await pool.take();
                    if (source == null) return failure;
                    const result = await tryMedia(source, window, BACKUP_LOAD_MS);
                    if (result.status === 'playing') return result;
                    failure = result;
                }
            },
        );
    } catch (error) {
        if (options.window.signal.aborted) return { status: 'cancelled' };
        if (networkFailed) return { status: 'network-failed' };
        if (playbackTimeLeft(options.window) === 0 || describeLxFailure(error).code === 'timeout') {
            return { status: 'timeout' };
        }
        return { status: 'failed', error };
    }
}
