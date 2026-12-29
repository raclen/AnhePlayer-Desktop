// ============================================================================
// playerBackgroundPalette — 播放页背景调色板
// ============================================================================
//
// 纯函数模块：输入背景模式、自定义颜色与封面主色，输出覆盖在播放页根节点上的
// 语义色变量。theme 模式返回 undefined，让主题本身的 token 生效。

import type { CSSProperties } from 'react';
import type { PlayerBackgroundMode } from '@renderer/common/kvStore';

export interface RGB {
    r: number;
    g: number;
    b: number;
}

interface HSL {
    h: number;
    s: number;
    l: number;
}

type ColorScheme = 'light' | 'dark';

export const DEFAULT_BACKGROUND_MODE: PlayerBackgroundMode = 'theme';
export const DEFAULT_CUSTOM_BACKGROUND_COLOR = '#1e293b';
export const LIGHT_BACKGROUND = '#ffffff';
export const DARK_BACKGROUND = '#09090b';

const WHITE: RGB = { r: 255, g: 255, b: 255 };
const BLACK: RGB = { r: 0, g: 0, b: 0 };
/** 默认主题品牌色（emerald-400），浅色/深色预设与无彩色封面取色时作为强调色种子。 */
const DEFAULT_BRAND_ACCENT: RGB = { r: 52, g: 211, b: 153 };

const BACKGROUND_MODES: readonly PlayerBackgroundMode[] = [
    'theme',
    'light',
    'dark',
    'monet',
    'custom',
];

/** 浅色/深色封面切换 Monet 方案的光度阈值。 */
const MONET_LIGHT_LUMINANCE_THRESHOLD = 0.45;
/** 正文/品牌色在背景上的最低对比度（WCAG AA 正文标准）。 */
const MIN_TEXT_CONTRAST = 4.5;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function normalizeChannel(value: number): number {
    return clamp(Math.round(value), 0, 255);
}

export function normalizePlayerBackgroundMode(value: unknown): PlayerBackgroundMode {
    return typeof value === 'string' && (BACKGROUND_MODES as readonly string[]).includes(value)
        ? (value as PlayerBackgroundMode)
        : DEFAULT_BACKGROUND_MODE;
}

/** 将 #rgb / #rrggbb 归一化为小写 #rrggbb；非法值返回 null。 */
export function normalizeHexColor(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
    if (!match) return null;
    const raw = match[1].toLowerCase();
    if (raw.length === 6) return `#${raw}`;
    return `#${raw
        .split('')
        .map((char) => `${char}${char}`)
        .join('')}`;
}

export function hexToRgb(hex: string): RGB | null {
    const normalized = normalizeHexColor(hex);
    if (!normalized) return null;
    const value = parseInt(normalized.slice(1), 16);
    return {
        r: (value >> 16) & 0xff,
        g: (value >> 8) & 0xff,
        b: value & 0xff,
    };
}

function rgbToHsl({ r, g, b }: RGB): HSL {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const l = (max + min) / 2;
    if (max === min) return { h: 0, s: 0, l };
    const delta = max - min;
    const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
    let h: number;
    if (max === rn) {
        h = (gn - bn) / delta + (gn < bn ? 6 : 0);
    } else if (max === gn) {
        h = (bn - rn) / delta + 2;
    } else {
        h = (rn - gn) / delta + 4;
    }
    return { h: h * 60, s, l };
}

function hslToRgb({ h, s, l }: HSL): RGB {
    const hue = ((h % 360) + 360) % 360;
    const chroma = (1 - Math.abs(2 * l - 1)) * clamp(s, 0, 1);
    const x = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
    const m = l - chroma / 2;
    let rp = 0;
    let gp = 0;
    let bp = 0;
    if (hue < 60) {
        [rp, gp, bp] = [chroma, x, 0];
    } else if (hue < 120) {
        [rp, gp, bp] = [x, chroma, 0];
    } else if (hue < 180) {
        [rp, gp, bp] = [0, chroma, x];
    } else if (hue < 240) {
        [rp, gp, bp] = [0, x, chroma];
    } else if (hue < 300) {
        [rp, gp, bp] = [x, 0, chroma];
    } else {
        [rp, gp, bp] = [chroma, 0, x];
    }
    return {
        r: normalizeChannel((rp + m) * 255),
        g: normalizeChannel((gp + m) * 255),
        b: normalizeChannel((bp + m) * 255),
    };
}

