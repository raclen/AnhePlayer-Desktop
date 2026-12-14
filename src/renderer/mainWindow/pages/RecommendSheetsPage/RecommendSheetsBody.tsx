import { useState, useCallback, useEffect } from 'react';
import { useNavigate } from 'react-router';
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

interface RecommendSheetsBodyProps {
    pluginHash: string;
    platform: string;
}

/**
 * RecommendSheetsBody — 单个插件的推荐歌单内容
 *
 * 标签筛选栏 + 筛选历史 + MediaGrid 歌单卡片网格 + 分页加载
 */
export function RecommendSheetsBody({ pluginHash, platform }: RecommendSheetsBodyProps) {
    const { t } = useTranslation();
    const { tags, status: tagsStatus } = useRecommendTags(pluginHash);
    const [selectedTag, setSelectedTag] = useState<IMedia.IUnique>(DEFAULT_TAG);
    const historyKey = platform || pluginHash;
    const [historyTags, setHistoryTags] = useState<IMedia.IUnique[]>(() =>
        getRecommendTagHistory(historyKey),
    );
    const navigate = useNavigate();

    // 插件切换时重置标签选择并读取对应平台筛选历史
    useEffect(() => {
        setSelectedTag(DEFAULT_TAG);
        setHistoryTags(getRecommendTagHistory(historyKey));
    }, [pluginHash, historyKey]);

    const { sheets, requestStatus, isEnd, loadMore, retry } = useRecommendSheets(
        pluginHash,
        selectedTag,
    );

    const handleTagChange = useCallback(
        (tag: IMedia.IUnique) => {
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
            navigate(musicSheetRoute(item.platform, item.id), {
                state: { sheetItem: item },
            });
        },
        [navigate],
    );

    // 标签加载中
    if (tagsStatus === RequestStatus.Pending && !tags) {
        return <StatusPlaceholder status={RequestStatus.Pending} />;
    }

    return (
        <div className="p-recommend-sheets__body">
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
