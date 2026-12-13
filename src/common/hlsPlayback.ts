type HlsPlayback = 'mse' | 'native' | 'unsupported';

/**
 * 判断当前环境能否用 MSE 播放 HLS。
 *
 * 实现与 hls.js 的 `isSupported()` 等价（MediaSource 可用 + 至少一种容器/编码可解码），
 * 但不依赖 hls.js 模块本身 —— 这样可以在不加载约 1.4MB 的 hls.js 之前决定播放路由。
 * 两者判定结果必须保持一致，否则会出现「判定可播但实例化后报不支持」的静默失败。
 */
export function isMseSupported(): boolean {
    if (typeof self === 'undefined') return false;

    const host = self as unknown as {
        MediaSource?: typeof MediaSource;
        ManagedMediaSource?: typeof MediaSource;
        WebKitMediaSource?: typeof MediaSource;
        SourceBuffer?: typeof SourceBuffer;
        WebKitSourceBuffer?: typeof SourceBuffer;
    };

    // 与 hls.js 的 getMediaSource 一致：优先 ManagedMediaSource。
    const mediaSource = host.ManagedMediaSource || host.MediaSource || host.WebKitMediaSource;
    if (!mediaSource) return false;

    // 旧浏览器不暴露全局 SourceBuffer，此时跳过原型检查。
    const sourceBuffer = host.SourceBuffer || host.WebKitSourceBuffer;
    if (
        sourceBuffer?.prototype &&
        (typeof sourceBuffer.prototype.appendBuffer !== 'function' ||
            typeof sourceBuffer.prototype.remove !== 'function')
    ) {
        return false;
    }

    if (typeof mediaSource.isTypeSupported !== 'function') return false;

    const mimeType = (codec: string, type: 'video' | 'audio') => `${type}/mp4;codecs=${codec}`;
    // 与 hls.js 探测顺序保持一致，避免能力矩阵差异导致路由不同。
    const videoCodecs = ['avc1.42E01E,mp4a.40.2', 'av01.0.01M.08', 'vp09.00.50.08'];
    const audioCodecs = ['mp4a.40.2', 'fLaC'];

    return (
        videoCodecs.some((codec) => mediaSource.isTypeSupported(mimeType(codec, 'video'))) ||
        audioCodecs.some((codec) => mediaSource.isTypeSupported(mimeType(codec, 'audio')))
    );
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
