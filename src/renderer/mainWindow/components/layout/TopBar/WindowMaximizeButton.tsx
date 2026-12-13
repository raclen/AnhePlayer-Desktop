import { Copy, Square } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import systemUtil from '@infra/systemUtil/renderer';
import { useMainWindowMaximized } from '../../../core/windowChrome';

export default function WindowMaximizeButton({ className }: { className: string }) {
    const { t } = useTranslation();
    const maximized = useMainWindowMaximized();
    const label = t(maximized ? 'app.restore_window' : 'app.maximize');

    return (
        <button
            className={className}
            type="button"
            title={label}
            aria-label={label}
            onClick={() => systemUtil.toggleMaximize()}
        >
            {maximized ? (
                <Copy size={12} strokeWidth={1.5} aria-hidden="true" />
            ) : (
                <Square size={10} strokeWidth={1.5} aria-hidden="true" />
            )}
        </button>
    );
}
