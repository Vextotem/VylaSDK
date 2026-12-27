import { fetchJson, getTmdbMetadata, resolveTmdbKey, USER_AGENT } from '../utils/helpers.js';

const DOMAIN = 'https://purstream.ad';
const API_BASE = 'https://api.purstream.ad/api/v1';

const HEADERS = {
    'User-Agent': USER_AGENT,
    Accept: 'application/json, text/plain, */*',
    Referer: `${DOMAIN}/`,
    Origin: DOMAIN,
    'X-Requested-With': 'XMLHttpRequest',
    'Sec-Fetch-Dest': 'empty',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Site': 'same-site',
};

export async function getStream(args) {
    const { id, s, e, sdk } = args || {};
    const isTv = s != null && e != null;
    const type = isTv ? 'tv' : 'movie';
    const apiKey = resolveTmdbKey(args, sdk);

    try {
        const meta = await getTmdbMetadata(id, isTv, apiKey);
        if (!meta?.titles?.length) return null;

        const title = meta.titles[0];
        const searchUrl = `${API_BASE}/search-bar/search/${encodeURIComponent(title)}`;

        const searchData = await fetchJson(searchUrl, {
            headers: HEADERS,
            signal: AbortSignal.timeout(10000),
        });

        const groups = searchData?.data?.items;
        const items = [groups?.movies, ...(isTv ? [groups?.tv, groups?.series] : [])]
            .flatMap(group => Array.isArray(group?.items) ? group.items : []);
        const sameType = items.filter(item => item?.type === type || (isTv && item?.type === 'series'));
        const titles = new Set(meta.titles.map(t => t.trim().toLowerCase()));
        const match = sameType.find(item => String(item.tmdb_id) === String(id))
            || sameType.find(item => {
                if (item.tmdb_id != null) return false;
                const year = String(item.release_date || item.first_air_date || '').slice(0, 4);
                return (!meta.year || !year || year === String(meta.year)) &&
                    [item.title, item.name, item.original_title].some(t => t && titles.has(String(t).trim().toLowerCase()));
            });

        if (!match?.id) return null;

        const streamUrl = isTv
            ? `${API_BASE}/stream/${match.id}/episode?season=${s}&episode=${e}`
            : `${API_BASE}/stream/${match.id}`;

        const json = await fetchJson(streamUrl, {
            headers: HEADERS,
            signal: AbortSignal.timeout(10000),
        });

        const sources = json?.data?.items?.sources;
        if (json?.type !== 'success' || !Array.isArray(sources) || !sources.length) return null;

        const streamHeaders = { 'User-Agent': USER_AGENT, Referer: DOMAIN + '/' };
        const allUrls = sources.filter(src => typeof src?.stream_url === 'string' && src.stream_url.trim())
            .map(src => ({
                url: src.stream_url,
                headers: streamHeaders,
                server: 'purstream',
                quality: src.source_name || 'Auto',
                type: src.format || 'hls',
                skipProxy: true,
            }));

        if (!allUrls.length) return null;

        return {
            url: allUrls[0].url,
            headers: allUrls[0].headers,
            allUrls,
        };
    } catch {
        return null;
    }
}