import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, ExternalLink, FolderOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import Modal from '@renderer/mainWindow/components/ui/Modal';
import { Button } from '@renderer/mainWindow/components/ui/Button';
import { CheckboxGroup } from '@renderer/mainWindow/components/ui/CheckboxGroup';
import { showToast } from '@renderer/mainWindow/components/ui/Toast';
import pluginManager from '@infra/pluginManager/renderer';
import {
    usePluginUpdateAlertQueue,
    usePluginUpdateAlerts,
} from '@infra/pluginManager/renderer/hooks';
import { readLxUpdateUrl } from '@infra/pluginManager/common/lxRuntime';
import systemUtil from '@infra/systemUtil/renderer';
import {
    clearDismissedUpdateAlert,
    isUpdateAlertDismissed,
    setUpdateAlertDismissed,
} from '@renderer/mainWindow/common/pluginUpdateAlerts';
import './index.scss';

export interface PluginUpdateAlertModalProps {
    close: () => void;
    /** 指定展示某个音源的更新提示；不传时按启动/运行期间收到的更新队列依次展示。 */
    sourceHash?: string;
}

/**
 * PluginUpdateAlertModal — 音源更新提示弹窗（对齐落雪音乐交互）
 *
 * 展示第三方音源发出的纯文本更新说明与下载链接：
 * - 点击「前往下载」使用系统浏览器打开链接，由用户人工下载新版脚本；
 * - 点击「选择文件替换」选择本地 .js 脚本，原位替换当前音源并保留配置与回退备份。
 */
