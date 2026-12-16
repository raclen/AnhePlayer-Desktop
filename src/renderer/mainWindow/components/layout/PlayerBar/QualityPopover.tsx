import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@common/cn';
import { LOCAL_PLUGIN_HASH, LOCAL_PLUGIN_NAME, QUALITY_KEYS } from '@common/constant';
import { isSameMedia } from '@common/mediaKey';
import { isRadioMedia } from '@common/radioBrowser';
import pluginManager from '@infra/pluginManager/renderer';
import {
    useActiveSourceHash,
    usePluginAvailability,
    usePluginMeta,
    usePlugins,
} from '@infra/pluginManager/renderer/hooks';
import { canReuseMusicId } from '@infra/pluginManager/common/mediaUtil';
import { useConfigValue } from '@renderer/common/hooks/useConfigValue';
import trackPlayer from '@renderer/mainWindow/core/trackPlayer';
import {
    useCurrentMusic,
    usePlaybackSource,
    useTrackQualityOverride,
} from '@renderer/mainWindow/core/trackPlayer/hooks';
import { currentMusicAtom, store } from '@renderer/mainWindow/core/trackPlayer/store';
import type { AudioStreamSpec } from '@renderer/mainWindow/core/trackPlayer/streamSpec';
import { showToast } from '../../ui/Toast';
import { formatSourcePlatform, getPlaybackPlatformLabel } from './sourcePlatformLabel';

const QUALITY_OPTIONS = [...QUALITY_KEYS].reverse();
const QUALITY_SPECS: Record<IMusic.IQualityKey, string> = {
    low: '128K',
    standard: '320K',
    high: 'FLAC',
    super: 'Hi-Res / 24Bit',
};

interface ISourceCandidate {
    hash: string;
    platformLabel: string;
    scriptName?: string;
    scriptHash: string;
    version?: string;
    /** 同一平台可直接复用原曲 ID；跨平台需要搜索同名歌曲 */
    sameCatalog: boolean;
}

