import { useSyncExternalStore } from 'react';
import { tauriInvoke } from '@infra/tauriBridge/ipc';
import pluginManager from '@infra/pluginManager/renderer';
import { matchesPluginPlatform } from '@infra/pluginManager/common/mediaUtil';
import downloadManager from '@infra/downloadManager/renderer';
import { showToast } from '@renderer/mainWindow/components/ui/Toast';
import i18n from '@infra/i18n/renderer';
import { lxDownloadMusic } from './common/lxDownload';
import { KugouConceptService } from './common/service';
import type {
    IKugouAccountState,
    IKugouHttpRequest,
    IKugouHttpResponse,
    IKugouPreferenceStore,
    IKugouSession,
    IKugouSessionStore,
    IKugouTransport,
    KugouPlaybackQuality,
} from './common/types';

interface IKugouHttpPayload {
    statusCode?: number;
    headers?: Record<string, string>;
    body?: string;
    bytes?: number[];
}

const transport: IKugouTransport = async (
    request: IKugouHttpRequest,
): Promise<IKugouHttpResponse> => {
    try {
        const response = await tauriInvoke<IKugouHttpPayload | null>('http_request', {
            url: request.url,
            options: {
                method: request.method,
                headers: request.headers,
                body: request.body,
                timeout: request.timeoutMs,
                responseType: 'arraybuffer',
                followRedirects: false,
            },
        });
        if (!response || typeof response.statusCode !== 'number') {
            throw new Error('invalid-response');
        }
        return {
            statusCode: response.statusCode,
            headers: response.headers ?? {},
            body: response.body,
            bytes: response.bytes,
        };
    } catch (error) {
        const message =
            typeof error === 'string' ? error : String((error as Error)?.message ?? error ?? '');
        const normalized = message.toLowerCase();
        if (normalized.includes('timeout')) throw new Error('timeout');
        throw new Error(normalized || 'network');
    }
};

const sessionStore: IKugouSessionStore = {
    async read(): Promise<Partial<IKugouSession> | null> {
        try {
            const value = await tauriInvoke<unknown>('kugou_session_read');
            return value && typeof value === 'object' ? (value as Partial<IKugouSession>) : null;
        } catch {
            return null;
        }
    },
    async write(session: IKugouSession): Promise<void> {
        await tauriInvoke('kugou_session_write', { session });
    },
    async clear(): Promise<void> {
        await tauriInvoke('kugou_session_clear');
    },
};

const PREF_PREFIX = 'anhe.kugou.';
const preferenceStore: IKugouPreferenceStore = {
    get(key: string): string | null {
        try {
            return window.localStorage.getItem(PREF_PREFIX + key);
        } catch {
            return null;
        }
    },
    set(key: string, value: string | null): void {
        try {
            if (value === null) window.localStorage.removeItem(PREF_PREFIX + key);
            else window.localStorage.setItem(PREF_PREFIX + key, value);
        } catch {
            // 本地偏好写入失败不阻断播放与账号流程。
        }
    },
};

export const kugouConcept = new KugouConceptService({
    transport,
    sessionStore,
    preferenceStore,
});

export function useKugouAccountState(): IKugouAccountState {
    return useSyncExternalStore(
        (listener) => kugouConcept.subscribe(listener),
        () => kugouConcept.getState(),
        () => kugouConcept.getState(),
    );
}

export async function downloadConceptSongWithLx(
    song: IMusic.IMusicItem,
    quality?: IMusic.IQualityKey,
): Promise<boolean> {
    try {
        const plugin = pluginManager
            .getSortedSupportedPlugin('getMediaSource')
            .find((item) => matchesPluginPlatform(item, 'kg'));
        if (!plugin) {
            showToast(i18n.t('kugou.lx_download_plugin_missing'), { type: 'warn' });
            return false;
        }
        const musicItem = lxDownloadMusic(song);
        await downloadManager.addTask({
            musicItem,
            quality: quality ?? 'standard',
        });
        showToast(i18n.t('kugou.lx_download_added'), { type: 'info' });
        return true;
    } catch (error) {
        showToast((error as Error)?.message || i18n.t('kugou.lx_download_failed'), {
            type: 'warn',
        });
        return false;
    }
}

export async function setKugouPlaybackQuality(quality: KugouPlaybackQuality): Promise<void> {
    await kugouConcept.setPlaybackQuality(quality);
}

let foregroundTimer: ReturnType<typeof setInterval> | null = null;

if (typeof window !== 'undefined') {
    void kugouConcept.initialize();
    if (!foregroundTimer) {
        foregroundTimer = setInterval(() => kugouConcept.onForeground(), 12 * 60 * 60 * 1000);
    }
    window.addEventListener('focus', () => kugouConcept.onForeground());
}

export default kugouConcept;