export default function PluginUpdateAlertModal({ close, sourceHash }: PluginUpdateAlertModalProps) {
    const { t } = useTranslation();
    const alerts = usePluginUpdateAlerts();
    const queue = usePluginUpdateAlertQueue();
    const activeHash = sourceHash ?? queue[0];
    const notice = activeHash ? alerts[activeHash] : undefined;

    const [replacing, setReplacing] = useState(false);
    const [error, setError] = useState('');
    const [dismissChecked, setDismissChecked] = useState(false);
    const workingRef = useRef(false);

    useEffect(() => {
        if (!notice) {
            close();
            return;
        }
        setError('');
        setDismissChecked(isUpdateAlertDismissed(notice));
    }, [notice, close]);

    const advanceOrClose = useCallback(() => {
        if (workingRef.current) return;
        if (sourceHash) {
            pluginManager.removePluginUpdateAlertFromQueue(sourceHash);
            close();
            return;
        }
        if (activeHash) {
            const remaining = queue.filter((item) => item !== activeHash);
            pluginManager.removePluginUpdateAlertFromQueue(activeHash);
            if (remaining.length === 0) {
                close();
            }
            return;
        }
        close();
    }, [activeHash, close, queue, sourceHash]);

    const handleDismissChange = useCallback(
        (values: string[]) => {
            if (!notice) return;
            const checked = values.includes('dismiss');
            setDismissChecked(checked);
            setUpdateAlertDismissed(notice, checked);
        },
        [notice],
    );

    const safeUpdateUrl = notice?.updateUrl ? readLxUpdateUrl(notice.updateUrl) : undefined;

    const handleOpenDownload = useCallback(() => {
        if (!safeUpdateUrl) return;
        systemUtil.openExternal(safeUpdateUrl);
    }, [safeUpdateUrl]);

    const handleCopyUrl = useCallback(async () => {
        if (!safeUpdateUrl) return;
        try {
            await navigator.clipboard.writeText(safeUpdateUrl);
            showToast(t('plugin.update_url_copied'));
        } catch {
            showToast(t('plugin.update_url_copy_failed'), { type: 'warn' });
        }
    }, [safeUpdateUrl, t]);

    const handleReplaceFromFile = useCallback(async () => {
        if (!notice || workingRef.current) return;

        let filePath: string | undefined;
        try {
            const picked = await systemUtil.showOpenDialog({
                title: t('plugin.choose_replace_script'),
                buttonLabel: t('plugin.replace_action'),
                filters: [
                    {
                        extensions: ['js'],
                        name: t('plugin.anhe_player_plugin'),
                    },
                ],
                properties: ['openFile'],
            });
            if (picked.canceled || !picked.filePaths.length) return;
            filePath = picked.filePaths[0];
        } catch (err: any) {
            setError(err?.message ?? t('plugin.replace_failed_generic'));
            return;
        }

        workingRef.current = true;
        setReplacing(true);
        setError('');
        try {
            const result = await pluginManager.replacePlugin(notice.sourceHash, filePath);
            if (result.success) {
                clearDismissedUpdateAlert(notice.sourceHash);
                const displayName = result.sourceName || notice.sourceName;
                showToast(
                    result.version
                        ? t('plugin.replace_success_version', {
                              name: displayName,
                              version: result.version.replace(/^v/i, ''),
                          })
                        : t('plugin.replace_success', { name: displayName }),
                );
                workingRef.current = false;
                setReplacing(false);
                if (sourceHash) {
                    close();
                } else {
                    const remaining = queue.filter((item) => item !== notice.sourceHash);
                    if (remaining.length === 0) close();
                }
                return;
            }
            setError(result.message ?? t('plugin.replace_failed_generic'));
        } catch (err: any) {
            setError(err?.message ?? t('plugin.replace_failed_generic'));
        } finally {
            workingRef.current = false;
            setReplacing(false);
        }
    }, [close, notice, queue, sourceHash, t]);

    if (!notice) return null;

    const displayName = notice.sourceName || t('plugin.unknown_source');
    const remainingCount = !sourceHash ? Math.max(0, queue.length - 1) : 0;
    const subtitleParts: string[] = [];
    if (notice.version) {
        subtitleParts.push(
            t('plugin.update_alert_current_version', {
                version: notice.version.replace(/^v/i, ''),
            }),
        );
    }
    if (remainingCount > 0) {
        subtitleParts.push(t('plugin.update_alert_remaining', { count: remainingCount }));
    }

    return (
        <Modal
            open
            onClose={advanceOrClose}
            title={t('plugin.update_alert_title', { name: displayName })}
            subtitle={subtitleParts.length > 0 ? subtitleParts.join(' · ') : undefined}
            size="md"
            closable={!replacing}
            closeOnBackdrop={!replacing}
            closeOnEscape={!replacing}
            footer={
                <div className="plugin-modal__update-footer">
                    <CheckboxGroup
                        value={dismissChecked ? ['dismiss'] : []}
                        options={[{ value: 'dismiss', label: t('plugin.update_alert_dismiss') }]}
                        onChange={handleDismissChange}
                        disabled={replacing}
                    />
                    <div className="plugin-modal__footer-actions">
                        <Button variant="secondary" onClick={advanceOrClose} disabled={replacing}>
                            {t('common.close')}
                        </Button>
                        <Button
                            variant={safeUpdateUrl ? 'secondary' : 'primary'}
                            icon={<FolderOpen size={15} />}
                            loading={replacing}
                            onClick={handleReplaceFromFile}
                        >
                            {t('plugin.replace_with_file')}
                        </Button>
                        {safeUpdateUrl && (
                            <Button
                                variant="primary"
                                icon={<ExternalLink size={15} />}
                                disabled={replacing}
                                onClick={handleOpenDownload}
                            >
                                {t('plugin.open_download_url')}
                            </Button>
                        )}
                    </div>
                </div>
            }
        >
            <div className="plugin-modal__update-alert">
                <div className="plugin-modal__update-log">{notice.log}</div>

                {safeUpdateUrl && (
                    <div className="plugin-modal__update-url-box">
                        <span className="plugin-modal__update-url-label">
                            {t('plugin.update_url_label')}
                        </span>
                        <div className="plugin-modal__update-url-row">
                            <span className="plugin-modal__update-url-text" title={safeUpdateUrl}>
                                {safeUpdateUrl}
                            </span>
                            <Button
                                variant="ghost"
                                size="sm"
                                icon={<Copy size={14} />}
                                onClick={handleCopyUrl}
                                aria-label={t('plugin.copy_update_url')}
                            >
                                {t('plugin.copy_update_url')}
                            </Button>
                        </div>
                    </div>
                )}

                <p className="plugin-modal__muted-text">
                    {safeUpdateUrl
                        ? t('plugin.update_alert_hint_with_url')
                        : t('plugin.update_alert_hint_without_url')}
                </p>

                {error && (
                    <div className="plugin-modal__update-error" role="alert">
                        {error}
                    </div>
                )}
            </div>
        </Modal>
    );
}
