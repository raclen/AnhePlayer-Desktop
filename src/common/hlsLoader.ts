import type Hls from 'hls.js';

/**
 * hls.js 按需加载入口。
 *
 * hls.js 是主包里体积最大的单个依赖（约 1.4MB 未压缩），而它只在播放 m3u8 流时才会用到。
 * 改为动态导入后，没有播放 HLS 的会话完全不加载这部分代码，首屏只解析真正的启动路径。
 *
 * 加载结果按模块缓存，重复调用不会触发第二次请求；加载失败会清空缓存以便下次重试。
 */
let hlsModule: Promise<typeof Hls> | null = null;

export function loadHls(): Promise<typeof Hls> {
    if (!hlsModule) {
        hlsModule = import('hls.js')
            .then((module) => module.default)
            .catch((error: unknown) => {
                hlsModule = null;
                throw error;
            });
    }
    return hlsModule;
}