function linearizeChannel(channel: number): number {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance({ r, g, b }: RGB): number {
    return (
        0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) + 0.0722 * linearizeChannel(b)
    );
}

export function contrastRatio(a: RGB, b: RGB): number {
    const luminanceA = relativeLuminance(a);
    const luminanceB = relativeLuminance(b);
    return (Math.max(luminanceA, luminanceB) + 0.05) / (Math.min(luminanceA, luminanceB) + 0.05);
}

function mix(a: RGB, b: RGB, t: number): RGB {
    return {
        r: normalizeChannel(a.r + (b.r - a.r) * t),
        g: normalizeChannel(a.g + (b.g - a.g) * t),
        b: normalizeChannel(a.b + (b.b - a.b) * t),
    };
}

function opaque({ r, g, b }: RGB): string {
    return `rgb(${normalizeChannel(r)}, ${normalizeChannel(g)}, ${normalizeChannel(b)})`;
}

function translucent({ r, g, b }: RGB, alpha: number): string {
    return `rgba(${normalizeChannel(r)}, ${normalizeChannel(g)}, ${normalizeChannel(b)}, ${Number(
        alpha.toFixed(3),
    )})`;
}

/** 保持色相与饱和度，逐步调整明度直到达到最低对比度。 */
function ensureContrast(
    foreground: RGB,
    background: RGB,
    minRatio: number,
    direction: 'darken' | 'lighten',
): RGB {
    if (contrastRatio(foreground, background) >= minRatio) return foreground;
    const hsl = rgbToHsl(foreground);
    let result = foreground;
    for (let step = 0; step < 50; step += 1) {
        hsl.l = clamp(hsl.l + (direction === 'lighten' ? 0.02 : -0.02), 0, 1);
        result = hslToRgb(hsl);
        if (contrastRatio(result, background) >= minRatio) break;
        if (hsl.l <= 0 || hsl.l >= 1) break;
    }
    return result;
}

/** 按对比度选择方案：浅色文字和深色文字哪个更清楚。 */
function chooseSchemeByContrast(background: RGB): ColorScheme {
    return contrastRatio(background, WHITE) >= contrastRatio(background, BLACK) ? 'dark' : 'light';
}

/** 按封面整体明暗决定 Monet 方案：亮封面走浅色纸面，暗封面走深色底。 */
function chooseMonetScheme(source: RGB): ColorScheme {
    return relativeLuminance(source) >= MONET_LIGHT_LUMINANCE_THRESHOLD ? 'light' : 'dark';
}

function deriveMonetBackground(source: RGB, scheme: ColorScheme): RGB {
    const { h, s } = rgbToHsl(source);
    if (scheme === 'light') {
        return hslToRgb({ h, s: clamp(s * 0.75, 0, 0.45), l: 0.905 });
    }
    return hslToRgb({ h, s: clamp(s * 0.8, 0, 0.6), l: 0.15 });
}

export interface PlayerBackgroundPalette {
    background: string;
    backgroundPlaceholder: string;
    backgroundPopover: string;
    backgroundOverlay: string;
    backgroundSurface: string;
    backgroundSurfaceRaised: string;
    fillBrand: string;
    fillBrandHover: string;
    fillBrandMuted: string;
    fillNeutral: string;
    fillNeutralHover: string;
    fillNeutralActive: string;
    fillSubtle: string;
    fillSubtleHover: string;
    textPrimary: string;
    textSecondary: string;
    textMuted: string;
    textPlaceholder: string;
    textDisabled: string;
    textOnBrand: string;
    textBrand: string;
    borderDefault: string;
    borderSubtle: string;
    borderStrong: string;
    borderFocus: string;
    borderBrand: string;
    ambientOpacity: string;
}

