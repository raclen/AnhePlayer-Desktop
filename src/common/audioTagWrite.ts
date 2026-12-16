import LyricParser from './lyricParser';

/** 桌面端音频标签写入支持的容器格式。 */
export const AUDIO_TAG_WRITE_EXTENSIONS = new Set(['.mp3', '.m4a', '.flac', '.ogg', '.opus']);

export function isAudioTagWriteSupported(filePath: string | null | undefined): boolean {
    if (!filePath) return false;
    const separator = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
    const dot = filePath.lastIndexOf('.');
    if (dot <= separator) return false;
    return AUDIO_TAG_WRITE_EXTENSIONS.has(filePath.slice(dot).toLowerCase());
}

/** 保留原始 LRC 的 offset 等元数据，rich-only 歌词转换为通用行级格式。 */
export function lyricToEmbeddedText(
    source: ILyric.ILyricSource,
    musicItem: IMusic.IMusicItem,
): string {
    if (source.rawLrc?.trim()) return source.rawLrc;
    const parser = new LyricParser('', { musicItem, lyricSource: source });
    return parser.toString({ withTimestamp: parser.hasTimedLyrics, type: 'raw' });
}
