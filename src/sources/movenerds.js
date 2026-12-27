import { getTmdbMetadata, getUA, resolveTmdbKey } from '../utils/helpers.js';

const BASE_URL = 'https://movenerds.space';
const API_BASE = 'https://api.movenerds.space/api';

function mapSource(source) {
    if (!source || !source.url) return null;
    if (typeof source.url !== 'string') return null;
    const type = source.type || (/\.m3u8\b/i.test(source.url) ? 'hls' : /\.mp4\b/i.test(source.url) ? 'mp4' : '');
    if (type !== 'hls' && type !== 'mp4') return null;
    if (!/^https?:\/\//.test(source.url)) return null;

    return {
        url: source.url,
        headers: {
            'User-Agent': source.headers?.['User-Agent'] || getUA(),
            Referer: source.headers?.Referer || `${BASE_URL}/`,
            Origin: source.headers?.Origin || BASE_URL,
        },
        server: source.name || source.providerName || 'MoverNerds',
        quality: source.quality || '1080p',
        type,
        skipProxy: true,
    };
}

export async function getStream(args) {
    const { id, s, e, sdk } = args || {};
    const isTv = s != null && e != null;
    const apiKey = resolveTmdbKey(args, sdk);

    const meta = await getTmdbMetadata(id, isTv, apiKey);
    if (!meta?.title) return null;

    const params = new URLSearchParams({
        tmdbId: String(id),
        type: isTv ? 'tv' : 'movie',
        title: meta.title,
    });
    if (meta.year) params.set('year', String(meta.year));
    if (isTv) {
        params.set('season', String(s));
        params.set('episode', String(e));
        params.set('language', 'en');
    }

    const url = `${API_BASE}/stream?${params.toString()}`;
    const headers = {
        'User-Agent': getUA(),
        Accept: 'application/json',
        Referer: `${BASE_URL}/`,
        Origin: BASE_URL,
    };

    try {
        const res = await fetch(url, {
            headers,
            signal: AbortSignal.timeout(20000),
        });
        if (!res.ok) return null;

        const data = await res.json();
        const primary = Array.isArray(data?.primarySources) ? data.primarySources : [];
        const alternates = Object.values(data?.allProviders || {}).flatMap(group =>
            Array.isArray(group) ? group : (Array.isArray(group?.sources) ? group.sources : [group]));
        const seen = new Set();
        const allUrls = [...primary, ...alternates].map(mapSource)
            .filter(item => item && !seen.has(item.url) && seen.add(item.url));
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