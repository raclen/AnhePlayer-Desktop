import { useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import formatFileSize from '@common/formatFileSize';
import type { DownloadQualityOption } from '@infra/downloadManager/common/downloadQuality';
import { Button } from '../../../ui/Button';
import Modal from '../../../ui/Modal';
import { showToast } from '../../../ui/Toast';
import './index.scss';

interface DownloadQualityModalProps {
    close: () => void;
    songTitle: string;
    options: DownloadQualityOption[];
    reselect: boolean;
    onSelect: (quality: IMusic.IQualityKey) => Promise<void>;
}

export default function DownloadQualityModal({
    close,
    songTitle,
    options,
    reselect,
    onSelect,
}: DownloadQualityModalProps) {
    const { t } = useTranslation();
    const submitting = useRef(false);
    const [busy, setBusy] = useState(false);

    const select = async (quality: IMusic.IQualityKey) => {
        if (submitting.current) return;
        submitting.current = true;
        setBusy(true);
        try {
            await onSelect(quality);
            close();
        } catch (error) {
            showToast(error instanceof Error ? error.message : t('download.failed'), {
                type: 'warn',
            });
        } finally {
            submitting.current = false;
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={() => {
                if (!submitting.current) close();
            }}
            title={t(
                reselect ? 'download.reselect_quality_title' : 'download.select_quality_title',
            )}
            subtitle={songTitle}
            size="sm"
            closeOnBackdrop={!busy}
            closeOnEscape={!busy}
            closable={!busy}
            footer={
                <Button type="button" variant="secondary" onClick={close} disabled={busy}>
                    {t('common.cancel')}
                </Button>
            }
        >
            <div className="download-quality-modal" aria-busy={busy}>
                {options.map(({ quality, size }) => (
                    <button
                        type="button"
                        className="download-quality-modal__option"
                        key={quality}
                        onClick={() => void select(quality)}
                        disabled={busy}
                    >
                        <span className="download-quality-modal__label">
                            {t(`quality.${quality}`)}
                        </span>
                        {size != null && (
                            <span className="download-quality-modal__size">
                                {typeof size === 'number' ? formatFileSize(size) : size}
                            </span>
                        )}
                        <ChevronRight
                            size={16}
                            className="download-quality-modal__icon"
                            aria-hidden
                        />
                    </button>
                ))}
            </div>
        </Modal>
    );
}
