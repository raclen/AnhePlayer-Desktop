import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@common/cn';
import { SettingsCard } from '../components/SettingsCard';
import { SettingRow } from '../components/SettingRow';
import { Toggle } from '@renderer/mainWindow/components/ui/Toggle';
import { useConfigValue } from '@renderer/common/hooks/useConfigValue';
import appConfig from '@infra/appConfig/renderer';
import shortCutRenderer from '@infra/shortCut/renderer';
import { shortcutIdentity } from '@infra/shortCut/common/accelerator';
import { isMacHost } from '@infra/tauriBridge/bridges/data/pathUtils';
import type {
    ShortCutAction,
    IShortCutBinding,
    IShortCutMap,
    IGlobalShortCutStatus,
} from '@appTypes/infra/shortCut';

type ShortcutScope = 'local' | 'global';
type StatusTone = 'pending' | 'success' | 'error' | 'muted';

interface ShortcutDisplayItem {
    action: ShortCutAction;
    label: string;
    local: string;
    global: string;
    /** 原始配置组合键；状态比较不能用 macOS 的符号显示串 */
    globalAccelerator: string;
}

interface ShortcutCellStatus {
    text: string;
    tone: StatusTone;
}

interface CaptureState {
    action: ShortCutAction;
    scope: ShortcutScope;
    phase: 'starting' | 'listening';
    session: number;
}

interface CaptureSession {
    id: number;
    releaseRequested: boolean;
}

interface Notice {
    tone: 'info' | 'error';
    text: string;
}

const ACTION_LABEL_KEYS: Record<ShortCutAction, string> = {
    'play/pause': 'settings.shortcut.action_play_pause',
    'skip-previous': 'settings.shortcut.action_previous',
    'skip-next': 'settings.shortcut.action_next',
    'volume-up': 'settings.shortcut.action_volume_up',
    'volume-down': 'settings.shortcut.action_volume_down',
    'toggle-desktop-lyric': 'settings.shortcut.action_desktop_lyric',
    'like/dislike': 'settings.shortcut.action_like_dislike',
    'toggle-minimode': 'settings.shortcut.action_toggle_minimode',
};

const ACTIONS: ShortCutAction[] = [
    'play/pause',
    'skip-next',
    'skip-previous',
    'volume-up',
    'volume-down',
    'toggle-desktop-lyric',
    'like/dislike',
    'toggle-minimode',
];

const KEY_DISPLAY_MAP: Record<string, string> = {
    CmdOrCtrl: 'Ctrl',
    Control: 'Ctrl',
    Meta: 'Win',
    Plus: '+',
    ' ': 'Space',
    ArrowUp: '↑',
    ArrowDown: '↓',
    ArrowLeft: '←',
    ArrowRight: '→',
    Escape: 'Esc',
    Delete: 'Del',
    Backspace: '⌫',
    Enter: 'Enter',
    Tab: 'Tab',
    MediaPlayPause: '⏯',
    MediaStop: '⏹',
    MediaNextTrack: '⏭',
    MediaTrackNext: '⏭',
    MediaPreviousTrack: '⏮',
    MediaTrackPrevious: '⏮',
    AudioVolumeUp: '🔊+',
    AudioVolumeDown: '🔊−',
    AudioVolumeMute: '🔇',
};

/**
 * macOS 修饰键符号。
 * 与 Windows 不同，⌘ 和 ⌃ 是两个不同修饰键，不能都折叠成 CmdOrCtrl；
 * 组合键按系统惯例用符号直连（⌘⇧P），不加 `+`。
 */
const MAC_MODIFIER_SYMBOL: Record<string, string> = {
    CmdOrCtrl: '⌘',
    Meta: '⌘',
    Control: '⌃',
    Alt: '⌥',
    Shift: '⇧',
};

/** 参与「是否只有修饰键」判断的配置键名 */
const MODIFIER_KEYS = ['CmdOrCtrl', 'Control', 'Meta', 'Alt', 'Shift'];

