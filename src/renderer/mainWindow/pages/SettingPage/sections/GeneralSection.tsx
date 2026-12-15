import { useState, useCallback, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { SettingsCard } from '../components/SettingsCard';
import { SettingRow } from '../components/SettingRow';
import { Toggle } from '@renderer/mainWindow/components/ui/Toggle';
import { Select } from '@renderer/mainWindow/components/ui/Select';
import { CheckboxGroup } from '@renderer/mainWindow/components/ui/CheckboxGroup';
import { Button } from '@renderer/mainWindow/components/ui/Button';
import { showToast } from '@renderer/mainWindow/components/ui/Toast';
import { useConfigValue } from '@renderer/common/hooks/useConfigValue';
import i18n, { useLangNames } from '@infra/i18n/renderer';
import {
    CACHE_SIZE_LIMIT_OPTIONS,
    getCacheMaintenanceService,
    type ICacheMaintenanceSnapshot,
} from '@infra/systemUtil/cacheMaintenance';
import { isWindowsHost } from '@infra/tauriBridge/bridges/data/pathUtils';
import formatFileSize from '@common/formatFileSize';

/**
 * 常规设置
 *
 * 配置项：checkUpdate、closeBehavior、language、maxHistoryLength、
 *         musicListHideColumns、缓存大小上限、自动清理与手动清理
 */
export function GeneralSection() {
    const { t } = useTranslation();
    const [checkUpdate, setCheckUpdate] = useConfigValue('normal.checkUpdate');
    const [closeBehavior, setCloseBehavior] = useConfigValue('normal.closeBehavior');
    const [language, setLanguage] = useConfigValue('normal.language');
    const [maxHistory, setMaxHistory] = useConfigValue('normal.maxHistoryLength');
    const [columnsHidden, setColumnsHidden] = useConfigValue('normal.musicListHideColumns');

    const [cacheSizeLimit, setCacheSizeLimit] = useConfigValue('normal.cacheSizeLimitMB');
    const [autoClearCache, setAutoClearCache] = useConfigValue('normal.autoClearCache');

    const langNames = useLangNames();
    const [cacheState, setCacheState] = useState<ICacheMaintenanceSnapshot | null>(null);
    const [clearing, setClearing] = useState(false);
    // 由 postBootstrap 启动的同一实例；页面只订阅状态，不在挂载/卸载时启停后台任务
    const service = getCacheMaintenanceService();

    const handleChangeLanguage = useCallback(
        (lang: string) => {
            setLanguage(lang);
            i18n.changeLanguage(lang);
        },
        [setLanguage],
    );

    useEffect(() => service.subscribe(setCacheState), [service]);

    // 首次打开设置页轮询；自动清理或手动清理完成后能及时刷新实际大小
    useEffect(() => {
        let cancelled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const poll = async () => {
            try {
                await service.refreshSize();
            } catch {
                // 失败保留未知状态，由下方文案提示；不写 0
            }
            if (cancelled) return;
            timer = setTimeout(() => void poll(), 30_000);
        };
        void poll();
        return () => {
            cancelled = true;
            if (timer) clearTimeout(timer);
        };
    }, [service]);

    const handleClearCache = useCallback(async () => {
        setClearing(true);
        try {
            const sizeAfter = await service.clearCache();
            showToast(
                t(
                    sizeAfter === null
                        ? 'settings.general.clear_cache_size_failed'
                        : 'settings.general.clear_cache_success',
                ),
                sizeAfter === null ? { type: 'warn' } : undefined,
            );
        } catch {
            showToast(t('settings.general.clear_cache_failed'), { type: 'warn' });
        } finally {
            setClearing(false);
        }
    }, [service, t]);

    const cacheSizeText = useMemo(() => {
        const status = cacheState?.status;
        if (status?.type === 'clearing') return t('settings.general.clearing_cache');
        if (cacheState?.lastKnownSize != null) {
            return formatFileSize(cacheState.lastKnownSize);
        }
        if (status?.type === 'error') {
            return t('settings.general.cache_size_unavailable');
        }
        return t('settings.general.cache_size_reading');
    }, [cacheState, t]);

    const cacheStatusText = useMemo(() => {
        if (cacheState?.lastAutoResult === 'cleared') {
            return t('settings.general.auto_cache_cleared');
        }
        if (cacheState?.lastAutoResult === 'failed') {
            return t('settings.general.auto_cache_failed');
        }
        if (!autoClearCache) return null;
        return t('settings.general.auto_clear_cache_desc');
    }, [cacheState, autoClearCache, t]);

    const languageOptions = useMemo(
        () =>
            langNames.map((lang) => ({
                value: lang,
                label: t(`settings.language_name.${lang}`, lang),
            })),
        [langNames, t],
    );

    return (
        <SettingsCard
            title={t('settings.section_name.general')}
            subtitle={t('settings.general.subtitle')}
        >
            <SettingRow
                label={t('settings.general.check_update_label')}
                description={t('settings.general.check_update_desc')}
                control={<Toggle checked={checkUpdate ?? true} onChange={setCheckUpdate} />}
            />
            <SettingRow
                label={t('settings.general.close_behavior_label')}
                description={t('settings.general.close_behavior_desc')}
                control={
                    <Select
                        value={closeBehavior ?? 'minimize'}
                        onChange={setCloseBehavior}
                        options={[
                            { value: 'exit_app', label: t('settings.general.exit_app') },
                            {
                                value: 'minimize',
                                label: t(
                                    isWindowsHost()
                                        ? 'settings.general.minimize_to_tray'
                                        : 'app.minimize',
                                ),
                            },
                        ]}
                    />
                }
            />
            <SettingRow
                label={t('settings.general.language_label')}
                description={t('settings.general.language_desc')}
                control={
                    <Select
                        value={language ?? 'zh-CN'}
                        onChange={handleChangeLanguage}
                        options={languageOptions}
                    />
                }
            />
            <SettingRow
                label={t('settings.general.max_history_label')}
                description={t('settings.general.max_history_desc')}
                control={
                    <Select
                        value={String(maxHistory ?? 30)}
                        onChange={(val) => setMaxHistory(Number(val))}
                        options={[
                            {
                                value: '15',
                                label: t('settings.general.history_count', { count: 15 }),
                            },
                            {
                                value: '30',
                                label: t('settings.general.history_count', { count: 30 }),
                            },
                            {
                                value: '45',
                                label: t('settings.general.history_count', { count: 45 }),
                            },
                            {
                                value: '60',
                                label: t('settings.general.history_count', { count: 60 }),
                            },
                            {
                                value: '100',
                                label: t('settings.general.history_count', { count: 100 }),
                            },
                            {
                                value: '200',
                                label: t('settings.general.history_count', { count: 200 }),
                            },
                            {
                                value: '300',
                                label: t('settings.general.history_count', { count: 300 }),
                            },
                        ]}
                    />
                }
            />
            <SettingRow
                label={t('settings.general.hide_columns_label')}
                description={t('settings.general.hide_columns_desc')}
                control={
                    <CheckboxGroup
                        value={columnsHidden ?? []}
                        options={[
                            { value: 'duration', label: t('settings.general.col_duration') },
                            { value: 'platform', label: t('settings.general.col_platform') },
                        ]}
                        onChange={setColumnsHidden}
                    />
                }
            />
            <SettingRow
                label={t('settings.general.cache_size_limit_label')}
                description={t('settings.general.cache_size_limit_desc')}
                control={
                    <Select
                        value={String(cacheSizeLimit ?? 1024)}
                        onChange={(val) => setCacheSizeLimit(Number(val))}
                        options={CACHE_SIZE_LIMIT_OPTIONS.map((size) => ({
                            value: String(size),
                            label: t('settings.general.cache_size_limit_option', { size }),
                        }))}
                    />
                }
            />
            <SettingRow
                label={t('settings.general.auto_clear_cache_label')}
                description={t('settings.general.auto_clear_cache_desc')}
                control={<Toggle checked={autoClearCache ?? true} onChange={setAutoClearCache} />}
            />
            <SettingRow
                label={t('settings.general.cache_label')}
                description={cacheStatusText ?? t('settings.general.cache_desc')}
                control={
                    <div className="p-setting__cache-row">
                        <span className="p-setting__cache-size">{cacheSizeText}</span>
                        <Button
                            variant="secondary"
                            size="sm"
                            loading={clearing}
                            disabled={cacheState?.status.type === 'clearing'}
                            onClick={() => void handleClearCache()}
                        >
                            {clearing
                                ? t('settings.general.clearing_cache')
                                : t('settings.general.clear_cache')}
                        </Button>
                    </div>
                }
            />
        </SettingsCard>
    );
}
