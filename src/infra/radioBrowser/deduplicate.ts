import { normalizeRadioCountryCode } from '@common/radioBrowser';

export interface IRadioDedupeStation {
    id: string;
    title: string;
    radioBrowser: {
        country: string;
        countryCode: string;
        state?: string;
    };
}

const ATTACHED_STREAM_KEY = Symbol('anhe.radio.streamKey');
const NO_STATE = '*';
const VOLATILE_QUERY_PARAMETERS = new Set([
    'access_token',
    'auth',
    'authorization',
    'cachebuster',
    'expires',
    'expiry',
    'nonce',
    'session',
    'sessionid',
    'sig',
    'signature',
    'token',
]);

function normalizeName(value: string): string {
    const tokens = value
        .normalize('NFD')
        .toLowerCase()
        .replace(/\p{M}+/gu, '')
        .split(/[^\p{L}\p{N}]+/gu)
        .filter(Boolean);
    // Radio Browser 常在同一台名后附加通用的 Radio 字样，例如 “LOVE 972 Radio”。
    while (tokens[tokens.length - 1] === 'radio') tokens.pop();
    return tokens.join('');
}

/**
 * 生成只用于当次内存去重的直播流键。调用方不得把该键或原始地址写入缓存、收藏、历史或队列。
 */
export function normalizeRadioStreamKey(value: string): string | null {
    try {
        const url = new URL(value.trim());
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

        const path = url.pathname.replace(/\/+$/, '') || '/';
        const query = [...new Set(url.searchParams.keys())]
            .filter((name) => !VOLATILE_QUERY_PARAMETERS.has(name.toLowerCase()))
            .flatMap((name) =>
                url.searchParams
                    .getAll(name)
                    .map((parameter) => `${name.toLowerCase()}=${parameter}`),
            )
            .sort()
            .join('&');
        // 根路径加上易变凭据不足以识别频道，避免把同域名下不同频道误并。
        if (path === '/' && !query) return null;

        const port = url.port && url.port !== '80' && url.port !== '443' ? `:${url.port}` : '';
        return `stream:${url.hostname.toLowerCase()}${port}${path}${query ? `?${query}` : ''}`;
    } catch {
        return null;
    }
}

export function attachRadioStationStreamKey(station: object, streamUrl: string): void {
    const key = normalizeRadioStreamKey(streamUrl);
    if (!key) return;
    Object.defineProperty(station, ATTACHED_STREAM_KEY, {
        value: key,
        configurable: true,
    });
}

function streamKeyOf(station: object): string | null {
    const key = (station as { [ATTACHED_STREAM_KEY]?: unknown })[ATTACHED_STREAM_KEY];
    return typeof key === 'string' ? key : null;
}

function regionKey(station: IRadioDedupeStation): string | null {
    const countryCode = normalizeRadioCountryCode(station.radioBrowser.countryCode);
    if (countryCode) return `code:${countryCode}`;
    const country = normalizeName(station.radioBrowser.country);
    return country ? `country:${country}` : null;
}

function regionalNameKey(station: IRadioDedupeStation): string | null {
    const region = regionKey(station);
    if (!region) return null;
    const state = normalizeName(station.radioBrowser.state ?? '') || NO_STATE;
    const name = normalizeName(station.title);
    return name ? `name:${region}:${state}:${name}` : null;
}

/**
 * 全球目录展示去重，保留第一次出现的条目和它的原始 UUID。
 * 流地址键只来自 mapStation 的当次内存附加属性；缓存与持久化数据没有该属性。
 */
export function deduplicateRadioStations<T extends IRadioDedupeStation>(
    stations: readonly T[],
): T[] {
    const seenIds = new Set<string>();
    const seenStreams = new Set<string>();
    const seenRegionalNames = new Set<string>();
    const result: T[] = [];

    for (const station of stations) {
        const id = station.id.trim().toLowerCase();
        const idKey = id ? `uuid:${id}` : null;
        const streamKey = streamKeyOf(station);
        const nameKey = regionalNameKey(station);
        const duplicate =
            (idKey !== null && seenIds.has(idKey)) ||
            (streamKey !== null && seenStreams.has(streamKey)) ||
            (nameKey !== null && seenRegionalNames.has(nameKey));

        // 被判定重复的条目也要记住其他键，覆盖不同镜像或格式之间的别名链。
        if (idKey !== null) seenIds.add(idKey);
        if (streamKey !== null) seenStreams.add(streamKey);
        if (nameKey !== null) seenRegionalNames.add(nameKey);
        if (!duplicate) result.push(station);
    }
    return result;
}
