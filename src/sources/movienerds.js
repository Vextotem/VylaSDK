import { USER_AGENT } from '../utils/helpers.js';

const API_BASE = 'https://api.movienerds.online';
const STREAM_ORIGIN = 'https://vidrock.net';

const API_HEADERS = {
    Accept: 'application/json',
    'x-client-app': 'movienerds',
    ...(process.env.MOVIENERDS_APP_KEY ? { 'x-app-key': process.env.MOVIENERDS_APP_KEY } : {}),
};

const PLAYBACK_HEADERS = {
    'User-Agent': USER_AGENT,
    Referer: `${STREAM_ORIGIN}/`,
    Origin: STREAM_ORIGIN,
};

const BAD_PATTERNS = [
    'apopheniaatlas.site', 'lifestylefreedomlab.site', 'aoneroom.com/other',
    '/other/202', 'mb=1', 'b164fbfb4347792950bdfbfb563d39d9', 'dummy',
    'teaser', 'trailer', 'promo', 'sample', 'fastcloud.live', 'bigtits',
    'tiktokcdn.com', 'tiktokcdn', 'tos-alisg', 'tos-maliva', 'byteoversea',
    'ibytedtos', 'ibyteimg', 'bytedance', 'staticreverie.site', 'staticreverie',
];

function isBadUrl(url) {
    if (!url) return true;
    const lower = String(url).toLowerCase();
    let decoded = '';
    try { decoded = decodeURIComponent(lower); } catch { }
    return BAD_PATTERNS.some(p => lower.includes(p) || decoded.includes(p));
}

function playbackHeaders(headers) {
    const result = { ...PLAYBACK_HEADERS };
    for (const [key, value] of Object.entries(headers || {})) {
        const name = Object.keys(PLAYBACK_HEADERS).find(h => h.toLowerCase() === key.toLowerCase());
        if (name && typeof value === 'string' && value) result[name] = value;
    }
    return result;
}

function isValidSource(src) {
    if (!src || !src.url) return false;
    const url = String(src.url).toLowerCase();
    const rawUrl = String(src.rawUrl || '').toLowerCase();
    if (url.includes('unavailable') || rawUrl.includes('unavailable')) return false;
    if (!url.startsWith('http://') && !url.startsWith('https://')) return false;
    return !isBadUrl(url) && (!rawUrl || !isBadUrl(rawUrl));
}

export async function getStream(args) {
    const { id, s, e, config } = args || {};
    if (!id) return null;

    const isTv = s != null && e != null;
    const params = new URLSearchParams({
        tmdbId: String(id),
        type: isTv ? 'tv' : 'movie',
        lang: 'en',
    });

    if (isTv) {
        params.set('season', String(s));
        params.set('episode', String(e));
    }

    try {
        const res = await fetch(`${API_BASE}/api/stream?${params.toString()}`, {
            headers: API_HEADERS,
            signal: AbortSignal.timeout(config?.timeout || 35000),
        });

        if (!res.ok) return null;

        const data = await res.json();
        const sources = Array.isArray(data?.sources) ? data.sources.filter(isValidSource) : [];

        const direct = sources.filter(src => src.type !== 'embed' &&
            (src.isDirect !== false || ['mp4', 'hls', 'dash'].includes(src.type)));
        // An iframe URL is not an HLS playlist.
        if (!direct.length) return null;

        const allUrls = [];
        const seen = new Set();

        for (const src of direct) {
            if (seen.has(src.url)) continue;
            seen.add(src.url);

            const rawUrl = String(src.url);
            const type = src.type === 'hls' || /\.m3u8\b/i.test(rawUrl)
                ? 'hls' : (src.type === 'dash' || /\.mpd\b/i.test(rawUrl) ? 'dash' : 'mp4');
            const quality = src.quality
                ? (/^\d+$/.test(String(src.quality)) ? `${src.quality}p` : String(src.quality))
                : 'Auto';
            const serverName = src.server || src.name || 'Direct';

            allUrls.push({
                url: rawUrl,
                server: `MovieNerds - ${serverName}`,
                quality,
                type,
                headers: playbackHeaders(src.headers),
            });
        }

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