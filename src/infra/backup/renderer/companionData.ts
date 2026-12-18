import {
    DOMESTIC_RADIO_PLATFORM,
    isDomesticRadioId,
    type IRadioStation,
} from '@common/radioBrowser';
import { getRadioFavoritesSnapshot, replaceRadioFavorites } from '@infra/radio/favorites';
import { CONTEXT_BRIDGE_KEY as PLUGIN_BRIDGE_KEY } from '@infra/pluginManager/common/constant';
import {
    makeLxEntry,
    lxPayload,
    parseRadioItems,
    radioFields,
    type IParsedSection,
    type ISyncEntry,
} from '../common/companionSync';

interface IInstalledLxSource {
    sourceHash: string;
    name: string;
    version?: string;
    url?: string;
    code: string;
}

interface IPluginSyncBridge {
    getInstalledLxSources?: () => Promise<IInstalledLxSource[]>;
    installPluginFromCode?: (code: string) => Promise<{ success: boolean; message?: string }>;
    replacePluginFromCode?: (
        targetSourceHash: string,
        code: string,
    ) => Promise<{ success: boolean; message?: string }>;
    uninstallPlugin?: (hash: string) => Promise<{ success: boolean; message?: string }>;
    uninstallLxSource?: (sourceHash: string) => Promise<{ success: boolean; message?: string }>;
    getActiveSourceHash?: () => Promise<string> | string;
    setActiveSourceHash?: (hash: string) => Promise<void> | void;
}

function pluginBridge(): IPluginSyncBridge {
    return ((window as any)[PLUGIN_BRIDGE_KEY] ?? {}) as IPluginSyncBridge;
}

function requirePluginBridge(): Required<Pick<IPluginSyncBridge, 'getInstalledLxSources'>> &
    IPluginSyncBridge {
    const bridge = pluginBridge();
    if (typeof bridge.getInstalledLxSources !== 'function') {
        throw new Error('当前版本无法读取已安装的音源脚本，请先完成初始化');
    }
    return bridge as Required<Pick<IPluginSyncBridge, 'getInstalledLxSources'>> & IPluginSyncBridge;
}

export async function readLocalRadioSection(): Promise<IParsedSection> {
    const stations = await getRadioFavoritesSnapshot(DOMESTIC_RADIO_PLATFORM);
    return parseRadioItems(
        stations.map((station) => ({
            id: station.id,
            name: station.title,
            country: station.radioBrowser.countryCode || 'CN',
        })),
        isDomesticRadioId,
    );
}

export async function applyRadioEntries(entries: ISyncEntry[]): Promise<void> {
    const current = await getRadioFavoritesSnapshot(DOMESTIC_RADIO_PLATFORM);
    const currentById = new Map(current.map((station) => [station.id, station]));
    const next: IRadioStation[] = [];
    for (const entry of entries) {
        const fields = radioFields(entry);
        if (!fields || !isDomesticRadioId(fields.id)) continue;
        const existing = currentById.get(fields.id);
        if (existing) {
            next.push(existing);
            continue;
        }
        // 新设备只重建目录标识和展示元数据；播放地址仍由当前目录按 ID 解析。
        next.push({
            platform: DOMESTIC_RADIO_PLATFORM,
            id: fields.id,
            title: fields.name,
            artist: '',
            album: '',
            radioBrowser: {
                country: fields.country === 'CN' ? '中国' : fields.country,
                countryCode: fields.country,
                language: '',
                tags: [],
                codec: '',
                bitrate: 0,
                clickCount: 0,
                clickTrend: 0,
                votes: 0,
            },
        } as IRadioStation);
    }
    await replaceRadioFavorites(DOMESTIC_RADIO_PLATFORM, next);
}

export async function readLocalLxSection(): Promise<IParsedSection> {
    const bridge = requirePluginBridge();
    const sources = await bridge.getInstalledLxSources();
    const entries: ISyncEntry[] = [];
    for (const source of sources) {
        const entry = makeLxEntry({
            key: '',
            name: source.name,
            script: source.code,
            version: source.version,
            url: source.url,
            addedAt: 0,
        });
        if (entry) entries.push(entry);
    }
    entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return { entries, passthrough: [] };
}

