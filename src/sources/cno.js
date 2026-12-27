import vm from 'node:vm';
import { fetchCloudflare, formatStreamResult, USER_AGENT } from '../utils/helpers.js';

const BASE_URL = 'https://cno.to';
const BETA_URL = 'https://beta.cno.to';
const SAFARI_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15';
const GATE_RE = /^[0-9a-z]{6,8}\.[\w-]{12}\.[\w-]{16}$/;
const S21_RE = /\/api\/s\/21\//;

const BETA_HEADERS = {
    'User-Agent': SAFARI_UA,
    Accept: '*/*',
    Referer: `${BETA_URL}/`,
    Origin: BETA_URL,
    'Sec-Fetch-Site': 'same-origin',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Dest': 'empty',
};

let gateToken = '';
let gateExpires = 0;
let gatePromise = null;

function pad4(n) {
    return String(n).padStart(4, '0');
}

function parseGateExpiry(token) {
    return parseInt(String(token).split('.')[0] || '', 36) || 0;
}

function tierOf(w, h) {
    if (w >= 3200) return 2160;
    if (w >= 1800) return 1080;
    if (w >= 1200) return 720;
    if (w >= 800) return 480;
    if (w > 0) return 360;
    if (h >= 2000) return 2160;
    if (h >= 1000) return 1080;
    if (h >= 700) return 720;
    if (h >= 460) return 480;
    return 360;
}

function getQualityWeight(quality) {
    const s = String(quality || '').toLowerCase();
    if (s.includes('2160') || s.includes('4k')) return 2160;
    if (s.includes('1440') || s.includes('2k')) return 1440;
    if (s.includes('1080') || s.includes('1920x1080')) return 1080;
    if (s.includes('720') || s.includes('1280x720')) return 720;
    if (s.includes('480') || s.includes('854x480')) return 480;
    if (s.includes('360') || s.includes('640x360')) return 360;
    const m = s.match(/(\d+)x(\d+)/);
    if (m) return Math.max(parseInt(m[2], 10), Math.round(parseInt(m[1], 10) * 9 / 16));
    const p = s.match(/(\d+)p/);
    if (p) return parseInt(p[1], 10);
    return 1;
}

function getLegacyHeaders(origin = BASE_URL) {
    return {
        Accept: 'application/json, text/plain, */*',
        Referer: `${origin}/`,
        Origin: origin,
        'User-Agent': USER_AGENT,
    };
}

function parseVariants(text) {
    const lines = String(text || '').split(/\r?\n/);
    const out = [];

    for (let i = 0; i < lines.length; i++) {
        if (!lines[i].startsWith('#EXT-X-STREAM-INF')) continue;
        const next = lines[i + 1] ? lines[i + 1].trim() : '';
        if (!next || next.startsWith('#')) continue;

        const res = /RESOLUTION=(\d+)x(\d+)/.exec(lines[i]);
        const bw = /[^-]BANDWIDTH=(\d+)/.exec(lines[i]);
        const w = res ? parseInt(res[1], 10) : 0;
        const h = res ? parseInt(res[2], 10) : 0;

        out.push({
            tier: tierOf(w, h),
            w,
            h,
            bw: bw ? parseInt(bw[1], 10) : 0,
            path: next,
        });
    }

    out.sort((a, b) => (b.tier - a.tier) || (b.bw - a.bw));
    return out;
}

async function fetchWithFallback(url, headers, sdk, timeout = 8000) {
    try {
        const res = await fetch(url, {
            headers,
            signal: AbortSignal.timeout(timeout),
        });
        if (res.ok) {
            return { ok: true, status: res.status, text: await res.text() };
        }
        if (res.status !== 403 && res.status !== 503) {
            return { ok: false, status: res.status, text: '' };
        }
    } catch { }

    if (sdk?.flareSolverrUrl) {
        const cf = await fetchCloudflare(sdk, url, { headers });
        if (cf?.solution?.status >= 200 && cf?.solution?.status < 300 && cf.response) {
            let text = cf.response;
            const preMatch = text.match(/<pre[^>]*>([\s\S]*?)<\/pre>/i);
            if (preMatch) text = preMatch[1];
            return { ok: true, status: cf.solution.status, text };
        }
    }

    return null;
}

