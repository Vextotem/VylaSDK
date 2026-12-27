import { resolveTmdbKey, USER_AGENT, fetchText, fetchJson } from '../utils/helpers.js';

const TMDB_BASE = 'https://api.themoviedb.org/3';
const LM_DOMAINS = ['https://www.lookmovie2.to', 'https://lookmovie2.to', 'https://lookmovie.foundation'];
const HEADERS_BASE = { 'User-Agent': USER_AGENT, 'Accept-Language': 'en-US,en;q=0.9' };

async function searchLookMovie(type, title, year, clientIP) {
    for (const base of LM_DOMAINS) {
        try {
            const headers = { ...HEADERS_BASE, 'Accept': 'application/json', 'Referer': `${base}/`, 'X-Requested-With': 'XMLHttpRequest', ...(clientIP && { 'X-Forwarded-For': clientIP }) };
            const data = await fetchJson(`${base}/api/v1/${type}/do-search/?q=${encodeURIComponent(title)}`, { headers, signal: AbortSignal.timeout(4000) });
            const results = data?.result;
            if (results?.length) {
                const match = results.find(r => String(r.year) === String(year)) ?? results.find(r => r.title?.toLowerCase() === title.toLowerCase()) ?? results[0];
                if (match) return { match, base };
            }
        } catch { }
    }
    return null;
}

const STORAGE_RE = /window\[['"](?:movie|show)_storage['"]\]\s*=\s*\{/;
const ID_MOVIE_RE = /['"]?(?:id_movie|movieId)['"]?\s*[:=]\s*['"]?(\d+)['"]?/i;

// Storage often contains nested season and episode lists before the scalar fields.
function balanced(text, start) {
    const end = text[start] === '{' ? '}' : ']';
    let depth = 0, quote = '';
    for (let i = start; i < text.length; i++) {
        const ch = text[i];
        if (quote) {
            if (ch === '\\') i++;
            else if (ch === quote) quote = '';
        } else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === text[start]) depth++;
        else if (ch === end && --depth === 0) return text.slice(start, i + 1);
    }
    return '';
}

function getEpisodeIdFast(html, storage, s, e) {
    const marker = /["']?seasons["']?\s*:\s*\[/.exec(storage);
    if (marker) {
        try {
            const seasons = JSON.parse(balanced(storage, marker.index + marker[0].length - 1));
            const season = seasons.find(x => Number(x?.season ?? x?.meta?.season) === Number(s));
            const entries = season?.episodes || [];
            const episode = Object.values(entries).find(x => Number(x?.episode) === Number(e))
                || (!Array.isArray(entries) && entries[e]?.episode == null && entries[e]);
            const id = episode?.id_episode ?? episode?.id;
            if (id != null) return String(id);
        } catch { /* Older pages put the episode list in HTML attributes. */ }
    }
    for (const [tag] of html.matchAll(/<[^<>]*\bdata-episode\s*=[^<>]*>/gi)) {
        const season = tag.match(/\bdata-season\s*=\s*["'](\d+)["']/i);
        const episode = tag.match(/\bdata-episode\s*=\s*["'](\d+)["']/i);
        if (Number(season?.[1]) === Number(s) && Number(episode?.[1]) === Number(e)) {
            const id = tag.match(/\bdata-id\s*=\s*["'](\d+)["']/i);
            if (id) return id[1];
        }
    }
    // Match only properties of the same episode object.
    for (const [obj] of html.matchAll(/\{[^{}]*\bid_episode\b[^{}]*\}/gi)) {
        const season = obj.match(/\bseason["']?\s*:\s*["']?(\d+)/i);
        const episode = obj.match(/\bepisode["']?\s*:\s*["']?(\d+)/i);
        if (Number(season?.[1]) === Number(s) && Number(episode?.[1]) === Number(e)) {
            const id = obj.match(/\bid_episode["']?\s*:\s*["']?(\d+)/i);
            if (id) return id[1];
        }
    }
    return null;
}

export async function getStream(args) {
    const { id, s, e, sdk, clientIP } = args || {};
    // Use the caller's TMDB setting or TMDB_API_KEY.
    const apiKey = resolveTmdbKey(args, sdk);
    if (!apiKey) return null;

    const isTv = s != null && e != null;
    const typeStr = isTv ? 'shows' : 'movies';

    try {
        const tmdbData = await fetchJson(`${TMDB_BASE}/${isTv ? 'tv' : 'movie'}/${id}?api_key=${apiKey}`, { signal: AbortSignal.timeout(3000) });
        const title = tmdbData?.title || tmdbData?.name;
        const year = (tmdbData?.first_air_date || tmdbData?.release_date || '').slice(0, 4);
        if (!title) return null;

        const searchRes = await searchLookMovie(typeStr, title, year, clientIP);
        if (!searchRes?.match?.slug) return null;

        const { match, base } = searchRes;
        const headers = { ...HEADERS_BASE, 'Accept': 'text/html', 'Referer': `${base}/`, ...(clientIP && { 'X-Forwarded-For': clientIP }) };
        const html = await fetchText(`${base}/${typeStr}/play/${match.slug}`, { headers, signal: AbortSignal.timeout(8000) });

        const storageMatch = html.match(STORAGE_RE);
        if (!storageMatch) return null;

        const storage = balanced(html, storageMatch.index + storageMatch[0].length - 1);
        const hashMatch = storage.match(/\bhash["']?\s*:\s*['"]([^'"]+)['"]/);
        const expiresMatch = storage.match(/\bexpires["']?\s*:\s*['"]?(\d+)/);
        if (!hashMatch || !expiresMatch) return null;

        const streamId = isTv ? getEpisodeIdFast(html, storage, s, e) : (match.id_movie || match.id || html.match(ID_MOVIE_RE)?.[1]);
        if (!streamId) return null;

        const accessHeaders = { ...HEADERS_BASE, 'Accept': 'application/json', 'Referer': `${base}/`, 'X-Requested-With': 'XMLHttpRequest', ...(clientIP && { 'X-Forwarded-For': clientIP }) };
        const data = await fetchJson(`${base}/api/v1/security/${isTv ? 'episode' : 'movie'}-access?id_${isTv ? 'episode' : 'movie'}=${streamId}&hash=${hashMatch[1]}&expires=${expiresMatch[1]}`, { headers: accessHeaders, signal: AbortSignal.timeout(8000) });
        const streams = data?.streams ?? data?.result?.streams ?? data?.data?.streams ?? data;

        const allUrls = Object.entries(streams || {})
            .filter(([, v]) => typeof v === 'string' && v.includes('.m3u8'))
            .map(([quality, url]) => ({
                url,
                server: `LookMovie - ${quality}`,
                quality,
                type: 'hls',
                headers: accessHeaders,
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