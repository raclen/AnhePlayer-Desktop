/**
 * shortCut — 渲染进程层
 *
 * 职责:
 *  1. 管理应用内（local）快捷键 — 基于 tinykeys 监听 DOM keydown
 *  2. 热更新：监听 appConfig 变更，自动重新绑定
 *  3. 缓存原生全局注册状态；录制时临时释放系统组合键
 *  4. 快捷键触发时通过 appSync.sendCommand 派发指令
 *
 * NOTE:
 *  - 本模块仅处理配置化的 8 个 ShortCutAction
 *  - 组件级临时快捷键（如 Esc 关闭弹窗、Shift 多选）
 *    建议直接在组件中使用 tinykeys 绑定到特定 DOM 元素
 */
import { tinykeys } from 'tinykeys';
import type { IAppConfig, IAppConfigReader } from '@appTypes/infra/appConfig';
import type { ICommandSender } from '@appTypes/infra/appSync';
import type {
    IGlobalShortCutStatus,
    IShortCutBinding,
    ShortCutAction,
} from '@appTypes/infra/shortCut';
import { tauriInvoke, tauriListen } from '@infra/tauriBridge/ipc';
import { isMacHost } from '@infra/tauriBridge/bridges/data/pathUtils';
import { acceleratorToTinykeys, shortcutIdentity } from './common/accelerator';

// ─── 模块实现 ───

class ShortCutRenderer {
    private appConfig!: IAppConfigReader;
    private appSync!: ICommandSender;

    /** tinykeys 返回的取消绑定函数 */
    private unsubscribeLocal: (() => void) | null = null;

    private isSetup = false;
    private globalStatus: IGlobalShortCutStatus | null = null;
    private globalStatusCallbacks = new Set<(status: IGlobalShortCutStatus | null) => void>();
    private captureActive = false;
    private captureQueue: Promise<void> = Promise.resolve();

    /**
     * 初始化，需在 appConfig 和 appSync renderer 层 setup 之后调用。
     */
    public setup(deps: { appConfig: IAppConfigReader; appSync: ICommandSender }) {
        if (this.isSetup) {
            return;
        }

        this.appConfig = deps.appConfig;
        this.appSync = deps.appSync;

        // 初次绑定 local 快捷键
        this.applyLocalShortcuts();

        // 监听配置变更，热更新
        this.appConfig.onConfigUpdated(this.handleConfigUpdated);

        this.isSetup = true;
        void this.initGlobalStatus().catch(() => {});
    }

    public getGlobalStatus(): IGlobalShortCutStatus | null {
        return this.globalStatus;
    }

    public onGlobalStatusChanged(callback: (status: IGlobalShortCutStatus | null) => void) {
        this.globalStatusCallbacks.add(callback);
        return () => {
            this.globalStatusCallbacks.delete(callback);
        };
    }

    public async refreshGlobalStatus(): Promise<void> {
        const status = await tauriInvoke<IGlobalShortCutStatus | null>('global_shortcut_status');
        if (!status) throw new Error('全局快捷键需要当前版本的原生宿主');
        this.acceptGlobalStatus(status);
    }

    /** 串行释放/恢复，避免快速切换录制格子时较晚的恢复覆盖新录制。 */
    public setCaptureActive(active: boolean): Promise<void> {
        this.captureActive = active;
        const request = this.captureQueue.then(async () => {
            const status = await tauriInvoke<IGlobalShortCutStatus | null>(
                'global_shortcut_set_capture',
                { suspended: active },
            );
            if (!status) throw new Error('无法暂停全局快捷键注册');
            this.acceptGlobalStatus(status);
            const currentStatus = this.globalStatus ?? status;
            if (
                active &&
                (!currentStatus.suspended ||
                    currentStatus.registrations.some(
                        (item) => item.registered || item.error === 'unregister_failed',
                    ))
            ) {
                throw new Error('未能释放系统快捷键，请稍后重试');
            }
        });
        // 一次失败不能阻断后续取消录制/恢复的请求。
        this.captureQueue = request.catch(() => {});
        return request;
    }

