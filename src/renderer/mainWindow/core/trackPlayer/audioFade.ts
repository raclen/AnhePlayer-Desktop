/**
 * audioFade — 播放/暂停与切歌淡入淡出曲线与包络控制
 *
 * 与移动端 AudioFadeMath 保持一致：
 * - 默认开启，默认时长 500ms，可选 300 / 500 / 1000 / 2000ms
 * - 切歌淡出上限 220ms，兼顾顺滑与切歌响应速度
 * - 二次方缓动曲线：淡入 t²，淡出 (1 - t)²
 */

export const AUDIO_FADE_DEFAULT_ENABLED = true;
export const AUDIO_FADE_DEFAULT_DURATION_MS = 500;
export const AUDIO_FADE_DURATION_OPTIONS_MS = [300, 500, 1000, 2000] as const;
export const AUDIO_FADE_SKIP_OUT_MAX_MS = 220;
const FADE_FRAME_STEP_MS = 16;

function clamp01(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(1, value));
}

export function sanitizeFadeDurationMs(durationMs: unknown): number {
    if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs <= 0) {
        return AUDIO_FADE_DEFAULT_DURATION_MS;
    }
    return Math.max(100, Math.min(5000, Math.round(durationMs)));
}

export function fadeInGain(from: number, progress: number): number {
    const clampedFrom = clamp01(from);
    const t = clamp01(progress);
    return clamp01(clampedFrom + (1 - clampedFrom) * (t * t));
}

export function fadeOutGain(from: number, progress: number): number {
    const clampedFrom = clamp01(from);
    const t = clamp01(progress);
    const inv = 1 - t;
    return clamp01(clampedFrom * inv * inv);
}

export function skipFadeOutDurationMs(fadeDurationMs: number): number {
    return Math.min(sanitizeFadeDurationMs(fadeDurationMs), AUDIO_FADE_SKIP_OUT_MAX_MS);
}

export function proportionalFadeDurationMs(fadeDurationMs: number, delta: number): number {
    return Math.max(1, Math.round(sanitizeFadeDurationMs(fadeDurationMs) * clamp01(delta)));
}

export interface AudioFadeClock {
    now: () => number;
    setInterval: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
    clearInterval: (id: ReturnType<typeof setInterval>) => void;
}

const defaultClock: AudioFadeClock = {
    now: () => performance.now(),
    setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
    clearInterval: (id) => globalThis.clearInterval(id),
};

export class AudioFadeEnvelope {
    private _enabled: boolean;
    private _durationMs: number;
    private _baseVolume: number;
    private _multiplier: number;
    private timerId: ReturnType<typeof setInterval> | null = null;
    private readonly applyVolume: (effectiveVolume: number) => void;
    private readonly clock: AudioFadeClock;

    constructor(
        applyVolume: (effectiveVolume: number) => void,
        options?: {
            enabled?: boolean;
            durationMs?: number;
            baseVolume?: number;
            clock?: AudioFadeClock;
        },
    ) {
        this.applyVolume = applyVolume;
        this.clock = options?.clock ?? defaultClock;
        this._enabled = options?.enabled ?? AUDIO_FADE_DEFAULT_ENABLED;
        this._durationMs = sanitizeFadeDurationMs(options?.durationMs);
        this._baseVolume = clamp01(options?.baseVolume ?? 1);
        this._multiplier = this._enabled ? 0 : 1;
        this.applyEffectiveVolume();
    }

    get enabled(): boolean {
        return this._enabled;
    }

    get durationMs(): number {
        return this._durationMs;
    }

    get baseVolume(): number {
        return this._baseVolume;
    }

    get multiplier(): number {
        return this._multiplier;
    }

    setBaseVolume(volume: number): void {
        this._baseVolume = clamp01(volume);
        this.applyEffectiveVolume();
    }

    setMultiplier(value: number): void {
        this._multiplier = clamp01(value);
        this.applyEffectiveVolume();
    }

    updateConfig(enabled: boolean, durationMs: number): void {
        this._enabled = enabled;
        this._durationMs = sanitizeFadeDurationMs(durationMs);
        if (!enabled) {
            this.cancelFade();
            this.setMultiplier(1);
        }
    }

    cancelFade(): void {
        if (this.timerId !== null) {
            this.clock.clearInterval(this.timerId);
            this.timerId = null;
        }
    }

    startFadeIn(fromCurrent: boolean, onComplete?: () => void): void {
        this.cancelFade();
        if (!this._enabled) {
            this.setMultiplier(1);
            onComplete?.();
            return;
        }
        const startGain = fromCurrent ? this._multiplier : 0;
        if (startGain >= 0.999) {
            this.setMultiplier(1);
            onComplete?.();
            return;
        }
        const durationMs = proportionalFadeDurationMs(this._durationMs, 1 - startGain);
        const startAt = this.clock.now();
        this.setMultiplier(startGain);
        this.timerId = this.clock.setInterval(() => {
            const progress = clamp01((this.clock.now() - startAt) / durationMs);
            this.setMultiplier(fadeInGain(startGain, progress));
            if (progress >= 1) {
                this.cancelFade();
                this.setMultiplier(1);
                onComplete?.();
            }
        }, FADE_FRAME_STEP_MS);
    }

    startFadeOut(durationMs: number, onComplete: () => void): void {
        this.cancelFade();
        if (!this._enabled) {
            this.setMultiplier(1);
            onComplete();
            return;
        }
        const startGain = this._multiplier;
        if (startGain <= 0.001) {
            this.setMultiplier(0);
            onComplete();
            return;
        }
        const targetMs = proportionalFadeDurationMs(durationMs, startGain);
        const startAt = this.clock.now();
        this.timerId = this.clock.setInterval(() => {
            const progress = clamp01((this.clock.now() - startAt) / targetMs);
            this.setMultiplier(fadeOutGain(startGain, progress));
            if (progress >= 1) {
                this.cancelFade();
                this.setMultiplier(0);
                onComplete();
            }
        }, FADE_FRAME_STEP_MS);
    }

    private applyEffectiveVolume(): void {
        this.applyVolume(clamp01(this._baseVolume * this._multiplier));
    }
}
