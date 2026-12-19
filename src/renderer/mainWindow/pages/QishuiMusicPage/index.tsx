import {
    useCallback,
    useDeferredValue,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type FormEvent,
    type MouseEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
    ArrowLeft,
    AudioLines,
    FolderPlus,
    KeyRound,
    ListMusic,
    LogOut,
    QrCode,
    RotateCw,
    Smartphone,
    User,
} from 'lucide-react';
import { RequestStatus } from '@common/constant';
import { isQishuiSessionChanged } from '@infra/qishuiAccount/common/constant';
import qishuiAccount, { useQishuiAccountStatus } from '@infra/qishuiAccount/renderer';
import type { IQishuiQrTicket } from '@appTypes/infra/qishuiAccount';
import { createQrMatrix, qrMatrixToSvgPath } from '@renderer/common/qr';
import trackPlayer from '@renderer/mainWindow/core/trackPlayer';
import { Button } from '../../components/ui/Button';
import { Chip } from '../../components/ui/Chip';
import { Input } from '../../components/ui/Input';
import { ListFooter } from '../../components/ui/ListFooter';
import MediaGrid, { type IMediaGridItem } from '../../components/ui/MediaGrid';
import { SongToolbar } from '../../components/ui/SongToolbar';
import { StatusPlaceholder } from '../../components/ui/StatusPlaceholder';
import { showModal } from '../../components/ui/Modal/modalManager';
import { showToast } from '../../components/ui/Toast';
import { SongTable, type RowInteractionDetail } from '../../components/business/SongTable';
import { FavoriteButton } from '../../components/business/FavoriteButton';
import { DownloadButton } from '../../components/business/DownloadButton';
import { showContextMenu } from '../../components/ui/ContextMenu/contextMenuManager';
import './index.scss';

type LoginMethod = 'qr' | 'sms';
type PlaylistScope = 'created' | 'collected';

interface PlaylistGridItem extends IMediaGridItem {
    creator?: string;
    songCount?: number;
}

interface PlaylistDetail {
    playlistId: string;
    title: string;
    songs: IMusic.IMusicItem[];
    /** null = 已到底；undefined = 服务端未提供下一页游标 */
    nextCursor: string | null | undefined;
    status: RequestStatus;
    loadMoreStatus: RequestStatus;
}

const LOGIN_POLL_INTERVAL_MS = 2500;
const LOGIN_POLL_FAILURE_LIMIT = 5;
const SMS_COOLDOWN_SECONDS = 60;

function toPlaylistGridItem(item: {
    id: string;
    name: string;
    creator?: string;
    songCount?: number;
    artwork?: string;
}): PlaylistGridItem {
    return {
        id: item.id,
        title: item.name,
        artwork: item.artwork,
        artist: item.creator,
        creator: item.creator,
        songCount: item.songCount,
        platform: 'qs',
    };
}

function messageOf(error: unknown, fallback: string): string {
    if (typeof error === 'string' && error) return error;
    if (error instanceof Error && error.message) return error.message;
    return fallback;
}

/** 汽水登录二维码：优先展示上游官方 PNG，否则本地渲染扫码内容 */
function QishuiQrImage({ ticket }: { ticket: IQishuiQrTicket }) {
    const { t } = useTranslation();
    const [failed, setFailed] = useState(false);
    const officialSrc = ticket.qrcode ? `data:image/png;base64,${ticket.qrcode}` : '';
    const matrix = useMemo(() => {
        if (officialSrc) return null;
        try {
            return createQrMatrix(ticket.scanUrl);
        } catch {
            return null;
        }
    }, [officialSrc, ticket.scanUrl]);
    const svg = useMemo(() => (matrix ? qrMatrixToSvgPath(matrix) : null), [matrix]);

    const showOfficial = !!officialSrc && !failed;
    const renderable = showOfficial || !!svg;

    return (
        <div className="p-qishui-music__qr-box" aria-label={t('qishui.qr_alt')}>
            {showOfficial ? (
                <img
                    className="p-qishui-music__qr-image"
                    src={officialSrc}
                    alt={t('qishui.qr_alt')}
                    onError={() => setFailed(true)}
                />
            ) : svg ? (
                <svg
                    className="p-qishui-music__qr-svg"
                    viewBox={svg.viewBox}
                    role="img"
                    aria-label={t('qishui.qr_alt')}
                    shapeRendering="crispEdges"
                >
                    <rect width="100%" height="100%" fill="#ffffff" />
                    <path d={svg.path} fill="#000000" />
                </svg>
            ) : (
                <span className="p-qishui-music__qr-error">{t('qishui.qr_render_failed')}</span>
            )}
            {!renderable && failed && (
                <span className="p-qishui-music__qr-error">{t('qishui.qr_render_failed')}</span>
            )}
        </div>
    );
}

