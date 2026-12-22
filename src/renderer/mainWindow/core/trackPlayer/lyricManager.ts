/**
 * LyricManager — 歌词获取、AMLL 数据解析与逐行追踪
 *
 * 通过 pluginManager 获取歌词源，使用 LyricParser 解析，
 * 播放进度变化时更新当前歌词行并写入 jotai atom。
 */
import LyricParser from '@common/lyricParser';
import { compositeKey } from '@common/mediaKey';
import { mergeLyricSupplement } from '@common/lyricSupplement';
import pluginManager from '@infra/pluginManager/renderer';
import mediaMeta from '@infra/mediaMeta/renderer';
import appConfig from '@infra/appConfig/renderer';
import neteaseAccount from '@infra/neteaseAccount/renderer';
import kugouConcept from '@infra/kugouAccount/renderer';
import { KUGOU_CONCEPT_SOURCE } from '@infra/kugouAccount/common/types';
import subsonic, { parseSubsonicPlatform } from '@infra/subsonic/renderer';
import { store, currentLyricAtom, progressAtom, associatedLyricAtom } from './store';

/** 歌词偏移写入 mediaMeta 的防抖延迟（ms） */
const OFFSET_PERSIST_DELAY = 500;

class LyricManager {
    private parser: LyricParser | null = null;
    /** 当前歌词对应的原始歌词源，用于在线补全译文与校验 */
    private currentLyricSource: ILyric.ILyricSource | null = null;
    private currentMusicKey: string | null = null;
    /** 每次 fetchLyric / reset 递增，用于丢弃切歌或重新加载歌词后的迟到结果 */
    private fetchEpoch = 0;
    /** 当前歌曲的 platform + musicId，用于写入 mediaMeta */
    private currentPlatform: string | null = null;
    private currentMusicId: string | null = null;
    /** 用户调整的歌词偏移（秒），正值表示歌词提前，负值表示歌词延后 */
    private userOffset = 0;
    /** 防抖写入 mediaMeta 的定时器 */
    private persistTimer: ReturnType<typeof setTimeout> | undefined = undefined;

    /** 获取并解析歌词 */
    async fetchLyric(musicItem: IMusic.IMusicItem): Promise<void> {
        const key = compositeKey(musicItem.platform, musicItem.id);
        const epoch = ++this.fetchEpoch;
        this.currentMusicKey = key;
        this.currentPlatform = musicItem.platform;
        this.currentMusicId = String(musicItem.id);

        // 从 mediaMeta 恢复该歌曲的歌词偏移和关联歌词信息
        const meta = await mediaMeta.getMeta(musicItem.platform, String(musicItem.id));
        // 等待期间可能已切歌或重新加载歌词，丢弃本次结果，避免覆盖新歌的偏移与关联歌词
        if (!this.isCurrentFetch(key, epoch)) return;
        this.userOffset = meta?.lyricOffset ?? 0;
        store.set(associatedLyricAtom, meta?.associatedLyric?.musicItem ?? null);

        try {
            let lyricSource: ILyric.ILyricSource | null = null;
            const subsonicAccountId = parseSubsonicPlatform(musicItem.platform);
            if (subsonicAccountId) {
                try {
                    const rawLrc = await subsonic.lyrics(subsonicAccountId, String(musicItem.id));
                    if (rawLrc) lyricSource = { rawLrc } as ILyric.ILyricSource;
                } catch {
                    // 服务器歌词不可用时保持空歌词，避免将带服务器账号 ID 的条目交给插件。
                }
            }
            if (!lyricSource && musicItem.platform === KUGOU_CONCEPT_SOURCE) {
                try {
                    const rawLrc = await kugouConcept.resolveLyrics(musicItem);
                    if (rawLrc) lyricSource = { rawLrc } as ILyric.ILyricSource;
                } catch {
                    // 酷狗歌词失败时继续尝试本平台插件兜底。
                }
            }
            if (!lyricSource && !subsonicAccountId) {
                lyricSource = await pluginManager.adapters.getLyric(musicItem);
            }

            // 若插件未获取到歌词且属于网易云平台，尝试从网易云接口获取官方歌词
            if (!this.hasLyricSource(lyricSource) && musicItem.platform === 'wy') {
                try {
                    const officialLyric = await neteaseAccount.getLyric(String(musicItem.id));
                    if (officialLyric?.rawLrc || officialLyric?.yrc) {
                        lyricSource = officialLyric;
                    }
                } catch {
                    // ignore
                }
            }

            // 切歌或重新加载了歌词，丢弃旧结果
            if (!this.isCurrentFetch(key, epoch)) return;

            if (!this.hasLyricSource(lyricSource)) {
                this.parser = null;
                this.currentLyricSource = null;
                store.set(currentLyricAtom, null);
                return;
            }

            this.parser = new LyricParser(lyricSource.rawLrc ?? '', {
                musicItem,
                translation: lyricSource.translation,
                lyricSource,
            });
            this.currentLyricSource = lyricSource;

            // C-17: 初始定位到当前播放时间（恢复播放等场景，避免歌词从头开始）
            const currentTime = store.get(progressAtom).currentTime;
            store.set(currentLyricAtom, {
                parser: this.parser,
                currentLrc: this.parser.getPosition(currentTime + this.userOffset) ?? undefined,
            });

            if (!this.parser.hasTranslation) {
                void this.supplementTranslation(musicItem, key, epoch, lyricSource);
            }
        } catch {
            if (this.isCurrentFetch(key, epoch)) {
                this.parser = null;
                this.currentLyricSource = null;
                store.set(currentLyricAtom, null);
            }
        }
    }

