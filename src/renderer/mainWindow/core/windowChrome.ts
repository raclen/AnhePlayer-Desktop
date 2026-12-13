// ============================================================================
// windowChrome — 主窗口外观状态同步
// ============================================================================
//
// 主窗口是透明窗口 + CSS 圆角（见 global.scss / App.scss）。
// 复用 Rust 侧广播的 `main-window-chrome` 事件，同步 CSS 圆角和窗口按钮状态。

import { atom, getDefaultStore, useAtomValue } from 'jotai';
import { tauriInvoke, tauriListen } from '@infra/tauriBridge/ipc';

interface MainWindowChromePayload {
    maximized?: boolean;
    fullscreen?: boolean;
}

const store = getDefaultStore();
const mainWindowMaximizedAtom = atom(false);

export function useMainWindowMaximized(): boolean {
    return useAtomValue(mainWindowMaximizedAtom);
}

function applyWindowChrome(payload?: MainWindowChromePayload | null): void {
    const maximized = Boolean(payload?.maximized);
    const fullscreen = Boolean(payload?.fullscreen);
    document.documentElement.classList.toggle('is-maximized', maximized || fullscreen);
    // 原生全屏会收起交通灯，不能与仍保留标题栏的最大化状态混用。
    document.documentElement.classList.toggle('is-fullscreen', fullscreen);
    store.set(mainWindowMaximizedAtom, maximized);
}

/** 订阅主窗口最大化 / 全屏状态，同步圆角和窗口控件。 */
export function setupWindowChrome(): void {
    let receivedLiveEvent = false;

    tauriListen<MainWindowChromePayload>('main-window-chrome', (payload) => {
        receivedLiveEvent = true;
        applyWindowChrome(payload);
    })
        .catch((err) => {
            console.error('[windowChrome] 订阅窗口状态失败:', err);
        })
        // 先完成订阅再读取初始状态，避免两者之间漏掉窗口变化。
        .then(() => tauriInvoke<MainWindowChromePayload>('get_main_window_chrome'))
        .then((payload) => {
            if (!receivedLiveEvent && payload) {
                applyWindowChrome(payload);
            }
        })
        .catch(() => {});
}
