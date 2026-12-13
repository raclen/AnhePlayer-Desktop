import React, {
    useCallback,
    useMemo,
    type MouseEvent as ReactMouseEvent,
    type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Play } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { VirtuosoGrid, type GridComponents } from 'react-virtuoso';
import { cn } from '@common/cn';
import { RequestStatus } from '@common/constant';
import { Artwork } from '../Artwork';
import { ListFooter } from '../ListFooter';
import { StatusPlaceholder } from '../StatusPlaceholder';
import './index.scss';

// 与主窗口全局滚动容器保持一致，复用 SongTable 的虚拟化方案。
const SCROLL_CONTAINER_SELECTOR = '.l-app-shell__content';

// ────────────────────────────────────────────────────────────────────────────
// Types
// ────────────────────────────────────────────────────────────────────────────

export interface IMediaGridItem {
    id: string;
    title: string;
    artwork?: string;
    artist?: string;
    platform?: string;
}

export interface MediaGridProps<T extends IMediaGridItem = IMusic.IMusicSheetItem> {
    /** 数据列表（歌单 / 专辑 / 排行榜 / 电台等） */
    data: T[];
    /** 卡片点击 */
    onItemClick?: (item: T) => void;
    /** 卡片右键 */
    onItemContextMenu?: (item: T, e: ReactMouseEvent) => void;
    /** 播放按钮点击（传入后显示播放 FAB） */
    onPlayClick?: (item: T) => void;
    /** 自定义副标题 */
    getSubtitle?: (item: T) => string | undefined;

    // ── 加载状态 ──
    /** 请求状态 */
    requestStatus?: RequestStatus;
    /** 首次加载失败时的重试回调 */
    onRetry?: () => void;
    /** 错误态文案 */
    errorTitle?: string;
    /** 空态文案 */
    emptyTitle?: string;
    /** 空态图标 */
    emptyIcon?: LucideIcon;

    // ── 底部加载更多 ──
    /** 是否启用滚动加载更多 @default false */
    enableLoadMore?: boolean;
    /** 加载更多状态 */
    loadMoreStatus?: RequestStatus;
    /** 加载更多回调 */
    onLoadMore?: () => void;
    /** 加载更多重试 */
    onLoadMoreRetry?: () => void;

    /** 封面占位图标 */
    placeholderIcon?: ReactNode;
    /** 额外 className */
    className?: string;
}

// ────────────────────────────────────────────────────────────────────────────
// Virtuoso components —— 用 grid 布局替换默认 flex，同时保留虚拟化 spacer
// ────────────────────────────────────────────────────────────────────────────

interface GridContext {
    footer?: ReactNode;
}

/**
 * List 容器：Virtuoso 会通过 style 传入 paddingTop/paddingBottom 作为虚拟化留白，
 * 必须原样透传，否则滚动高度塌陷。grid 布局的 gap 由 media-grid__grid class 提供，
 * Virtuoso 通过读取该元素的 columnGap/rowGap 计算列数与行高。
 */
function GridList({ children, style, className }: React.HTMLAttributes<HTMLDivElement>) {
    return (
        <div style={style} className={cn('media-grid__grid', className)}>
            {children}
        </div>
    );
}

function makeComponents(footer: ReactNode): GridComponents<GridContext> {
    return {
        List: GridList,
        Footer: () => <>{footer}</>,
    };
}

// ────────────────────────────────────────────────────────────────────────────
// MediaGrid — 主组件
// ────────────────────────────────────────────────────────────────────────────

