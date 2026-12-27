import { formatStreamResult, getTmdbMetadata, resolveTmdbKey, USER_AGENT } from '../utils/helpers.js';

const DOMAIN = 'raccoonunbutteredbagel.zip';
const SITE_URL = 'https://aether.st';

const HEADERS = {
    'User-Agent': USER_AGENT,
    Origin: SITE_URL,
    Referer: `${SITE_URL}/`,
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
};

const PLAYBACK_HEADERS = {
    'User-Agent': USER_AGENT,
    Referer: `${SITE_URL}/`,
    Origin: SITE_URL,
};

const PROVIDERS = [
    { name: 'Lul 👾', base: `https://lul.${DOMAIN}`, tvMode: 'show' },
    { name: 'Ghost 👻', base: `https://gh.${DOMAIN}`, tvMode: 'tv' },
    { name: 'Lil 🐣', base: `https://lil.${DOMAIN}`, tvMode: 'show' },
    { name: 'Meridian 🪐', base: `https://meridian.${DOMAIN}`, tvMode: 'show' },
    { name: 'Rock 🪨', base: `https://rock.${DOMAIN}`, tvMode: 'tv' },
    { name: 'Tiki 🗿', base: `https://tiki.${DOMAIN}`, tvMode: 'tv' },
    { name: 'Link 🔗', base: `https://link.${DOMAIN}`, tvMode: 'tv' },
    { name: 'Fast ⚡', base: `https://vfast.${DOMAIN}`, tvMode: 'show' },
];

function detectType(url) {
    if (!url || typeof url !== 'string') return 'hls';
    if (url.includes('.mpd')) return 'dash';
    if (url.includes('.mp4')) return 'mp4';
    return 'hls';
}

function normalizeQuality(raw) {
    if (!raw) return 'Auto';
    const q = String(raw).trim();
    return /^\d+$/.test(q) ? `${q}p` : q;
}

function extractStreamUrls(payload, providerName) {
    const urls = [];
    if (!payload) return urls;

    const data = payload?.data && typeof payload.data === 'object' ? payload.data : payload;

    const push = (url, nameSuffix, quality) => {
        if (!url || typeof url !== 'string' || !/^https?:\/\//.test(url)) return;
        urls.push({
            url,
            server: `Aether - ${providerName}${nameSuffix ? ` (${nameSuffix})` : ''}`,
            quality: normalizeQuality(quality),
            type: detectType(url),
            headers: PLAYBACK_HEADERS,
        });
    };

    if (data.stream && typeof data.stream === 'object') {
        if (Array.isArray(data.stream.qualities)) {
            for (const q of data.stream.qualities) {
                if (q?.url) push(q.url, q.label || '', q.quality || q.label || 'Auto');
            }
        }
        push(
            data.stream.url || data.stream.playlist || data.stream.file,
            data.stream.server || data.server || '',
            data.stream.quality || data.quality || 'Auto'
        );
    } else if (typeof data.stream === 'string') {
        push(data.stream, data.server || '', data.quality || 'Auto');
    }

    const listCandidates = [
        ...(Array.isArray(data.streams) ? data.streams : []),
        ...(Array.isArray(data.sources) ? data.sources : []),
    ];

    for (const item of listCandidates) {
        if (typeof item === 'string') {
            push(item, '', 'Auto');
        } else if (item && typeof item === 'object') {
            push(
                item.url || item.file || item.playlist,
                item.name || item.server || item.language || '',
                item.quality || item.label || 'Auto'
            );
        }
    }

    for (const key of ['directUrl', 'playlist', 'url']) {
        if (typeof data[key] === 'string') {
            push(data[key], data.server || '', data.quality || 'Auto');
        }
    }

    return urls;
}

export async function getStream(args) {
    const { id, s, e, sdk, config } = args || {};
    if (!id) return null;

    const isTv = s != null && e != null;
    const timeoutMs = config?.timeout ? Math.min(config.timeout - 3000, 10000) : 8000;

    let seasonId = '';
    let episodeId = '';
    if (isTv) {
        try {
            const apiKey = resolveTmdbKey(args, sdk);
            const meta = await getTmdbMetadata(id, true, apiKey);
            const seasonNum = parseInt(s, 10);
            const epNum = parseInt(e, 10);
            const seasonObj = meta?.seasons?.find(sn => sn.season_number === seasonNum);
            if (seasonObj?.id) seasonId = String(seasonObj.id);
            if (apiKey && seasonId) {
                const epData = await fetch(`https://api.themoviedb.org/3/tv/${id}/season/${s}?api_key=${apiKey}`).then(r => r.json()).catch(() => null);
                const epObj = epData?.episodes?.find(ep => ep.episode_number === epNum);
                if (epObj?.id) episodeId = String(epObj.id);
            }
        } catch { }
    }

    const responses = await Promise.allSettled(
        PROVIDERS.map(async p => {
            const targetUrls = [];
            if (!isTv) {
                targetUrls.push(`${p.base}/movie/${id}`);
            } else {
                if (p.tvMode === 'show') {
                    targetUrls.push(`${p.base}/show/${id}/${s}/${e}`);
                    targetUrls.push(`${p.base}/tv/${id}/${s}/${e}`);
                } else {
                    targetUrls.push(`${p.base}/tv/${id}/${s}/${e}`);
                    targetUrls.push(`${p.base}/show/${id}/${s}/${e}`);
                }
                if (seasonId && episodeId) {
                    targetUrls.push(`${p.base}/show/${id}/${seasonId}/${episodeId}`);
                }
            }

            for (const url of targetUrls) {
                try {
                    const res = await fetch(url, {
                        headers: HEADERS,
                        signal: AbortSignal.timeout(timeoutMs),
                    });
                    if (!res.ok) continue;
                    const data = await res.json().catch(() => null);
                    if (data) return { name: p.name, data };
                } catch { }
            }

            return null;
        })
    );

    const allUrls = [];
    const seen = new Set();

    for (const res of responses) {
        if (res.status !== 'fulfilled' || !res.value?.data) continue;
        const { name, data } = res.value;
        const found = extractStreamUrls(data, name);

        for (const item of found) {
            if (!item?.url || seen.has(item.url)) continue;
            seen.add(item.url);
            allUrls.push(item);
        }
    }

    if (!allUrls.length) return null;

    return formatStreamResult(allUrls);
}