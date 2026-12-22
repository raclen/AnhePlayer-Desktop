/**
 * 歌词在线补全译文 — 纯函数工具
 *
 * 只从在线歌词源提取译文 / 音译，叠加到当前歌词原文上；不改写原文，不做机器翻译。
 */
import LyricParser, { type IParsedLrcItem } from './lyricParser';
import { foldLineBreaks, formatLrcTimestamp } from './amllLyric';

function fnv1a(text: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; ++i) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
}

/** 当前歌词原文的稳定指纹；只包含原文相关字段，不含译文 / 音译 */
export function getLyricOriginalFingerprint(source: ILyric.ILyricSource): string {
    const payload = JSON.stringify({
        rawLrc: source.rawLrc ?? '',
        ttml: source.ttml ?? '',
        yrc: source.yrc ?? '',
        qrc: source.qrc ?? '',
        krc: source.krc ?? '',
        lines:
            source.lines?.map((line) => ({
                start: line.start,
                end: line.end ?? null,
                original: line.original,
                isBackground: Boolean(line.isBackground),
            })) ?? null,
    });
    return fnv1a(payload);
}

function hasOriginalLyric(source: ILyric.ILyricSource): boolean {
    return !!(
        source.rawLrc?.trim() ||
        source.ttml?.trim() ||
        source.yrc?.trim() ||
        source.qrc?.trim() ||
        source.krc?.trim() ||
        source.lines?.length
    );
}

/** 有原文时间轴时导出带时间戳 LRC，否则按纯文本行序导出 */
function itemsToAuxiliaryText(
    items: IParsedLrcItem[],
    role: 'translation' | 'romanization',
    timed: boolean,
): string {
    const rows: string[] = [];
    for (const item of items) {
        const text = item[role];
        if (typeof text !== 'string' || !text.trim()) continue;
        rows.push(
            timed
                ? `${formatLrcTimestamp(Math.round(item.time * 1000))} ${foldLineBreaks(text)}`
                : foldLineBreaks(text.trim()),
        );
    }
    return rows.join('\n');
}

/** 从在线歌词源提取译文；没有译文返回 null */
export function extractLyricAuxiliary(
    source: ILyric.ILyricSource | null | undefined,
): ILyric.ILyricTranslationSupplement | null {
    if (!source) return null;

    // 翻译-only 源直接保留译文，不能被“翻译提升为原文”的兼容逻辑吞掉
    if (!hasOriginalLyric(source)) {
        const translation = typeof source.translation === 'string' ? source.translation.trim() : '';
        if (!translation) return null;
        const romanization =
            typeof source.romanization === 'string' ? source.romanization.trim() : '';
        return {
            translation,
            ...(romanization ? { romanization } : {}),
        };
    }

    try {
        const parser = new LyricParser(source.rawLrc ?? '', { lyricSource: source });
        if (!parser.hasTranslation) return null;
        const items = parser.getLyricItems();
        const timed = parser.hasTimedLyrics;
        const translation = itemsToAuxiliaryText(items, 'translation', timed);
        if (!translation) return null;
        const romanization = parser.hasRomanization
            ? itemsToAuxiliaryText(items, 'romanization', timed)
            : '';
        return {
            translation,
            ...(romanization ? { romanization } : {}),
        };
    } catch {
        return null;
    }
}

/** 把补全译文叠加到当前歌词源；只补 translation 与缺失的 romanization，不改原文 */
export function mergeLyricSupplement(
    source: ILyric.ILyricSource,
    supplement: ILyric.ILyricTranslationSupplement,
): ILyric.ILyricSource {
    return {
        ...source,
        translation: supplement.translation,
        ...(source.romanization || !supplement.romanization
            ? {}
            : { romanization: supplement.romanization }),
    };
}

/** 合并后至少有一行真正配上译文才算有效 */
export function canApplyLyricSupplement(
    source: ILyric.ILyricSource,
    supplement: ILyric.ILyricTranslationSupplement,
): boolean {
    const merged = mergeLyricSupplement(source, supplement);
    try {
        const parser = new LyricParser(merged.rawLrc ?? '', {
            translation: merged.translation,
            lyricSource: merged,
        });
        return parser.hasTranslation;
    } catch {
        return false;
    }
}
