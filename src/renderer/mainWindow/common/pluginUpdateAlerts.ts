import { readLxUpdateUrl, type LxPluginUpdateNotice } from '@infra/pluginManager/common/lxRuntime';
import pluginManager from '@infra/pluginManager/renderer';
import { showModal } from '@renderer/mainWindow/components/ui/Modal/modalManager';
import { syncKV } from '@renderer/common/kvStore';

/** 本次运行内已经弹过提示的更新指纹，避免同一次更新重复打断用户。 */
const promptedUpdateAlerts = new Set<string>();

export function getUpdateAlertFingerprint(
    notice: Pick<LxPluginUpdateNotice, 'log' | 'updateUrl'>,
): string {
    return `${notice.log}\n${notice.updateUrl ?? ''}`;
}

export function isUpdateAlertDismissed(notice: LxPluginUpdateNotice): boolean {
    const dismissed = syncKV.get('plugin.dismissedUpdateAlerts');
    if (!dismissed || typeof dismissed !== 'object') return false;
    return dismissed[notice.sourceHash] === getUpdateAlertFingerprint(notice);
}

export function setUpdateAlertDismissed(notice: LxPluginUpdateNotice, dismissed: boolean): void {
    const current = syncKV.get('plugin.dismissedUpdateAlerts');
    const next: Record<string, string> =
        current && typeof current === 'object' ? { ...current } : {};

    if (dismissed) {
        next[notice.sourceHash] = getUpdateAlertFingerprint(notice);
    } else {
        delete next[notice.sourceHash];
    }

    if (Object.keys(next).length === 0) {
        syncKV.remove('plugin.dismissedUpdateAlerts');
    } else {
        syncKV.set('plugin.dismissedUpdateAlerts', next);
    }
}

export function clearDismissedUpdateAlert(sourceHash: string): void {
    const current = syncKV.get('plugin.dismissedUpdateAlerts');
    if (
        !current ||
        typeof current !== 'object' ||
        !Object.prototype.hasOwnProperty.call(current, sourceHash)
    ) {
        return;
    }
    const next = { ...current };
    delete next[sourceHash];
    if (Object.keys(next).length === 0) {
        syncKV.remove('plugin.dismissedUpdateAlerts');
    } else {
        syncKV.set('plugin.dismissedUpdateAlerts', next);
    }
}

export function handleIncomingPluginUpdateAlert(notice: LxPluginUpdateNotice): void {
    const safeNotice: LxPluginUpdateNotice = {
        ...notice,
        updateUrl: notice.updateUrl ? readLxUpdateUrl(notice.updateUrl) : undefined,
    };

    const activeSourceHash = pluginManager.getActiveSourceHash();
    const promptKey = `${safeNotice.sourceHash}\n${getUpdateAlertFingerprint(safeNotice)}`;
    // 仅当前正在使用的音源、且该版本未勾选「忽略」时才自动弹出更新提示；
    // 其余音源仍记录到管理页的状态中，由用户点击提示图标查看。
    const shouldPrompt =
        Boolean(activeSourceHash) &&
        safeNotice.sourceHash === activeSourceHash &&
        pluginManager.isSourceEnabled(safeNotice.sourceHash) &&
        !isUpdateAlertDismissed(safeNotice) &&
        !promptedUpdateAlerts.has(promptKey);

    pluginManager.recordPluginUpdateAlert(safeNotice, { enqueue: shouldPrompt });
    if (shouldPrompt) {
        promptedUpdateAlerts.add(promptKey);
        showModal('PluginUpdateAlertModal', {});
    }
}
