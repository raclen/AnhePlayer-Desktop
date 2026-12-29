import { useEffect, useState } from 'react';
import requestForwarder from '@infra/requestForwarder/renderer';
import { extractCoverPalette, type CoverPalette } from './coverPalette';

const PALETTE_SIZE = 32;
const paletteCache = new Map<string, CoverPalette>();
const MAX_PALETTE_CACHE = 48;

function touchCache(key: string, value: CoverPalette): void {
    paletteCache.delete(key);
    paletteCache.set(key, value);
    while (paletteCache.size > MAX_PALETTE_CACHE) {
        const oldest = paletteCache.keys().next().value;
        if (oldest === undefined) break;
        paletteCache.delete(oldest);
    }
}

async function fetchArtwork(src: string, signal: AbortSignal): Promise<Blob> {
    let directError: unknown;
    try {
        const response = await fetch(src, { credentials: 'omit', signal });
        if (!response.ok) throw new Error(`封面请求失败：${response.status}`);
        return await response.blob();
    } catch (error) {
        directError = error;
        if (signal.aborted) throw error;
    }

    if (requestForwarder.isReady() && requestForwarder.isProxyRequired(src)) {
        const proxyUrl = requestForwarder.buildProxyUrl(src, undefined, true);
        const response = await fetch(proxyUrl, { credentials: 'omit', signal });
        if (!response.ok) throw new Error(`封面代理请求失败：${response.status}`);
        return await response.blob();
    }
    throw directError instanceof Error ? directError : new Error('封面无法读取');
}

async function readPalette(src: string, signal: AbortSignal): Promise<CoverPalette | null> {
    let objectUrl: string | undefined;
    let bitmap: ImageBitmap | HTMLImageElement | null = null;
    try {
        const blob = await fetchArtwork(src, signal);
        if (typeof createImageBitmap === 'function') {
            bitmap = await createImageBitmap(blob).catch((): null => null);
        }
        if (signal.aborted) return null;
        if (!bitmap) {
            const imageUrl = URL.createObjectURL(blob);
            objectUrl = imageUrl;
            const image = new Image();
            await new Promise<void>((resolve, reject) => {
                image.onload = () => resolve();
                image.onerror = () => reject(new Error('封面解码失败'));
                image.src = imageUrl;
            });
            bitmap = image;
        }
        if (signal.aborted) return null;
        const canvas = document.createElement('canvas');
        canvas.width = PALETTE_SIZE;
        canvas.height = PALETTE_SIZE;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) return null;
        context.drawImage(bitmap, 0, 0, PALETTE_SIZE, PALETTE_SIZE);
        return extractCoverPalette(context.getImageData(0, 0, PALETTE_SIZE, PALETTE_SIZE).data);
    } catch {
        return null;
    } finally {
        if (bitmap && 'close' in bitmap) bitmap.close();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
}

/** 封面改变时异步取色；失败由播放器回退到原有深色。 */
export function useCoverPalette(enabled: boolean, artwork?: string): CoverPalette | null {
    const [result, setResult] = useState<{ artwork: string; palette: CoverPalette } | null>(null);

    useEffect(() => {
        if (!enabled || !artwork) {
            setResult(null);
            return;
        }

        const cached = paletteCache.get(artwork);
        if (cached !== undefined) {
            touchCache(artwork, cached);
            setResult({ artwork, palette: cached });
            return;
        }

        const controller = new AbortController();
        setResult(null);
        void readPalette(artwork, controller.signal).then((palette) => {
            if (controller.signal.aborted || !palette) return;
            touchCache(artwork, palette);
            setResult({ artwork, palette });
        });
        return () => controller.abort();
    }, [artwork, enabled]);

    return enabled && result && result.artwork === artwork ? result.palette : null;
}
