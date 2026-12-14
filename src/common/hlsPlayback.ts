type HlsPlayback = 'mse' | 'native' | 'unsupported';

/** 只在遇到 HLS 时加载模块，复用库自身的 MSE 探测和动态导入缓存。 */
export async function loadHlsPlayback(
    media: Pick<HTMLMediaElement, 'canPlayType'>,
    requiresHeaders = false,
) {
    const module = await import('hls.js').catch((): null => null);
    const Hls = module?.default;
    const route = chooseHlsPlayback(media, Hls?.isSupported() ?? false, requiresHeaders);
    if (route === 'mse') return Hls!;
    return route;
}

/** 原生媒体元素不能给清单及分片附加音源指定的请求头。 */
export function chooseHlsPlayback(
    media: Pick<HTMLMediaElement, 'canPlayType'>,
    mseSupported: boolean,
    requiresHeaders = false,
): HlsPlayback {
    if (mseSupported) return 'mse';
    if (requiresHeaders) return 'unsupported';
    return media.canPlayType('application/vnd.apple.mpegurl') ||
        media.canPlayType('application/x-mpegURL')
        ? 'native'
        : 'unsupported';
}
