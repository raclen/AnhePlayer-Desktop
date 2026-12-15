import { readLxUpdateUrl, type LxPluginUpdateNotice } from '@infra/pluginManager/common/lxRuntime';
import pluginManager from '@infra/pluginManager/renderer';
import { syncKV } from '@renderer/common/kvStore';
import { showModal } from '@renderer/mainWindow/components/ui/Modal/modalManager';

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

    const shouldPopup =
        pluginManager.isSourceEnabled(safeNotice.sourceHash) && !isUpdateAlertDismissed(safeNotice);

    pluginManager.recordPluginUpdateAlert(safeNotice, { enqueue: shouldPopup });
    if (shouldPopup) {
        showModal('PluginUpdateAlertModal');
    }
}
