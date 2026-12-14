/**
 * 热门歌单筛选历史 — 按平台隔离存储于 syncKV
 *
 * - 忽略默认标签（空 id）与无效条目
 * - 新增记录按 id 去重并置顶，最多保留 12 条
 */

import { syncKV } from '@renderer/common/kvStore';

const KV_KEY = 'recommendSheets.tagHistory' as const;
export const MAX_RECOMMEND_TAG_HISTORY = 12;

function sanitizeTag(tag: IMedia.IUnique | null | undefined): IMedia.IUnique | null {
    if (!tag) return null;
    const id = typeof tag.id === 'string' ? tag.id.trim() : '';
    const title = typeof tag.title === 'string' ? tag.title.trim() : '';
    if (!id || !title) return null;
    return { id, title };
}

export function normalizeTagHistoryList(items: unknown): IMedia.IUnique[] {
    if (!Array.isArray(items)) return [];
    const seen = new Set<string>();
    const result: IMedia.IUnique[] = [];
    for (const item of items) {
        const clean = sanitizeTag(item as IMedia.IUnique);
        if (!clean || seen.has(clean.id)) continue;
        seen.add(clean.id);
        result.push(clean);
        if (result.length >= MAX_RECOMMEND_TAG_HISTORY) break;
    }
    return result;
}

export function appendTagHistoryList(
    prev: readonly IMedia.IUnique[],
    tag: IMedia.IUnique,
): IMedia.IUnique[] {
    const clean = sanitizeTag(tag);
    if (!clean) return normalizeTagHistoryList(prev);
    const filtered = normalizeTagHistoryList(prev).filter((item) => item.id !== clean.id);
    return [clean, ...filtered].slice(0, MAX_RECOMMEND_TAG_HISTORY);
}

function readAllHistory(): Record<string, IMedia.IUnique[]> {
    const raw = syncKV.get(KV_KEY);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return raw;
}

/** 读取指定平台的歌单筛选历史（最近在前） */
export function getRecommendTagHistory(platformKey: string): IMedia.IUnique[] {
    const key = platformKey.trim();
    if (!key) return [];
    const all = readAllHistory();
    return normalizeTagHistoryList(all[key]);
}

/** 记录一条筛选历史（去重 + 置顶 + 截断） */
export function addRecommendTagHistory(platformKey: string, tag: IMedia.IUnique): IMedia.IUnique[] {
    const key = platformKey.trim();
    if (!key) return [];
    const all = readAllHistory();
    const next = appendTagHistoryList(normalizeTagHistoryList(all[key]), tag);
    syncKV.set(KV_KEY, { ...all, [key]: next });
    return next;
}

/** 清空指定平台的筛选历史 */
export function clearRecommendTagHistory(platformKey: string): void {
    const key = platformKey.trim();
    if (!key) return;
    const all = readAllHistory();
    if (!(key in all)) return;
    const next = { ...all };
    delete next[key];
    if (Object.keys(next).length === 0) {
        syncKV.remove(KV_KEY);
    } else {
        syncKV.set(KV_KEY, next);
    }
}
