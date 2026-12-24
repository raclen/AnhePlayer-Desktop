import { useState, useRef, useCallback, useEffect } from 'react';
import { RequestStatus } from '@common/constant';
import pluginManager from '@infra/pluginManager/renderer';
import { hasRestorableSheets, type RecommendSheetsSnapshot } from './navigationState';

/**
 * useRecommendSheets — 获取推荐歌单列表 hook
 *
 * 支持分页加载。当 tag 变更时，自动重置并加载首页。
 */
export function useRecommendSheets(
    pluginHash: string,
    platformKey: string,
    tag: IMedia.IUnique | null,
    restoredSnapshot?: RecommendSheetsSnapshot,
) {
    const initialRestorable = hasRestorableSheets(restoredSnapshot) ? restoredSnapshot : undefined;
    const [sheets, setSheets] = useState<IMusic.IMusicSheetItem[]>(
        () => initialRestorable?.sheets ?? [],
    );
    const [requestStatus, setRequestStatus] = useState<RequestStatus>(() =>
        initialRestorable ? RequestStatus.Done : RequestStatus.Idle,
    );
    const [isEnd, setIsEnd] = useState(initialRestorable?.isEnd ?? false);

    const pageRef = useRef(initialRestorable?.page ?? 1);
    const pendingRef = useRef(false);
    const requestGenerationRef = useRef(0);
    const restoredSnapshotRef = useRef(initialRestorable);

    const fetchPage = useCallback(
        async (fetchTag: IMedia.IUnique, page: number, isFirstPage: boolean) => {
            if (pendingRef.current) return;
            const generation = requestGenerationRef.current;
            pendingRef.current = true;
            setRequestStatus(RequestStatus.Pending);

            try {
                const result = await pluginManager.callPluginMethod({
                    hash: pluginHash,
                    method: 'getRecommendSheetsByTag',
                    args: [fetchTag, page],
                });

                // 切换标签、平台或离开页面后，旧请求不得覆盖当前列表或释放新请求的锁。
                if (generation !== requestGenerationRef.current) return;

                const resData = result?.data ?? [];
                const resIsEnd = result?.isEnd ?? true;

                setSheets((prev) => (isFirstPage ? resData : [...prev, ...resData]));
                setIsEnd(resIsEnd);
                setRequestStatus(RequestStatus.Done);
                pageRef.current = page;
            } catch {
                if (generation !== requestGenerationRef.current) return;
                setRequestStatus(RequestStatus.Error);
            } finally {
                if (generation === requestGenerationRef.current) {
                    pendingRef.current = false;
                }
            }
        },
        [pluginHash],
    );

    // 仅首次挂载恢复历史快照，之后切换标签仍按原行为重新加载首页。
    useEffect(() => {
        requestGenerationRef.current += 1;
        pendingRef.current = false;
        const restored = restoredSnapshotRef.current;
        const matchesPlatform =
            restored &&
            (restored.pluginHash === pluginHash ||
                (Boolean(platformKey) && restored.platformKey === platformKey));
        if (!matchesPlatform || restored.tag.id !== tag?.id) {
            restoredSnapshotRef.current = undefined;
        }

        if (tag) {
            if (matchesPlatform && restored.tag.id === tag.id && hasRestorableSheets(restored)) {
                setSheets(restored.sheets);
                setIsEnd(restored.isEnd);
                pageRef.current = restored.page;
                setRequestStatus(RequestStatus.Done);
            } else {
                setSheets([]);
                setIsEnd(false);
                pageRef.current = 1;
                fetchPage(tag, 1, true);
            }
        }

        return () => {
            requestGenerationRef.current += 1;
            pendingRef.current = false;
        };
    }, [tag?.id, pluginHash, platformKey, fetchPage]);

    const loadMore = useCallback(() => {
        if (!tag || isEnd || pendingRef.current) return;
        fetchPage(tag, pageRef.current + 1, false);
    }, [tag, isEnd, fetchPage]);

    const retry = useCallback(() => {
        if (!tag) return;
        const isFirstPage = pageRef.current <= 1 && sheets.length === 0;
        fetchPage(tag, isFirstPage ? 1 : pageRef.current + 1, isFirstPage);
    }, [tag, sheets.length, fetchPage]);

    return { sheets, requestStatus, isEnd, page: pageRef.current, loadMore, retry };
}