const QualityPopover = memo(function QualityPopover() {
    const { t } = useTranslation();
    const current = useCurrentMusic();
    const source = usePlaybackSource();
    const override = useTrackQualityOverride();
    const plugins = usePlugins();
    const pluginMeta = usePluginMeta();
    const availability = usePluginAvailability();
    const activeSourceHash = useActiveSourceHash();
    const [defaultQuality, setDefaultQuality] = useConfigValue('playMusic.defaultQuality');
    const [scope, setScope] = useState<'track' | 'default'>('track');
    const [hovered, setHovered] = useState(false);
    const [pinned, setPinned] = useState(false);
    const [changing, setChanging] = useState(false);
    const [inspected, setInspected] = useState<{
        source: NonNullable<typeof source>;
        spec: AudioStreamSpec | null;
    } | null>(null);
    const anchor = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const panelId = useId();
    const open = hovered || pinned;
    const currentPlatform = current?.platform;
    const isLocal = currentPlatform === LOCAL_PLUGIN_NAME;
    const canSwitch = current != null && !isLocal && !isRadioMedia(current);
    const selected =
        scope === 'track' ? (override ?? source?.resolvedQuality) : (defaultQuality ?? 'standard');
    const spec = inspected?.source === source ? inspected.spec : null;

    // 手动换源候选：已启用、能取流的在线音源；同平台放在前面
    const sourceCandidates = useMemo<ISourceCandidate[]>(() => {
        if (!open || !canSwitch || currentPlatform == null) return [];
        // 原目录查找取决于已激活音源、插件列表和启用状态。
        const original = pluginManager.getPluginByPlatform(currentPlatform);
        return plugins
            .filter(
                (plugin) =>
                    plugin.hash !== LOCAL_PLUGIN_HASH &&
                    plugin.platform !== LOCAL_PLUGIN_NAME &&
                    plugin.supportedMethod.includes('getMediaSource') &&
                    pluginMeta[plugin.hash]?.enabled !== false,
            )
            .map((plugin) => ({
                hash: plugin.hash,
                platformLabel: formatSourcePlatform(plugin.platform, plugin.lxSourceKey, false),
                scriptName: plugin.sourceName?.trim(),
                scriptHash: plugin.sourceHash || plugin.hash,
                version: plugin.version?.trim(),
                sameCatalog: canReuseMusicId(currentPlatform, plugin, original),
            }))
            .sort((left, right) => Number(right.sameCatalog) - Number(left.sameCatalog));
    }, [open, canSwitch, currentPlatform, plugins, pluginMeta, activeSourceHash]);
    // 只有用户主动选定的来源才标记选中；自动换源落到别的插件不算手动选择
    const selectedSourceHash = source?.manual ? (source.pluginHash ?? null) : null;
    // 单个音源包只在标题展示脚本名；多个包时保留行内名称，避免同名平台无法区分。
    const firstCandidate = sourceCandidates[0];
    const sharedScriptName =
        firstCandidate?.scriptName &&
        sourceCandidates.every((candidate) => candidate.scriptHash === firstCandidate.scriptHash)
            ? firstCandidate.scriptName
            : undefined;

    const cancelTimer = useCallback(() => {
        if (timer.current != null) clearTimeout(timer.current);
        timer.current = null;
    }, []);

    const close = useCallback(() => {
        cancelTimer();
        setHovered(false);
        setPinned(false);
    }, [cancelTimer]);

    useEffect(() => cancelTimer, [cancelTimer]);
    useEffect(() => {
        if (!pinned || !source) return;
        const controller = new AbortController();
        void trackPlayer.readStreamSpec(controller.signal).then((spec) => {
            if (!controller.signal.aborted) setInspected({ source, spec });
        });
        return () => controller.abort();
    }, [pinned, source]);
    useEffect(() => {
        if (!open) return;
        const onPointerDown = (event: PointerEvent) => {
            if (event.target instanceof Node && !anchor.current?.contains(event.target)) close();
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            if (anchor.current?.contains(document.activeElement)) trigger.current?.focus();
            close();
        };
        document.addEventListener('pointerdown', onPointerDown);
        document.addEventListener('keydown', onKeyDown);
        return () => {
            document.removeEventListener('pointerdown', onPointerDown);
            document.removeEventListener('keydown', onKeyDown);
        };
    }, [open, close]);

    const selectQuality = async (quality: IMusic.IQualityKey) => {
        if (scope === 'default') {
            setDefaultQuality(quality);
            return;
        }
        if (!canSwitch || changing) return;
        setChanging(true);
        try {
            const changed = await trackPlayer.setQuality(quality).catch(() => false);
            if (!changed && isSameMedia(current, store.get(currentMusicAtom))) {
                showToast(t('quality.unavailable'), { type: 'warn' });
            }
        } finally {
            setChanging(false);
        }
    };

    const sourcePlatform = getPlaybackPlatformLabel(
        plugins,
        source?.platform,
        source?.pluginHash,
        false,
    );
    const sourceRoute = !source
        ? null
        : source.provider === 'downloaded'
          ? t('quality.route_downloaded')
          : isLocal
            ? t('quality.route_local')
            : source.provider === 'netease-account'
              ? t('quality.route_account')
              : source.manual
                ? t('quality.route_manual', {
                      platform: sourcePlatform,
                      interpolation: { escapeValue: false },
                  })
                : source.fallback
                  ? t('quality.route_cross_platform', {
                        original:
                            source.originalPlatform &&
                            formatSourcePlatform(source.originalPlatform, undefined, false),
                        platform: sourcePlatform,
                        interpolation: { escapeValue: false },
                    })
                  : source.alternate
                    ? t('quality.route_backup', {
                          platform: sourcePlatform,
                          interpolation: { escapeValue: false },
                      })
                    : sourcePlatform;
    const requestedQuality = source?.requestedQuality
        ? t(`quality.${source.requestedQuality}`)
        : t('quality.unknown');
    const resolvedQuality = source?.resolvedQuality
        ? t(`quality.${source.resolvedQuality}`)
        : t('quality.unknown');
    // 相同档位只显示一次；发生降级时保留请求 → 解析，不把请求档位当作实际音质。
    const requestResult =
        requestedQuality === resolvedQuality
            ? resolvedQuality
            : `${requestedQuality} → ${resolvedQuality}`;

    const selectSource = async (pluginHash: string | null) => {
        if (!canSwitch || changing) return;
        setChanging(true);
        try {
            const changed = await trackPlayer.setPlaybackSource(pluginHash).catch(() => false);
            if (!changed && isSameMedia(current, store.get(currentMusicAtom))) {
                showToast(t('playback.source_switch_failed'), { type: 'warn' });
            }
        } finally {
            setChanging(false);
        }
    };

    return (
        <div
            ref={anchor}
            className="l-player-bar__popover-anchor l-player-bar__popover-anchor--no-ml"
            onMouseEnter={() => {
                cancelTimer();
                timer.current = setTimeout(() => setHovered(true), 120);
            }}
            onMouseLeave={() => {
                cancelTimer();
                timer.current = setTimeout(() => {
                    if (!anchor.current?.contains(document.activeElement)) setHovered(false);
                }, 200);
            }}
            onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) close();
            }}
        >
            <button
                ref={trigger}
                className="l-player-bar__quality"
                type="button"
                title={t('quality.switch')}
                aria-expanded={open}
                aria-controls={open ? panelId : undefined}
                onClick={() => {
                    cancelTimer();
                    if (pinned) close();
                    else setPinned(true);
                }}
            >
                {source?.resolvedQuality
                    ? t(`quality.${source.resolvedQuality}`)
                    : t('quality.label')}
            </button>

            {open && (
                <section
                    id={panelId}
                    className="l-player-bar__popover l-player-bar__popover--quality is-visible"
                    aria-label={t('quality.switch')}
                >
                    <div className="l-player-bar__quality-summary">
                        {source && sourceRoute ? (
                            <>
                                <div className="l-player-bar__quality-summary-row">
                                    <span className="l-player-bar__quality-summary-label">
                                        {t('quality.route_label')}
                                    </span>
                                    <span className="l-player-bar__quality-summary-value">
                                        {sourceRoute}
                                    </span>
                                </div>
                                <div className="l-player-bar__quality-summary-row l-player-bar__quality-summary-row--result">
                                    <span className="l-player-bar__quality-summary-label">
                                        {t('quality.request_parse')}
                                    </span>
                                    <span className="l-player-bar__quality-summary-value">
                                        {requestResult}
                                    </span>
                                </div>
                                {spec && (
                                    <div className="l-player-bar__quality-verification">
                                        <span className="l-player-bar__quality-verified">
                                            <span className="l-player-bar__quality-verified-dot" />
                                            {t('quality.verified')}
                                        </span>
                                        <span className="l-player-bar__quality-stream-spec">
                                            {`${spec.format} · ${spec.sampleRate / 1000} kHz${spec.bitDepth ? ` · ${spec.bitDepth} bit` : ''}`}
                                        </span>
                                    </div>
                                )}
                            </>
                        ) : (
                            <p className="l-player-bar__quality-note">
                                {t('quality.route_pending')}
                            </p>
                        )}
                    </div>
                    <div className="l-player-bar__quality-scope">
                        <button
                            type="button"
                            className="l-player-bar__quality-scope-btn"
                            aria-pressed={scope === 'track'}
                            onClick={() => setScope('track')}
                        >
                            {t('quality.this_track')}
                        </button>
                        <button
                            type="button"
                            className="l-player-bar__quality-scope-btn"
                            aria-pressed={scope === 'default'}
                            onClick={() => setScope('default')}
                        >
                            {t('quality.default_preference')}
                        </button>
                    </div>
                    {scope === 'track' && !canSwitch ? (
                        <p className="l-player-bar__quality-note">
                            {t('quality.track_unavailable')}
                        </p>
                    ) : (
                        <div className="l-player-bar__quality-list">
                            {QUALITY_OPTIONS.map((quality) => (
                                <button
                                    key={quality}
                                    type="button"
                                    className={cn(
                                        'l-player-bar__quality-option',
                                        selected === quality && 'is-active',
                                    )}
                                    disabled={scope === 'track' && changing}
                                    aria-pressed={selected === quality}
                                    onClick={() => void selectQuality(quality)}
                                >
                                    <span className="l-player-bar__quality-option-label">
                                        <span className="l-player-bar__quality-name">
                                            {t(`quality.${quality}_name`)}
                                        </span>
                                        <span className="l-player-bar__quality-spec">
                                            {QUALITY_SPECS[quality]}
                                        </span>
                                    </span>
                                    {selected === quality && (
                                        <Check
                                            size={18}
                                            className="l-player-bar__quality-option-check"
                                            aria-hidden
                                        />
                                    )}
                                </button>
                            ))}
                        </div>
                    )}
                    {scope === 'default' && (
                        <p className="l-player-bar__quality-note">
                            {t('quality.default_next_track')}
                        </p>
                    )}
                    <div className="l-player-bar__source-header">
                        <div className="l-player-bar__source-title">
                            {t('quality.source_title')}
                        </div>
                        {sharedScriptName && (
                            <span className="l-player-bar__source-package" title={sharedScriptName}>
                                {sharedScriptName}
                            </span>
                        )}
                    </div>
                    {!canSwitch ? (
                        <p className="l-player-bar__quality-note">{t('quality.source_blocked')}</p>
                    ) : (
                        <div className="l-player-bar__source-list">
                            <button
                                type="button"
                                className={cn(
                                    'l-player-bar__quality-option l-player-bar__quality-option--auto',
                                    selectedSourceHash === null && 'is-active',
                                )}
                                disabled={changing}
                                aria-pressed={selectedSourceHash === null}
                                onClick={() => void selectSource(null)}
                            >
                                <span className="l-player-bar__quality-option-label">
                                    {t('quality.source_auto')}
                                </span>
                                {selectedSourceHash === null && (
                                    <Check
                                        size={18}
                                        className="l-player-bar__quality-option-check"
                                        aria-hidden
                                    />
                                )}
                            </button>
                            {sourceCandidates.map((candidate) => {
                                const isCurrent = source?.pluginHash === candidate.hash;
                                const checked = availability[candidate.hash];
                                // 红绿灯仅复用上次手动检测结果；未检测保持中性，不额外取流探测。
                                const status = isCurrent ? 'current' : checked?.state;
                                const statusLabel = isCurrent
                                    ? t('quality.source_current')
                                    : checked?.checkedAt
                                      ? `${t('quality.source_last_check')}${t(`plugin.source_${checked.state}`)} · ${new Date(checked.checkedAt).toLocaleString()}${checked.message ? ` · ${checked.message}` : ''}`
                                      : t(`plugin.source_${checked?.state ?? 'unchecked'}`);
                                return (
                                    <button
                                        key={candidate.hash}
                                        type="button"
                                        className={cn(
                                            'l-player-bar__quality-option l-player-bar__quality-option--source',
                                            selectedSourceHash === candidate.hash && 'is-active',
                                        )}
                                        disabled={changing}
                                        aria-pressed={selectedSourceHash === candidate.hash}
                                        title={
                                            candidate.scriptName
                                                ? `${candidate.platformLabel} · ${candidate.scriptName}`
                                                : candidate.platformLabel
                                        }
                                        onClick={() => void selectSource(candidate.hash)}
                                    >
                                        <span
                                            className={cn(
                                                'l-player-bar__source-status',
                                                (status === 'current' || status === 'available') &&
                                                    'is-available',
                                                status === 'unavailable' && 'is-unavailable',
                                            )}
                                            role="img"
                                            aria-label={statusLabel}
                                            title={statusLabel}
                                        />
                                        <span className="l-player-bar__source-details">
                                            <span className="l-player-bar__source-platform">
                                                {candidate.platformLabel}
                                            </span>
                                            {!sharedScriptName && candidate.scriptName && (
                                                <span className="l-player-bar__source-script">
                                                    {candidate.scriptName}
                                                </span>
                                            )}
                                        </span>
                                        <span className="l-player-bar__source-meta">
                                            {candidate.sameCatalog && candidate.version && (
                                                <span className="l-player-bar__source-version">
                                                    {/^v/i.test(candidate.version)
                                                        ? candidate.version
                                                        : `v${candidate.version}`}
                                                </span>
                                            )}
                                            {!candidate.sameCatalog && (
                                                <span className="l-player-bar__source-cross">
                                                    {t('quality.source_cross_platform')}
                                                </span>
                                            )}
                                        </span>
                                        {selectedSourceHash === candidate.hash && (
                                            <Check
                                                size={18}
                                                className="l-player-bar__quality-option-check"
                                                aria-hidden
                                            />
                                        )}
                                    </button>
                                );
                            })}
                            {sourceCandidates.length === 0 && (
                                <p className="l-player-bar__quality-note">
                                    {t('quality.source_none')}
                                </p>
                            )}
                        </div>
                    )}
                </section>
            )}
        </div>
    );
});

export default QualityPopover;
