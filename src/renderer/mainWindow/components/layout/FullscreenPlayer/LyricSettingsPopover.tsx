// ============================================================================
// LyricSettingsPopover — 歌词设置气泡面板
// ============================================================================
//
// 绝对定位气泡，包含字号、行间距、歌词偏移与音乐标签编辑入口。

import { useCallback, useRef, useEffect, useState, memo, type RefObject } from 'react';
import { Tags, Unlink } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../ui/Button';
import { useAssociatedLyric, useCurrentMusic } from '@renderer/mainWindow/core/trackPlayer/hooks';
import trackPlayer from '@renderer/mainWindow/core/trackPlayer';
import { showModal } from '../../ui/Modal/modalManager';
import { showToast } from '../../ui/Toast';
import mediaMeta from '@infra/mediaMeta/renderer';
import { lyricLayoutScales, type LyricLayoutScale } from './useLyricLayoutScale';
import type { PlayerBackgroundMode } from '@renderer/common/kvStore';

interface LyricSettingsPopoverProps {
    /** 是否打开 */
    open: boolean;
    /** 请求关闭 */
    onClose: () => void;
    /** 触发按钮的 ref，外部点击判断时需排除 */
    triggerRef: RefObject<HTMLButtonElement | null>;
    fontScale: number;
    onFontScaleChange: (scale: number) => void;
    lineSpacing: number;
    onLineSpacingChange: (scale: number) => void;
    backgroundMode: PlayerBackgroundMode;
    onBackgroundModeChange: (mode: PlayerBackgroundMode) => void;
}

const BACKGROUND_MODES = [
    ['theme', 'playback.background_theme'],
    ['dark', 'playback.background_dark'],
    ['light', 'playback.background_light'],
    ['cover', 'playback.background_cover'],
] as const satisfies ReadonlyArray<[PlayerBackgroundMode, string]>;

function LyricScaleControl({
    name,
    label,
    value,
    onChange,
}: {
    name: LyricLayoutScale;
    label: string;
    value: number;
    onChange: (scale: number) => void;
}) {
    const { t } = useTranslation();
    const { min, max } = lyricLayoutScales[name];
    const percent = `${Math.round(value * 100)}%`;
    const resetLabel = t('lyric.reset_scale', { label });

    return (
        <div className="l-fullscreen-player__settings-section">
            <div className="l-fullscreen-player__settings-row">
                <span className="l-fullscreen-player__settings-label">{label}</span>
                <button
                    type="button"
                    className="l-fullscreen-player__settings-reset"
                    title={resetLabel}
                    aria-label={resetLabel}
                    onClick={() => onChange(1)}
                    disabled={value === 1}
                >
                    {percent}
                </button>
            </div>
            <input
                type="range"
                aria-label={label}
                aria-valuetext={percent}
                min={min}
                max={max}
                step={0.05}
                value={value}
                onChange={(event) => onChange(event.currentTarget.valueAsNumber)}
                className="l-fullscreen-player__settings-slider"
            />
        </div>
    );
}

