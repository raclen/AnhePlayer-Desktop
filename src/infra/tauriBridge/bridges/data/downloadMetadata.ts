/** 下载封面独立补全：原平台优先，只有原生确认图片已写入才停止。 */
import { matchesPluginPlatform } from '@infra/pluginManager/common/mediaUtil';
import { throwIfLxCancelled, withLxTimeout } from '@infra/pluginManager/common/lxRuntime';
import {
    matchTrackAcrossPlugins,
    isCompatibleTrackVersion,
    type TrackCallPluginMethodFn,
} from '../pluginManager/trackMatcher';

export interface IDownloadMetadataArgs {
    filePath: string;
    coverUrl: string | null;
    lyrics?: string | null;
    title?: string;
    artist?: string;
    album?: string;
    year?: string;
    track?: number;
    disc?: number;
    genre?: string;
}

interface IDownloadCoverDeps {
    getPlugins: () => Promise<IPlugin.IPluginDelegate[]>;
    callPluginMethod: TrackCallPluginMethodFn;
    writeMeta: (args: IDownloadMetadataArgs) => Promise<boolean>;
    signal?: AbortSignal;
}

const COVER_MATCH_BUDGET_MS = 20_000;
const LOOKUP_TIMEOUT_MS = 5_000;

function coverSource(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const source = value.trim();
    // 与原生支持保持一致：在线图片或已关联的本机图片，不接受 file:// 与其它协议。
    return /^https?:\/\//i.test(source) || /^(?:[a-z]:[\\/]|\/|\\\\)/i.test(source) ? source : null;
}

export async function writeDownloadMetadataWithCoverFallback(
    musicItem: IMusic.IMusicItem,
    args: IDownloadMetadataArgs,
    deps: IDownloadCoverDeps,
): Promise<void> {
    const { signal } = deps;
    const attempted = new Set<string>();
    const originalCover = coverSource(args.coverUrl);
    if (originalCover) attempted.add(originalCover);
    throwIfLxCancelled(signal);
    // 先写歌词与文本；封面缺失不能导致已经取得的歌词、标签被跳过。
    let originalWritten = false;
    try {
        originalWritten = await deps.writeMeta({ ...args, coverUrl: originalCover });
    } catch {
        // 原图片或文本标签写入失败也继续补封面；原生已保证失败不损坏原文件。
        throwIfLxCancelled(signal);
    }
    throwIfLxCancelled(signal);
    if (originalWritten === true) return;

    const deadline = Date.now() + COVER_MATCH_BUDGET_MS;
    const lookup = async <T>(request: () => Promise<T>): Promise<T> => {
        throwIfLxCancelled(signal);
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error('下载封面匹配超时');
        return withLxTimeout(request(), Math.min(LOOKUP_TIMEOUT_MS, remaining), signal);
    };
    const writeCover = async (value: unknown): Promise<boolean | null> => {
        throwIfLxCancelled(signal);
        if (Date.now() >= deadline) return null;
        const coverUrl = coverSource(value);
        if (!coverUrl || attempted.has(coverUrl)) return null;
        attempted.add(coverUrl);
        // 不为原生文件写入设置 Promise 超时：必须等待写入结束，暂停/删除才可安全收尾。
        try {
            const written = await deps.writeMeta({ filePath: args.filePath, coverUrl });
            throwIfLxCancelled(signal);
            return written === true ? true : null;
        } catch {
            throwIfLxCancelled(signal);
            return null;
        }
    };
    const callPluginMethod: TrackCallPluginMethodFn = (params) =>
        lookup(() => deps.callPluginMethod(params));
    const plugins = await lookup(deps.getPlugins);
    const originalPlugin = plugins.find((plugin) =>
        matchesPluginPlatform(plugin, musicItem.platform),
    );

    // 搜索结果没带封面时，先补查原平台详情；失败再进入跨平台匹配。
    if (originalPlugin?.supportedMethod.includes('getMusicInfo')) {
        try {
            const info = await callPluginMethod({
                hash: originalPlugin.hash,
                method: 'getMusicInfo',
                args: [musicItem],
            });
            if (await writeCover(info?.artwork)) return;
        } catch {
            throwIfLxCancelled(signal);
        }
    }

    await matchTrackAcrossPlugins<boolean>({
        musicItem,
        plugins: plugins.filter(
            (plugin) =>
                !matchesPluginPlatform(plugin, musicItem.platform) &&
                plugin.supportedMethod.includes('search') &&
                (!plugin.supportedSearchType || plugin.supportedSearchType.includes('music')),
        ),
        searchType: 'music',
        isCandidateEligible: (candidate) => isCompatibleTrackVersion(musicItem, candidate),
        callPluginMethod,
        extract: async (candidate, platform) => {
            if (await writeCover(candidate.artwork)) return true;
            try {
                const info = await callPluginMethod({
                    platform,
                    method: 'getMusicInfo',
                    args: [candidate],
                });
                return await writeCover(info?.artwork);
            } catch {
                throwIfLxCancelled(signal);
                return null;
            }
        },
    });
    throwIfLxCancelled(signal);
}