function createPalette(
    background: RGB,
    scheme: ColorScheme,
    accentSource: RGB,
): PlayerBackgroundPalette {
    const sourceHsl = rgbToHsl(accentSource);
    const accentHsl = sourceHsl.s >= 0.12 ? sourceHsl : rgbToHsl(DEFAULT_BRAND_ACCENT);
    const accentSeed = hslToRgb({
        h: accentHsl.h,
        s:
            scheme === 'dark'
                ? clamp(accentHsl.s * 0.95, 0.52, 0.82)
                : clamp(accentHsl.s * 0.95, 0.48, 0.78),
        l: scheme === 'dark' ? 0.72 : 0.36,
    });
    const candidateAccent = ensureContrast(
        accentSeed,
        background,
        MIN_TEXT_CONTRAST,
        scheme === 'dark' ? 'lighten' : 'darken',
    );
    const isDark = scheme === 'dark';
    const textDirection = isDark ? 'lighten' : 'darken';
    const tintS = clamp(sourceHsl.s * 0.22, 0, isDark ? 0.16 : 0.22);
    const textPrimaryRgb = ensureContrast(
        hslToRgb({
            h: sourceHsl.h,
            s: tintS,
            l: isDark ? 0.97 : 0.14,
        }),
        background,
        MIN_TEXT_CONTRAST,
        textDirection,
    );
    const textSecondaryRgb = ensureContrast(
        hslToRgb({
            h: sourceHsl.h,
            s: tintS,
            l: isDark ? 0.72 : 0.36,
        }),
        background,
        MIN_TEXT_CONTRAST,
        textDirection,
    );
    const textMutedRgb = ensureContrast(
        mix(background, textPrimaryRgb, 0.64),
        background,
        MIN_TEXT_CONTRAST,
        textDirection,
    );

    const backgroundPlaceholder = isDark
        ? mix(background, WHITE, 0.09)
        : mix(background, BLACK, 0.055);
    const backgroundPopover = isDark
        ? translucent(mix(background, WHITE, 0.07), 0.86)
        : translucent(mix(background, WHITE, 0.6), 0.88);

    const fillNeutral = isDark ? translucent(WHITE, 0.1) : translucent(BLACK, 0.055);
    const fillNeutralHover = isDark ? translucent(WHITE, 0.16) : translucent(BLACK, 0.09);
    const fillNeutralActive = isDark ? translucent(WHITE, 0.2) : translucent(BLACK, 0.13);
    const fillSubtle = isDark ? translucent(WHITE, 0.05) : translucent(BLACK, 0.035);
    const fillSubtleHover = isDark ? translucent(WHITE, 0.1) : translucent(BLACK, 0.065);

    return {
        background: opaque(background),
        backgroundPlaceholder: opaque(backgroundPlaceholder),
        backgroundPopover,
        backgroundOverlay: isDark ? translucent(BLACK, 0.55) : translucent(BLACK, 0.3),
        backgroundSurface: isDark ? translucent(WHITE, 0.04) : translucent(BLACK, 0.035),
        backgroundSurfaceRaised: isDark ? translucent(WHITE, 0.08) : translucent(BLACK, 0.07),
        fillBrand: opaque(candidateAccent),
        fillBrandHover: translucent(candidateAccent, 0.85),
        fillBrandMuted: translucent(candidateAccent, 0.16),
        fillNeutral,
        fillNeutralHover,
        fillNeutralActive,
        fillSubtle,
        fillSubtleHover,
        textPrimary: opaque(textPrimaryRgb),
        textSecondary: opaque(textSecondaryRgb),
        textMuted: opaque(textMutedRgb),
        textPlaceholder: translucent(textPrimaryRgb, isDark ? 0.48 : 0.46),
        textDisabled: translucent(textPrimaryRgb, isDark ? 0.3 : 0.28),
        textOnBrand: isDark ? '#09090b' : '#ffffff',
        textBrand: opaque(candidateAccent),
        borderDefault: isDark ? translucent(WHITE, 0.09) : translucent(BLACK, 0.12),
        borderSubtle: isDark ? translucent(WHITE, 0.05) : translucent(BLACK, 0.06),
        borderStrong: isDark ? translucent(WHITE, 0.18) : translucent(BLACK, 0.2),
        borderFocus: isDark ? translucent(WHITE, 0.26) : translucent(BLACK, 0.26),
        borderBrand: translucent(candidateAccent, 0.35),
        ambientOpacity: isDark ? '0.4' : '0.22',
    };
}