    private async initGlobalStatus() {
        await tauriListen<IGlobalShortCutStatus>('global-shortcut-status', (status) => {
            this.acceptGlobalStatus(status);
        });
        // 先订阅再查询，revision 保证迟到的初始快照不会倒退。
        await this.refreshGlobalStatus();
    }

    private acceptGlobalStatus(status: IGlobalShortCutStatus) {
        if (
            !status ||
            !Number.isSafeInteger(status.revision) ||
            !Array.isArray(status.registrations)
        ) {
            return;
        }
        if (this.globalStatus && status.revision < this.globalStatus.revision) return;
        this.globalStatus = status;
        for (const callback of this.globalStatusCallbacks) callback(status);
    }

    private hasRegisteredGlobalShortcut(accelerator: string): boolean {
        const status = this.globalStatus;
        if (!status?.enabled || status.suspended) return false;
        const isMac = isMacHost();
        const identity = shortcutIdentity(accelerator, isMac);
        return status.registrations.some(
            (item) => item.registered && shortcutIdentity(item.accelerator, isMac) === identity,
        );
    }

    // ─── 内部逻辑 ───

    private handleConfigUpdated = (patch: IAppConfig) => {
        const relevantKeys: string[] = ['shortCut.enableLocal', 'shortCut.shortcuts'];

        const hasRelevantChange = relevantKeys.some(
            (key) => key in (patch as Record<string, unknown>),
        );
        if (hasRelevantChange) {
            this.applyLocalShortcuts();
        }
    };

    /**
     * 根据当前配置绑定本地快捷键。
     * 先取消旧绑定，再全量重新绑定。
     */
    private applyLocalShortcuts() {
        // 取消之前的绑定
        this.unsubscribeLocal?.();
        this.unsubscribeLocal = null;

        const enableLocal = this.appConfig.getConfigByKey('shortCut.enableLocal');
        if (!enableLocal) {
            return;
        }

        const shortcutsMap = this.appConfig.getConfigByKey('shortCut.shortcuts');
        if (!shortcutsMap) {
            return;
        }

        const keyBindings: Record<string, (event: KeyboardEvent) => void> = {};

        const actions = Object.keys(shortcutsMap) as ShortCutAction[];
        for (const action of actions) {
            const binding: IShortCutBinding | undefined = shortcutsMap[action];
            if (!binding?.local?.length) {
                continue;
            }

            const accelerator = binding.local.join('+');
            if (!accelerator) {
                continue;
            }

            const tinykeysCombination = acceleratorToTinykeys(accelerator);
            keyBindings[tinykeysCombination] = (event) => {
                if (
                    this.captureActive ||
                    event.defaultPrevented ||
                    event.isComposing ||
                    event.repeat
                ) {
                    return;
                }
                // 同一组合键由原生只派发一次，不能再执行本地 handler（也包括跨动作冲突）。
                if (this.hasRegisteredGlobalShortcut(accelerator)) {
                    event.preventDefault();
                    return;
                }
                // 当焦点在输入型元素时，不拦截快捷键，避免阻止正常输入（如空格）
                const target = event.target as HTMLElement | null;
                if (target) {
                    const tagName = target.tagName;
                    if (
                        tagName === 'INPUT' ||
                        tagName === 'TEXTAREA' ||
                        tagName === 'SELECT' ||
                        target.isContentEditable
                    ) {
                        return;
                    }
                }
                event.preventDefault();
                this.appSync.sendCommand(action);
            };
        }

        if (Object.keys(keyBindings).length > 0) {
            this.unsubscribeLocal = tinykeys(window, keyBindings);
        }
    }
}

const shortCutRenderer = new ShortCutRenderer();
export default shortCutRenderer;