/** KeyboardEvent.key 中只表示修饰键本身的键名 */
const MODIFIER_EVENT_KEYS = new Set([...MODIFIER_KEYS, 'OS', 'Super']);

const GLOBAL_MEDIA_KEYS = new Set([
    'MediaPlayPause',
    'MediaStop',
    'MediaTrackNext',
    'MediaTrackPrevious',
    'MediaNextTrack',
    'MediaPreviousTrack',
    'AudioVolumeUp',
    'AudioVolumeDown',
    'AudioVolumeMute',
]);

const GLOBAL_ERROR_LABEL_KEYS: Record<string, string> = {
    invalid: 'settings.shortcut.status_invalid',
    occupied: 'settings.shortcut.status_occupied',
    duplicate: 'settings.shortcut.status_duplicate',
    unregister_failed: 'settings.shortcut.status_unregister_failed',
    unsupported: 'settings.shortcut.status_unsupported',
};

const IS_MAC = isMacHost();

function formatKeyDisplay(accelerator: string): string {
    if (!accelerator) return '';
    const parts = accelerator
        .split('+')
        .map((k) => (IS_MAC ? MAC_MODIFIER_SYMBOL[k] : undefined) ?? KEY_DISPLAY_MAP[k] ?? k);
    return IS_MAC ? parts.join('') : parts.join(' + ');
}

/** 从键盘事件读取组合键；Windows 的 Ctrl 与 Win 分开记录。 */
function collectAcceleratorKeys(event: KeyboardEvent): string[] {
    const keys: string[] = [];

    if (IS_MAC) {
        // macOS：⌘ 与 ⌃ 是两个不同修饰键，分别记录。
        if (event.metaKey) keys.push('CmdOrCtrl');
        if (event.ctrlKey) keys.push('Control');
    } else {
        // Windows：Ctrl 与 Win(Meta) 不能互相折叠。
        if (event.ctrlKey) keys.push('CmdOrCtrl');
        if (event.metaKey) keys.push('Meta');
    }
    if (event.altKey) keys.push('Alt');
    if (event.shiftKey) keys.push('Shift');

    const normalized =
        event.key === '+'
            ? 'Plus'
            : event.key === ' '
              ? 'Space'
              : event.key.length === 1
                ? event.key.toUpperCase()
                : event.key;
    if (!MODIFIER_EVENT_KEYS.has(normalized)) {
        keys.push(normalized);
    }
    return keys;
}

function hasNonModifierKey(keys: string[]): boolean {
    return keys.some((key) => !MODIFIER_KEYS.includes(key));
}

/** 全局快捷键只允许 F 键、媒体键，或带 Ctrl / Alt / Meta 的组合。 */
function isAllowedGlobalCombination(keys: string[]): boolean {
    const hasStrongModifier = keys.some((key) =>
        ['CmdOrCtrl', 'Control', 'Meta', 'Alt'].includes(key),
    );
    if (hasStrongModifier) return true;

    const key = keys.find((part) => !MODIFIER_KEYS.includes(part));
    if (!key) return false;
    return /^F([1-9]|1[0-9]|2[0-4])$/i.test(key) || GLOBAL_MEDIA_KEYS.has(key);
}

/**
 * 快捷键设置
 *
 * 配置项：shortCut.enableLocal、shortCut.enableGlobal、shortCut.shortcuts。
 * 每个动作分别录制软件内 / 系统级快捷键；系统级状态只认原生注册结果。
 */