function paletteToStyle(palette: PlayerBackgroundPalette): CSSProperties {
    return {
        '--color-bg-base': palette.background,
        '--color-bg-fullscreen': palette.background,
        '--color-bg-overlay': palette.backgroundOverlay,
        '--color-bg-popover': palette.backgroundPopover,
        '--color-bg-placeholder': palette.backgroundPlaceholder,
        '--color-bg-surface': palette.backgroundSurface,
        '--color-bg-surface-raised': palette.backgroundSurfaceRaised,
        '--color-fill-brand': palette.fillBrand,
        '--color-fill-brand-hover': palette.fillBrandHover,
        '--color-fill-brand-muted': palette.fillBrandMuted,
        '--color-fill-neutral': palette.fillNeutral,
        '--color-fill-neutral-hover': palette.fillNeutralHover,
        '--color-fill-neutral-active': palette.fillNeutralActive,
        '--color-fill-subtle': palette.fillSubtle,
        '--color-fill-subtle-hover': palette.fillSubtleHover,
        '--color-text-primary': palette.textPrimary,
        '--color-text-secondary': palette.textSecondary,
        '--color-text-muted': palette.textMuted,
        '--color-text-placeholder': palette.textPlaceholder,
        '--color-text-disabled': palette.textDisabled,
        '--color-text-on-brand': palette.textOnBrand,
        '--color-text-brand': palette.textBrand,
        '--color-border-default': palette.borderDefault,
        '--color-border-subtle': palette.borderSubtle,
        '--color-border-strong': palette.borderStrong,
        '--color-border-focus': palette.borderFocus,
        '--color-border-brand': palette.borderBrand,
        '--opacity-ambient': palette.ambientOpacity,
    } as CSSProperties;
}

/**
 * 构建播放页根节点上的内联 CSS 变量。
 * 返回 undefined 表示当前模式不需要覆盖（跟随主题，或取色/自定义颜色不可用）。
 */
export function buildPlayerBackgroundStyle(
    mode: PlayerBackgroundMode,
    customColor: string,
    monetColor: RGB | null,
): CSSProperties | undefined {
    switch (mode) {
        case 'theme':
            return undefined;
        case 'light':
            return paletteToStyle(
                createPalette(hexToRgb(LIGHT_BACKGROUND)!, 'light', DEFAULT_BRAND_ACCENT),
            );
        case 'dark':
            return paletteToStyle(
                createPalette(hexToRgb(DARK_BACKGROUND)!, 'dark', DEFAULT_BRAND_ACCENT),
            );
        case 'custom': {
            const color = hexToRgb(customColor);
            if (!color) return undefined;
            return paletteToStyle(createPalette(color, chooseSchemeByContrast(color), color));
        }
        case 'monet': {
            if (!monetColor) return undefined;
            const scheme = chooseMonetScheme(monetColor);
            const background = deriveMonetBackground(monetColor, scheme);
            return paletteToStyle(createPalette(background, scheme, monetColor));
        }
        default:
            return undefined;
    }
}
