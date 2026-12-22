import { tauriInvoke } from '@infra/tauriBridge/ipc';

export type SubsonicAuthMode = 'TOKEN' | 'API_KEY';
export type SubsonicLibraryKind = 'songs' | 'albums' | 'artists' | 'playlists' | 'favorites';

export interface SubsonicAccountInput {
    id?: string;
    name: string;
    baseUrl: string;
    username: string;
    secret: string;
    authMode: SubsonicAuthMode;
}

export interface SubsonicAccount {
    id: string;
    name: string;
    baseUrl: string;
    username: string;
    authMode: SubsonicAuthMode;
    serverType: string;
    serverVersion: string;
    apiVersion: string;
    openSubsonic: boolean;
    extensions: string[];
}

export interface SubsonicServerInfo {
    serverType: string;
    serverVersion: string;
    apiVersion: string;
    openSubsonic: boolean;
    extensions: string[];
}

export interface SubsonicItem {
    id: string;
    platform: string;
    title: string;
    name?: string;
    artist?: string;
    album?: string;
    artwork?: string;
    worksNum?: number;
    description?: string;
    duration?: number;
    coverArtId?: string;
}

const service = {
    listAccounts: () => tauriInvoke<SubsonicAccount[]>('subsonic_accounts'),
    test: (account: SubsonicAccountInput) =>
        tauriInvoke<SubsonicServerInfo>('subsonic_test', { account }),
    save: (account: SubsonicAccountInput) =>
        tauriInvoke<SubsonicAccount>('subsonic_save', { account }),
    remove: (id: string) => tauriInvoke<void>('subsonic_delete', { id }),
    list: (accountId: string, kind: 'albums' | 'artists' | 'playlists' | 'favorites') =>
        tauriInvoke<SubsonicItem[]>('subsonic_list', { accountId, kind }),
    search: (accountId: string, query: string, kind: SubsonicLibraryKind) =>
        tauriInvoke<SubsonicItem[]>('subsonic_search', { accountId, query, kind }),
    detail: (accountId: string, kind: 'albums' | 'artists' | 'playlists', itemId: string) =>
        tauriInvoke<IMusic.IMusicItem[]>('subsonic_detail', { accountId, kind, itemId }),
    streamUrl: (accountId: string, songId: string) =>
        tauriInvoke<string>('subsonic_stream_url', { accountId, songId }),
    lyrics: (accountId: string, songId: string) =>
        tauriInvoke<string | null>('subsonic_lyrics', { accountId, songId }),
    cover: (accountId: string, coverId: string) =>
        tauriInvoke<number[]>('subsonic_cover', { accountId, coverId }),
    star: (accountId: string, songId: string, starred: boolean) =>
        tauriInvoke<void>('subsonic_star', { accountId, songId, starred }),
};

export function parseSubsonicPlatform(platform: string): string | null {
    return platform.startsWith('subsonic:') ? platform.slice('subsonic:'.length) || null : null;
}

const artworkCache = new Map<string, string>();
const artworkPending = new Map<string, Promise<string | undefined>>();

function imageMime(bytes: number[]): string {
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)
        return 'image/png';
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
    if (
        bytes[0] === 0x52 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x46 &&
        bytes[8] === 0x57 &&
        bytes[9] === 0x45 &&
        bytes[10] === 0x42 &&
        bytes[11] === 0x50
    )
        return 'image/webp';
    return 'application/octet-stream';
}

export async function resolveSubsonicArtwork(
    artwork: string | undefined,
): Promise<string | undefined> {
    if (!artwork?.startsWith('subsonic-cover:')) return artwork;
    const [, accountId, coverId] = artwork.split(':');
    if (!accountId || !coverId) return undefined;
    const key = `${accountId}:${coverId}`;
    const cached = artworkCache.get(key);
    if (cached) return cached;
    const pending = artworkPending.get(key);
    if (pending) return pending;
    const request = service
        .cover(accountId, coverId)
        .then((bytes) => {
            if (!bytes?.length) return undefined;
            let binary = '';
            for (let offset = 0; offset < bytes.length; offset += 0x8000) {
                binary += String.fromCharCode(...bytes.slice(offset, offset + 0x8000));
            }
            const dataUrl = `data:${imageMime(bytes)};base64,${btoa(binary)}`;
            artworkCache.set(key, dataUrl);
            return dataUrl;
        })
        .catch((): undefined => undefined)
        .finally(() => artworkPending.delete(key));
    artworkPending.set(key, request);
    return request;
}

export default service;