async function fetchBetaPage(path, timeoutMs = 8000) {
    const url = path.startsWith('http') ? path : `${BETA_URL}${path}`;
    try {
        const res = await fetch(url, {
            headers: BETA_HEADERS,
            signal: AbortSignal.timeout(timeoutMs),
        });
        const text = await res.text();
        return { status: res.status, url: res.url || url, text };
    } catch {
        return { status: 0, url, text: '' };
    }
}

function extractGateToken(scriptText, cb) {
    let token = '';
    const createEl = (tag) => {
        const upper = String(tag || '').toUpperCase();
        return {
            nodeType: 1,
            tagName: upper,
            nodeName: upper,
            childNodes: [],
            children: [],
            style: {},
            canPlayType: () => '',
            setAttribute: () => { },
            getAttribute: () => null,
        };
    };

    const sandbox = {
        Math,
        String,
        Number,
        Array,
        Object,
        Date,
        RegExp,
        Error,
        TypeError,
        parseInt,
        parseFloat,
        isNaN,
        isFinite,
        setTimeout: () => 0,
        clearTimeout: () => { },
        navigator: {
            userAgent: USER_AGENT,
            language: 'en-US',
            languages: ['en-US', 'en'],
            platform: 'Win32',
        },
        location: {
            protocol: 'https:',
            host: 'cno.to',
            hostname: 'cno.to',
            origin: BASE_URL,
            href: `${BASE_URL}/`,
        },
        document: {
            nodeType: 9,
            nodeName: '#document',
            documentElement: {
                nodeType: 1,
                nodeName: 'HTML',
                tagName: 'HTML',
            },
            head: {
                nodeType: 1,
                nodeName: 'HEAD',
                tagName: 'HEAD',
            },
            body: {
                nodeType: 1,
                nodeName: 'BODY',
                tagName: 'BODY',
            },
            createElement: createEl,
            createTextNode: () => ({ nodeType: 3, nodeName: '#text' }),
        },
        [cb]: (val) => {
            if (typeof val === 'string') token = val;
        },
    };
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    sandbox.top = sandbox;
    sandbox.parent = sandbox;
    sandbox.globalThis = sandbox;

    try {
        vm.runInNewContext(scriptText, sandbox, { timeout: 500 });
    } catch { }

    if (GATE_RE.test(token)) return token;

    const match = scriptText.match(/[0-9a-z]{6,8}\.[\w-]{12}\.[\w-]{16}/);
    return match && GATE_RE.test(match[0]) ? match[0] : '';
}

async function getGateToken(sdk) {
    const now = Date.now() / 1000;
    if (gateToken && gateExpires - now > 3600) {
        return gateToken;
    }

    if (gatePromise) return gatePromise;

    gatePromise = (async () => {
        const headers = getLegacyHeaders(BASE_URL);
        for (const path of ['/api/s/21/pass.js', '/api/s/21/pass.txt']) {
            const cb = `__p${Math.random().toString(36).slice(2, 12)}`;
            const url = `${BASE_URL}${path}?c=${cb}&_=${Date.now().toString(36)}`;
            const res = await fetchWithFallback(url, headers, sdk, 8000);
            if (!res?.ok || !res.text) continue;
            const token = extractGateToken(res.text, cb);
            if (GATE_RE.test(token)) {
                gateToken = token;
                gateExpires = parseGateExpiry(token);
                return token;
            }
        }
        return '';
    })();

    try {
        return await gatePromise;
    } finally {
        gatePromise = null;
    }
}

