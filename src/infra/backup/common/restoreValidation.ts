import type { IBackupData, IBackupSheet } from '@appTypes/infra/backup';
import {
    isExcludedBackupSong,
    isRadioBackupPlatform,
    isRecord,
    parseBackupSourceData,
    readBackupId,
    resolveBackupSongOrigin,
} from './sourceIdentity';

export interface IParsedBackup {
    data: IBackupData;
    skippedSongsCount: number;
}

/**
 * 设备/会话态字段与凭据不能进入跨端备份。
 * 键名按小写比较，覆盖 raw 中不同大小写写法的播放地址、令牌与本地路径。
 */
const TRANSIENT_OR_CREDENTIAL_KEYS = new Set([
    'url',
    'playurl',
    'play_url',
    'musicurl',
    'music_url',
    'backupurl',
    'backup_url',
    'listenurl',
    'listen_url',
    'headers',
    'header',
    'useragent',
    'user_agent',
    'user-agent',
    'cookie',
    'cookies',
    'token',
    'accesstoken',
    'access_token',
    'refreshtoken',
    'refresh_token',
    'authorization',
    'auth',
    'authcode',
    'auth_code',
    'ekey',
    'player_info',
    'playerinfo',
    'playinfo',
    'play_info',
    'playauth',
    'play_auth',
    'logininfo',
    'login_info',
    'password',
    'passwd',
    'secret',
    'session',
    'sessionid',
    'session_id',
    'localpath',
    'local_path',
    'filepath',
    'file_path',
    'filemtime',
    'file_mtime',
    'folder',
    'downloaddata',
    'createdat',
    'created_at',
]);

const MAX_SANITIZE_DEPTH = 20;

/** 深拷贝并剥离凭据/本地路径等字段，不修改调用方对象。 */
function sanitizeBackupValue(value: unknown, depth = 0): unknown {
    if (Array.isArray(value)) {
        if (depth >= MAX_SANITIZE_DEPTH) return [];
        return value.map((entry) => sanitizeBackupValue(entry, depth + 1));
    }
    if (!isRecord(value)) return value;
    if (depth >= MAX_SANITIZE_DEPTH) return {};
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
        if (key.startsWith('$') || key.toLowerCase().startsWith('_backup')) continue;
        if (TRANSIENT_OR_CREDENTIAL_KEYS.has(key.toLowerCase())) continue;
        result[key] = sanitizeBackupValue(entry, depth + 1);
    }
    return result;
}

function pickText(primary: unknown, fallback: unknown): string {
    if (typeof primary === 'string') return primary;
    if (typeof fallback === 'string') return fallback;
    return '';
}

/**
 * 将备份里的单首曲目归一为桌面端可存储的曲目。
 * - 平台/ID 归一为跨端稳定身份，并保留原始导出字段；
 * - 排除本地、电台、概念版与 kgc_ 曲目；
 * - 合并 sourceData 的播放字段，剥离凭据、临时地址与本地路径。
 */
export function normalizeBackupSong(value: unknown): IMusic.IMusicItem | null {
    if (!isRecord(value)) return null;
    const origin = resolveBackupSongOrigin(value);
    if (!origin) return null;

    const sourceData = parseBackupSourceData(value.sourceData);
    const merged = sourceData ? { ...sourceData, ...value } : value;
    const sanitized = sanitizeBackupValue(merged) as Record<string, unknown>;
    // sanitizeBackupValue 已递归处理，以下显式删除用于防御未知深度/异常结构。
    delete sanitized.sourceData;
    delete sanitized.url;
    delete sanitized.headers;
    delete sanitized.userAgent;
    delete sanitized.localPath;
    delete sanitized.folder;
    delete sanitized.fileMtime;
    delete sanitized.createdAt;
    delete sanitized.downloadData;

    const song: IMusic.IMusicItem = {
        ...sanitized,
        id: origin.id,
        platform: origin.platform,
        title: pickText(sanitized.title, sanitized.name),
        artist: pickText(sanitized.artist, sanitized.singer),
    };
    if (origin.backupPlatform) song._backupPlatform = origin.backupPlatform;
    if (origin.backupId) song._backupId = origin.backupId;
    if (
        'source' in value ||
        'sourceId' in value ||
        (sourceData && ('source' in sourceData || 'sourceId' in sourceData))
    ) {
        song.source = origin.platform;
        song.sourceId = origin.id;
    }
    if (typeof song.album !== 'string') delete song.album;
    if (typeof song.artwork !== 'string') delete song.artwork;
    if (typeof song.duration !== 'number' || !Number.isFinite(song.duration) || song.duration < 0) {
        delete song.duration;
    }
    return song;
}

