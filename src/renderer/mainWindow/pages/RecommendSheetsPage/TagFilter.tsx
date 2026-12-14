import { useState, useRef, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, History } from 'lucide-react';
import { cn } from '@common/cn';
import { Chip } from '../../components/ui/Chip';

/** 默认标签（所有插件通用） */
const DEFAULT_TAG: IMedia.IUnique = { id: '', title: '' };

export interface TagFilterProps {
    /** 标签数据 */
    tags: IPlugin.IGetRecommendSheetTagsResult | null;
    /** 当前选中的标签 */
    selectedTag: IMedia.IUnique;
    /** 当前平台的筛选历史 */
    historyTags: IMedia.IUnique[];
    /** 选中标签变更回调 */
    onTagChange: (tag: IMedia.IUnique) => void;
    /** 清空筛选历史回调 */
    onClearHistory: () => void;
}

/**
 * TagFilter — 标签筛选栏
 *
 * 顶行：默认/当前标签（带下拉箭头） + pinned 标签
 * 历史行：当前平台的最近筛选历史（1-click 切换 + 清空）
 * 下拉面板：默认标签 + 筛选历史 + 按分组展示全部标签
 */
export function TagFilter({
    tags,
    selectedTag,
    historyTags,
    onTagChange,
    onClearHistory,
}: TagFilterProps) {
    const { t } = useTranslation();
    const [panelOpen, setPanelOpen] = useState(false);
    const panelRef = useRef<HTMLDivElement>(null);

    // 点击外部关闭面板
    useEffect(() => {
        if (!panelOpen) return;

        const handleMouseDown = (e: MouseEvent) => {
            if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
                setPanelOpen(false);
            }
        };
        document.addEventListener('mousedown', handleMouseDown);
        return () => document.removeEventListener('mousedown', handleMouseDown);
    }, [panelOpen]);

    const handleDefaultClick = useCallback(() => {
        setPanelOpen((prev) => !prev);
    }, []);

    const handleDirectTagClick = useCallback(
        (tag: IMedia.IUnique) => {
            onTagChange(tag);
        },
        [onTagChange],
    );

    const handlePanelTagClick = useCallback(
        (tag: IMedia.IUnique) => {
            onTagChange(tag);
            setPanelOpen(false);
        },
        [onTagChange],
    );

    const pinnedTags = tags?.pinned ?? [];
    const groupedTags = tags?.data ?? [];
    const hasDropdown =
        groupedTags.length > 0 || historyTags.length > 0 || selectedTag.id !== DEFAULT_TAG.id;

    return (
        <div className="p-recommend-sheets__tag-filter">
            <div className="p-recommend-sheets__tag-filter-bar" ref={panelRef}>
                {/* 标签行 */}
                <div className="p-recommend-sheets__tag-filter-row">
                    <Chip
                        label={
                            selectedTag.id === DEFAULT_TAG.id
                                ? t('playlist.default_tag')
                                : (selectedTag.title ?? t('playlist.default_tag'))
                        }
                        active={selectedTag.id === DEFAULT_TAG.id || panelOpen}
                        onClick={hasDropdown ? handleDefaultClick : undefined}
                        suffix={
                            hasDropdown ? (
                                <ChevronDown
                                    size={14}
                                    className={cn(
                                        'p-recommend-sheets__tag-filter-chevron',
                                        panelOpen && 'is-open',
                                    )}
                                />
                            ) : undefined
                        }
                    />
                    {pinnedTags.map((tag) => (
                        <Chip
                            key={tag.id}
                            label={tag.title}
                            active={selectedTag.id === tag.id}
                            onClick={() => handleDirectTagClick(tag)}
                        />
                    ))}
                </div>

                {/* 下拉面板 */}
                {panelOpen && hasDropdown && (
                    <div className="p-recommend-sheets__tag-filter-panel">
                        {selectedTag.id !== DEFAULT_TAG.id && (
                            <div className="p-recommend-sheets__tag-filter-group-tags">
                                <Chip
                                    label={t('playlist.default_tag')}
                                    active={false}
                                    onClick={() => handlePanelTagClick(DEFAULT_TAG)}
                                />
                            </div>
                        )}

                        {historyTags.length > 0 && (
                            <div className="p-recommend-sheets__tag-filter-panel-group">
                                <div className="p-recommend-sheets__tag-filter-panel-header">
                                    <span className="p-recommend-sheets__tag-filter-group-title">
                                        {t('playlist.filter_history')}
                                    </span>
                                    <button
                                        type="button"
                                        className="p-recommend-sheets__tag-filter-clear"
                                        onClick={onClearHistory}
                                    >
                                        {t('playlist.clear_filter_history')}
                                    </button>
                                </div>
                                <div className="p-recommend-sheets__tag-filter-group-tags">
                                    {historyTags.map((tag) => (
                                        <Chip
                                            key={tag.id}
                                            label={tag.title}
                                            active={selectedTag.id === tag.id}
                                            onClick={() => handlePanelTagClick(tag)}
                                        />
                                    ))}
                                </div>
                            </div>
                        )}

                        {groupedTags.map((group, idx) => (
                            <div className="p-recommend-sheets__tag-filter-panel-group" key={idx}>
                                {group.title && (
                                    <div className="p-recommend-sheets__tag-filter-group-title">
                                        {group.title}
                                    </div>
                                )}
                                <div className="p-recommend-sheets__tag-filter-group-tags">
                                    {(group.data ?? []).map((tag) => (
                                        <Chip
                                            key={tag.id}
                                            label={tag.title}
                                            active={selectedTag.id === tag.id}
                                            onClick={() => handlePanelTagClick(tag)}
                                        />
                                    ))}
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>

            {/* 快捷筛选历史行 */}
            {historyTags.length > 0 && (
                <div className="p-recommend-sheets__tag-filter-history">
                    <span className="p-recommend-sheets__tag-filter-history-label">
                        <History size={13} />
                        {t('playlist.filter_history')}
                    </span>
                    {historyTags.map((tag) => (
                        <Chip
                            key={tag.id}
                            label={tag.title}
                            active={selectedTag.id === tag.id}
                            onClick={() => handleDirectTagClick(tag)}
                        />
                    ))}
                    <button
                        type="button"
                        className="p-recommend-sheets__tag-filter-clear"
                        onClick={onClearHistory}
                    >
                        {t('playlist.clear_filter_history')}
                    </button>
                </div>
            )}
        </div>
    );
}

export { DEFAULT_TAG };
