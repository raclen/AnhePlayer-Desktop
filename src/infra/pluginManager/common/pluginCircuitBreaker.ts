import { describeLxFailure, LxRuntimeError } from './lxRuntime';

export const PLUGIN_CIRCUIT_FAILURE_THRESHOLD = 2;
export const PLUGIN_CIRCUIT_COOLDOWN_MS = 60_000;

export interface PluginCircuitBreakerOptions {
    threshold?: number;
    cooldownMs?: number;
    now?: () => number;
}

interface CircuitEntry {
    failures: number;
    openUntil: number;
}

/** 只有明确的鉴权、限流或服务端错误才计入熔断；超时/取消等视为普通失败。 */
export function isCircuitHardFailure(error: unknown): boolean {
    const failure = describeLxFailure(error);
    if (failure.code !== 'http-status' || !failure.status) return false;
    return (
        failure.status === 401 ||
        failure.status === 403 ||
        failure.status === 429 ||
        (failure.status >= 500 && failure.status <= 599)
    );
}

/**
 * 音源插件会话内熔断器。
 * 连续多次返回 401/403/429/5xx 后在冷却期内直接失败，避免每首歌重复请求失效接口。
 */
export class PluginCircuitBreaker {
    private readonly entries = new Map<string, CircuitEntry>();
    private readonly threshold: number;
    private readonly cooldownMs: number;
    private readonly now: () => number;

    constructor(options: PluginCircuitBreakerOptions = {}) {
        this.threshold = options.threshold ?? PLUGIN_CIRCUIT_FAILURE_THRESHOLD;
        this.cooldownMs = options.cooldownMs ?? PLUGIN_CIRCUIT_COOLDOWN_MS;
        this.now = options.now ?? Date.now;
    }

    assertAvailable(key: string): void {
        const entry = this.entries.get(key);
        if (!entry || !entry.openUntil) return;
        if (this.now() >= entry.openUntil) {
            // 冷却结束，允许重新试探并重新累计连续失败。
            this.entries.delete(key);
            return;
        }
        throw new LxRuntimeError({ code: 'circuit-open' });
    }

    recordSuccess(key: string): void {
        this.entries.delete(key);
    }

    recordFailure(key: string, error: unknown): void {
        if (!isCircuitHardFailure(error)) return;
        const now = this.now();
        const current = this.entries.get(key);
        // 已在冷却期内：不重复计数，也不延长冷却时间。
        if (current?.openUntil && now < current.openUntil) return;
        const entry: CircuitEntry =
            current && (!current.openUntil || now < current.openUntil)
                ? current
                : { failures: 0, openUntil: 0 };
        entry.failures += 1;
        if (entry.failures >= this.threshold) {
            entry.openUntil = now + this.cooldownMs;
        }
        this.entries.set(key, entry);
    }

    isOpen(key: string): boolean {
        const entry = this.entries.get(key);
        return !!entry && entry.openUntil > this.now();
    }

    reset(key?: string): void {
        if (key === undefined) this.entries.clear();
        else this.entries.delete(key);
    }
}

export const pluginCircuitBreaker = new PluginCircuitBreaker();
