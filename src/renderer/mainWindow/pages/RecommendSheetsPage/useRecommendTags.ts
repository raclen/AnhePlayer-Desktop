import { useState, useCallback, useEffect } from 'react';
import { RequestStatus } from '@common/constant';
import pluginManager from '@infra/pluginManager/renderer';

const MAX_TAG_CACHE = 8;
const tagsCache = new Map<string, IPlugin.IGetRecommendSheetTagsResult>();

function setCachedTags(cacheKey: string, result: IPlugin.IGetRecommendSheetTagsResult) {
    if (!cacheKey) return;
    tagsCache.delete(cacheKey);
    tagsCache.set(cacheKey, result);
    if (tagsCache.size > MAX_TAG_CACHE) {
        const oldestKey = tagsCache.keys().next().value;
        if (oldestKey !== undefined) tagsCache.delete(oldestKey);
    }
}

/**
 * useRecommendTags — 获取热门歌单标签 hook
 *
 * 调用插件 getRecommendSheetTags，按平台归一键轻量缓存，返回歌单列表时免重复等待。
 */
export function useRecommendTags(pluginHash: string, platformKey = '') {
    const cacheKey = platformKey || pluginHash;
    const cached = tagsCache.get(cacheKey) ?? null;
    const [tags, setTags] = useState<IPlugin.IGetRecommendSheetTagsResult | null>(cached);
    const [status, setStatus] = useState<RequestStatus>(
        cached ? RequestStatus.Done : RequestStatus.Idle,
    );

    const fetch = useCallback(async () => {
        setStatus(RequestStatus.Pending);
        try {
            const result = await pluginManager.callPluginMethod({
                hash: pluginHash,
                method: 'getRecommendSheetTags',
                args: [],
            });
            const normalized = result ?? { pinned: [], data: [] };
            setCachedTags(cacheKey, normalized);
            setTags(normalized);
            setStatus(RequestStatus.Done);
        } catch {
            // 标签加载失败时回退为空标签列表，不阻塞歌单加载
            setTags({ pinned: [], data: [] });
            setStatus(RequestStatus.Done);
        }
    }, [pluginHash, cacheKey]);

    useEffect(() => {
        const hit = tagsCache.get(cacheKey);
        if (hit) {
            setTags(hit);
            setStatus(RequestStatus.Done);
            return;
        }
        setTags(null);
        setStatus(RequestStatus.Idle);
        fetch();
    }, [pluginHash, cacheKey, fetch]);

    return { tags, status };
}
