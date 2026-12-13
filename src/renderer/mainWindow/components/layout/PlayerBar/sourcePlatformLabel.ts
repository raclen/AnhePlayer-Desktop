import { PLATFORM_LABEL_MAP } from '@infra/pluginManager/renderer/hooks';

export function formatSourcePlatform(platform: string, lxSourceKey?: string): string {
    const code = lxSourceKey || platform;
    const knownName = PLATFORM_LABEL_MAP[code];
    const name = typeof knownName === 'string' ? knownName : platform;
    return name && name !== code ? `${name} (${code})` : code;
}

export function getPlaybackPlatformLabel(
    plugins: readonly IPlugin.IPluginDelegate[],
    platform?: string,
    pluginHash?: string,
): string | undefined {
    const plugin = pluginHash
        ? plugins.find((candidate) => candidate.hash === pluginHash)
        : undefined;
    // 同目录切换可能仍保留原曲的平台名，实际线路以提供音频的 delegate 为准。
    if (plugin) return formatSourcePlatform(plugin.platform, plugin.lxSourceKey);
    return platform ? formatSourcePlatform(platform) : undefined;
}
