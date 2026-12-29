// ============================================================================
// artworkColorExtractor — 从专辑封面提取主色（Monet 取色）
// ============================================================================
//
// 流程：
//   1. 本地封面（asset:/file: 或绝对路径）经 fs_read_file 转 data URL，避免跨域污染；
//      data:/blob: 直接加载；其余 URL 先尝试 fetch（远端走 requestForwarder，
//      避免 canvas 被跨域图片污染），失败再退回 <img> 直连
//   2. 居中裁切为正方形并缩到 48×48 采样
//   3. 以 4bit/通道分桶，按饱和度加权 + 压低极黑/极白，选权重最高的桶取平均色
//   4. 成功结果按 URL 做 LRU 缓存；失败返回 null（调用方回退主题背景）

import requestForwarder from '@infra/requestForwarder/renderer';
import { tauriInvoke } from '@infra/tauriBridge/ipc';
import type { RGB } from './playerBackgroundPalette';

const SAMPLE_SIZE = 48;
const BUCKET_BITS = 4;
const BUCKETS_PER_CHANNEL = 1 << BUCKET_BITS;
const BUCKET_COUNT = BUCKETS_PER_CHANNEL ** 3;
const MAX_CACHE_ENTRIES = 64;

const colorCache = new Map<string, RGB>();

function readCache(src: string): RGB | undefined {
    const cached = colorCache.get(src);
    if (!cached) return undefined;
    colorCache.delete(src);
    colorCache.set(src, cached);
    return cached;
}

function writeCache(src: string, color: RGB): void {
    colorCache.delete(src);
    colorCache.set(src, color);
    while (colorCache.size > MAX_CACHE_ENTRIES) {
        const oldest = colorCache.keys().next().value;
        if (oldest === undefined) break;
        colorCache.delete(oldest);
    }
}

function loadImageElement(url: string, signal: AbortSignal): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        if (signal.aborted) {
            reject(new DOMException('Aborted', 'AbortError'));
            return;
        }
        const image = new Image();
        image.decoding = 'async';

        const cleanup = () => {
            signal.removeEventListener('abort', handleAbort);
            image.onload = null;
            image.onerror = null;
        };
        const handleAbort = () => {
            cleanup();
            image.src = '';
            reject(new DOMException('Aborted', 'AbortError'));
        };
        image.onload = () => {
            cleanup();
            resolve(image);
        };
        image.onerror = () => {
            cleanup();
            reject(new Error('封面图片加载失败'));
        };
        signal.addEventListener('abort', handleAbort, { once: true });
        image.src = url;
    });
}

async function fetchImageElement(src: string, signal: AbortSignal): Promise<HTMLImageElement> {
    const requestUrl =
        requestForwarder.isProxyRequired(src) && requestForwarder.isReady()
            ? requestForwarder.buildProxyUrl(src)
            : src;
    const response = await fetch(requestUrl, { signal, credentials: 'omit' });
    if (!response.ok) throw new Error(`封面请求失败: ${response.status}`);
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    try {
        return await loadImageElement(objectUrl, signal);
    } finally {
        URL.revokeObjectURL(objectUrl);
    }
}

