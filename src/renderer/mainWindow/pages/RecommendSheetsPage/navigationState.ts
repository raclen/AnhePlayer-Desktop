export interface RecommendSheetsSnapshot {
    pluginHash: string;
    /** 平台归一键（如 tx / wy / kg / kw），用于自动换源后仍能匹配回原平台页签 */
    platformKey: string;
    tag: IMedia.IUnique;
    sheets: IMusic.IMusicSheetItem[];
    isEnd: boolean;
    page: number;
    scrollTop: number;
}

export interface RecommendSheetsPluginLike {
    hash: string;
    platform?: string;
    lxSourceKey?: string;
}

// 只保留最近的浏览历史快照，不落盘，也不按所有平台和标签无限积累列表。
const MAX_SNAPSHOTS = 8;
const snapshots = new Map<string, RecommendSheetsSnapshot>();
// 同时保留当前会话内最近一次浏览快照，覆盖点击侧边栏「热门歌单」返回（生成新 location.key）等场景。
let latestSnapshot: RecommendSheetsSnapshot | null = null;

function normalizePlatformKey(plugin: RecommendSheetsPluginLike): string {
    return (plugin.lxSourceKey || plugin.platform || plugin.hash)
        .trim()
        .toLowerCase()
        .replace(/\s+/g, '');
}

export function getRecommendSheetsSnapshot(
    locationKey: string,
): RecommendSheetsSnapshot | undefined {
    return snapshots.get(locationKey) ?? latestSnapshot ?? undefined;
}

export function saveRecommendSheetsSnapshot(
    locationKey: string,
    snapshot: RecommendSheetsSnapshot,
): void {
    latestSnapshot = snapshot;
    if (!locationKey) return;
    snapshots.delete(locationKey);
    snapshots.set(locationKey, snapshot);
    if (snapshots.size > MAX_SNAPSHOTS) {
        const oldestKey = snapshots.keys().next().value;
        if (oldestKey !== undefined) snapshots.delete(oldestKey);
    }
}

export function matchesRecommendSheetsSnapshot(
    snapshot: RecommendSheetsSnapshot | undefined,
    plugin: RecommendSheetsPluginLike | undefined,
): boolean {
    if (!snapshot || !plugin) return false;
    if (snapshot.pluginHash === plugin.hash) return true;
    const key = normalizePlatformKey(plugin);
    return Boolean(snapshot.platformKey) && snapshot.platformKey === key;
}

export function resolveRecommendSheetsPlugin<T extends RecommendSheetsPluginLike>(
    availablePlugins: readonly T[],
    selectedHash: string,
    snapshot?: RecommendSheetsSnapshot,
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

export function hasRestorableSheets(snapshot: RecommendSheetsSnapshot | undefined): boolean {
    return Boolean(snapshot && (snapshot.sheets.length > 0 || snapshot.isEnd));
}

export function resetRecommendSheetsNavigationState(): void {
    snapshots.clear();
    latestSnapshot = null;
}
