import { PLATFORM_LABEL_MAP } from '@infra/pluginManager/renderer/hooks';

export function formatSourcePlatform(
    platform: string,
    lxSourceKey?: string,
    includeCode = true,
): string {
    const code = lxSourceKey || platform;
    const knownName = PLATFORM_LABEL_MAP[code];
    const name = typeof knownName === 'string' ? knownName : platform;
    return includeCode && name && name !== code ? `${name} (${code})` : name || code;
}

export function getPlaybackPlatformLabel(
    plugins: readonly IPlugin.IPluginDelegate[],
    platform?: string,
    pluginHash?: string,
    includeCode = true,
): string | undefined {
    const plugin = pluginHash
        ? plugins.find((candidate) => candidate.hash === pluginHash)
        : undefined;
    // 同目录切换可能仍保留原曲的平台名，实际线路以提供音频的 delegate 为准。
    if (plugin) return formatSourcePlatform(plugin.platform, plugin.lxSourceKey, includeCode);
    return platform ? formatSourcePlatform(platform, undefined, includeCode) : undefined;
}
