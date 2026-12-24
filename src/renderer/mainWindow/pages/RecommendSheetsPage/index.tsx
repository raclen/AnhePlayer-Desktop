/**
 * RecommendSheetsPage — 热门歌单页
 *
 * 路由: /recommend-sheets
 *
 * 布局：
 *   标题  "热门歌单"
 *   TabBar  支持 getRecommendSheetsByTag 的插件列表
 *   TagFilter  标签筛选栏（默认 + pinned + 下拉面板）
 *   MediaGrid  歌单卡片网格（支持分页加载）
 *
 * 无可用插件时展示 PluginFeatureUnavailable。
 */

import { useState, useCallback, useMemo } from 'react';
import { useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';
import { getPlatformLabel } from '@common/platformLabel';
import {
    getPluginPlatformKey,
    useSortedSupportedPluginsByPlatform,
} from '@infra/pluginManager/renderer/hooks';
import { PluginFeatureUnavailable } from '../../components/business/PluginFeatureUnavailable';
import { TabBar } from '../../components/ui/TabBar';
import { RecommendSheetsBody } from './RecommendSheetsBody';
import {
    getRecommendSheetsSnapshot,
    matchesRecommendSheetsSnapshot,
    resolveRecommendSheetsPlugin,
} from './navigationState';
import './index.scss';

export default function RecommendSheetsPage() {
    const { t } = useTranslation();
    const availablePlugins = useSortedSupportedPluginsByPlatform('getRecommendSheetsByTag');
    const location = useLocation();
    const restoredSnapshot = getRecommendSheetsSnapshot(location.key);
    const [activeTab, setActiveTab] = useState({
        locationKey: location.key,
        hash: '',
    });
    const selectedHash = activeTab.locationKey === location.key ? activeTab.hash : '';

    const currentPlugin = useMemo(
        () => resolveRecommendSheetsPlugin(availablePlugins, selectedHash, restoredSnapshot),
        [availablePlugins, selectedHash, restoredSnapshot],
    );
    const currentHash = currentPlugin?.hash ?? '';
    const currentPlatformKey = currentPlugin ? getPluginPlatformKey(currentPlugin) : '';

    const tabItems = useMemo(
        () =>
            availablePlugins.map((p) => ({
                key: p.hash,
                label: getPlatformLabel(p.lxSourceKey || p.platform),
            })),
        [availablePlugins],
    );

    const handleTabChange = useCallback(
        (key: string) => {
            setActiveTab({ locationKey: location.key, hash: key });
        },
        [location.key],
    );

    // 无插件支持此功能
    if (availablePlugins.length === 0) {
        return (
            <div className="p-recommend-sheets">
                <h2 className="p-recommend-sheets__title">{t('playlist.recommend')}</h2>
                <PluginFeatureUnavailable featureName={t('playlist.recommend')} />
            </div>
        );
    }

    return (
        <div className="p-recommend-sheets">
            <h2 className="p-recommend-sheets__title">{t('playlist.recommend')}</h2>

            <div className="p-recommend-sheets__tabs">
                <TabBar items={tabItems} activeKey={currentHash} onChange={handleTabChange} />
            </div>

            <RecommendSheetsBody
                key={`${location.key}:${currentHash}`}
                pluginHash={currentHash}
                platform={currentPlugin?.platform ?? ''}
                platformKey={currentPlatformKey}
                restoredSnapshot={
                    matchesRecommendSheetsSnapshot(restoredSnapshot, currentPlugin)
                        ? restoredSnapshot
                        : undefined
                }
            />
        </div>
    );
}