function parseStream(raw, label, requestUrl, baseOrigin) {
    if (!raw || raw.includes('"error":')) return null;

    if (raw.includes('#EXTM3U')) {
        const lines = raw.split('\n');
        const hasSeparateAudio = lines.some(l => /^#EXT-X-MEDIA:[^\n]*TYPE=AUDIO/i.test(l.trim()));

        let bestUrl = null;
        let bestQuality = 'Auto';
        let bestWeight = -1;

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (line.startsWith('#EXT-X-STREAM-INF:')) {
                const resMatch = line.match(/RESOLUTION=(\d+x\d+)/);
                const quality = resMatch ? resMatch[1] : 'Auto';
                const weight = getQualityWeight(quality);
                const nextLine = lines[i + 1]?.trim();

                if (nextLine && !nextLine.startsWith('#') && weight > bestWeight) {
                    bestWeight = weight;
                    bestQuality = quality;
                    bestUrl = nextLine;
                }
            }
        }

        if (hasSeparateAudio && bestWeight >= 0) {
            return {
                url: requestUrl,
                server: `Cno - ${label} (${bestQuality})`,
                quality: bestQuality,
                type: 'hls',
                headers: {
                    Referer: `${baseOrigin}/`,
                    Origin: baseOrigin,
                },
            };
        }

        if (!bestUrl) {
            for (const line of lines) {
                const trimmed = line.trim();
                if (trimmed && !trimmed.startsWith('#')) {
                    bestUrl = trimmed;
                    break;
                }
            }
        }

        if (bestUrl) {
            const resolvedUrl = new URL(bestUrl, requestUrl).href;
            return {
                url: resolvedUrl,
                server: `Cno - ${label} (${bestQuality})`,
                quality: bestQuality,
                type: 'hls',
                headers: {
                    Referer: `${baseOrigin}/`,
                    Origin: baseOrigin,
                },
            };
        }
    }

    try {
        const json = JSON.parse(raw);
        const jsonUrl = json.url || json.file || json.stream;
        if (jsonUrl && typeof jsonUrl === 'string' && jsonUrl.startsWith('http')) {
            const quality = json.quality || 'Auto';
            return {
                url: jsonUrl,
                server: `Cno - ${label} (${quality})`,
                quality,
                type: jsonUrl.includes('.m3u8') ? 'hls' : 'mp4',
                headers: {
                    Referer: `${baseOrigin}/`,
                    Origin: baseOrigin,
                },
            };
        }
    } catch { }

    return null;
}

async function getLegacyStreams(id, isTv, s, e, sdk) {
    const metaUrl = isTv
        ? `${BASE_URL}/api/tv/${id}/episode/${s}/${e}`
        : `${BASE_URL}/api/movie/${id}`;

    const metaRes = await fetchWithFallback(metaUrl, getLegacyHeaders(BASE_URL), sdk, 10000);
    if (!metaRes?.ok || !metaRes.text) return [];

    let meta;
    try {
        meta = JSON.parse(metaRes.text);
    } catch {
        return [];
    }

    const rawSources = Array.isArray(meta?.sources) ? meta.sources : [];
    const candidates = rawSources.filter(item => item && item.url && item.kind !== 'embed' && !item.sealed);
    if (!candidates.length) return [];

    const needsGate = candidates.some(item => S21_RE.test(item.url));
    const token = needsGate ? await getGateToken(sdk) : '';

    const results = await Promise.all(candidates.map(async (item, i) => {
        let targetUrl = new URL(item.url, BASE_URL).href;
        const targetOrigin = new URL(targetUrl).origin;

        if (S21_RE.test(targetUrl) && token) {
            const u = new URL(targetUrl);
            u.searchParams.set('g', token);
            targetUrl = u.toString();
        }

        const res = await fetchWithFallback(targetUrl, getLegacyHeaders(targetOrigin), sdk, 8000);
        if (!res?.ok || !res.text) return null;

        return parseStream(res.text, item.label || `Server ${i + 1}`, targetUrl, targetOrigin);
    }));

    return results.filter(Boolean);
}

