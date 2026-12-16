/**
 * 启动后副作用
 *
 * 在主窗口 bootstrap 完成后执行的非阻塞后台任务：
 *   1. 自动更新插件（读取 plugin.autoUpdatePlugin 配置）
 *   2. 检查软件更新（读取 normal.checkUpdate 配置）
 *   3. 缓存自动维护（读取 normal.autoClearCache / normal.cacheSizeLimitMB）
 *
 * 所有任务 fire-and-forget，不阻塞 UI。
 */
import { compare } from 'compare-versions';
import appConfig from '@infra/appConfig/renderer';
import backup from '@infra/backup/renderer';
import pluginManager from '@infra/pluginManager/renderer';
import systemUtil from '@infra/systemUtil/renderer';
import {
    getCacheMaintenanceService,
    shouldNotifyCacheActivity,
    type ICacheConfigReader,
} from '@infra/systemUtil/cacheMaintenance';
import type { IAppConfig } from '@appTypes/infra/appConfig';
import { syncKV } from '@renderer/common/kvStore';
import { handleIncomingPluginUpdateAlert } from '@renderer/mainWindow/common/pluginUpdateAlerts';
import { setPendingUpdate } from '@renderer/mainWindow/common/updateNotice';
import { checkLegacyMigration } from '@renderer/mainWindow/core/legacyMigration';
import { currentMusicAtom, store } from '@renderer/mainWindow/core/trackPlayer/store';

export function runPostBootstrapTasks(): void {
    pluginManager.onPluginUpdateAlert((notice) => {
        // 第三方说明只作为纯文本在弹窗中展示，不渲染 HTML、不自动打开链接。
        handleIncomingPluginUpdateAlert(notice);
    });
    autoUpdatePlugins();
    checkAppUpdate();
    checkLegacyMigration();
    initWebDavAutoSync();
    initCacheMaintenance();
}

/** 每次启动只注册一次卸载监听 */
let unloadListenerAttached = false;

let disposeCacheMaintenance: (() => void) | null = null;

/** 应用退出/热重载时释放后台定时器与配置订阅 */
export function disposePostBootstrapTasks(): void {
    disposeCacheMaintenance?.();
    disposeCacheMaintenance = null;
}

/** 启动缓存自动维护；仅主窗口执行，关闭配置后服务本身不计数也不清缓存 */
function initCacheMaintenance(): void {
    disposeCacheMaintenance?.();
    const configReader: ICacheConfigReader = {
        getConfigByKey: (key) => appConfig.getConfig()[key as keyof IAppConfig],
        onConfigUpdated: (callback) => {
            const handler = (patch: IAppConfig, config: IAppConfig) => {
                callback(patch as Record<string, unknown>, config as Record<string, unknown>);
            };
            appConfig.onConfigUpdated(handler);
            return () => appConfig.offConfigUpdated(handler);
        },
    };
    const service = getCacheMaintenanceService({
        appConfig: configReader,
        systemUtil,
    });
    const stopService = service.start();

    let resourceObserver: PerformanceObserver | null = null;
    if (typeof PerformanceObserver === 'function') {
        try {
            resourceObserver = new PerformanceObserver((list) => {
                for (const entry of list.getEntries()) {
                    if (shouldNotifyCacheActivity(entry as PerformanceResourceTiming)) {
                        service.notifyActivity();
                        break;
                    }
                }
            });
            resourceObserver.observe({ entryTypes: ['resource'] });
        } catch {
            resourceObserver?.disconnect();
            resourceObserver = null;
        }
    }

    const unsubscribeMusic = store.sub(currentMusicAtom, () => {
        if (store.get(currentMusicAtom) !== null) {
            service.notifyActivity();
        }
    });

    disposeCacheMaintenance = () => {
        unsubscribeMusic();
        resourceObserver?.disconnect();
        resourceObserver = null;
        stopService();
    };
    if (!unloadListenerAttached) {
        unloadListenerAttached = true;
        window.addEventListener('beforeunload', disposePostBootstrapTasks, { once: true });
    }
}

/** 初始化 WebDAV 歌单自动同步 */
function initWebDavAutoSync(): void {
    backup.initAutoSync().catch((err: unknown) => {
        console.error('[PostBootstrap] Init WebDAV auto-sync failed:', err);
    });
}

/** 自动更新插件 */
function autoUpdatePlugins(): void {
    if (!appConfig.getConfigByKey('plugin.autoUpdatePlugin')) return;

    pluginManager.updateAllPlugins().catch((err) => {
        console.error('[PostBootstrap] Auto-update plugins failed:', err);
    });
}

/** 检查软件更新 */
function checkAppUpdate(): void {
    if (__DEV__) return;
    if (!(appConfig.getConfigByKey('normal.checkUpdate') ?? true)) return;

    systemUtil
        .checkUpdate()
        .then((info) => {
            if (!info.update) return;

            const skipVersion = syncKV.get('update.skipVersion');
            if (skipVersion && compare(info.update.version, skipVersion, '<=')) {
                return;
            }

            // 只更新左上角角标，不主动弹窗打断播放；用户点击角标后再查看详情。
            setPendingUpdate(info.update);
        })
        .catch((err) => {
            console.error('[PostBootstrap] Check app update failed:', err);
        });
}