export function ShortcutSection() {
    const { t } = useTranslation();
    const [enableLocal, setEnableLocal] = useConfigValue('shortCut.enableLocal');
    const [enableGlobal, setEnableGlobal] = useConfigValue('shortCut.enableGlobal');
    const [shortcutsMap, setShortcutsMap] = useConfigValue('shortCut.shortcuts');

    const [capture, setCapture] = useState<CaptureState | null>(null);
    const [captureError, setCaptureError] = useState<string | null>(null);
    const [notice, setNotice] = useState<Notice | null>(null);
    const [statusError, setStatusError] = useState<string | null>(null);
    const [globalStatus, setGlobalStatus] = useState<IGlobalShortCutStatus | null>(() =>
        shortCutRenderer.getGlobalStatus(),
    );

    const mountedRef = useRef(false);
    const sessionIdRef = useRef(0);
    const activeSessionRef = useRef<CaptureSession | null>(null);
    const listeningSessionRef = useRef<number | null>(null);
    const systemWasSuspendedRef = useRef(false);
    const captureSession = capture?.session ?? null;

    // 卸载即视为切页：必须恢复系统注册，并让迟到的 suspend 结果失效。
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            const session = activeSessionRef.current;
            if (!session) return;
            session.releaseRequested = true;
            activeSessionRef.current = null;
            void shortCutRenderer.setCaptureActive(false).catch(() => {});
        };
    }, []);

    useEffect(() => {
        let alive = true;
        const unsubscribe = shortCutRenderer.onGlobalStatusChanged((status) => {
            if (!alive) return;
            setGlobalStatus(status);
            setStatusError(null);
        });
        return () => {
            alive = false;
            unsubscribe();
        };
    }, []);

    useEffect(() => {
        let alive = true;
        void shortCutRenderer.refreshGlobalStatus().catch(() => {
            if (alive && enableGlobal) {
                setStatusError(t('settings.shortcut.status_refresh_failed'));
            } else if (alive) {
                setStatusError(null);
            }
        });
        if (!enableGlobal) {
            setStatusError(null);
        }
        return () => {
            alive = false;
        };
    }, [enableGlobal, t]);

    const finishCapture = useCallback(
        (nextNotice?: Notice) => {
            const session = activeSessionRef.current;
            if (session) {
                session.releaseRequested = true;
                activeSessionRef.current = null;
            }
            setCapture(null);
            setCaptureError(null);
            if (session && nextNotice) setNotice(nextNotice);
            if (!session) return;

            void shortCutRenderer.setCaptureActive(false).catch(() => {
                if (mountedRef.current) {
                    setNotice({
                        tone: 'error',
                        text: t('settings.shortcut.capture_release_failed'),
                    });
                }
            });
        },
        [t],
    );

    const beginCapture = useCallback(
        async (action: ShortCutAction, scope: ShortcutScope) => {
            if (activeSessionRef.current) return;
            if (scope === 'local' && !enableLocal) return;
            if (scope === 'global' && !enableGlobal) return;

            const sessionId = ++sessionIdRef.current;
            const session: CaptureSession = { id: sessionId, releaseRequested: false };
            activeSessionRef.current = session;
            setCapture({ action, scope, phase: 'starting', session: sessionId });
            setCaptureError(null);
            setNotice(null);

            try {
                // 先让原生注销系统组合键，成功后才安装 keydown 监听。
                await shortCutRenderer.setCaptureActive(true);
            } catch {
                if (!session.releaseRequested) {
                    session.releaseRequested = true;
                    void shortCutRenderer.setCaptureActive(false).catch(() => {});
                }
                if (activeSessionRef.current === session) {
                    activeSessionRef.current = null;
                    if (mountedRef.current) {
                        setCapture(null);
                        setNotice({
                            tone: 'error',
                            text: t('settings.shortcut.capture_start_failed'),
                        });
                    }
                }
                return;
            }

            // 取消、切页或再次录制后，迟到的成功结果不能再安装监听。
            if (!mountedRef.current || activeSessionRef.current !== session) {
                if (!session.releaseRequested) {
                    session.releaseRequested = true;
                    void shortCutRenderer.setCaptureActive(false).catch(() => {});
                }
                return;
            }

            setCapture((current) =>
                current?.session === sessionId ? { ...current, phase: 'listening' } : current,
            );
        },
        [enableGlobal, enableLocal, t],
    );

    const cancelCapture = useCallback(() => {
        finishCapture();
    }, [finishCapture]);

    // 录制期间切页（卸载）、失焦、隐藏或 30 秒超时都要恢复系统注册。
    useEffect(() => {
        if (captureSession === null) return;
        const timer = window.setTimeout(() => {
            finishCapture({
                tone: 'info',
                text: t('settings.shortcut.capture_timeout'),
            });
        }, 30_000);
        const handleBlur = () => {
            finishCapture({
                tone: 'info',
                text: t('settings.shortcut.capture_blur'),
            });
        };
        const handleVisibility = () => {
            if (document.hidden) handleBlur();
        };
        window.addEventListener('blur', handleBlur);
        document.addEventListener('visibilitychange', handleVisibility);
        return () => {
            window.clearTimeout(timer);
            window.removeEventListener('blur', handleBlur);
            document.removeEventListener('visibilitychange', handleVisibility);
        };
    }, [captureSession, finishCapture, t]);

    // 原生 30 秒计时可能先于 UI；系统恢复注册后必须立即退出录制。
    useEffect(() => {
        if (!capture || capture.phase !== 'listening') {
            listeningSessionRef.current = null;
            systemWasSuspendedRef.current = false;
            return;
        }
        if (listeningSessionRef.current !== capture.session) {
            listeningSessionRef.current = capture.session;
            // 原生暂停成功是进入 listening 的前提；优先读核心缓存，避免 React 状态滞后。
            systemWasSuspendedRef.current = shortCutRenderer.getGlobalStatus()?.suspended === true;
            return;
        }
        if (globalStatus?.suspended) {
            systemWasSuspendedRef.current = true;
            return;
        }
        if (systemWasSuspendedRef.current) {
            systemWasSuspendedRef.current = false;
            finishCapture({
                tone: 'info',
                text: t('settings.shortcut.capture_system_resumed'),
            });
        }
    }, [capture, finishCapture, globalStatus?.suspended, t]);

    // 关闭对应开关时立即退出录制并恢复系统注册。
    useEffect(() => {
        if (!capture) return;
        const disabled =
            (capture.scope === 'local' && !enableLocal) ||
            (capture.scope === 'global' && !enableGlobal);
        if (disabled) {
            finishCapture({
                tone: 'info',
                text: t('settings.shortcut.capture_disabled'),
            });
        }
    }, [capture, enableGlobal, enableLocal, finishCapture, t]);

    const shortcuts: ShortcutDisplayItem[] = useMemo(() => {
        const map = shortcutsMap ?? ({} as Partial<IShortCutMap>);
        return ACTIONS.map((action) => {
            const binding: IShortCutBinding | undefined = map[action];
            return {
                action,
                label: t(ACTION_LABEL_KEYS[action]),
                local: formatKeyDisplay(binding?.local?.join('+') ?? ''),
                global: formatKeyDisplay(binding?.global?.join('+') ?? ''),
                globalAccelerator: binding?.global?.join('+') ?? '',
            };
        });
    }, [shortcutsMap, t]);

    // 只有原生返回项的动作和组合键都与当前配置一致，才展示成功或失败。
    const getGlobalCellStatus = (
        action: ShortCutAction,
        accelerator: string,
    ): ShortcutCellStatus | null => {
        if (!accelerator) return null;
        if (!enableGlobal) {
            return { text: t('settings.shortcut.status_disabled'), tone: 'muted' };
        }
        if (!globalStatus) {
            return statusError
                ? { text: t('settings.shortcut.status_unavailable'), tone: 'error' }
                : { text: t('settings.shortcut.status_registering'), tone: 'pending' };
        }
        if (globalStatus.suspended) {
            return { text: t('settings.shortcut.status_paused'), tone: 'muted' };
        }
        if (!globalStatus.enabled) {
            return { text: t('settings.shortcut.status_registering'), tone: 'pending' };
        }

        const identity = shortcutIdentity(accelerator, IS_MAC);
        const registration = globalStatus.registrations.find(
            (entry) =>
                entry.action === action && shortcutIdentity(entry.accelerator, IS_MAC) === identity,
        );
        if (!registration) {
            return { text: t('settings.shortcut.status_registering'), tone: 'pending' };
        }
        if (registration.error) {
            return {
                text: t(
                    GLOBAL_ERROR_LABEL_KEYS[registration.error] ??
                        'settings.shortcut.status_unknown_error',
                ),
                tone: 'error',
            };
        }
        if (registration.registered) {
            return { text: t('settings.shortcut.status_registered'), tone: 'success' };
        }
        return { text: t('settings.shortcut.status_registering'), tone: 'pending' };
    };

    // 注销失败可能对应已停用开关或旧组合键，不能只按当前 cells 隐藏。
    const unregisterFailures = useMemo(() => {
        const seen = new Set<string>();
        return (globalStatus?.registrations ?? []).filter((entry) => {
            if (entry.error !== 'unregister_failed') return false;
            const key = `${entry.action}:${entry.accelerator}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    }, [globalStatus]);

    // 录制快捷键；监听只在原生暂停成功后由 capture.phase === 'listening' 安装。
    useEffect(() => {
        if (!capture || capture.phase !== 'listening') return;

        const handler = (event: KeyboardEvent) => {
            const target = event.target as HTMLElement | null;
            // 取消按钮保留键盘激活；录制期间本地派发已被基础设施暂停。
            if (
                (event.key === 'Enter' || event.key === ' ') &&
                !event.ctrlKey &&
                !event.altKey &&
                !event.metaKey &&
                !event.shiftKey &&
                target?.closest('button')
            ) {
                return;
            }
            event.preventDefault();
            event.stopPropagation();

            if (event.repeat || event.isComposing) return;

            if (event.key === 'Escape') {
                cancelCapture();
                return;
            }

            // 原生 watchdog 可能已恢复注册；读核心缓存，避免 React state 滞后。
            if (shortCutRenderer.getGlobalStatus()?.suspended === false) {
                finishCapture({
                    tone: 'info',
                    text: t('settings.shortcut.capture_system_resumed'),
                });
                return;
            }

            const keys = collectAcceleratorKeys(event);
            if (!hasNonModifierKey(keys)) return;

            if (capture.scope === 'global' && !isAllowedGlobalCombination(keys)) {
                setCaptureError(
                    t(
                        IS_MAC
                            ? 'settings.shortcut.invalid_global_mac'
                            : 'settings.shortcut.invalid_global_windows',
                    ),
                );
                return;
            }

            try {
                const currentMap =
                    appConfig.getConfigByKey('shortCut.shortcuts') ?? ({} as IShortCutMap);
                const newMap = { ...currentMap };
                const newAccelerator = keys.join('+');
                const newIdentity = shortcutIdentity(newAccelerator, IS_MAC);

                // 同 scope 冲突检测：别名、顺序和大小写按同一物理组合处理。
                for (const action of ACTIONS) {
                    if (action === capture.action) continue;
                    const binding = newMap[action];
                    const existing = binding?.[capture.scope];
                    if (
                        existing?.length &&
                        shortcutIdentity(existing.join('+'), IS_MAC) === newIdentity
                    ) {
                        newMap[action] = { ...binding, [capture.scope]: null };
                    }
                }

                newMap[capture.action] = {
                    ...(newMap[capture.action] ?? {}),
                    [capture.scope]: keys,
                };
                setShortcutsMap(newMap as IShortCutMap);
                finishCapture({
                    tone: 'info',
                    text: t(
                        capture.scope === 'global'
                            ? 'settings.shortcut.saved_global'
                            : 'settings.shortcut.saved_local',
                    ),
                });
            } catch {
                setCaptureError(t('settings.shortcut.save_failed'));
            }
        };

        window.addEventListener('keydown', handler, true);
        return () => window.removeEventListener('keydown', handler, true);
    }, [capture, cancelCapture, finishCapture, setShortcutsMap, t]);

    const handleClear = useCallback(
        (action: ShortCutAction, scope: ShortcutScope) => {
            const currentMap =
                appConfig.getConfigByKey('shortCut.shortcuts') ?? ({} as IShortCutMap);
            const currentBinding = currentMap[action] ?? {};
            const newBinding: IShortCutBinding = {
                ...currentBinding,
                [scope]: null,
            };
            const newMap = { ...currentMap, [action]: newBinding };
            setShortcutsMap(newMap as IShortCutMap);
        },
        [setShortcutsMap],
    );

    return (
        <SettingsCard
            title={t('settings.section_name.shortcut')}
            subtitle={t('settings.shortcut.subtitle')}
        >
            <SettingRow
                label={t('settings.shortcut.enable_local_label')}
                description={t('settings.shortcut.enable_local_desc')}
                control={<Toggle checked={enableLocal ?? true} onChange={setEnableLocal} />}
            />
            <SettingRow
                label={t('settings.shortcut.enable_global_label')}
                description={t(
                    IS_MAC
                        ? 'settings.shortcut.enable_global_desc_mac'
                        : 'settings.shortcut.enable_global_desc',
                )}
                control={<Toggle checked={enableGlobal ?? false} onChange={setEnableGlobal} />}
            />

            {notice && (
                <div
                    className={cn(
                        'p-setting__shortcut-notice',
                        notice.tone === 'error' && 'is-error',
                    )}
                    role="status"
                    aria-live="polite"
                >
                    {notice.text}
                </div>
            )}
            {statusError && (
                <div className="p-setting__shortcut-notice is-error" role="alert">
                    {statusError}
                </div>
            )}
            {unregisterFailures.length > 0 && (
                <div className="p-setting__shortcut-notice is-warning" role="alert">
                    <div className="p-setting__shortcut-warning-title">
                        {t('settings.shortcut.unregister_failed_title')}
                    </div>
                    <div>{t('settings.shortcut.unregister_failed_desc')}</div>
                    <ul className="p-setting__shortcut-warning-list">
                        {unregisterFailures.map((entry) => (
                            <li
                                key={`${entry.action}:${entry.accelerator}`}
                                className="p-setting__shortcut-warning-item"
                            >
                                {t(ACTION_LABEL_KEYS[entry.action])}
                                {entry.accelerator
                                    ? `（${formatKeyDisplay(entry.accelerator)}）`
                                    : ''}
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            <div className="p-setting__shortcut-list">
                {shortcuts.map((item) => {
                    const isLocalActive =
                        capture?.action === item.action && capture.scope === 'local';
                    const isGlobalActive =
                        capture?.action === item.action && capture.scope === 'global';
                    const isCapturing = capture !== null;
                    const localStatus: ShortcutCellStatus | null =
                        !enableLocal && item.local
                            ? {
                                  text: t('settings.shortcut.status_disabled'),
                                  tone: 'muted',
                              }
                            : null;
                    const globalStatusForCell = getGlobalCellStatus(
                        item.action,
                        item.globalAccelerator,
                    );

                    return (
                        <div key={item.action} className="p-setting__shortcut-item">
                            <div className="p-setting__shortcut-info">
                                <div className="p-setting__shortcut-label">{item.label}</div>
                                <div className="p-setting__shortcut-desc">
                                    {t('settings.shortcut.record_hint')}
                                </div>
                            </div>
                            <div className="p-setting__shortcut-cells">
                                <ShortcutCell
                                    label={t('settings.shortcut.scope_local')}
                                    value={item.local}
                                    status={localStatus}
                                    disabled={!enableLocal || (isCapturing && !isLocalActive)}
                                    active={isLocalActive}
                                    starting={Boolean(
                                        isLocalActive && capture?.phase === 'starting',
                                    )}
                                    error={isLocalActive ? captureError : null}
                                    onRecord={() => {
                                        void beginCapture(item.action, 'local');
                                    }}
                                    onCancel={cancelCapture}
                                    onClear={() => handleClear(item.action, 'local')}
                                />
                                <ShortcutCell
                                    label={t('settings.shortcut.scope_global')}
                                    value={item.global}
                                    status={globalStatusForCell}
                                    disabled={!enableGlobal || (isCapturing && !isGlobalActive)}
                                    active={isGlobalActive}
                                    starting={Boolean(
                                        isGlobalActive && capture?.phase === 'starting',
                                    )}
                                    error={isGlobalActive ? captureError : null}
                                    onRecord={() => {
                                        void beginCapture(item.action, 'global');
                                    }}
                                    onCancel={cancelCapture}
                                    onClear={() => handleClear(item.action, 'global')}
                                />
                            </div>
                        </div>
                    );
                })}
            </div>
        </SettingsCard>
    );
}

/** 快捷键单元格：点击格子进入录制态，失焦自动退出 */
function ShortcutCell({
    label,
    value,
    status,
    disabled,
    onRecord,
    onCancel,
    onClear,
    active,
    starting,
    error,
}: {
    label: string;
    value: string;
    status: ShortcutCellStatus | null;
    disabled?: boolean;
    onRecord: () => void;
    onCancel: () => void;
    onClear: () => void;
    active?: boolean;
    starting?: boolean;
    error?: string | null;
}) {
    const cellRef = useRef<HTMLDivElement>(null);
    const prevActiveRef = useRef(active);
    const { t } = useTranslation();

    // 录制结束后 blur，避免 focus-visible 残留
    useEffect(() => {
        if (prevActiveRef.current && !active) {
            cellRef.current?.blur();
        }
        prevActiveRef.current = active;
    }, [active]);

    const handleCellClick = useCallback(() => {
        if (!active && !disabled) {
            onRecord();
        }
    }, [active, disabled, onRecord]);

    const handleBlur = useCallback(
        (e: React.FocusEvent) => {
            if (!active) return;
            // 焦点移到格子内部元素（如取消按钮）时不退出
            if (cellRef.current?.contains(e.relatedTarget as Node)) return;
            onCancel();
        },
        [active, onCancel],
    );

    const handleClearClick = useCallback(
        (e: React.MouseEvent) => {
            e.stopPropagation();
            onClear();
        },
        [onClear],
    );

    const handleCancelClick = useCallback(
        (e: React.MouseEvent) => {
            e.stopPropagation();
            onCancel();
        },
        [onCancel],
    );

    const handleKeyDown = useCallback(
        (e: React.KeyboardEvent) => {
            const isActivation =
                (e.key === 'Enter' || e.key === ' ') &&
                !e.ctrlKey &&
                !e.altKey &&
                !e.metaKey &&
                !e.shiftKey;
            // 子按钮自己激活，不能冒泡触发录制或应用内播放动作。
            if (e.target !== e.currentTarget) {
                if (isActivation) e.stopPropagation();
                return;
            }
            if (!active && !disabled && isActivation) {
                e.preventDefault();
                e.stopPropagation();
                onRecord();
            }
        },
        [active, disabled, onRecord],
    );

    return (
        <div
            ref={cellRef}
            role="button"
            tabIndex={disabled ? -1 : 0}
            className={cn(
                'p-setting__shortcut-cell',
                active && 'is-active',
                disabled && 'is-disabled',
                (error || status?.tone === 'error') && 'is-error',
            )}
            onClick={handleCellClick}
            onKeyDown={handleKeyDown}
            onBlur={handleBlur}
        >
            <div className="p-setting__shortcut-main">
                <div className="p-setting__shortcut-meta">
                    <div className="p-setting__shortcut-scope">{label}</div>
                    {!active && status && (
                        <span className={cn('p-setting__shortcut-status', `is-${status.tone}`)}>
                            {status.text}
                        </span>
                    )}
                </div>
                <div className="p-setting__shortcut-value">
                    {active
                        ? starting
                            ? t('settings.shortcut.starting_hint')
                            : t('settings.shortcut.recording_hint')
                        : value || t('settings.shortcut.not_set')}
                </div>
                {active && error && (
                    <div className="p-setting__shortcut-error" role="alert">
                        {error}
                    </div>
                )}
            </div>
            {active && (
                <button
                    type="button"
                    className="p-setting__shortcut-action-btn"
                    onClick={handleCancelClick}
                >
                    {t('common.cancel')}
                </button>
            )}
            {!active && value && (
                <button
                    type="button"
                    className="p-setting__shortcut-action-btn"
                    disabled={disabled}
                    onClick={handleClearClick}
                >
                    {t('settings.shortcut.clear_binding')}
                </button>
            )}
        </div>
    );
}
