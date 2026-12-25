export interface ToplistSnapshot {
    pluginHash: string;
    /** 平台归一键（如 tx / wy / kg / kw），用于自动换源后仍能匹配回原平台页签 */
    platformKey: string;
    groups: IMusic.IMusicSheetGroupItem[];
    scrollTop: number;
}

export interface ToplistPluginLike {
    hash: string;
    platform?: string;
    lxSourceKey?: string;
}

// 只保留最近的浏览历史快照，不落盘，避免无限积累。
const MAX_SNAPSHOTS = 8;
const snapshots = new Map<string, ToplistSnapshot>();
// 同时保留当前会话内最近一次浏览快照，覆盖点击侧边栏「排行榜」返回（生成新 location.key）等场景。
let latestSnapshot: ToplistSnapshot | null = null;

function normalizePlatformKey(plugin: ToplistPluginLike): string {
    return (plugin.lxSourceKey || plugin.platform || plugin.hash)
        .trim()
        .toLowerCase()
        .replace(/\s+/g, '');
}

export function getToplistSnapshot(locationKey: string): ToplistSnapshot | undefined {
    return snapshots.get(locationKey) ?? latestSnapshot ?? undefined;
}

export function saveToplistSnapshot(locationKey: string, snapshot: ToplistSnapshot): void {
    latestSnapshot = snapshot;
    if (!locationKey) return;
    snapshots.delete(locationKey);
    snapshots.set(locationKey, snapshot);
    if (snapshots.size > MAX_SNAPSHOTS) {
        const oldestKey = snapshots.keys().next().value;
        if (oldestKey !== undefined) snapshots.delete(oldestKey);
    }
}

export function matchesToplistSnapshot(
    snapshot: ToplistSnapshot | undefined,
    plugin: ToplistPluginLike | undefined,
): boolean {
    if (!snapshot || !plugin) return false;
    if (snapshot.pluginHash === plugin.hash) return true;
    const key = normalizePlatformKey(plugin);
    return Boolean(snapshot.platformKey) && snapshot.platformKey === key;
}

export function resolveToplistPlugin<T extends ToplistPluginLike>(
    availablePlugins: readonly T[],
    selectedHash: string,
    snapshot?: ToplistSnapshot,
): T | undefined {
    if (availablePlugins.length === 0) return undefined;

    if (selectedHash) {
        const bySelected = availablePlugins.find((p) => p.hash === selectedHash);
        if (bySelected) return bySelected;
    }

    if (snapshot) {
        const byHash = availablePlugins.find((p) => p.hash === snapshot.pluginHash);
        if (byHash) return byHash;

        if (snapshot.platformKey) {
            const byPlatform = availablePlugins.find(
                (p) => normalizePlatformKey(p) === snapshot.platformKey,
            );
            if (byPlatform) return byPlatform;
        }
    }

    return availablePlugins[0];
}

export function hasRestorableToplist(snapshot: ToplistSnapshot | undefined): boolean {
    return Boolean(snapshot && snapshot.groups.length > 0);
}

export function resetToplistNavigationState(): void {
    snapshots.clear();
    latestSnapshot = null;
}