async function getBetaOwnStreams(key) {
    const master = await fetchBetaPage(`/screen/master/${key}`);
    if (master.status !== 200 || !/^#EXTM3U/.test(master.text.trimStart()) || !/\/screen\/pl\//.test(master.text)) {
        return [];
    }

    const variants = parseVariants(master.text);
    if (!variants.length) return [];

    const probe = await fetchBetaPage(variants[0].path);
    if (probe.status !== 200 || !/^#EXTM3U/.test(probe.text.trimStart())) {
        return [];
    }

    const top = variants[0];
    const out = [{
        url: `${BETA_URL}/screen/master/${key}/index.m3u8`,
        server: 'Cno - Server 21 (Auto)',
        quality: `${top.tier}p`,
        type: 'hls',
        headers: BETA_HEADERS,
    }];

    for (const v of variants) {
        const variantUrl = v.path.startsWith('http')
            ? v.path
            : new URL(v.path, `${BETA_URL}/`).href;
        out.push({
            url: variantUrl,
            server: `Cno - Server 21 (${v.tier}p)`,
            quality: `${v.tier}p`,
            type: 'hls',
            headers: BETA_HEADERS,
        });
    }

    return out;
}

async function getBetaAnimeStreams(id, season, episode) {
    const epRes = await fetchBetaPage(`/screen-api/tv/${id}/episode/${season}/${episode}?site=dexter`);
    if (epRes.status !== 200) return [];

    const m = /ani\.pm\/embed\/ani\/(\d+)\/(\d+)\//.exec(epRes.text);
    if (!m) return [];

    const aid = m[1];
    const ep = parseInt(m[2], 10);

    const animeRes = await fetchBetaPage(`/anime/${aid}`);
    const slugMatch = new RegExp(`/anime/([a-z0-9-]+)-${aid}(?:[/?#]|$)`).exec(animeRes.url || '');
    if (!slugMatch) return [];

    const folder = `${aid}-${slugMatch[1]}`;
    const path = `/hls/${folder}/E${pad4(ep)}/master.m3u8`;
    const master = await fetchBetaPage(path);

    if (master.status !== 200 || !/^#EXTM3U/.test(master.text.trimStart())) {
        return [];
    }

    const variants = parseVariants(master.text);
    if (!variants.length) return [];

    const top = variants[0];
    return [{
        url: `${BETA_URL}${path}`,
        server: `Cno - Library (${top.tier}p)`,
        quality: `${top.tier}p`,
        type: 'hls',
        headers: BETA_HEADERS,
    }];
}

export async function getStream(args) {
    const { id, s, e, sdk } = args || {};
    if (!id) return null;

    const isTv = s != null && e != null;
    const season = isTv ? parseInt(s, 10) : 0;
    const episode = isTv ? parseInt(e, 10) : 0;
    const key = isTv ? `tv/${id}/${season}/${episode}` : `movie/${id}`;

    try {
        const tasks = [
            getLegacyStreams(id, isTv, s, e, sdk),
            getBetaOwnStreams(key),
        ];
        if (isTv) {
            tasks.push(getBetaAnimeStreams(String(id), season, episode));
        }

        const results = await Promise.allSettled(tasks);
        const allUrls = [];
        const seen = new Set();

        for (const r of results) {
            if (r.status !== 'fulfilled' || !Array.isArray(r.value)) continue;
            for (const item of r.value) {
                if (!item?.url || seen.has(item.url)) continue;
                seen.add(item.url);
                allUrls.push(item);
            }
        }

        if (!allUrls.length) return null;

        allUrls.sort((a, b) => getQualityWeight(b.quality) - getQualityWeight(a.quality));

        return formatStreamResult(allUrls);
    } catch {
        return null;
    }
}