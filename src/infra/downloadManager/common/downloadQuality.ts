import { LX_QUALITY_MAP } from '../../pluginManager/common/lxMediaQuality';

export interface DownloadQualityOption {
    quality: IMusic.IQualityKey;
    size?: number | string;
}

type RawPlatform = 'qq' | 'kuwo';

interface QualityEntry {
    quality: IMusic.IQualityKey;
    size?: number | string;
    hasDetail: boolean;
}

const QUALITY_ORDER: readonly IMusic.IQualityKey[] = ['low', 'standard', 'high', 'super'];
// 正常音频文件不会超过 20 GiB，用上限挡掉明显异常的数值。
const MAX_TRUSTED_SIZE_BYTES = 20 * 1024 * 1024 * 1024;
const MAX_SIZE_TEXT_LENGTH = 32;
const HUMAN_SIZE_PATTERN = /^(\d+(?:\.\d+)?)\s*(B|KB|MB|GB|TB|KiB|MiB|GiB|TiB)$/i;
const SIZE_UNIT_BYTES: Record<string, number> = {
    B: 1,
    KB: 1024,
    MB: 1024 ** 2,
    GB: 1024 ** 3,
    TB: 1024 ** 4,
    KIB: 1024,
    MIB: 1024 ** 2,
    GIB: 1024 ** 3,
    TIB: 1024 ** 4,
};
const KUWO_BITRATE_QUALITY: Record<string, IMusic.IQualityKey> = {
    '128': 'low',
    '320': 'standard',
    '2000': 'high',
    '4000': 'super',
    '20900': 'super',
    '22000': 'super',
};
const QQ_SIZE_FIELDS: Record<IMusic.IQualityKey, readonly string[]> = {
    low: ['size128', 'size_128mp3', 'size_128'],
    standard: ['size320', 'size_320mp3', 'size_320'],
    high: ['sizeflac', 'size_flac'],
    super: ['sizehires', 'size_hires', 'size_flac24bit'],
};
const KUWO_MINFO_FIELD_PATTERN = /^n?_?minfo$/i;
const QQ_PLATFORM_ALIASES = new Set(['tx', 'qq', 'qqmusic', 'qq音乐', '企鹅', '企鹅音乐']);
const KUWO_PLATFORM_ALIASES = new Set(['kw', 'kuwo', 'kuwomusic', '酷我', '酷我音乐']);
const OTHER_PLATFORM_ALIASES = new Set([
    'kg',
    'kugou',
    'kugoumusic',
    'kg_concept',
    'kgconcept',
    '酷狗',
    '酷狗音乐',
    'wy',
    'netease',
    'neteasemusic',
    'neteasecloudmusic',
    '网易云',
    '网易云音乐',
    'mg',
    'migu',
    'migumusic',
    '咪咕',
    '咪咕音乐',
    'qs',
    'qishui',
    'qishuimusic',
    '汽水',
    '汽水音乐',
    'local',
    '本地',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolveQualityKey(value: unknown): IMusic.IQualityKey | undefined {
    if (typeof value !== 'string') return undefined;
    const normalized = value.trim().toLowerCase();
    if (!normalized) return undefined;
    return QUALITY_ORDER.find((quality) => LX_QUALITY_MAP[quality] === normalized);
}

function normalizeFileSize(value: unknown): number | string | undefined {
    if (typeof value === 'number') {
        return Number.isSafeInteger(value) && value > 0 && value <= MAX_TRUSTED_SIZE_BYTES
            ? value
            : undefined;
    }
    if (typeof value !== 'string') return undefined;
    const text = value.trim();
    if (!text || text.length > MAX_SIZE_TEXT_LENGTH) return undefined;
    if (/^\d+$/.test(text)) {
        const bytes = Number(text);
        return Number.isSafeInteger(bytes) && bytes > 0 && bytes <= MAX_TRUSTED_SIZE_BYTES
            ? bytes
            : undefined;
    }
    const match = HUMAN_SIZE_PATTERN.exec(text);
    if (!match) return undefined;
    const amount = Number(match[1]);
    const multiplier = SIZE_UNIT_BYTES[match[2].toUpperCase()];
    if (!Number.isFinite(amount) || amount <= 0 || !multiplier) return undefined;
    if (amount * multiplier > MAX_TRUSTED_SIZE_BYTES) return undefined;
    return text;
}

/** 过滤空值、零值、布尔占位与 NaN/Infinity 等非正常标识，避免把占位 128k 当成真实详情。 */
function hasTrustedToken(value: unknown): boolean {
    if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0;
    if (typeof value !== 'string') return false;
    const text = value.trim();
    if (!text) return false;
    const lower = text.toLowerCase();
    if (
        lower === 'null' ||
        lower === 'undefined' ||
        lower === 'false' ||
        lower === 'true' ||
        lower === 'nan' ||
        lower === 'infinity' ||
        lower === 'none'
    ) {
        return false;
    }
    const numeric = Number(text);
    if (!Number.isNaN(numeric)) return Number.isSafeInteger(numeric) && numeric > 0;
    return true;
}

function getEntry(
    entries: Map<IMusic.IQualityKey, QualityEntry>,
    quality: IMusic.IQualityKey,
): QualityEntry {
    let entry = entries.get(quality);
    if (!entry) {
        entry = { quality, hasDetail: false };
        entries.set(quality, entry);
    }
    return entry;
}

function mergeDetail(
    entries: Map<IMusic.IQualityKey, QualityEntry>,
    quality: IMusic.IQualityKey,
    sizeValue: unknown,
    detailValue?: unknown,
): void {
    const entry = getEntry(entries, quality);
    const size = normalizeFileSize(sizeValue);
    if (size !== undefined) {
        if (entry.size === undefined) entry.size = size;
        entry.hasDetail = true;
    }
    if (hasTrustedToken(detailValue)) entry.hasDetail = true;
}

function addLxQualityList(entries: Map<IMusic.IQualityKey, QualityEntry>, value: unknown): void {
    if (!Array.isArray(value)) return;
    for (const item of value) {
        if (typeof item === 'string') {
            const quality = resolveQualityKey(item);
            if (quality) getEntry(entries, quality);
            continue;
        }
        if (!isRecord(item)) continue;
        const quality = resolveQualityKey(item.type);
        if (!quality) continue;
        mergeDetail(entries, quality, item.size, item.hash);
    }
}

function addLxQualityMap(entries: Map<IMusic.IQualityKey, QualityEntry>, value: unknown): void {
    if (!isRecord(value)) return;
    for (const [rawType, detail] of Object.entries(value)) {
        const quality = resolveQualityKey(rawType);
        if (!quality) continue;
        if (isRecord(detail)) {
            mergeDetail(entries, quality, detail.size, detail.hash);
            continue;
        }
        // 非对象映射值只接受可信大小；null/数组/乱码等无效数据直接忽略。
        const size = normalizeFileSize(detail);
        if (size === undefined) continue;
        const entry = getEntry(entries, quality);
        if (entry.size === undefined) entry.size = size;
        entry.hasDetail = true;
    }
}

function collectLxQualities(entries: Map<IMusic.IQualityKey, QualityEntry>, source: unknown): void {
    if (!isRecord(source)) return;
    addLxQualityList(entries, source.types);
    addLxQualityMap(entries, source._types);
    addLxQualityList(entries, source.qualitys);
    addLxQualityMap(entries, source._qualitys);
}

function normalizePlatformText(value: unknown): string {
    return typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, '') : '';
}

function classifyDeclaredPlatform(value: unknown): RawPlatform | 'other' | null {
    const token = normalizePlatformText(value);
    if (!token) return null;
    if (QQ_PLATFORM_ALIASES.has(token)) return 'qq';
    if (KUWO_PLATFORM_ALIASES.has(token)) return 'kuwo';
    if (OTHER_PLATFORM_ALIASES.has(token)) return 'other';
    return null;
}

function resolveRawPlatform(musicItem: IMusic.IMusicItem): RawPlatform | null {
    const meta = isRecord(musicItem.meta) ? musicItem.meta : undefined;
    const declared = [musicItem.platform, musicItem.source, musicItem.lxSourceKey, meta?.source];
    for (const candidate of declared) {
        const kind = classifyDeclaredPlatform(candidate);
        if (kind === 'qq' || kind === 'kuwo') return kind;
        // 已知的其他平台优先锁定，不能被 rid 或 raw 里的偶然字段改写。
        if (kind === 'other') return null;
    }
    // 自定义展示名仅在带有强平台专属标识时才识别；两类标识同时出现按不确定处理。
    const qqIdentity =
        hasTrustedToken(musicItem.strMediaMid) || hasTrustedToken(musicItem.media_mid);
    const kuwoIdentity =
        hasTrustedToken(musicItem.rid) ||
        hasTrustedToken(musicItem.MUSICRID) ||
        hasTrustedToken(musicItem.musicrid) ||
        hasTrustedToken(musicItem.DC_TARGETID);
    if (qqIdentity && !kuwoIdentity) return 'qq';
    if (kuwoIdentity && !qqIdentity) return 'kuwo';
    return null;
}

function collectQqSizes(entries: Map<IMusic.IQualityKey, QualityEntry>, source: unknown): void {
    if (!isRecord(source)) return;
    const containers: Array<Record<string, unknown>> = [source];
    if (isRecord(source.file)) containers.push(source.file);
    for (const container of containers) {
        for (const quality of QUALITY_ORDER) {
            for (const field of QQ_SIZE_FIELDS[quality]) {
                if (!(field in container)) continue;
                const size = normalizeFileSize(container[field]);
                if (size === undefined) continue;
                const entry = getEntry(entries, quality);
                if (entry.size === undefined) entry.size = size;
                entry.hasDetail = true;
            }
        }
    }
}

function addKuwoMinfoText(entries: Map<IMusic.IQualityKey, QualityEntry>, text: string): void {
    for (const segment of text.split(';')) {
        const fields = new Map<string, string>();
        for (const part of segment.split(',')) {
            const separator = part.indexOf(':');
            if (separator <= 0) continue;
            const key = part.slice(0, separator).trim().toLowerCase();
            if (!key) continue;
            fields.set(key, part.slice(separator + 1).trim());
        }
        const quality = KUWO_BITRATE_QUALITY[fields.get('bitrate') ?? ''];
        if (!quality) continue;
        const size = normalizeFileSize(fields.get('size'));
        const entry = getEntry(entries, quality);
        if (size !== undefined) {
            if (entry.size === undefined) entry.size = size;
            entry.hasDetail = true;
        }
    }
}

function collectKuwoMinfo(entries: Map<IMusic.IQualityKey, QualityEntry>, source: unknown): void {
    if (!isRecord(source)) return;
    for (const [key, value] of Object.entries(source)) {
        if (!KUWO_MINFO_FIELD_PATTERN.test(key)) continue;
        if (typeof value !== 'string' || !value.trim()) continue;
        addKuwoMinfoText(entries, value);
    }
}

function finalizeQualityOptions(
    entries: Map<IMusic.IQualityKey, QualityEntry>,
): DownloadQualityOption[] {
    const options: DownloadQualityOption[] = [];
    for (const quality of QUALITY_ORDER) {
        const entry = entries.get(quality);
        if (!entry) continue;
        const option: DownloadQualityOption = { quality };
        if (entry.size !== undefined) option.size = entry.size;
        options.push(option);
    }
    if (options.length === 1 && options[0].quality === 'low' && !entries.get('low')?.hasDetail) {
        // 没有详情且只声明 128k 时是占位档位，不能当作真实可选音质展示。
        return [];
    }
    return options;
}

/** 只根据曲目元数据读取可选下载档位；返回空数组表示档位未知。 */
export function readDownloadQualityOptions(musicItem: IMusic.IMusicItem): DownloadQualityOption[] {
    if (!isRecord(musicItem)) return [];
    const entries = new Map<IMusic.IQualityKey, QualityEntry>();
    collectLxQualities(entries, musicItem);
    if (isRecord(musicItem.meta)) collectLxQualities(entries, musicItem.meta);
    const musicInfo = musicItem.musicInfo;
    if (isRecord(musicInfo)) {
        collectLxQualities(entries, musicInfo);
        if (isRecord(musicInfo.meta)) collectLxQualities(entries, musicInfo.meta);
    }
    const platform = resolveRawPlatform(musicItem);
    if (platform === 'qq') {
        collectQqSizes(entries, musicItem);
        collectQqSizes(entries, musicItem.raw);
    } else if (platform === 'kuwo') {
        collectKuwoMinfo(entries, musicItem);
        collectKuwoMinfo(entries, musicItem.raw);
    }
    return finalizeQualityOptions(entries);
}

/** 与洛雪脚本声明的档位取交集；undefined 表示旧脚本不限制。 */
export function filterDownloadQualityOptions(
    options: DownloadQualityOption[],
    lxQualities?: readonly string[],
): DownloadQualityOption[] {
    if (lxQualities === undefined) return options;
    if (!Array.isArray(lxQualities)) return options;
    const allowed = new Set<string>();
    for (const value of lxQualities) {
        if (typeof value !== 'string') continue;
        const normalized = value.trim().toLowerCase();
        if (normalized) allowed.add(normalized);
    }
    if (allowed.size === 0) return [];
    return options.filter((option) => {
        const lxQuality = LX_QUALITY_MAP[option.quality];
        return typeof lxQuality === 'string' && allowed.has(lxQuality);
    });
}
