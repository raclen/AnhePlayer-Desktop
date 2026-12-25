/**
 * ToplistPage — 排行榜页
 *
 * 路由: /toplist
 *
 * 布局：
 *   标题  "排行榜"
 *   TabBar  支持 getTopLists 的插件列表
 *   Body    当前插件的分组榜单卡片网格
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
import { ToplistBody } from './ToplistBody';
import {
    getToplistSnapshot,
    matchesToplistSnapshot,
    resolveToplistPlugin,
} from './navigationState';
import './index.scss';

export default function ToplistPage() {
    const { t } = useTranslation();
    const availablePlugins = useSortedSupportedPluginsByPlatform('getTopLists');
    const location = useLocation();
    const restoredSnapshot = getToplistSnapshot(location.key);
    const [activeTab, setActiveTab] = useState({
        locationKey: location.key,
        hash: '',
    });
    const selectedHash = activeTab.locationKey === location.key ? activeTab.hash : '';

    const currentPlugin = useMemo(
        () => resolveToplistPlugin(availablePlugins, selectedHash, restoredSnapshot),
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
            <div className="p-toplist">
                <h2 className="p-toplist__title">{t('toplist.title')}</h2>
                <PluginFeatureUnavailable featureName={t('toplist.title')} />
            </div>
        );
    }

    return (
        <div className="p-toplist">
            <h2 className="p-toplist__title">{t('toplist.title')}</h2>

            <div className="p-toplist__tabs">
                <TabBar items={tabItems} activeKey={currentHash} onChange={handleTabChange} />
            </div>

            {currentPlugin && (
                <ToplistBody
                    key={`${location.key}:${currentHash}`}
                    pluginHash={currentHash}
                    pluginPlatform={currentPlugin.platform}
                    platformKey={currentPlatformKey}
                    restoredSnapshot={
                        matchesToplistSnapshot(restoredSnapshot, currentPlugin)
                            ? restoredSnapshot
                            : undefined
                    }
                />
            )}
        </div>
    );
}