function getLocalFilePath(src: string): string | null {
    if (/^file:\/\//i.test(src)) {
        try {
            let pathname = decodeURIComponent(new URL(src).pathname);
            if (/^\/[A-Za-z]:[\\/]/.test(pathname)) pathname = pathname.slice(1);
            return pathname || null;
        } catch {
            return null;
        }
    }
    const assetMatch =
        /^asset:\/\/(?:localhost|asset\.localhost)\/([^?#]+)/i.exec(src) ??
        /^https?:\/\/asset\.localhost\/([^?#]+)/i.exec(src);
    if (!assetMatch) return null;
    try {
        const decoded = decodeURIComponent(assetMatch[1]);
        if (/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(decoded)) return decoded;
    } catch {
        // 非法的转义序列
    }
    return null;
}

function guessImageMimeType(path: string): string {
    const ext = /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase();
    switch (ext) {
        case 'png':
            return 'image/png';
        case 'webp':
            return 'image/webp';
        case 'gif':
            return 'image/gif';
        case 'bmp':
            return 'image/bmp';
        case 'avif':
            return 'image/avif';
        case 'svg':
            return 'image/svg+xml';
        default:
            return 'image/jpeg';
    }
}

function bytesToBase64(bytes: Uint8Array): string {
    const chunkSize = 0x8000;
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
    }
    return btoa(binary);
}

async function loadLocalFileImage(
    filePath: string,
    signal: AbortSignal,
): Promise<HTMLImageElement> {
    const data = await tauriInvoke<string | number[]>('fs_read_file', { path: filePath });
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    if (typeof data === 'string') throw new Error('封面文件不是二进制数据');
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const dataUrl = `data:${guessImageMimeType(filePath)};base64,${bytesToBase64(bytes)}`;
    return loadImageElement(dataUrl, signal);
}

async function loadSourceImage(src: string, signal: AbortSignal): Promise<HTMLImageElement> {
    const localPath = getLocalFilePath(src);
    if (localPath) {
        try {
            return await loadLocalFileImage(localPath, signal);
        } catch (error) {
            if (signal.aborted) throw error;
            // 文件读取失败时退回常规加载路径
        }
    }
    if (!/^(data|blob):/i.test(src)) {
        try {
            return await fetchImageElement(src, signal);
        } catch (error) {
            if (signal.aborted) throw error;
            // 本地资源协议或无 CORS 的地址可能无法 fetch，退回 img 直连；
            // 若 canvas 因此被污染会在 getImageData 处失败并返回 null。
        }
    }
    return loadImageElement(src, signal);
}

function sampleDominantColor(image: HTMLImageElement): RGB | null {
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (!width || !height) return null;

    const canvas = document.createElement('canvas');
    canvas.width = SAMPLE_SIZE;
    canvas.height = SAMPLE_SIZE;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return null;

    const side = Math.min(width, height);
    const offsetX = (width - side) / 2;
    const offsetY = (height - side) / 2;
    context.drawImage(image, offsetX, offsetY, side, side, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);

    let pixels: Uint8ClampedArray;
    try {
        pixels = context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
    } catch {
        // 跨域污染导致无法读取像素
        return null;
    }

    const bucketWeights = new Float64Array(BUCKET_COUNT);
    const bucketRed = new Float64Array(BUCKET_COUNT);
    const bucketGreen = new Float64Array(BUCKET_COUNT);
    const bucketBlue = new Float64Array(BUCKET_COUNT);
    const shift = 8 - BUCKET_BITS;

    for (let index = 0; index < pixels.length; index += 4) {
        if (pixels[index + 3] < 128) continue;
        const r = pixels[index];
        const g = pixels[index + 1];
        const b = pixels[index + 2];

        const rn = r / 255;
        const gn = g / 255;
        const bn = b / 255;
        const max = Math.max(rn, gn, bn);
        const min = Math.min(rn, gn, bn);
        const lightness = (max + min) / 2;
        const delta = max - min;
        const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1));

        // 高饱和色权重更高；压缩纯黑/纯白区域，避免白底或黑边统治结果。
        let weight = 0.15 + saturation * 1.8;
        if (lightness <= 0.1 || lightness >= 0.92) weight *= 0.3;
        else if (lightness <= 0.18 || lightness >= 0.84) weight *= 0.6;

        const bucket =
            ((r >> shift) << (BUCKET_BITS * 2)) | ((g >> shift) << BUCKET_BITS) | (b >> shift);
        bucketWeights[bucket] += weight;
        bucketRed[bucket] += r * weight;
        bucketGreen[bucket] += g * weight;
        bucketBlue[bucket] += b * weight;
    }

    let bestBucket = -1;
    let bestWeight = 0;
    for (let bucket = 0; bucket < BUCKET_COUNT; bucket += 1) {
        if (bucketWeights[bucket] > bestWeight) {
            bestWeight = bucketWeights[bucket];
            bestBucket = bucket;
        }
    }
    if (bestBucket < 0 || bestWeight <= 0) return null;

    return {
        r: Math.round(bucketRed[bestBucket] / bestWeight),
        g: Math.round(bucketGreen[bestBucket] / bestWeight),
        b: Math.round(bucketBlue[bestBucket] / bestWeight),
    };
}

/**
 * 提取封面主色。任何失败（网络、解码、跨域污染、无图像）都返回 null，
 * 由调用方回退到主题背景，不抛异常。
 */
export async function extractDominantColor(src: string, signal?: AbortSignal): Promise<RGB | null> {
    const cached = readCache(src);
    if (cached) return cached;

    const activeSignal = signal ?? new AbortController().signal;
    try {
        if (activeSignal.aborted) return null;
        const image = await loadSourceImage(src, activeSignal);
        if (activeSignal.aborted) return null;
        const color = sampleDominantColor(image);
        if (color) writeCache(src, color);
        return color;
    } catch {
        return null;
    }
}
