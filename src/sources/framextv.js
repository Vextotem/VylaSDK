import { collect } from '../utils/collect.js';

const FRAMEX_BASE = 'https://edge1.framextv.app';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';

const FRAMEX_HEADERS = {
    'User-Agent': UA,
    Referer: 'https://framextv.app/',
    Origin: 'https://framextv.app',
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
};

const MAX_CONCURRENT = 8;

function parseQualityHeight(quality) {
    const value = String(quality || '');
    const match = /(\d{3,4})\s*p/i.exec(value);

    if (match) return parseInt(match[1], 10);
    if (/4k|uhd/i.test(value)) return 2160;

    return 720;
}

function scoreCandidate(item) {
    let decodedUrl = item.url || '';

    try {
        decodedUrl = decodeURIComponent(decodedUrl);
    } catch { }

    const text = `${item.server || ''} ${item.quality || ''}`;
    let score = parseQualityHeight(item.quality);

    if (/english/i.test(text)) score += 500;
    if (/hindi|dubbed|\bdub\b/i.test(`${decodedUrl} ${text}`)) score -= 2000;
    if (item.type !== 'hls') score -= 100;
    if (/\bVPS\b|Server 2/i.test(item.server || '')) score -= 300;

    return score;
}

async function fetchJsonSafe(url, timeoutMs = 8000, signal) {
    try {
        const response = await fetch(url, {
            headers: FRAMEX_HEADERS,
            signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
        });

        if (!response.ok) return null;

        return await response.json();
    } catch {
        return null;
    }
}

function isHoneypotUrl(url) {
    try {
        const parsed = new URL(url);
        return /\/bumper\.m3u8$/i.test(parsed.pathname);
    } catch {
        return true;
    }
}

function buildStreamUrl(provider, id, season, episode, isTv, codecs) {
    const params = new URLSearchParams();

    params.set('type', isTv ? 'tv' : 'movie');
    params.set('id', String(id));

    if (isTv) {
        params.set('season', String(season));
        params.set('episode', String(episode));
        params.set('s', String(season));
        params.set('e', String(episode));
    }

    if (provider) params.set('provider', provider);
    if (codecs) params.set('codecs', codecs);

    return `${FRAMEX_BASE}/api/stream?${params.toString()}`;
}


async function getProviders(timeoutMs) {
    const data = await fetchJsonSafe(`${FRAMEX_BASE}/api/providers`, Math.min(timeoutMs, 8000));
    const providers = Array.isArray(data) ? data : data?.providers;

    if (!Array.isArray(providers)) return [];

    return providers
        .filter(provider =>
            provider &&
            typeof provider.id === 'string' &&
            String(provider.status).toLowerCase() === 'available'
        )
        .map(provider => provider.id);
}

async function fetchProviderStream(provider, id, season, episode, isTv, signal) {
    const urls = [
        buildStreamUrl(provider, id, season, episode, isTv, null),
        buildStreamUrl(provider, id, season, episode, isTv, 'hevc'),
    ];

    const alternatives = [];
    for (const url of urls) {
        if (signal.aborted) break;
        const data = await fetchJsonSafe(url, 6000, signal);

        if (Array.isArray(data?.alternates)) alternatives.push(...data.alternates);
        if (extractSources([data]).length) {
            return data;
        }
    }

    return alternatives.length ? { alternates: alternatives } : null;
}

function extractSources(results) {
    const sources = [];
    const seen = new Set();

    for (const data of results) {
        if (!data?.success || !Array.isArray(data.sources)) continue;

        for (const source of data.sources) {
            if (!source?.url || isHoneypotUrl(source.url)) continue;
            if (seen.has(source.url)) continue;

            seen.add(source.url);

            sources.push({
                url: source.url,
                server: `FrameX - ${source.server || data.provider || 'Direct'}`,
                quality: source.quality || 'Auto',
                type: source.type || (
                    /\.m3u8(?:$|\?)/i.test(source.url) ? 'hls' : 'mp4'
                ),
                ...(source.skipProxy !== undefined
                    ? { skipProxy: source.skipProxy }
                    : {}),
                headers: {
                    'User-Agent': UA,
                    Referer: 'https://framextv.app/',
                    Origin: 'https://framextv.app',
                },
            });
        }
    }

    return sources;
}

export async function getStream(args) {
    const { id, s, e } = args || {};

    if (id == null) return null;

    const isTv = s != null && e != null;

    const budget = args.timeoutMs || 25000;
    const start = Date.now();
    const providers = await getProviders(budget);
    if (!providers.length) return null;

    const run = list => collect(list,
        (provider, signal) => fetchProviderStream(provider, id, s, e, isTv, signal),
        { limit: MAX_CONCURRENT, timeoutMs: budget - (Date.now() - start),
          useful: data => extractSources([data]).some(x => x.type === 'hls' && !/hevc|x265/i.test(x.url + x.server)) });
    const initialResults = await run(providers);
    const alternates = new Set();

    for (const data of initialResults) {
        if (!Array.isArray(data?.alternates)) continue;

        for (const alternate of data.alternates) {
            if (
                typeof alternate !== 'string' ||
                !alternate ||
                providers.includes(alternate) ||
                /grand_warden/i.test(alternate)
            ) {
                continue;
            }

            alternates.add(alternate);
        }
    }

    let alternateResults = [];

    if (alternates.size && Date.now() - start < budget - 300 && !extractSources(initialResults).length) {
        alternateResults = await run([...alternates]);
    }

    const allUrls = extractSources([
        ...initialResults,
        ...alternateResults,
    ]);

    if (!allUrls.length) return null;

    allUrls.sort((a, b) => scoreCandidate(b) - scoreCandidate(a));

    return {
        url: allUrls[0].url,
        headers: allUrls[0].headers,
        allUrls,
    };
}