export default memo(function LyricSettingsPopover({
    open,
    onClose,
    triggerRef,
    fontScale,
    onFontScaleChange,
    lineSpacing,
    onLineSpacingChange,
    backgroundMode,
    onBackgroundModeChange,
}: LyricSettingsPopoverProps) {
    const { t } = useTranslation();
    const associatedLyric = useAssociatedLyric();
    const currentMusic = useCurrentMusic();
    const panelRef = useRef<HTMLDivElement>(null);

    // 歌词偏移状态
    const [lyricOffset, setLyricOffset] = useState(() => trackPlayer.getLyricOffset());

    // 面板打开时同步偏移值（防止关闭后复用旧 state）
    useEffect(() => {
        if (open) {
            setLyricOffset(trackPlayer.getLyricOffset());
        }
    }, [open]);

    // 点击外部关闭
    useEffect(() => {
        if (!open) return;

        const handler = (e: MouseEvent) => {
            const target = e.target as Node;
            if (
                panelRef.current &&
                !panelRef.current.contains(target) &&
                !triggerRef.current?.contains(target)
            ) {
                onClose();
            }
        };

        // 延迟绑定，避免打开面板的点击事件立即触发关闭
        const timer = setTimeout(() => {
            document.addEventListener('mousedown', handler);
        }, 0);

        return () => {
            clearTimeout(timer);
            document.removeEventListener('mousedown', handler);
        };
    }, [open, onClose, triggerRef]);

    /** 歌词偏移变化 */
    const handleLyricOffsetChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
        const val = Number(e.target.value);
        setLyricOffset(val);
        trackPlayer.setLyricOffset(val);
    }, []);

    /** 重置歌词偏移 */
    const handleResetOffset = useCallback(() => {
        setLyricOffset(0);
        trackPlayer.setLyricOffset(0);
    }, []);

    /** 打开统一音乐标签编辑器 */
    const handleOpenTagEditor = useCallback(() => {
        if (!currentMusic) return;
        onClose();
        showModal('MusicTagEditorModal', {
            musicItem: currentMusic as IMusic.IMusicItem,
        });
    }, [currentMusic, onClose]);

    /** 取消关联歌词 */
    const handleUnlinkLyric = useCallback(async () => {
        if (!currentMusic) return;
        await mediaMeta.setMeta(currentMusic.platform, String(currentMusic.id), {
            associatedLyric: null,
        });
        await trackPlayer.refreshLyric();
        showToast(t('lyric.unlinked'));
    }, [currentMusic]);

    if (!open) return null;

    return (
        <div ref={panelRef} className="l-fullscreen-player__settings">
            <div className="l-fullscreen-player__settings-title">
                {t('playback.player_settings')}
            </div>

            <div className="l-fullscreen-player__settings-section">
                <div className="l-fullscreen-player__settings-label">
                    {t('playback.background_mode')}
                </div>
                <div
                    className="l-fullscreen-player__settings-btn-group"
                    role="group"
                    aria-label={t('playback.background_mode')}
                >
                    {BACKGROUND_MODES.map(([mode, label]) => (
                        <Button
                            key={mode}
                            type="button"
                            size="sm"
                            variant={backgroundMode === mode ? 'primary' : 'secondary'}
                            className="l-fullscreen-player__settings-btn"
                            aria-pressed={backgroundMode === mode}
                            onClick={() => onBackgroundModeChange(mode)}
                        >
                            {t(label)}
                        </Button>
                    ))}
                </div>
            </div>

            <LyricScaleControl
                name="fontSize"
                label={t('lyric.font_scale')}
                value={fontScale}
                onChange={onFontScaleChange}
            />
            <LyricScaleControl
                name="lineSpacing"
                label={t('lyric.line_spacing')}
                value={lineSpacing}
                onChange={onLineSpacingChange}
            />

            {/* 歌词进度偏移 */}
            <div className="l-fullscreen-player__settings-section">
                <div className="l-fullscreen-player__settings-row">
                    <span className="l-fullscreen-player__settings-label">
                        {t('lyric.lyric_offset')}
                    </span>
                    <button
                        type="button"
                        className="l-fullscreen-player__settings-reset"
                        onClick={handleResetOffset}
                        disabled={lyricOffset === 0}
                    >
                        {lyricOffset === 0
                            ? t('lyric.no_offset')
                            : `${lyricOffset > 0 ? '+' : ''}${lyricOffset.toFixed(1)}s`}
                    </button>
                </div>
                <input
                    type="range"
                    min="-5"
                    max="5"
                    step="0.5"
                    value={lyricOffset}
                    onChange={handleLyricOffsetChange}
                    className="l-fullscreen-player__settings-slider"
                />
            </div>

            {/* 更多操作 */}
            <div className="l-fullscreen-player__settings-section">
                <div className="l-fullscreen-player__settings-label">{t('lyric.more_actions')}</div>
                <Button
                    variant="secondary"
                    size="sm"
                    icon={<Tags size={14} />}
                    className="l-fullscreen-player__settings-action"
                    onClick={handleOpenTagEditor}
                >
                    {t('music_tag.editor')}
                </Button>
            </div>
            {/* 关联歌词来源 */}
            {associatedLyric && (
                <div className="l-fullscreen-player__settings-section l-fullscreen-player__settings-section--bordered">
                    <div className="l-fullscreen-player__settings-associated-info">
                        {t('lyric.source_info', {
                            platform: associatedLyric.platform,
                            title: associatedLyric.title,
                            artist: associatedLyric.artist ? ` - ${associatedLyric.artist}` : '',
                        })}
                    </div>
                    <Button
                        variant="secondary"
                        size="sm"
                        icon={<Unlink size={14} />}
                        className="l-fullscreen-player__settings-action"
                        onClick={handleUnlinkLyric}
                    >
                        {t('lyric.unlink')}
                    </Button>
                </div>
            )}
        </div>
    );
});
