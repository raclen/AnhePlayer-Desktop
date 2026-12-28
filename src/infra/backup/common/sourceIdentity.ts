/**
 * 跨端备份使用的稳定在线来源身份。
 * 与 Android PlaylistBackupMapper 的 normalizeSyncPlatform / resolveItemOrigin 对齐：
 * 标准平台代码为 wy / tx / kg / kw / mg / qs，同时兼容旧备份中的展示名与 `wy@123` 形式。
 */

export interface IBackupSongOrigin {
    platform: string;
    id: string;
    /** 导出时还原的原始平台名；与归一后的 platform 不同时才有值。 */
    backupPlatform?: string;
    /** 导出时还原的原始 ID（如 wy@123）；与清理后的 id 不同时才有值。 */
    backupId?: string;
}

const SOURCE_ALIASES: Record<string, string> = {
    wy: 'wy',
    netease: 'wy',
    '163': 'wy',
    tx: 'tx',
    qq: 'tx',
    yqq: 'tx',
    qqmusic: 'tx',
    tencent: 'tx',
    kg: 'kg',
    kugou: 'kg',
    kw: 'kw',
    kuwo: 'kw',
    mg: 'mg',
    migu: 'mg',
    qs: 'qs',
    qishui: 'qs',
    soda: 'qs',
};

const SUFFIX_ALIASES: Array<[string, string]> = [
    ['-wy', 'wy'],
    ['-tx', 'tx'],
    ['-kg', 'kg'],
    ['-kw', 'kw'],
    ['-mg', 'mg'],
    ['-qs', 'qs'],
    ['-qishui', 'qs'],
];

export const EXCLUDED_BACKUP_PLATFORMS = new Set([
    'local',
    'radio-browser',
    'radio-domestic',
    'kg_concept',
    'qsvip',
    'qq svip',
]);

/** 是否为不参与跨端同步的本地、电台、概念版或账号音质平台。 */
export function isExcludedBackupPlatform(raw: unknown): boolean {
    if (typeof raw !== 'string') return false;
    const trimmed = raw.trim();
    if (!trimmed) return false;
    const lower = trimmed.toLowerCase();
    return (
        EXCLUDED_BACKUP_PLATFORMS.has(lower) ||
        trimmed === '本地' ||
        trimmed === '本地音乐' ||
        trimmed.includes('本地') ||
        trimmed.includes('概念')
    );
}

/** 旧备份里的电台条目由独立电台分区管理，解析时静默忽略，不视为损坏数据。 */
export function isRadioBackupPlatform(raw: unknown): boolean {
    if (typeof raw !== 'string') return false;
    const lower = raw.trim().toLowerCase();
    return lower === 'radio-browser' || lower === 'radio-domestic';
}

/**
 * 将平台展示名/别名归一为标准来源代码。
 * 返回 null 表示不是内置洛雪来源（可能是不支持的平台或第三方插件）。
 */
export function normalizeSourcePlatform(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed || isExcludedBackupPlatform(trimmed)) return null;
    const lower = trimmed.toLowerCase();
    if (lower.startsWith('subsonic:')) {
        const server = trimmed.slice('subsonic:'.length).trim();
        return server ? `subsonic:${server}` : null;
    }
    if (Object.prototype.hasOwnProperty.call(SOURCE_ALIASES, lower)) {
        return SOURCE_ALIASES[lower];
    }
    for (const [suffix, platform] of SUFFIX_ALIASES) {
        if (lower.endsWith(suffix)) return platform;
    }
    if (trimmed === '网易音乐' || trimmed.includes('网易云') || trimmed.includes('小芸'))
        return 'wy';
    if (
        lower.includes('qq音乐') ||
        lower.includes('qq 音乐') ||
        trimmed.includes('腾讯音乐') ||
        trimmed.includes('小秋')
    ) {
        return 'tx';
    }
    if (trimmed.includes('酷狗') || trimmed.includes('小枸')) return 'kg';
    if (trimmed.includes('酷我') || trimmed.includes('小蜗')) return 'kw';
    if (trimmed.includes('咪咕') || trimmed.includes('小蜜')) return 'mg';
    if (trimmed.includes('汽水')) return 'qs';
    return null;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** 读取非空、无控制字符的曲目 ID；数字 ID 转为十进制字符串。 */
export function readBackupId(value: unknown): string | null {
    if (typeof value === 'string') {
        const trimmed = value.trim();
        return trimmed && !trimmed.includes('\0') ? trimmed : null;
    }
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    return null;
}