/** 响应式媒体卡片网格（虚拟化）。 */
export function MediaGrid<T extends IMediaGridItem = IMusic.IMusicSheetItem>({
    data,
    onItemClick,
    onItemContextMenu,
    onPlayClick,
    getSubtitle,
    requestStatus,
    onRetry,
    errorTitle,
    emptyTitle,
    emptyIcon,
    enableLoadMore = false,
    loadMoreStatus,
    onLoadMore,
    onLoadMoreRetry,
    placeholderIcon,
    className,
}: MediaGridProps<T>) {
    const { t } = useTranslation();

    const scrollParent = useMemo(() => {
        return (
            (document.querySelector(SCROLL_CONTAINER_SELECTOR) as HTMLElement | null) ?? undefined
        );
    }, []);

    const canLoadMore = enableLoadMore && !!onLoadMore && loadMoreStatus !== RequestStatus.Pending;

    const handleEndReached = useCallback(() => {
        if (canLoadMore) {
            onLoadMore?.();
        }
    }, [canLoadMore, onLoadMore]);

    const components = useMemo(
        () =>
            makeComponents(
                enableLoadMore ? (
                    <ListFooter
                        status={loadMoreStatus ?? RequestStatus.Done}
                        onRetry={onLoadMoreRetry}
                    />
                ) : null,
            ),
        [enableLoadMore, loadMoreStatus, onLoadMoreRetry],
    );

    const itemContent = useCallback(
        (_index: number, item: T) => (
            <MediaCard
                item={item}
                subtitle={getSubtitle?.(item) ?? item.artist}
                playLabel={t('playback.play_item', { title: item.title })}
                onItemClick={onItemClick}
                onItemContextMenu={onItemContextMenu}
                onPlayClick={onPlayClick}
                placeholderIcon={placeholderIcon}
            />
        ),
        [getSubtitle, t, onItemClick, onItemContextMenu, onPlayClick, placeholderIcon],
    );

    const computeItemKey = useCallback(
        (_index: number, item: T) => `${item.platform ?? ''}\0${item.id}`,
        [],
    );

    if (data.length === 0) {
        if (requestStatus === RequestStatus.Pending) {
            return <StatusPlaceholder status={RequestStatus.Pending} />;
        }
        if (requestStatus === RequestStatus.Error) {
            return (
                <StatusPlaceholder
                    status={RequestStatus.Error}
                    errorTitle={errorTitle}
                    onRetry={onRetry}
                />
            );
        }
        if (
            !requestStatus ||
            requestStatus === RequestStatus.Done ||
            requestStatus === RequestStatus.Idle
        ) {
            return (
                <StatusPlaceholder
                    status={RequestStatus.Done}
                    isEmpty
                    emptyIcon={emptyIcon}
                    emptyTitle={emptyTitle ?? t('status.empty')}
                />
            );
        }
    }

    return (
        <div className={cn('media-grid', className)}>
            <VirtuosoGrid
                data={data}
                className="media-grid__viewport"
                customScrollParent={scrollParent}
                useWindowScroll={!scrollParent}
                increaseViewportBy={320}
                endReached={canLoadMore ? handleEndReached : undefined}
                computeItemKey={computeItemKey}
                itemContent={itemContent}
                components={components}
            />
        </div>
    );
}

// ────────────────────────────────────────────────────────────────────────────
// MediaCard — 单张卡片
// ────────────────────────────────────────────────────────────────────────────

interface MediaCardProps<T extends IMediaGridItem> {
    item: T;
    subtitle?: string;
    playLabel: string;
    onItemClick?: (item: T) => void;
    onItemContextMenu?: (item: T, e: ReactMouseEvent) => void;
    onPlayClick?: (item: T) => void;
    placeholderIcon?: ReactNode;
}

function MediaCardInner<T extends IMediaGridItem>({
    item,
    subtitle,
    playLabel,
    onItemClick,
    onItemContextMenu,
    onPlayClick,
    placeholderIcon,
}: MediaCardProps<T>) {
    const handleClick = useCallback(() => {
        onItemClick?.(item);
    }, [item, onItemClick]);

    const handleContextMenu = useCallback(
        (e: ReactMouseEvent) => {
            onItemContextMenu?.(item, e);
        },
        [item, onItemContextMenu],
    );

    const handlePlayClick = useCallback(
        (e: ReactMouseEvent) => {
            e.stopPropagation();
            onPlayClick?.(item);
        },
        [item, onPlayClick],
    );

    return (
        <div className="media-card" onClick={handleClick} onContextMenu={handleContextMenu}>
            <div className="media-card__cover-wrapper">
                <Artwork
                    src={item.artwork}
                    alt={item.title}
                    rounded="sm"
                    size="auto"
                    fallback={placeholderIcon}
                    className="media-card__cover"
                />

                {onPlayClick && (
                    <button
                        type="button"
                        className="media-card__play-fab"
                        onClick={handlePlayClick}
                        aria-label={playLabel}
                    >
                        <Play size={18} fill="currentColor" />
                    </button>
                )}
            </div>

            <div className="media-card__info">
                <div className="media-card__title" title={item.title}>
                    {item.title}
                </div>
                {subtitle && (
                    <div className="media-card__subtitle" title={subtitle}>
                        {subtitle}
                    </div>
                )}
            </div>
        </div>
    );
}

const MediaCard = React.memo(MediaCardInner) as typeof MediaCardInner;

export default MediaGrid;