export default function QishuiMusicPage() {
    const { t } = useTranslation();
    const { status: accountStatus, refresh } = useQishuiAccountStatus();
    const scope = accountStatus.scope ?? '';
    const profile = accountStatus.profile;

    // ── 登录状态（手机号与验证码只存在页面内存） ──
    const [loginMethod, setLoginMethod] = useState<LoginMethod>('qr');
    const [qrTicket, setQrTicket] = useState<IQishuiQrTicket | null>(null);
    const [qrBusy, setQrBusy] = useState(false);
    const [qrMessage, setQrMessage] = useState('');
    const [loginError, setLoginError] = useState<string | null>(null);
    const [mobile, setMobile] = useState('');
    const [smsCode, setSmsCode] = useState('');
    const [smsBusy, setSmsBusy] = useState(false);
    const [smsCooldown, setSmsCooldown] = useState(0);
    const [smsMessage, setSmsMessage] = useState('');
    const loginSeqRef = useRef(0);
    const cooldownTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
    const smsTicketMobileRef = useRef('');
    const [isLoggingOut, setIsLoggingOut] = useState(false);

    // ── 歌单与歌单详情 ──
    const [playlistScope, setPlaylistScope] = useState<PlaylistScope>('created');
    const [playlists, setPlaylists] = useState<PlaylistGridItem[]>([]);
    const [playlistStatus, setPlaylistStatus] = useState<RequestStatus>(RequestStatus.Idle);
    const [playlistDetail, setPlaylistDetail] = useState<PlaylistDetail | null>(null);
    const [searchValue, setSearchValue] = useState('');
    const deferredSearch = useDeferredValue(searchValue);

    // 会话代数 + 请求序号：账号切换、退出登录、切换歌单范围时丢弃迟到响应
    const generationRef = useRef(0);
    const currentScopeRef = useRef('');
    const previousScopeRef = useRef('');
    const playlistSeqRef = useRef(0);
    const detailSeqRef = useRef(0);
    const playlistStatusRef = useRef(playlistStatus);
    const playlistDetailRef = useRef<PlaylistDetail | null>(null);

    currentScopeRef.current = scope;
    playlistStatusRef.current = playlistStatus;
    playlistDetailRef.current = playlistDetail;

    const cancelLogin = useCallback(() => {
        loginSeqRef.current++;
        setQrTicket(null);
        setQrBusy(false);
        setQrMessage('');
        setLoginError(null);
        setSmsBusy(false);
        setSmsMessage('');
        smsTicketMobileRef.current = '';
    }, []);

    const stopCooldown = useCallback(() => {
        if (cooldownTimerRef.current) {
            clearInterval(cooldownTimerRef.current);
            cooldownTimerRef.current = null;
        }
        setSmsCooldown(0);
    }, []);

    const startCooldown = useCallback(() => {
        if (cooldownTimerRef.current) clearInterval(cooldownTimerRef.current);
        const deadline = Date.now() + SMS_COOLDOWN_SECONDS * 1000;
        setSmsCooldown(SMS_COOLDOWN_SECONDS);
        cooldownTimerRef.current = setInterval(() => {
            const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
            setSmsCooldown(remaining);
            if (remaining <= 0) {
                if (cooldownTimerRef.current) clearInterval(cooldownTimerRef.current);
                cooldownTimerRef.current = null;
            }
        }, 1000);
    }, []);

    useEffect(
        () => () => {
            loginSeqRef.current++;
            if (cooldownTimerRef.current) clearInterval(cooldownTimerRef.current);
        },
        [],
    );

    // 登录、换号和退出都不保留上一次输入的手机号与验证码。
    const previousLoginScopeRef = useRef(scope);
    useLayoutEffect(() => {
        if (previousLoginScopeRef.current === scope) return;
        previousLoginScopeRef.current = scope;
        setMobile('');
        setSmsCode('');
        setQrTicket(null);
        setQrMessage('');
        setLoginError(null);
        setSmsMessage('');
        stopCooldown();
    }, [scope, stopCooldown]);

    const clearLists = useCallback(() => {
        playlistSeqRef.current++;
        detailSeqRef.current++;
        playlistStatusRef.current = RequestStatus.Idle;
        playlistDetailRef.current = null;
        setPlaylists([]);
        setPlaylistStatus(RequestStatus.Idle);
        setPlaylistDetail(null);
        setSearchValue('');
    }, []);

    // 换号时在绘制新账号资料前清空旧歌单与详情。
    useLayoutEffect(() => {
        if (previousScopeRef.current === scope) return;
        previousScopeRef.current = scope;
        generationRef.current += 1;
        clearLists();
    }, [scope, clearLists]);

    const loadPlaylists = useCallback(
        async (targetScope: string, target: PlaylistScope, mode: 'replace' | 'refresh') => {
            if (!targetScope) return;
            if (mode === 'refresh' && playlistStatusRef.current === RequestStatus.Pending) return;
            const seq = ++playlistSeqRef.current;
            const generation = generationRef.current;
            playlistStatusRef.current = RequestStatus.Pending;
            setPlaylistStatus(RequestStatus.Pending);
            try {
                const page = await qishuiAccount.getPlaylists(
                    target === 'collected',
                    targetScope,
                );
                if (
                    seq !== playlistSeqRef.current ||
                    generation !== generationRef.current ||
                    targetScope !== currentScopeRef.current
                ) {
                    return;
                }
                playlistStatusRef.current = RequestStatus.Done;
                setPlaylists(page.items.map(toPlaylistGridItem));
                setPlaylistStatus(RequestStatus.Done);
            } catch (error) {
                if (
                    seq !== playlistSeqRef.current ||
                    generation !== generationRef.current ||
                    targetScope !== currentScopeRef.current
                ) {
                    return;
                }
                if (isQishuiSessionChanged(error)) {
                    const next = await refresh(true);
                    if (!next.connected || next.scope !== targetScope) return;
                    showToast(t('qishui.session_expired'), { type: 'warn' });
                } else {
                    showToast(messageOf(error, t('qishui.playlist_load_failed')), {
                        type: 'warn',
                    });
                }
                playlistStatusRef.current = RequestStatus.Error;
                setPlaylistStatus(RequestStatus.Error);
            }
        },
        [refresh, t],
    );

    const loadPlaylistTracks = useCallback(
        async (
            target: { playlistId: string; title: string },
            targetScope: string,
            mode: 'replace' | 'append',
        ) => {
            if (!targetScope) return;
            const previous = playlistDetailRef.current;
            if (mode === 'append') {
                if (!previous || previous.loadMoreStatus === RequestStatus.Pending) return;
                if (previous.nextCursor == null) return;
            }
            const seq = ++detailSeqRef.current;
            const generation = generationRef.current;
            setPlaylistDetail((current) => {
                if (!current || current.playlistId !== target.playlistId) return current;
                return mode === 'append'
                    ? { ...current, loadMoreStatus: RequestStatus.Pending }
                    : { ...current, status: RequestStatus.Pending, loadMoreStatus: RequestStatus.Done };
            });
            try {
                const cursor = mode === 'append' ? (previous?.nextCursor ?? null) : null;
                const result = await qishuiAccount.getPlaylistTracks(
                    target.playlistId,
                    cursor,
                    targetScope,
                );
                if (
                    seq !== detailSeqRef.current ||
                    generation !== generationRef.current ||
                    targetScope !== currentScopeRef.current
                ) {
                    return;
                }
                if (
                    mode === 'append' &&
                    result.nextCursor != null &&
                    result.nextCursor === cursor
                ) {
                    throw new Error(t('qishui.playlist_cursor_stuck'));
                }
                setPlaylistDetail((current) => {
                    if (!current || current.playlistId !== target.playlistId) return current;
                    return {
                        ...current,
                        title: result.title || current.title || target.title,
                        songs:
                            mode === 'append'
                                ? [...current.songs, ...result.songs]
                                : result.songs,
                        nextCursor: result.nextCursor ?? null,
                        status: RequestStatus.Done,
                        loadMoreStatus: RequestStatus.Done,
                    };
                });
            } catch (error) {
                if (
                    seq !== detailSeqRef.current ||
                    generation !== generationRef.current ||
                    targetScope !== currentScopeRef.current
                ) {
                    return;
                }
                if (isQishuiSessionChanged(error)) {
                    const next = await refresh(true);
                    if (!next.connected || next.scope !== targetScope) return;
                    showToast(t('qishui.session_expired'), { type: 'warn' });
                } else {
                    showToast(messageOf(error, t('qishui.playlist_load_failed')), {
                        type: 'warn',
                    });
                }
                setPlaylistDetail((current) => {
                    if (!current || current.playlistId !== target.playlistId) return current;
                    return mode === 'append'
                        ? { ...current, loadMoreStatus: RequestStatus.Error }
                        : { ...current, status: RequestStatus.Error };
                });
            }
        },
        [refresh, t],
    );

    // 已登录且当前范围尚未加载时拉取；错误态留给用户手动重试
    useEffect(() => {
        if (!scope || playlistDetail) return;
        if (playlistStatus === RequestStatus.Idle) {
            void loadPlaylists(scope, playlistScope, 'replace');
        }
    }, [scope, playlistScope, playlistDetail, playlistStatus, loadPlaylists]);

    const createQr = useCallback(async () => {
        if (qrBusy) return;
        const request = ++loginSeqRef.current;
        setQrTicket(null);
        setQrBusy(true);
        setQrMessage(t('qishui.qr_generating'));
        setLoginError(null);
        try {
            const ticket = await qishuiAccount.createQr();
            if (request !== loginSeqRef.current) return;
            setQrTicket(ticket);
            setQrBusy(false);
            setQrMessage(t('qishui.qr_waiting_scan'));
            const lifespan = Math.min(Math.max(ticket.expiresAt - Date.now(), 0), 300_000);
            const deadline = Date.now() + lifespan;
            let failures = 0;
            let pollDelay = LOGIN_POLL_INTERVAL_MS;
            let confirmedAuthCode: string | null = null;
            while (request === loginSeqRef.current && Date.now() < deadline) {
                await new Promise((resolve) => setTimeout(resolve, pollDelay));
                if (request !== loginSeqRef.current) return;
                try {
                    const check = await qishuiAccount.checkQr(ticket.token);
                    if (request !== loginSeqRef.current) return;
                    failures = 0;
                    pollDelay = LOGIN_POLL_INTERVAL_MS;
                    if (check.status === 'waiting') {
                        setQrMessage(check.message || t('qishui.qr_waiting_scan'));
                    } else if (check.status === 'scanned') {
                        setQrMessage(check.message || t('qishui.qr_scanned'));
                    } else if (check.status === 'confirmed') {
                        if (!check.authCode) throw new Error(t('qishui.qr_missing_auth_code'));
                        confirmedAuthCode = check.authCode;
                        break;
                    } else {
                        // expired / failed
                        setQrTicket(null);
                        setQrBusy(false);
                        setQrMessage(check.message || t('qishui.qr_expired'));
                        if (check.status === 'failed') {
                            setLoginError(check.message || t('qishui.login_failed'));
                        }
                        return;
                    }
                } catch (error) {
                    if (request !== loginSeqRef.current) return;
                    failures++;
                    if (failures >= LOGIN_POLL_FAILURE_LIMIT) throw error;
                    setQrMessage(
                        t('qishui.qr_poll_retrying', {
                            current: failures,
                            total: LOGIN_POLL_FAILURE_LIMIT,
                        }),
                    );
                    pollDelay = LOGIN_POLL_INTERVAL_MS;
                }
            }
            if (request !== loginSeqRef.current) return;
            if (!confirmedAuthCode) {
                setQrTicket(null);
                setQrBusy(false);
                setQrMessage(t('qishui.qr_expired_regenerate'));
                return;
            }
            // 车机协议的授权码只能兑换一次，兑换放在轮询循环外完成。
            setQrMessage(t('qishui.qr_authorized'));
            setQrBusy(true);
            const status = await qishuiAccount.completeQrLogin(confirmedAuthCode);
            if (request !== loginSeqRef.current) return;
            if (!status.connected) throw new Error(t('qishui.login_failed'));
            setQrTicket(null);
            setQrBusy(false);
            setQrMessage('');
        } catch (error) {
            if (request !== loginSeqRef.current) return;
            setQrTicket(null);
            setQrBusy(false);
            setQrMessage('');
            setLoginError(messageOf(error, t('qishui.login_failed')));
        }
    }, [qrBusy, t]);

    const sendSms = useCallback(async () => {
        if (!/^1[0-9]{10}$/.test(mobile)) {
            setLoginError(t('qishui.mobile_invalid'));
            return;
        }
        if (smsBusy || smsCooldown > 0) return;
        const request = ++loginSeqRef.current;
        setQrTicket(null);
        setSmsBusy(true);
        setSmsMessage(t('qishui.sms_sending'));
        setLoginError(null);
        try {
            await qishuiAccount.sendSms(mobile);
            if (request !== loginSeqRef.current) return;
            smsTicketMobileRef.current = mobile;
            setSmsBusy(false);
            setSmsMessage(t('qishui.sms_sent'));
            startCooldown();
        } catch (error) {
            if (request !== loginSeqRef.current) return;
            setSmsBusy(false);
            setSmsMessage('');
            setLoginError(messageOf(error, t('qishui.sms_send_failed')));
        }
    }, [mobile, smsBusy, smsCooldown, startCooldown, t]);

    const loginSms = useCallback(async () => {
        if (!/^1[0-9]{10}$/.test(mobile) || !/^[0-9]{6}$/.test(smsCode)) {
            setLoginError(t('qishui.sms_invalid_input'));
            return;
        }
        if (smsBusy) return;
        if (!smsTicketMobileRef.current || smsTicketMobileRef.current !== mobile) {
            setLoginError(t('qishui.sms_send_first'));
            return;
        }
        const request = ++loginSeqRef.current;
        setQrTicket(null);
        setSmsBusy(true);
        setSmsMessage(t('qishui.sms_logging_in'));
        setLoginError(null);
        try {
            const status = await qishuiAccount.loginSms(mobile, smsCode);
            if (request !== loginSeqRef.current) return;
            if (!status.connected) throw new Error(t('qishui.login_failed'));
            smsTicketMobileRef.current = '';
            stopCooldown();
            setSmsBusy(false);
            setSmsMessage('');
        } catch (error) {
            if (request !== loginSeqRef.current) return;
            setSmsBusy(false);
            setSmsMessage('');
            setLoginError(messageOf(error, t('qishui.login_failed')));
        }
    }, [mobile, smsCode, smsBusy, stopCooldown, t]);

    const handleMethodChange = useCallback(
        (method: LoginMethod) => {
            if (method === loginMethod) return;
            cancelLogin();
            setLoginMethod(method);
        },
        [cancelLogin, loginMethod],
    );

    const handleLogout = useCallback(async () => {
        if (isLoggingOut) return;
        setIsLoggingOut(true);
        try {
            const ok = await qishuiAccount.logout();
            clearLists();
            if (!ok) showToast(t('qishui.logout_failed'), { type: 'warn' });
        } finally {
            setIsLoggingOut(false);
        }
    }, [clearLists, isLoggingOut, t]);

    const handleRefresh = useCallback(async () => {
        const next = await refresh(true);
        const targetScope = next.scope ?? '';
        if (!next.connected || !targetScope) {
            showToast(t('qishui.session_expired'), { type: 'warn' });
            return;
        }
        // 换号后的首屏由状态变化触发，不再用前一账号打开的歌单 ID。
        if (targetScope !== scope) return;
        const detail = playlistDetailRef.current;
        if (detail) {
            void loadPlaylistTracks(
                { playlistId: detail.playlistId, title: detail.title },
                targetScope,
                'replace',
            );
            return;
        }
        void loadPlaylists(targetScope, playlistScope, 'refresh');
    }, [refresh, scope, playlistScope, loadPlaylists, loadPlaylistTracks]);

    const handleScopeChange = useCallback(
        (next: PlaylistScope) => {
            if (next === playlistScope) return;
            playlistSeqRef.current++;
            playlistStatusRef.current = RequestStatus.Idle;
            setPlaylistScope(next);
            setPlaylists([]);
            setPlaylistStatus(RequestStatus.Idle);
            setPlaylistDetail(null);
            setSearchValue('');
        },
        [playlistScope],
    );

    const openPlaylist = useCallback(
        (item: PlaylistGridItem) => {
            detailSeqRef.current++;
            playlistDetailRef.current = {
                playlistId: item.id,
                title: item.title,
                songs: [],
                nextCursor: undefined,
                status: RequestStatus.Pending,
                loadMoreStatus: RequestStatus.Done,
            };
            setPlaylistDetail(playlistDetailRef.current);
            setSearchValue('');
            if (scope) {
                void loadPlaylistTracks(
                    { playlistId: item.id, title: item.title },
                    scope,
                    'replace',
                );
            }
        },
        [scope, loadPlaylistTracks],
    );

    const closeDetail = useCallback(() => {
        detailSeqRef.current++;
        playlistDetailRef.current = null;
        setPlaylistDetail(null);
        setSearchValue('');
    }, []);

    const currentSongs = playlistDetail ? playlistDetail.songs : [];
    const filteredSongs = useMemo(() => {
        const keyword = deferredSearch.trim().toLowerCase();
        if (!keyword) return currentSongs;
        return currentSongs.filter(
            (item) =>
                item.title.toLowerCase().includes(keyword) ||
                (item.artist ?? '').toLowerCase().includes(keyword) ||
                (item.album ?? '').toLowerCase().includes(keyword),
        );
    }, [currentSongs, deferredSearch]);

    const handlePlayAll = useCallback(() => {
        if (filteredSongs.length === 0) return;
        trackPlayer.playMusicWithReplaceQueue(filteredSongs);
    }, [filteredSongs]);

    const handleAddToSheet = useCallback(() => {
        if (filteredSongs.length === 0) return;
        showModal('AddMusicToSheetModal', { musicItems: filteredSongs });
    }, [filteredSongs]);

    const handleRowContextMenu = useCallback(
        ({ selectedItems }: RowInteractionDetail, e: MouseEvent) => {
            showContextMenu(
                'MusicItemMenu',
                { x: e.clientX, y: e.clientY },
                {
                    musicItems: selectedItems as IMusic.IMusicItem[],
                },
            );
        },
        [],
    );

    const playlistSubtitle = useCallback(
        (item: PlaylistGridItem) => {
            const creator = item.creator || t('qishui.unknown_creator');
            return item.songCount != null
                ? `${creator} · ${t('qishui.song_count', { count: item.songCount })}`
                : creator;
        },
        [t],
    );

    const detailSongsEmpty =
        playlistDetail?.status === RequestStatus.Pending && playlistDetail.songs.length === 0;
    const detailSongsError =
        playlistDetail?.status === RequestStatus.Error && playlistDetail.songs.length === 0;

    const renderLoginCard = () => (
        <div className="p-qishui-music__login-card">
            <div className="p-qishui-music__login-head">
                <div className="p-qishui-music__brand-icon">
                    <AudioLines size={26} />
                </div>
                <div className="p-qishui-music__login-title">
                    <h3>{t('qishui.login_title')}</h3>
                    <p>{t('qishui.login_desc')}</p>
                </div>
            </div>
            <p className="p-qishui-music__login-note">{t('qishui.login_note')}</p>

            <div className="p-qishui-music__method-switch" role="tablist">
                <button
                    type="button"
                    role="tab"
                    aria-selected={loginMethod === 'qr'}
                    className={`p-qishui-music__method-btn${loginMethod === 'qr' ? ' is-active' : ''}`}
                    onClick={() => handleMethodChange('qr')}
                >
                    <QrCode size={14} />
                    {t('qishui.method_qr')}
                </button>
                <button
                    type="button"
                    role="tab"
                    aria-selected={loginMethod === 'sms'}
                    className={`p-qishui-music__method-btn${loginMethod === 'sms' ? ' is-active' : ''}`}
                    onClick={() => handleMethodChange('sms')}
                >
                    <Smartphone size={14} />
                    {t('qishui.method_sms')}
                </button>
            </div>

            {loginMethod === 'qr' ? (
                <div className="p-qishui-music__qr-panel">
                    {qrTicket ? (
                        <QishuiQrImage ticket={qrTicket} />
                    ) : (
                        <div className="p-qishui-music__qr-placeholder">
                            <QrCode size={52} strokeWidth={1.5} />
                            <span>{t('qishui.qr_placeholder')}</span>
                        </div>
                    )}
                    <div className="p-qishui-music__qr-actions">
                        <Button
                            variant="primary"
                            size="md"
                            icon={<QrCode size={16} />}
                            loading={qrBusy}
                            onClick={() => void createQr()}
                        >
                            {qrTicket ? t('qishui.qr_regenerate') : t('qishui.qr_create')}
                        </Button>
                        {qrTicket && (
                            <Button
                                variant="secondary"
                                size="md"
                                onClick={cancelLogin}
                            >
                                {t('qishui.qr_cancel')}
                            </Button>
                        )}
                    </div>
                    <p className="p-qishui-music__qr-hint">{t('qishui.qr_hint')}</p>
                </div>
            ) : (
                <form
                    className="p-qishui-music__sms-panel"
                    onSubmit={(event: FormEvent) => {
                        event.preventDefault();
                        void loginSms();
                    }}
                >
                    <Input
                        prefix={<Smartphone size={14} />}
                        placeholder={t('qishui.mobile_placeholder')}
                        value={mobile}
                        inputMode="numeric"
                        maxLength={11}
                        disabled={smsBusy}
                        onChange={(event) =>
                            setMobile(event.target.value.replace(/[^0-9]/g, '').slice(0, 11))
                        }
                    />
                    <Input
                        prefix={<KeyRound size={14} />}
                        placeholder={t('qishui.sms_code_placeholder')}
                        value={smsCode}
                        inputMode="numeric"
                        maxLength={6}
                        disabled={smsBusy}
                        onChange={(event) =>
                            setSmsCode(event.target.value.replace(/[^0-9]/g, '').slice(0, 6))
                        }
                    />
                    <div className="p-qishui-music__sms-actions">
                        <Button
                            type="button"
                            variant="secondary"
                            size="md"
                            disabled={
                                !/^1[0-9]{10}$/.test(mobile) || smsBusy || smsCooldown > 0
                            }
                            onClick={() => void sendSms()}
                        >
                            {smsCooldown > 0
                                ? t('qishui.sms_resend', { count: smsCooldown })
                                : t('qishui.sms_send')}
                        </Button>
                        <Button
                            type="submit"
                            variant="primary"
                            size="md"
                            loading={smsBusy}
                            disabled={
                                !/^1[0-9]{10}$/.test(mobile) || !/^[0-9]{6}$/.test(smsCode)
                            }
                        >
                            {t('qishui.sms_login')}
                        </Button>
                    </div>
                    <p className="p-qishui-music__sms-hint">{t('qishui.sms_hint')}</p>
                </form>
            )}

            {(qrBusy || qrMessage) && (
                <div className="p-qishui-music__login-status" role="status">
                    {qrMessage}
                </div>
            )}
            {(smsMessage || loginError) && (
                <div
                    className={`p-qishui-music__login-status${loginError ? ' is-error' : ''}`}
                    role={loginError ? 'alert' : 'status'}
                >
                    {loginError ?? smsMessage}
                </div>
            )}
            <div className="p-qishui-music__secure-hint">
                <KeyRound size={13} />
                <span>{t('qishui.credential_hint')}</span>
            </div>
        </div>
    );

    return (
        <div className="p-qishui-music">
            <div className="p-qishui-music__header">
                {profile ? (
                    <>
                        <div className="p-qishui-music__user">
                            <div className="p-qishui-music__avatar">
                                {profile.avatarUrl ? (
                                    <img
                                        src={profile.avatarUrl}
                                        alt={profile.nickname || t('qishui.default_nickname')}
                                    />
                                ) : (
                                    <User size={28} />
                                )}
                            </div>
                            <div className="p-qishui-music__user-info">
                                <div className="p-qishui-music__user-name-row">
                                    <span className="p-qishui-music__nickname">
                                        {profile.nickname || t('qishui.default_nickname')}
                                    </span>
                                    <span className="p-qishui-music__status-tag">
                                        {profile.isVip
                                            ? t('qishui.vip_status')
                                            : t('qishui.connected_status')}
                                    </span>
                                </div>
                                <div className="p-qishui-music__user-sub">
                                    {profile.douyinId ? (
                                        <span>
                                            {t('qishui.douyin_id', { id: profile.douyinId })}
                                        </span>
                                    ) : null}
                                    <span>{t('qishui.account_hint')}</span>
                                </div>
                            </div>
                        </div>
                        <div className="p-qishui-music__actions">
                            <Button
                                variant="secondary"
                                size="sm"
                                icon={<RotateCw size={14} />}
                                onClick={() => void handleRefresh()}
                            >
                                {t('qishui.refresh')}
                            </Button>
                            <Button
                                variant="secondary"
                                size="sm"
                                icon={<LogOut size={14} />}
                                loading={isLoggingOut}
                                onClick={() =>
                                    showModal('ConfirmModal', {
                                        title: t('qishui.logout_confirm_title'),
                                        message: t('qishui.logout_confirm_message'),
                                        confirmText: t('qishui.logout'),
                                        confirmDanger: true,
                                        onConfirm: () => handleLogout(),
                                    })
                                }
                            >
                                {t('qishui.logout')}
                            </Button>
                        </div>
                    </>
                ) : (
                    <div className="p-qishui-music__unlogged">
                        <div className="p-qishui-music__unlogged-left">
                            <div className="p-qishui-music__brand-icon">
                                <AudioLines size={26} />
                            </div>
                            <div className="p-qishui-music__unlogged-text">
                                <h3>{t('qishui.nav_title')}</h3>
                                <p>{t('qishui.unlogged_desc')}</p>
                            </div>
                        </div>
                        <span className="p-qishui-music__status-tag">
                            {t('qishui.not_logged_in')}
                        </span>
                    </div>
                )}
            </div>

            {!profile ? (
                renderLoginCard()
            ) : playlistDetail ? (
                <>
                    <div className="p-qishui-music__detail-header">
                        <Button
                            variant="ghost"
                            size="sm"
                            icon={<ArrowLeft size={16} />}
                            onClick={closeDetail}
                        >
                            {t('qishui.back_to_playlists')}
                        </Button>
                        <div className="p-qishui-music__detail-title">
                            <span>{playlistDetail.title}</span>
                            <span className="p-qishui-music__detail-count">
                                {t(
                                    playlistDetail.nextCursor == null
                                        ? 'qishui.total_count'
                                        : 'qishui.loaded_count',
                                    { count: playlistDetail.songs.length },
                                )}
                            </span>
                        </div>
                    </div>

                    <div className="p-qishui-music__toolbar">
                        <SongToolbar
                            searchPlaceholder={t('playlist.sheet_search_placeholder')}
                            searchValue={searchValue}
                            onSearchChange={setSearchValue}
                            onPlayAll={handlePlayAll}
                            playAllLabel={
                                playlistDetail.nextCursor == null
                                    ? undefined
                                    : t('qishui.play_loaded')
                            }
                            disabled={playlistDetail.songs.length === 0}
                        >
                            <Button
                                variant="secondary"
                                size="md"
                                icon={<FolderPlus size={16} />}
                                onClick={handleAddToSheet}
                                disabled={playlistDetail.songs.length === 0}
                            >
                                {t('playlist.add_to_sheet_menu')}
                            </Button>
                            <Button
                                variant="secondary"
                                size="md"
                                icon={<RotateCw size={16} />}
                                onClick={() => void handleRefresh()}
                            >
                                {t('common.retry')}
                            </Button>
                        </SongToolbar>
                    </div>

                    {detailSongsEmpty ? (
                        <StatusPlaceholder status={RequestStatus.Pending} />
                    ) : detailSongsError ? (
                        <StatusPlaceholder
                            status={RequestStatus.Error}
                            onRetry={() => void handleRefresh()}
                        />
                    ) : (
                        <SongTable
                            data={filteredSongs}
                            requestStatus={RequestStatus.Done}
                            enableSelection
                            statusColumn={(item) => (
                                <>
                                    <FavoriteButton musicItem={item} size="sm" />
                                    <DownloadButton musicItem={item} size="sm" />
                                </>
                            )}
                            onRowContextMenu={handleRowContextMenu}
                        />
                    )}
                    {playlistDetail.status === RequestStatus.Done &&
                        playlistDetail.nextCursor != null && (
                            <div className="p-qishui-music__more">
                                {playlistDetail.loadMoreStatus === RequestStatus.Pending ||
                                playlistDetail.loadMoreStatus === RequestStatus.Error ? (
                                    <ListFooter
                                        status={playlistDetail.loadMoreStatus}
                                        onRetry={() =>
                                            void loadPlaylistTracks(
                                                {
                                                    playlistId: playlistDetail.playlistId,
                                                    title: playlistDetail.title,
                                                },
                                                scope,
                                                'append',
                                            )
                                        }
                                    />
                                ) : (
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        onClick={() =>
                                            void loadPlaylistTracks(
                                                {
                                                    playlistId: playlistDetail.playlistId,
                                                    title: playlistDetail.title,
                                                },
                                                scope,
                                                'append',
                                            )
                                        }
                                    >
                                        {t('netease.load_more')}
                                    </Button>
                                )}
                            </div>
                        )}
                </>
            ) : (
                <>
                    <div className="p-qishui-music__scope-row">
                        <div className="p-qishui-music__scope-chips">
                            <Chip
                                label={t('qishui.created_playlists')}
                                active={playlistScope === 'created'}
                                onClick={() => handleScopeChange('created')}
                            />
                            <Chip
                                label={t('qishui.collected_playlists')}
                                active={playlistScope === 'collected'}
                                onClick={() => handleScopeChange('collected')}
                            />
                        </div>
                        <div className="p-qishui-music__scope-actions">
                            <span>{t('qishui.playlist_count', { count: playlists.length })}</span>
                            <Button
                                variant="ghost"
                                size="sm"
                                icon={<RotateCw size={14} />}
                                onClick={() => void handleRefresh()}
                            >
                                {t('common.retry')}
                            </Button>
                        </div>
                    </div>

                    <MediaGrid
                        data={playlists}
                        requestStatus={playlistStatus}
                        onRetry={() => void loadPlaylists(scope, playlistScope, 'refresh')}
                        onItemClick={openPlaylist}
                        getSubtitle={playlistSubtitle}
                        emptyTitle={
                            playlistScope === 'created'
                                ? t('qishui.no_created_playlists')
                                : t('qishui.no_collected_playlists')
                        }
                        emptyIcon={ListMusic}
                        placeholderIcon={<ListMusic size={28} />}
                    />

                    <div className="p-qishui-music__note">
                        <AudioLines size={15} />
                        <span>{t('qishui.playback_note')}</span>
                    </div>
                </>
            )}
        </div>
    );
}