/** Android sourceData 为 JSON 字符串；同时兼容已解析的对象。 */
export function parseBackupSourceData(value: unknown): Record<string, unknown> | null {
    if (isRecord(value)) return value;
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed.startsWith('{')) return null;
    try {
        const parsed: unknown = JSON.parse(trimmed);
        return isRecord(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

function readHash(
    item: Record<string, unknown>,
    sourceData: Record<string, unknown> | null,
): string {
    for (const candidate of [item.hash, item.HASH, sourceData?.hash, sourceData?.HASH]) {
        if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
    }
    return '';
}

/**
 * 解析备份曲目的跨端身份，返回清理后的 platform/id 与需要原样导出的原始字段。
 * 本地/电台/概念版/`kgc_` 曲目返回 null；非内置平台的第三方插件曲目保留原平台名。
 */
export function resolveBackupSongOrigin(value: unknown): IBackupSongOrigin | null {
    if (!isRecord(value)) return null;
    const sourceData = parseBackupSourceData(value.sourceData);
    const rawPlatformField = typeof value.platform === 'string' ? value.platform.trim() : '';
    const rawSourceField = typeof value.source === 'string' ? value.source.trim() : '';
    if (
        isRadioBackupPlatform(rawPlatformField) ||
        isRadioBackupPlatform(rawSourceField) ||
        isExcludedBackupPlatform(rawPlatformField) ||
        isExcludedBackupPlatform(rawSourceField)
    ) {
        return null;
    }

    const rawId =
        readBackupId(value.id) ??
        readBackupId(value.sourceId) ??
        readBackupId(sourceData?._backupId) ??
        readBackupId(sourceData?.id);
    if (!rawId) return null;

    const atIndex = rawId.indexOf('@');
    const prefixText =
        atIndex > 0 && atIndex < rawId.length - 1 ? rawId.slice(0, atIndex).trim() : '';
    if (prefixText && isExcludedBackupPlatform(prefixText)) return null;

    const directPlatform =
        normalizeSourcePlatform(rawPlatformField) ??
        normalizeSourcePlatform(rawSourceField) ??
        normalizeSourcePlatform(sourceData?._backupPlatform) ??
        normalizeSourcePlatform(sourceData?.source) ??
        normalizeSourcePlatform(sourceData?.platform);
    const idPrefixPlatform = prefixText ? normalizeSourcePlatform(prefixText) : null;
    // 平台字段与 ID 前缀明确指向不同来源时拒绝，避免把 A 平台歌曲串到 B 平台。
    if (directPlatform && idPrefixPlatform && directPlatform !== idPrefixPlatform) return null;

    let platform: string | null = directPlatform ?? idPrefixPlatform;
    if (!platform) {
        const fallback = rawPlatformField || rawSourceField || prefixText;
        if (!fallback || isExcludedBackupPlatform(fallback)) return null;
        platform = fallback;
    }

    const strippedId = idPrefixPlatform ? rawId.slice(atIndex + 1).trim() : '';
    const id = idPrefixPlatform && idPrefixPlatform === platform && strippedId ? strippedId : rawId;
    if (!id || id.includes('\0')) return null;
    // 酷狗概念版曲目使用 kgc_ 前缀，绝不能被归一成洛雪 kg 曲目。
    if (platform === 'kg' && id.toLowerCase().startsWith('kgc_')) return null;
    if (platform === 'kg' && readHash(value, sourceData).toLowerCase().startsWith('kgc_')) {
        return null;
    }

    const existingBackupPlatform =
        typeof value._backupPlatform === 'string' ? value._backupPlatform.trim() : '';
    const existingBackupId = typeof value._backupId === 'string' ? value._backupId.trim() : '';
    const backupPlatform =
        (existingBackupPlatform && normalizeSourcePlatform(existingBackupPlatform) === platform
            ? existingBackupPlatform
            : '') ||
        (rawPlatformField && rawPlatformField !== platform ? rawPlatformField : '') ||
        (prefixText && prefixText !== platform ? prefixText : '') ||
        (rawSourceField && rawSourceField !== platform ? rawSourceField : '');
    const backupId = existingBackupId || rawId;

    return {
        platform,
        id,
        ...(backupPlatform && backupPlatform !== platform ? { backupPlatform } : {}),
        ...(backupId && backupId !== id ? { backupId } : {}),
    };
}

/** 跨端去重/哈希使用的规范键，能识别同源异名平台与 `wy@123` 前缀 ID。 */
export function canonicalBackupKey(value: unknown): string | null {
    const origin = resolveBackupSongOrigin(value);
    return origin ? `${origin.platform}\u0000${origin.id}` : null;
}

/** 判断条目是否属于应被排除的本地/概念版/账号音质类曲目（电台单独静默处理）。 */
export function isExcludedBackupSong(value: unknown): boolean {
    if (!isRecord(value)) return false;
    const platformField = typeof value.platform === 'string' ? value.platform.trim() : '';
    const sourceField = typeof value.source === 'string' ? value.source.trim() : '';
    if (isExcludedBackupPlatform(platformField) || isExcludedBackupPlatform(sourceField)) {
        return true;
    }
    const rawId = readBackupId(value.id) ?? readBackupId(value.sourceId) ?? '';
    if (rawId) {
        const atIndex = rawId.indexOf('@');
        if (atIndex > 0 && isExcludedBackupPlatform(rawId.slice(0, atIndex).trim())) return true;
        const platform =
            normalizeSourcePlatform(platformField) ?? normalizeSourcePlatform(sourceField);
        if (platform === 'kg' && rawId.toLowerCase().startsWith('kgc_')) return true;
    }
    const sourceData = parseBackupSourceData(value.sourceData);
    if (sourceData) {
        if (isExcludedBackupSong({ ...sourceData, sourceData: undefined })) return true;
    }
    if (readHash(value, sourceData).toLowerCase().startsWith('kgc_')) {
        const platform =
            normalizeSourcePlatform(platformField) ?? normalizeSourcePlatform(sourceField);
        if (platform === 'kg') return true;
    }
    return false;
}
