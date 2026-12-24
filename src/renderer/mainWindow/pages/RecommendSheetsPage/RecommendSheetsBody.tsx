import { useState, useCallback, useEffect, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';
import { RequestStatus } from '@common/constant';
import { MediaGrid } from '../../components/ui/MediaGrid';
import { StatusPlaceholder } from '../../components/ui/StatusPlaceholder';
import { musicSheetRoute } from '../../routes';
import { TagFilter, DEFAULT_TAG } from './TagFilter';
import {
    getRecommendTagHistory,
    addRecommendTagHistory,
    clearRecommendTagHistory,
} from './tagFilterHistory';
import { useRecommendTags } from './useRecommendTags';
import { useRecommendSheets } from './useRecommendSheets';
import { saveRecommendSheetsSnapshot, type RecommendSheetsSnapshot } from './navigationState';

interface RecommendSheetsBodyProps {
    pluginHash: string;
    platform: string;
    platformKey: string;
    restoredSnapshot?: RecommendSheetsSnapshot;
}

/**
 * RecommendSheetsBody — 单个插件的推荐歌单内容
 *
 * 标签筛选栏 + 筛选历史 + MediaGrid 歌单卡片网格 + 分页加载
 */
export function RecommendSheetsBody({
    pluginHash,
    platform,
    platformKey,
    restoredSnapshot,
}: RecommendSheetsBodyProps) {
    const { t } = useTranslation();
    const { tags, status: tagsStatus } = useRecommendTags(pluginHash, platformKey);
    const [selectedTag, setSelectedTag] = useState<IMedia.IUnique>(
        () => restoredSnapshot?.tag ?? DEFAULT_TAG,
    );
    const historyKey = platform || pluginHash;
    const [historyTags, setHistoryTags] = useState<IMedia.IUnique[]>(() =>
        getRecommendTagHistory(historyKey),
    );
    const navigate = useNavigate();
    const location = useLocation();
    const bodyRef = useRef<HTMLDivElement>(null);
    const restoreScrollTopRef = useRef<number | null>(restoredSnapshot?.scrollTop ?? 0);
    const lastScrollTopRef = useRef<number>(restoredSnapshot?.scrollTop ?? 0);

    // 插件切换由父组件的 key 隔离，读取对应平台筛选历史。
    useEffect(() => {
        setHistoryTags(getRecommendTagHistory(historyKey));
    }, [historyKey]);

    const { sheets, requestStatus, isEnd, page, loadMore, retry } = useRecommendSheets(
        pluginHash,
        platformKey,
        selectedTag,
        restoredSnapshot,
    );

    // 实时记录滚动位置，避免路由卸载时滚动容器已被重置为 0。
    useEffect(() => {
        const scrollParent = bodyRef.current?.closest<HTMLElement>('.l-app-shell__content');
        if (!scrollParent) return;
        const onScroll = () => {
            if (restoreScrollTopRef.current !== null) return;
            lastScrollTopRef.current = scrollParent.scrollTop;
        };
        scrollParent.addEventListener('scroll', onScroll, { passive: true });
        return () => scrollParent.removeEventListener('scroll', onScroll);
    }, []);

    // 最新状态保存在 ref 中，用于组件卸载离开页面时自动持久化内存快照。
    const latestStateRef = useRef({
        locationKey: location.key,
        pluginHash,
        platformKey,
        tag: selectedTag,
        sheets,
        isEnd,
        page,
    });
    latestStateRef.current = {
        locationKey: location.key,
        pluginHash,
        platformKey,
        tag: selectedTag,
        sheets,
        isEnd,
        page,
    };

    useEffect(() => {
        return () => {
            const state = latestStateRef.current;
            if (!state.pluginHash) return;
            saveRecommendSheetsSnapshot(state.locationKey, {
                pluginHash: state.pluginHash,
                platformKey: state.platformKey,
                tag: state.tag,
                sheets: state.sheets,
                isEnd: state.isEnd,
                page: state.page,
                scrollTop: lastScrollTopRef.current,
            });
        };
    }, []);

    useEffect(() => {
        const scrollTop = restoreScrollTopRef.current;
        const body = bodyRef.current;
        const scrollParent = body?.closest<HTMLElement>('.l-app-shell__content');
        if (scrollTop === null || !body || !scrollParent) return;
        if (scrollTop > 0 && tagsStatus !== RequestStatus.Done) return;

        // 虚拟网格需要先测量卡片并撑开高度，过早设置 scrollTop 会被浏览器截断。
        const restore = () => {
            if (scrollParent.scrollHeight - scrollParent.clientHeight < scrollTop) return;
            scrollParent.scrollTop = scrollTop;
            lastScrollTopRef.current = scrollTop;
            restoreScrollTopRef.current = null;
            observer.disconnect();
        };
        const observer = new ResizeObserver(restore);
        observer.observe(body);
        restore();
        return () => observer.disconnect();
    }, [tagsStatus, sheets.length]);

    const handleTagChange = useCallback(
        (tag: IMedia.IUnique) => {
            restoreScrollTopRef.current = null;
            lastScrollTopRef.current = 0;
            setSelectedTag(tag);
            if (tag.id !== DEFAULT_TAG.id) {
                setHistoryTags(addRecommendTagHistory(historyKey, tag));
            }
        },
        [historyKey],
    );

    const handleClearHistory = useCallback(() => {
        clearRecommendTagHistory(historyKey);
        setHistoryTags([]);
    }, [historyKey]);

    const handleItemClick = useCallback(
        (item: IMusic.IMusicSheetItem) => {
            const scrollTop =
                bodyRef.current?.closest<HTMLElement>('.l-app-shell__content')?.scrollTop ??
                lastScrollTopRef.current;
            lastScrollTopRef.current = scrollTop;
            saveRecommendSheetsSnapshot(location.key, {
                pluginHash,
                platformKey,
                tag: selectedTag,
                sheets,
                isEnd,
                page,
                scrollTop,
            });
            navigate(musicSheetRoute(item.platform, item.id), {
                state: { sheetItem: item },
            });
        },
        [navigate, location.key, pluginHash, platformKey, selectedTag, sheets, isEnd, page],
    );

    // 标签加载中；返回时已有歌单快照，不隐藏列表，避免滚动高度坍缩。
    if (tagsStatus === RequestStatus.Pending && !tags && sheets.length === 0) {
        return <StatusPlaceholder status={RequestStatus.Pending} />;
    }

    return (
        <div ref={bodyRef} className="p-recommend-sheets__body">
            <TagFilter
                tags={tags}
                selectedTag={selectedTag}
                historyTags={historyTags}
                onTagChange={handleTagChange}
                onClearHistory={handleClearHistory}
            />

            <MediaGrid
                data={sheets}
                requestStatus={requestStatus}
                onRetry={retry}
                onItemClick={handleItemClick}
                enableLoadMore={!isEnd && sheets.length > 0}
                loadMoreStatus={requestStatus}
                onLoadMore={loadMore}
                onLoadMoreRetry={retry}
                emptyTitle={t('playlist.recommend_empty')}
            />
        </div>
    );
}
