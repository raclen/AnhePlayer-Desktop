import { memo, useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@common/cn';
import type { PlayerBackgroundMode } from '@renderer/common/kvStore';
import './PlayerBackgroundPicker.scss';

const MODE_LABELS = {
    theme: 'playback.background_theme',
    light: 'playback.background_light',
    dark: 'playback.background_dark',
    monet: 'playback.background_monet',
} as const;

type PresetMode = keyof typeof MODE_LABELS;

const PRESET_MODES = Object.keys(MODE_LABELS) as PresetMode[];

interface PlayerBackgroundPickerProps {
    value: PlayerBackgroundMode;
    customColor: string;
    onChange: (value: PlayerBackgroundMode, customColor?: string) => void;
}

export default memo(function PlayerBackgroundPicker({
    value,
    customColor,
    onChange,
}: PlayerBackgroundPickerProps) {
    const { t } = useTranslation();
    const [open, setOpen] = useState(false);
    const optionsId = useId();
    const anchorRef = useRef<HTMLDivElement>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        if (!open) return;
        const handleOutsidePress = (event: PointerEvent) => {
            if (event.target instanceof Node && !anchorRef.current?.contains(event.target)) {
                setOpen(false);
            }
        };
        document.addEventListener('pointerdown', handleOutsidePress, true);
        return () => document.removeEventListener('pointerdown', handleOutsidePress, true);
    }, [open]);

    function closeAndRestoreFocus() {
        setOpen(false);
        triggerRef.current?.focus();
    }

    return (
        <div
            ref={anchorRef}
            className="l-player-background-picker"
            onBlur={(event) => {
                // 原生取色弹窗可能让 relatedTarget 为 null；仅在焦点落到外部元素时收起。
                if (
                    event.relatedTarget &&
                    !event.currentTarget.contains(event.relatedTarget as Node)
                ) {
                    setOpen(false);
                }
            }}
            onKeyDown={(event) => {
                if (open && event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    closeAndRestoreFocus();
                } else if (
                    (event.key === ' ' || event.key === 'Enter') &&
                    !event.altKey &&
                    !event.ctrlKey &&
                    !event.metaKey &&
                    !event.shiftKey
                ) {
                    // 保留按钮原生激活，不让应用级快捷键同时触发播放操作。
                    event.stopPropagation();
                }
            }}
        >
            <button
                ref={triggerRef}
                className="l-player-background-picker__trigger"
                type="button"
                aria-haspopup="true"
                aria-expanded={open}
                aria-controls={optionsId}
                onClick={(event) => {
                    event.currentTarget.focus();
                    setOpen((previous) => !previous);
                }}
            >
                <span className="l-player-background-picker__trigger-swatch" aria-hidden="true" />
                {t('playback.background')}
                <ChevronDown size={14} aria-hidden="true" />
            </button>

            <div
                id={optionsId}
                className="l-player-background-picker__options"
                role="group"
                aria-label={t('playback.background')}
                hidden={!open}
            >
                {open && (
                    <>
                        {PRESET_MODES.map((mode) => (
                            <button
                                className="l-player-background-picker__option"
                                type="button"
                                key={mode}
                                aria-pressed={value === mode}
                                onClick={() => {
                                    onChange(mode);
                                    closeAndRestoreFocus();
                                }}
                            >
                                <span
                                    className={cn(
                                        'l-player-background-picker__swatch',
                                        `l-player-background-picker__swatch--${mode}`,
                                    )}
                                    aria-hidden="true"
                                />
                                <span className="l-player-background-picker__label">
                                    {t(MODE_LABELS[mode])}
                                </span>
                                {value === mode && <Check size={16} aria-hidden="true" />}
                            </button>
                        ))}

                        <div className="l-player-background-picker__divider" role="separator" />

                        <label
                            className={cn(
                                'l-player-background-picker__custom',
                                value === 'custom' && 'is-active',
                            )}
                        >
                            <span className="l-player-background-picker__label">
                                {t('playback.background_custom')}
                            </span>
                            <span className="l-player-background-picker__custom-value">
                                {customColor.toUpperCase()}
                            </span>
                            <input
                                className="l-player-background-picker__color-input"
                                type="color"
                                value={customColor}
                                aria-label={t('playback.background_custom')}
                                onClick={() => {
                                    if (value !== 'custom') onChange('custom');
                                }}
                                onChange={(event) => onChange('custom', event.currentTarget.value)}
                            />
                        </label>
                    </>
                )}
            </div>
        </div>
    );
});
