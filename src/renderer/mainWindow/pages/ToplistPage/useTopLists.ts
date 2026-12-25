import { useState, useRef, useCallback, useEffect } from 'react';
import { RequestStatus } from '@common/constant';
import pluginManager from '@infra/pluginManager/renderer';
import { hasRestorableToplist, type ToplistSnapshot } from './navigationState';

const MAX_CACHE = 8;
const topListsCache = new Map<string, IMusic.IMusicSheetGroupItem[]>();

function setCachedTopLists(cacheKey: string, groups: IMusic.IMusicSheetGroupItem[]) {
    if (!cacheKey) return;
    topListsCache.delete(cacheKey);
    topListsCache.set(cacheKey, groups);
    if (topListsCache.size > MAX_CACHE) {
        const oldestKey = topListsCache.keys().next().value;
        if (oldestKey !== undefined) topListsCache.delete(oldestKey);
    }
}

/**
 * useTopLists — 排行榜数据获取 hook
 *
 * 按平台归一键轻量缓存分组榜单数据，返回榜单页或切换页签时免重复请求。
 */
export function useTopLists(
    pluginHash: string,
    platformKey = '',
    restoredSnapshot?: ToplistSnapshot,
) {
    const cacheKey = platformKey || pluginHash;
    const initialGroups = hasRestorableToplist(restoredSnapshot)
        ? restoredSnapshot!.groups
        : topListsCache.get(cacheKey);

    const [status, setStatus] = useState<RequestStatus>(() =>
        initialGroups ? RequestStatus.Done : RequestStatus.Idle,
    );
    const [data, setData] = useState<IMusic.IMusicSheetGroupItem[]>(() => initialGroups ?? []);

    const requestGenerationRef = useRef(0);

    const fetchTopLists = useCallback(async () => {
        if (!pluginHash) return;
        const generation = requestGenerationRef.current + 1;
        requestGenerationRef.current = generation;

        setStatus(RequestStatus.Pending);
        setData([]);

        try {
            const result = await pluginManager.callPluginMethod({
                hash: pluginHash,
                method: 'getTopLists',
                args: [],
            });
            if (generation !== requestGenerationRef.current) return;

            const groupData = result ?? [];
            if (groupData.length > 0) {
                setCachedTopLists(cacheKey, groupData);
            }
            setStatus(RequestStatus.Done);
            setData(groupData);
        } catch {
            if (generation !== requestGenerationRef.current) return;
            setStatus(RequestStatus.Error);
            setData([]);
        }
    }, [pluginHash, cacheKey]);

    useEffect(() => {
        const hit = hasRestorableToplist(restoredSnapshot)
            ? restoredSnapshot!.groups
            : topListsCache.get(cacheKey);
        if (hit && hit.length > 0) {
            setCachedTopLists(cacheKey, hit);
            setData(hit);
            setStatus(RequestStatus.Done);
            return;
        }

        fetchTopLists();

        return () => {
            requestGenerationRef.current += 1;
        };
    }, [pluginHash, cacheKey, restoredSnapshot, fetchTopLists]);

    const retry = useCallback(() => {
        if (cacheKey) topListsCache.delete(cacheKey);
        fetchTopLists();
    }, [cacheKey, fetchTopLists]);

    return { status, data, retry };
}