    /** 根据播放进度更新当前歌词行 */
    updatePosition(currentTime: number): void {
        if (!this.parser) return;

        const lyricItem = this.parser.getPosition(currentTime + this.userOffset);
        const prev = store.get(currentLyricAtom);

        if (prev?.currentLrc?.index !== lyricItem?.index) {
            store.set(currentLyricAtom, {
                parser: this.parser,
                currentLrc: lyricItem ?? undefined,
            });
        }
    }

    /** 重置 */
    reset(): void {
        this.fetchEpoch++;
        this.parser = null;
        this.currentLyricSource = null;
        this.currentMusicKey = null;
        this.currentPlatform = null;
        this.currentMusicId = null;
        this.userOffset = 0;
        clearTimeout(this.persistTimer);
        store.set(currentLyricAtom, null);
        store.set(associatedLyricAtom, null);
    }

    /** 获取当前用户歌词偏移（秒） */
    getUserOffset(): number {
        return this.userOffset;
    }

    /** 设置用户歌词偏移（秒），并立即刷新当前歌词行 */
    setUserOffset(offset: number): void {
        this.userOffset = offset;
        const currentTime = store.get(progressAtom).currentTime;
        this.updatePosition(currentTime);

        // 防抖写入 mediaMeta
        clearTimeout(this.persistTimer);
        const platform = this.currentPlatform;
        const musicId = this.currentMusicId;
        if (platform && musicId) {
            this.persistTimer = setTimeout(() => {
                // 确保写入时仍是同一首歌
                if (this.currentPlatform !== platform || this.currentMusicId !== musicId) return;
                if (offset === 0) {
                    mediaMeta.setMeta(platform, musicId, { lyricOffset: null });
                } else {
                    mediaMeta.setMeta(platform, musicId, { lyricOffset: offset });
                }
            }, OFFSET_PERSIST_DELAY);
        }
    }

    /** 强制重新加载当前歌曲歌词（用于关联/取消关联歌词后刷新） */
    async refreshLyric(musicItem: IMusic.IMusicItem): Promise<void> {
        // 清除当前歌词状态，让 fetchLyric 重新加载
        this.parser = null;
        this.currentLyricSource = null;
        this.currentMusicKey = null;
        store.set(currentLyricAtom, null);
        await this.fetchLyric(musicItem);
    }

    private hasLyricSource(
        source: ILyric.ILyricSource | null | undefined,
    ): source is ILyric.ILyricSource {
        return !!(
            source?.rawLrc ||
            source?.ttml ||
            source?.yrc ||
            source?.qrc ||
            source?.krc ||
            source?.lines?.length ||
            source?.translation
        );
    }

    /** 当前 fetch 是否仍是活动请求（切歌、重新加载歌词或 reset 后旧结果作废） */
    private isCurrentFetch(key: string, epoch: number): boolean {
        return this.currentMusicKey === key && this.fetchEpoch === epoch;
    }

    /**
     * 当前歌词没有译文且开启了「歌词在线补全翻译」时，后台联网补全译文。
     * 只补译文、不改写原文；迟到结果在切歌、重新加载歌词或关闭开关后丢弃。
     */
    private async supplementTranslation(
        musicItem: IMusic.IMusicItem,
        key: string,
        epoch: number,
        baseSource: ILyric.ILyricSource,
    ): Promise<void> {
        if (appConfig.getConfigByKey('lyric.translationSupplement') !== true) return;
        try {
            const supplement = await pluginManager.adapters.supplementLyricTranslation(
                musicItem,
                baseSource,
            );
            if (!supplement) return;
            if (!this.isCurrentFetch(key, epoch)) return;
            if (appConfig.getConfigByKey('lyric.translationSupplement') !== true) return;

            const merged = mergeLyricSupplement(baseSource, supplement);
            const parser = new LyricParser(merged.rawLrc ?? '', {
                musicItem,
                translation: merged.translation,
                lyricSource: merged,
            });
            if (!parser.hasTranslation) return;

            this.parser = parser;
            this.currentLyricSource = merged;
            const currentTime = store.get(progressAtom).currentTime;
            store.set(currentLyricAtom, {
                parser,
                currentLrc: parser.getPosition(currentTime + this.userOffset) ?? undefined,
            });
        } catch {
            // 在线补全失败不影响本地歌词显示
        }
    }
}

export default LyricManager;