/**
 * 把合并后的脚本集合应用到桌面端。脚本导入/替换由现有插件管理器在沙箱中解析注册，
 * 相同脚本不会重复执行；同步逻辑本身不访问更新地址，也不会改动当前选中的音源。
 */
export async function applyLxEntries(entries: ISyncEntry[]): Promise<void> {
    const bridge = requirePluginBridge();
    const currentSources = await bridge.getInstalledLxSources();
    const currentByKey = new Map(
        currentSources
            .map((source) => ({
                source,
                entry: makeLxEntry({
                    key: '',
                    name: source.name,
                    script: source.code,
                    version: source.version,
                    url: source.url,
                    addedAt: 0,
                }),
            }))
            .filter(({ entry }) => entry)
            .map(({ source, entry }) => [entry!.key, { source, entry: entry! }] as const),
    );
    const records = entries
        .map(lxPayload)
        .filter((record): record is NonNullable<typeof record> => record !== null);
    const nextKeys = new Set(records.map((record) => record.key));
    const activeBefore = await Promise.resolve(bridge.getActiveSourceHash?.() ?? '');
    const uninstalled = new Set<string>();

    // 先移除本端存在但合并结果已删除的脚本，再处理替换和新增，避免同名源互相覆盖。
    for (const [key, current] of currentByKey) {
        if (nextKeys.has(key)) continue;
        const remove = bridge.uninstallLxSource
            ? bridge.uninstallLxSource.bind(bridge)
            : bridge.uninstallPlugin?.bind(bridge);
        if (!remove) throw new Error('当前版本无法删除音源脚本');
        const result = await remove(current.source.sourceHash);
        if (!result.success) throw new Error(result.message || '删除音源脚本失败');
        uninstalled.add(current.source.sourceHash);
    }

    for (const record of records) {
        const existing = currentByKey.get(record.key);
        if (existing) {
            if (existing.source.code === record.script) continue;
            if (existing.source.sourceHash.startsWith('file:')) {
                // 加载失败的脚本按文件删除后重新导入，现有替换接口只接受已注册插件。
                if (!bridge.uninstallLxSource) throw new Error('当前版本无法更新音源脚本');
                const removed = await bridge.uninstallLxSource(existing.source.sourceHash);
                if (!removed.success) throw new Error(removed.message || '更新音源脚本失败');
                if (typeof bridge.installPluginFromCode !== 'function') {
                    throw new Error('当前版本无法导入音源脚本');
                }
                const added = await bridge.installPluginFromCode(record.script);
                if (!added.success) throw new Error(added.message || '更新音源脚本失败');
                continue;
            }
            if (typeof bridge.replacePluginFromCode !== 'function') {
                throw new Error('当前版本无法更新音源脚本');
            }
            const result = await bridge.replacePluginFromCode(
                existing.source.sourceHash,
                record.script,
            );
            if (!result.success) throw new Error(result.message || '更新音源脚本失败');
            continue;
        }
        // 同一脚本可能已在另一逻辑名称下安装，避免重复注册执行。
        if (
            currentSources.some(
                (source) => source.code === record.script && !uninstalled.has(source.sourceHash),
            )
        ) {
            continue;
        }
        if (typeof bridge.installPluginFromCode !== 'function') {
            throw new Error('当前版本无法导入音源脚本');
        }
        const result = await bridge.installPluginFromCode(record.script);
        if (!result.success) throw new Error(result.message || '导入音源脚本失败');
    }

    if (activeBefore && !uninstalled.has(activeBefore) && bridge.setActiveSourceHash) {
        const after = await bridge.getInstalledLxSources();
        if (after.some((source) => source.sourceHash === activeBefore)) {
            await Promise.resolve(bridge.setActiveSourceHash(activeBefore));
        }
    }
}
