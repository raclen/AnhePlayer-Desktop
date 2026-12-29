/**
 * 从专辑封面提取全屏播放器需要的少量颜色。
 *
 * 这里不把封面重新染到控件上，只取一个稳定的主色，并把背景明度
 * 限制在深色/浅色的可读区间，避免浅色封面把歌词和播控冲成一片白。
 */

export interface CoverPalette {
    background: string;
    accent: string;
    accentHover: string;
    onAccent: string;
    primaryText: string;
    secondaryText: string;
    placeholder: string;
    border: string;
}

interface HslColor {
    hue: number;
    saturation: number;
    lightness: number;
}

interface ColorBucket extends HslColor {
    weight: number;
}

function rgbToHsl(red: number, green: number, blue: number): HslColor {
    const r = red / 255;
    const g = green / 255;
    const b = blue / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const delta = max - min;
    const lightness = (max + min) / 2;

    if (delta === 0) return { hue: 0, saturation: 0, lightness };

    const saturation = delta / (1 - Math.abs(2 * lightness - 1));
    let hue = 0;
    if (max === r) hue = ((g - b) / delta) % 6;
    else if (max === g) hue = (b - r) / delta + 2;
    else hue = (r - g) / delta + 4;

    return {
        hue: (hue * 60 + 360) % 360,
        saturation,
        lightness,
    };
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

function hsl(hue: number, saturation: number, lightness: number, alpha?: number): string {
    const parts = `${Math.round(hue)} ${Math.round(saturation * 100)}% ${Math.round(lightness * 100)}%`;
    return alpha === undefined ? `hsl(${parts})` : `hsl(${parts} / ${alpha})`;
}

function weightedColor(data: Uint8ClampedArray): HslColor | null {
    const buckets: ColorBucket[] = Array.from({ length: 24 }, () => ({
        hue: 0,
        saturation: 0,
        lightness: 0,
        weight: 0,
    }));
    let pixelCount = 0;

    for (let index = 0; index < data.length; index += 4) {
        const alpha = data[index + 3] / 255;
        if (alpha < 0.55) continue;

        const color = rgbToHsl(data[index], data[index + 1], data[index + 2]);
        // 灰色、近黑和近白像素对“封面气质”的贡献很小，避免白底把主色吃掉。
        if (color.saturation < 0.18 || color.lightness < 0.06 || color.lightness > 0.95) {
            continue;
        }

        const contrastWeight = 1 - Math.abs(color.lightness - 0.5) * 1.5;
        const weight = alpha * color.saturation * clamp(contrastWeight, 0.2, 1);
        const bucket = buckets[Math.floor(color.hue / 15) % buckets.length];
        bucket.hue += color.hue * weight;
        bucket.saturation += color.saturation * weight;
        bucket.lightness += color.lightness * weight;
        bucket.weight += weight;
        pixelCount += 1;
    }

    if (pixelCount === 0) return null;
    const best = buckets.reduce((current, candidate) =>
        candidate.weight > current.weight ? candidate : current,
    );
    if (best.weight === 0) return null;

    return {
        hue: (best.hue / best.weight + 360) % 360,
        saturation: best.saturation / best.weight,
        lightness: best.lightness / best.weight,
    };
}

/** 从 32×32 RGBA 像素数据生成可直接用于 CSS 的播放器配色。 */
export function extractCoverPalette(data: Uint8ClampedArray): CoverPalette | null {
    const color = weightedColor(data);
    if (!color) return null;

    const isLightCover = color.lightness >= 0.62;
    const saturation = clamp(color.saturation, 0.28, 0.78);
    const backgroundLightness = isLightCover ? 0.9 : 0.14;
    const backgroundSaturation = isLightCover ? Math.min(saturation, 0.3) : saturation * 0.72;
    // 约束强调色明度，饱和黄色上的白字和饱和蓝色上的深字也要可读。
    const accentLightness = isLightCover ? 0.26 : 0.72;
    const accentSaturation = isLightCover ? Math.max(0.55, saturation) : Math.max(0.48, saturation);

    return {
        background: hsl(color.hue, backgroundSaturation, backgroundLightness),
        accent: hsl(color.hue, accentSaturation, accentLightness),
        accentHover: hsl(color.hue, accentSaturation, isLightCover ? 0.22 : 0.77),
        onAccent: isLightCover ? 'rgb(255, 255, 255)' : 'rgb(18, 18, 18)',
        primaryText: isLightCover ? 'rgb(28, 29, 32)' : 'rgb(255, 255, 255)',
        secondaryText: isLightCover ? 'rgba(28, 29, 32, 0.68)' : 'rgba(255, 255, 255, 0.72)',
        placeholder: isLightCover ? 'rgba(28, 29, 32, 0.48)' : 'rgba(255, 255, 255, 0.54)',
        border: isLightCover ? 'rgba(28, 29, 32, 0.14)' : 'rgba(255, 255, 255, 0.14)',
    };
}
