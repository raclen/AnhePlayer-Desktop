import { useEffect, useCallback, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';
import { RequestStatus } from '@common/constant';
import { Artwork } from '../../components/ui/Artwork';
import { StatusPlaceholder } from '../../components/ui/StatusPlaceholder';
import { toplistDetailRoute } from '../../routes';
import { useTopLists } from './useTopLists';
import { saveToplistSnapshot, type ToplistSnapshot } from './navigationState';
import './index.scss';

interface ToplistBodyProps {
    /** 当前插件 hash */
    pluginHash: string;
    /** 当前插件 platform */
    pluginPlatform: string;
    /** 当前插件平台归一键 */
    platformKey: string;
    /** 返回当前页面时恢复的快照 */
    restoredSnapshot?: ToplistSnapshot;
}

/**
 * ToplistBody — 单个插件的排行榜卡片网格
 *
 * 按分组（IMusicSheetGroupItem）展示榜单卡片；
 * 卡片采用纵向布局：封面 + 标题 header + 预览占位文字。
 * 点击卡片跳转到排行榜详情页。
 */
export function ToplistBody({
    pluginHash,
    pluginPlatform,
    platformKey,
    restoredSnapshot,
}: ToplistBodyProps) {
    const { t } = useTranslation();
    const { status, data, retry } = useTopLists(pluginHash, platformKey, restoredSnapshot);
    const navigate = useNavigate();
    const location = useLocation();
    const bodyRef = useRef<HTMLDivElement>(null);
    const restoreScrollTopRef = useRef<number | null>(restoredSnapshot?.scrollTop ?? 0);
    const lastScrollTopRef = useRef<number>(restoredSnapshot?.scrollTop ?? 0);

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
    }, [data.length > 0]);

    // 最新状态保存在 ref 中，用于组件卸载离开页面时自动持久化内存快照。
    const latestStateRef = useRef({
        locationKey: location.key,
        pluginHash,
        platformKey,
        groups: data,
    });
    latestStateRef.current = {
        locationKey: location.key,
        pluginHash,
        platformKey,
        groups: data,
    };

    useEffect(() => {
        return () => {
            const state = latestStateRef.current;
            if (!state.pluginHash) return;
            saveToplistSnapshot(state.locationKey, {
                pluginHash: state.pluginHash,
                platformKey: state.platformKey,
                groups: state.groups,
                scrollTop: lastScrollTopRef.current,
            });
        };
    }, []);

    useEffect(() => {
        const scrollTop = restoreScrollTopRef.current;
        const body = bodyRef.current;
        const scrollParent = body?.closest<HTMLElement>('.l-app-shell__content');
        if (scrollTop === null || !body || !scrollParent) return;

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
    }, [data.length]);

    const handleCardClick = useCallback(
        (item: IMusic.IMusicSheetItem) => {
            const scrollTop =
                bodyRef.current?.closest<HTMLElement>('.l-app-shell__content')?.scrollTop ??
                lastScrollTopRef.current;
            lastScrollTopRef.current = scrollTop;
            saveToplistSnapshot(location.key, {
                pluginHash,
                platformKey,
                groups: data,
                scrollTop,
            });
            navigate(toplistDetailRoute(pluginPlatform), {
                state: {
                    topListItem: {
                        ...item,
                        platform: pluginPlatform,
                    },
                },
            });
        },
        [navigate, location.key, pluginHash, platformKey, pluginPlatform, data],
    );

    // 加载中 / 错误 / 空态
    if (data.length === 0) {
        if (status === RequestStatus.Pending || status === RequestStatus.Idle) {
            return <StatusPlaceholder status={RequestStatus.Pending} />;
        }
        if (status === RequestStatus.Error) {
            return (
                <StatusPlaceholder
                    status={RequestStatus.Error}
                    errorTitle={t('toplist.load_error')}
                    onRetry={retry}
                />
            );
        }
        if (status === RequestStatus.Done) {
            return (
                <StatusPlaceholder
                    status={RequestStatus.Done}
                    isEmpty
                    emptyTitle={t('toplist.empty')}
                />
            );
        }
    }

    return (
        <div ref={bodyRef} className="p-toplist__body">
            {data.map((group, groupIdx) => (
                <div className="p-toplist__group" key={groupIdx}>
                    {group.title && <h3 className="p-toplist__group-title">{group.title}</h3>}
                    <div className="p-toplist__grid">
                        {(group.data ?? []).map((item) => (
                            <button
                                type="button"
                                key={item.id}
                                className="p-toplist__card"
                                onClick={() => handleCardClick(item)}
                            >
                                <div className="p-toplist__card-header">
                                    <div className="p-toplist__card-cover">
                                        <Artwork
                                            src={item.artwork}
                                            alt={item.title}
                                            size="sm"
                                            rounded="sm"
                                        />
                                    </div>
                                    <div className="p-toplist__card-title" title={item.title}>
                                        {item.title}
                                    </div>
                                </div>
                                <div className="p-toplist__card-preview">
                                    {t('toplist.click_to_view')}
                                </div>
                            </button>
                        ))}
                    </div>
                </div>
            ))}
        </div>
    );
}