/**
 * 导出给备份/WebDAV 的单首曲目：清洗并还原原始平台名与 ID，移除仅本机使用的备份元数据。
 */
export function toBackupSong(value: unknown): IMusic.IMusicItem | null {
    const song = normalizeBackupSong(value);
    if (!song) return null;
    const result: Record<string, unknown> = { ...song };
    if (typeof song._backupPlatform === 'string' && song._backupPlatform) {
        result.platform = song._backupPlatform;
    }
    if (typeof song._backupId === 'string' && song._backupId) {
        result.id = song._backupId;
    }
    delete result._backupPlatform;
    delete result._backupId;
    delete result.source;
    delete result.sourceId;
    return result as IMusic.IMusicItem;
}

/** 读取本项目 v1 和旧版无版本号备份；在任何歌单写入前验证完整结构。 */
export function parseBackupData(raw: string): IParsedBackup {
    const data: unknown = JSON.parse(raw);
    if (!isRecord(data) || (data.version !== undefined && data.version !== 1)) {
        throw new Error('不支持的备份文件格式');
    }
    if (!Array.isArray(data.musicSheets)) {
        throw new Error('备份的歌单列表无效');
    }

    const musicSheets: IBackupSheet[] = [];
    const ids = new Set<string>();
    let skippedSongsCount = 0;
    for (const [index, sheet] of data.musicSheets.entries()) {
        const id = isRecord(sheet) ? readBackupId(sheet.id) : null;
        if (
            !isRecord(sheet) ||
            id === null ||
            ids.has(id) ||
            typeof sheet.title !== 'string' ||
            !Array.isArray(sheet.musicList)
        ) {
            throw new Error(`备份中第 ${index + 1} 个歌单结构无效`);
        }

        const musicList: IMusic.IMusicItem[] = [];
        let radioCount = 0;
        let excludedCount = 0;
        for (const item of sheet.musicList) {
            // 旧版备份里的电台条目由独立电台分区管理，静默忽略且不污染跳过计数。
            if (
                isRecord(item) &&
                (isRadioBackupPlatform(item.platform) ||
                    (typeof item.platform !== 'string' && isRadioBackupPlatform(item.source)))
            ) {
                radioCount++;
                continue;
            }
            const song = normalizeBackupSong(item);
            if (song) {
                musicList.push(song);
                continue;
            }
            skippedSongsCount++;
            if (isExcludedBackupSong(item)) excludedCount++;
        }
        // 明确保存的空歌单合法；仅含电台/本地等不参与同步条目的歌单保留为空壳，
        // 但混有损坏条目的非空歌单仍不能当空歌单覆盖。
        if (sheet.musicList.length && !musicList.length) {
            if (radioCount + excludedCount < sheet.musicList.length) {
                throw new Error(`备份中第 ${index + 1} 个歌单没有可恢复的曲目`);
            }
        }
        ids.add(id);
        musicSheets.push({ id, title: sheet.title, musicList });
    }

    return {
        data: {
            version: 1,
            createdAt:
                typeof data.createdAt === 'number' && Number.isFinite(data.createdAt)
                    ? data.createdAt
                    : Date.now(),
            musicSheets,
        },
        skippedSongsCount,
    };
}
