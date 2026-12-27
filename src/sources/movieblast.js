import crypto from 'node:crypto';
import { formatStreamResult, getTmdbMetadata, resolveTmdbKey } from '../utils/helpers.js';

const BASE_URL = 'https://app.cloud-mb.xyz';
const TOKEN = process.env.MOVIEBLAST_TOKEN || '';
const APP_ID = 'com.movieblast';
const SIGN_SECRET = process.env.MOVIEBLAST_SIGN_SECRET || '';

const HEADERS = {
    'user-agent': 'okhttp/5.0.0-alpha.6',
    'x-request-x': APP_ID,
};

const SEARCH_HEADERS = {
    ...HEADERS,
    hash256: '86dc03244adddb3cbedbf0ae36074a736ee293a64774b18e82a6244eafd0df30',
    packagename: APP_ID,
};

const PLAYBACK_HEADERS = {
    'Accept-Encoding': 'identity',
    Connection: 'Keep-Alive',
    'Icy-MetaData': '1',
    Referer: 'MovieBlast',
    'User-Agent': 'MovieBlast',
    'x-request-x': APP_ID,
};

function generateSignedUrl(urlStr) {
    try {
        const url = new URL(urlStr);
        const path = url.pathname;
        const timestamp = Math.floor(Date.now() / 1000).toString();
        const signature = crypto
            .createHmac('sha256', SIGN_SECRET)
            .update(path + timestamp)
            .digest('base64');
        return `${urlStr}?verify=${timestamp}-${encodeURIComponent(signature)}`;
    } catch {
        return urlStr;
    }
}

function matchQuality(s) {
    const v = String(s || '').toLowerCase();
    if (v.includes('2160') || v.includes('4k')) return '2160p';
    if (v.includes('1440') || v.includes('2k')) return '1440p';
    if (v.includes('1080')) return '1080p';
    if (v.includes('720')) return '720p';
    if (v.includes('480')) return '480p';
    if (v.includes('360')) return '360p';
    return 'Auto';
}

function normalizeTitle(title) {
    return String(title || '')
        .toLowerCase()
        .replace(/\b(the|a|an)\b/g, '')
        .replace(/[:\-_]/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/[^\w\s]/g, '')
        .trim();
}

function calculateTitleSimilarity(title1, title2) {
    const norm1 = normalizeTitle(title1);
    const norm2 = normalizeTitle(title2);
    if (norm1 === norm2) return 1;
    const words1 = norm1.split(/\s+/).filter(Boolean);
    const words2 = norm2.split(/\s+/).filter(Boolean);
    if (!words1.length || !words2.length) return 0;
    const set2 = new Set(words2);
    const intersection = words1.filter(w => set2.has(w));
    const union = new Set([...words1, ...words2]);
    return intersection.length / union.size;
}

function findBestMatch(title, year, searchResults) {
    if (!Array.isArray(searchResults) || !searchResults.length) return null;
    let bestMatch = null;
    let bestScore = 0;

    for (const result of searchResults) {
        if (!result?.id) continue;
        let score = calculateTitleSimilarity(title, result.name);
        if (year && result.release_date) {
            const resultYear = parseInt(String(result.release_date).split('-')[0], 10);
            if (Number(year) === resultYear) score += 0.2;
        }
        if (score > bestScore && score > 0.4) {
            bestScore = score;
            bestMatch = result;
        }
    }

    return bestMatch;
}

export async function getStream(args) {
    if (!TOKEN || !SIGN_SECRET) return null;
    const { id, s, e, sdk } = args || {};
    if (!id) return null;

    const isTv = s != null && e != null;
    const apiKey = resolveTmdbKey(args, sdk);

    try {
        const meta = await getTmdbMetadata(id, isTv, apiKey);
        const title = meta?.title;
        if (!title) return null;

        const searchRes = await fetch(`${BASE_URL}/api/search/${encodeURIComponent(title)}/${TOKEN}`, {
            headers: SEARCH_HEADERS,
            signal: AbortSignal.timeout(8000),
        });
        if (!searchRes.ok) return null;

        const searchData = await searchRes.json().catch(() => null);
        const match = findBestMatch(title, meta.year, searchData?.search);
        if (!match?.id) return null;

        const isSeries = String(match.type || '').toLowerCase().includes('serie') || isTv;
        const detailPath = isSeries ? 'series/show' : 'media/detail';
        const detailRes = await fetch(`${BASE_URL}/api/${detailPath}/${match.id}/${TOKEN}`, {
            headers: HEADERS,
            signal: AbortSignal.timeout(8000),
        });
        if (!detailRes.ok) return null;

        const detailData = await detailRes.json().catch(() => null);
        let targetVideos = [];

        if (isSeries) {
            const seasons = Array.isArray(detailData?.seasons) ? detailData.seasons : [];
            const targetSeason = seasons.find(item => Number(item.season_number) === Number(s));
            const targetEpisode = targetSeason?.episodes?.find(ep => Number(ep.episode_number) === Number(e));
            targetVideos = Array.isArray(targetEpisode?.videos) ? targetEpisode.videos : [];
        } else {
            targetVideos = Array.isArray(detailData?.videos) ? detailData.videos : [];
        }

        if (!targetVideos.length) return null;

        const allUrls = [];
        const seen = new Set();

        for (const vid of targetVideos) {
            const rawUrl = vid?.link;
            if (!rawUrl || typeof rawUrl !== 'string') continue;
            const httpsUrl = rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`;
            const signedUrl = generateSignedUrl(httpsUrl);
            if (seen.has(signedUrl)) continue;
            seen.add(signedUrl);

            const quality = matchQuality(vid.server);
            const lang = vid.lang || 'EN';
            const type = httpsUrl.includes('.m3u8')
                ? 'hls'
                : httpsUrl.includes('.mpd')
                    ? 'dash'
                    : httpsUrl.includes('.mkv')
                        ? 'mkv'
                        : 'mp4';

            allUrls.push({
                url: signedUrl,
                server: `MovieBlast - ${vid.server || 'Server'} (${lang})`,
                quality,
                type,
                headers: PLAYBACK_HEADERS,
            });
        }

        if (!allUrls.length) return null;

        return formatStreamResult(allUrls);
    } catch {
        return null;
    }
}