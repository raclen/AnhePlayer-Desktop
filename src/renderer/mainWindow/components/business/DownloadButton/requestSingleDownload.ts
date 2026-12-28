import { LOCAL_PLUGIN_NAME } from '@common/constant';
import { compositeKey } from '@common/mediaKey';
import { isRadioMedia } from '@common/radioBrowser';
import { safeParse } from '@common/safeSerialize';
import type { IDownloadTask, DownloadQualityPlan } from '@appTypes/infra/downloadManager';
import type { IMusicItemSlim } from '@appTypes/infra/musicSheet';
import downloadManager from '@infra/downloadManager/renderer';
import i18n from '@infra/i18n/renderer';
import { KUGOU_CONCEPT_SOURCE } from '@infra/kugouAccount/common/types';
import { showModal } from '../../ui/Modal/modalManager';
import { showToast } from '../../ui/Toast';

const pending = new Set<string>();

function showDownloadError(error: unknown) {
    showToast(error instanceof Error ? error.message : i18n.t('download.failed'), { type: 'warn' });
}

function showQualityUnavailable() {
    showToast(i18n.t('download.no_selectable_quality'), { type: 'warn' });
}

function showQualityPicker(
    plan: Extract<DownloadQualityPlan, { kind: 'selectable' }>,
    task?: IDownloadTask,
) {
    showModal('DownloadQualityModal', {
        songTitle: plan.musicItem.title,
        options: plan.options,
        reselect: !!task,
        onSelect: async (quality) => {
            const options = { quality, sourceHash: plan.sourceHash, strictQuality: true };
            if (task) {
                await downloadManager.retryTaskWithOptions(task.id, options);
            } else {
                await downloadManager.addTask({ musicItem: plan.musicItem, ...options });
            }
        },
    });
}

export async function requestSingleDownload(musicItem: IMusic.IMusicItem | IMusicItemSlim) {
    if (
        musicItem.platform === LOCAL_PLUGIN_NAME ||
        musicItem.platform === KUGOU_CONCEPT_SOURCE ||
        isRadioMedia(musicItem) ||
        downloadManager.isDownloaded(musicItem)
    )
        return;

    const key = compositeKey(musicItem.platform, String(musicItem.id));
    if (pending.has(key)) return;
    pending.add(key);
    try {
        const status = downloadManager.getActiveTaskStatus(key);
        if (status === 'error') {
            await downloadManager.retryByMusicItem(musicItem);
            return;
        }
        if (status) return;
        const plan = await downloadManager.planDownloadQuality(musicItem);
        if (downloadManager.getActiveTaskStatus(key) || downloadManager.isDownloaded(musicItem))
            return;
        if (plan.kind === 'automatic') await downloadManager.addTask({ musicItem });
        else if (plan.kind === 'selectable') showQualityPicker(plan);
        else showQualityUnavailable();
    } catch (error) {
        showDownloadError(error);
    } finally {
        pending.delete(key);
    }
}

export async function requestDownloadQualityRetry(task: IDownloadTask) {
    const musicItem = safeParse<IMusic.IMusicItem>(task.musicItemRaw ?? '');
    if (
        !musicItem ||
        musicItem.platform !== task.platform ||
        String(musicItem.id) !== task.musicId
    ) {
        showQualityUnavailable();
        return;
    }
    const key = compositeKey(task.platform, task.musicId);
    if (pending.has(key)) return;
    pending.add(key);
    try {
        const plan = await downloadManager.planDownloadQuality(musicItem);
        if (downloadManager.getActiveTaskStatus(key) !== 'error') return;
        if (plan.kind === 'selectable') showQualityPicker(plan, task);
        else showQualityUnavailable();
    } catch (error) {
        showDownloadError(error);
    } finally {
        pending.delete(key);
    }
}
