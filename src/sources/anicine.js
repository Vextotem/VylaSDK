import crypto from 'node:crypto';
import {
    formatStreamResult,
    getTmdbMetadata,
    resolveTmdbKey,
    USER_AGENT,
} from '../utils/helpers.js';

const ANI_SITE = 'https://anicine.live';
const VB_BASE = 'https://vidbolt.xyz';
const VM_BASE = 'https://vumeto.xyz';
const VR_EMBEDS = ['https://embed.vidrift.in', 'https://embed.vidrift.net'];
const VR_PARENT = 'https://vidrift.net';
const VR_UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
const ZK_BASE = 'https://zokoanime.video';
const MP_BASE = 'https://megaplay.buzz';
const AT_BASE = 'https://embed.animetvplus.site';

function parseHeight(q) {
    const s = String(q || '');
    const m = /(\d{3,4})\s*p/i.exec(s);
    if (m) return +m[1];
    if (/4k|2160/i.test(s)) return 2160;
    return 0;
}

function qualityFromHeight(h) {
    if (h >= 2000) return '2160p';
    if (h >= 1000) return '1080p';
    if (h > 0) return `${h}p`;
    return 'Auto';
}

async function fetchJsonSafe(url, opts = {}, timeoutMs = 8000) {
    try {
        const res = await fetch(url, {
            ...opts,
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return null;
        return await res.json().catch(() => null);
    } catch {
        return null;
    }
}

async function fetchTextSafe(url, opts = {}, timeoutMs = 8000) {
    try {
        const res = await fetch(url, {
            ...opts,
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return '';
        return await res.text();
    } catch {
        return '';
    }
}

async function resolveMalId(title) {
    if (!title) return null;
    try {
        const res = await fetch('https://graphql.anilist.co', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
            },
            body: JSON.stringify({
                query: 'query($q: String) { Media(search: $q, type: ANIME) { idMal } }',
                variables: { q: title },
            }),
            signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) return null;
        const json = await res.json().catch(() => null);
        return json?.data?.Media?.idMal || null;
    } catch {
        return null;
    }
}

async function resolveVidbolt(id, isTv, s, e) {
    const page = isTv
        ? `${VB_BASE}/embed/tv/${id}/${s}/${e}`
        : `${VB_BASE}/embed/movie/${id}`;
    const html = await fetchTextSafe(page, {
        headers: {
            'User-Agent': USER_AGENT,
            Referer: `${ANI_SITE}/`,
        },
    });
    const tok = /__vbTok="([^"]+)"/.exec(html)?.[1] || '';

    const headers = {
        'User-Agent': USER_AGENT,
        Referer: `${VB_BASE}/`,
        'Sec-Fetch-Site': 'same-origin',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Dest': 'empty',
        ...(tok ? { 'X-VB-Token': tok } : {}),
    };

    const q = isTv
        ? `type=tv&id=${id}&season=${s}&episode=${e}`
        : `type=movie&id=${id}`;

    const results = await Promise.allSettled(
        ['orion', 'callisto'].map(async server => {
            const data = await fetchJsonSafe(`${VB_BASE}/api/resolve?${q}&only=${server}`, { headers });
            return { server, data };
        })
    );

    const out = [];
    for (const r of results) {
        if (r.status !== 'fulfilled' || !r.value?.data?.stream?.sources) continue;
        const { server, data } = r.value;
        const label = server === 'orion' ? 'Orion' : 'Callisto';
        for (const src of data.stream.sources) {
            if (!src?.url || src.kind !== 'hls') continue;
            out.push({
                url: src.url,
                server: `AniCine - Vidbolt ${label}`,
                quality: src.quality || 'Auto',
                type: 'hls',
                headers: {
                    'User-Agent': USER_AGENT,
                    Referer: `${VB_BASE}/`,
                },
            });
        }
    }
    return out;
}

async function resolveVumeto(id, isTv, s, e) {
    const path = isTv ? `tv/${id}/${s}/${e}` : `movie/${id}`;
    const page = `${VM_BASE}/embed/${path}`;
    const html = await fetchTextSafe(page, {
        headers: {
            'User-Agent': USER_AGENT,
            Referer: `${ANI_SITE}/`,
        },
    });
    const sess = /name="vumeto-session" content="([^"]+)"/.exec(html)?.[1];
    if (!sess) return [];

    const q = isTv
        ? `type=tv&id=${id}&season=${s}&episode=${e}`
        : `type=movie&id=${id}`;
    const data = await fetchJsonSafe(`${VM_BASE}/_player/resolve?${q}&provider=stream-library`, {
        headers: {
            'User-Agent': USER_AGENT,
            Referer: page,
            'X-Vumeto-Session': sess,
        },
    });

    const srcs = Array.isArray(data?.sources) ? data.sources : [];
    const out = [];
    for (const src of srcs) {
        if (!src?.url) continue;
        const u = src.url.startsWith('/') ? `${VM_BASE}${src.url}` : src.url;
        if (/mpegurl/i.test(src.type || '') || u.includes('.m3u8')) {
            out.push({
                url: u,
                server: 'AniCine - Vumeto Astra',
                quality: src.quality || src.label || 'Auto',
                type: 'hls',
                headers: {
                    'User-Agent': USER_AGENT,
                    Referer: `${VM_BASE}/`,
                },
            });
        }
    }
    return out;
}

async function resolveVidrift(id, isTv, s, e) {
    const path = isTv
        ? `/api/boot/tv/${encodeURIComponent(id)}/${s}/${e}`
        : `/api/boot/movie/${encodeURIComponent(id)}`;

    let boot = null;
    for (const host of VR_EMBEDS) {
        const data = await fetchJsonSafe(`${host}${path}`, {
            headers: {
                'User-Agent': VR_UA,
                Accept: '*/*',
                'Accept-Language': 'en-US,en;q=0.9',
                Referer: `${host}/embed2/play`,
                'x-embed-parent': VR_PARENT,
                'sec-fetch-mode': 'cors',
                'sec-fetch-site': 'same-origin',
                'sec-fetch-dest': 'empty',
            },
        });
        if (data?.meta) {
            boot = { host, meta: data.meta };
            break;
        }
    }
    if (!boot) return [];

    const { host, meta } = boot;
    const out = [];

    if (meta.bigbangUrl) {
        const master = await fetchTextSafe(meta.bigbangUrl, { headers: { 'User-Agent': VR_UA } }, 6000);
        if (master.includes('#EXTM3U')) {
            let maxH = 0;
            for (const m of master.matchAll(/RESOLUTION=\d+x(\d+)/g)) {
                maxH = Math.max(maxH, +m[1]);
            }
            out.push({
                url: meta.bigbangUrl,
                server: 'AniCine - Vidrift BigBang',
                quality: qualityFromHeight(maxH),
                type: 'hls',
                headers: { 'User-Agent': VR_UA },
            });
        }
    }

    if (meta.evionUrl) {
        out.push({
            url: meta.evionUrl,
            server: 'AniCine - Vidrift Evion',
            quality: 'Auto',
            type: 'hls',
            headers: { 'User-Agent': VR_UA },
        });
    }

    for (const os of meta.orionStreams || []) {
        if (!os?.url) continue;
        const u = os.url.startsWith('/') ? `${host}${os.url}` : os.url;
        let maxH = 0;
        for (const rg of os.rungs || []) {
            maxH = Math.max(maxH, rg.height || 0);
        }
        out.push({
            url: u,
            server: `AniCine - Vidrift ${os.name || 'Orion'}`,
            quality: qualityFromHeight(maxH),
            type: os.type === 'mp4' || /\.mp4(\?|$)/.test(u) ? 'mp4' : 'hls',
            headers: {
                'User-Agent': VR_UA,
                Referer: `${host}/`,
            },
        });
    }

    return out;
}

function zkDecode(b64) {
    const key = 'otaku-embed-v1';
    const raw = Buffer.from(b64, 'base64').toString('latin1');
    let out = '';
    for (let i = 0; i < raw.length; i++) {
        out += String.fromCharCode(raw.charCodeAt(i) ^ key.charCodeAt(i % key.length));
    }
    return JSON.parse(decodeURIComponent(escape(out)));
}

async function resolveZokoanime(mal, ep, lang) {
    const html = await fetchTextSafe(`${ZK_BASE}/stream/mal/${mal}/${ep}/${lang}`, {
        headers: { 'User-Agent': USER_AGENT },
    });
    const m = /window\.__P="([^"]+)"/.exec(html);
    if (!m) return [];
    const data = zkDecode(m[1]);
    if (!data?.src) return [];
    return [{
        url: data.src,
        server: `AniCine - ZokoAnime (${lang.toUpperCase()})`,
        quality: 'Auto',
        type: 'hls',
        headers: {
            'User-Agent': USER_AGENT,
            Referer: `${ZK_BASE}/`,
        },
    }];
}

function mpDecrypt(enc) {
    const key = Buffer.from('i?LMTAx0Q6,:}50U'.padEnd(32, '\0'), 'utf8');
    const iv = Buffer.from("W0;27ToaUpl_P%'c".padEnd(16, '\0'), 'utf8');
    let b64 = String(enc).replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
    const decrypted = Buffer.concat([decipher.update(Buffer.from(b64, 'base64')), decipher.final()]);
    return JSON.parse(decrypted.toString('utf8'));
}

async function resolveMegaplay(mal, ep, lang) {
    const page = `${MP_BASE}/stream/mal/${mal}/${ep}/${lang}`;
    const html = await fetchTextSafe(page, {
        headers: {
            'User-Agent': USER_AGENT,
            Referer: `${ANI_SITE}/`,
        },
    });
    const m = /data-id="(\d+)"/.exec(html);
    if (!m) return [];

    const data = await fetchJsonSafe(`${MP_BASE}/stream/getSources?id=${m[1]}&platform=OTHER&st=other`, {
        headers: {
            'User-Agent': USER_AGENT,
            Referer: page,
            'X-Requested-With': 'XMLHttpRequest',
            Accept: 'application/json',
        },
    });
    if (!data?.enc) return [];

    const decoded = mpDecrypt(data.enc);
    if (!decoded?.file) return [];
    const url = `${decoded.file}${decoded.file.includes('?') ? '&' : '?'}t=${lang}`;
    return [{
        url,
        server: `AniCine - MegaPlay (${lang.toUpperCase()})`,
        quality: 'Auto',
        type: 'hls',
        headers: {
            'User-Agent': USER_AGENT,
            Referer: `${MP_BASE}/`,
        },
    }];
}

function unpackPacker(html) {
    const m = /\}\('((?:[^'\\]|\\.)*)',(\d+),(\d+),'((?:[^'\\]|\\.)*)'\.split\('\|'\)/.exec(html);
    if (!m) return null;
    let p = m[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\');
    const a = +m[2];
    let c = +m[3];
    const k = m[4].split('|');
    const tok = n => (n < a ? '' : tok(Math.floor(n / a))) + ((n = n % a) > 35 ? String.fromCharCode(n + 29) : n.toString(36));
    while (c--) if (k[c]) p = p.replace(new RegExp(`\\b${tok(c)}\\b`, 'g'), k[c]);
    return p;
}

async function resolveAnimetvplus(mal, ep, lang) {
    if (lang === 'dub') return [];
    const html = await fetchTextSafe(`${AT_BASE}/home/embed/mal/${mal}/${ep}`, {
        headers: { 'User-Agent': USER_AGENT },
    });
    const m = /id="state-data">([\s\S]*?)<\/script>/.exec(html);
    if (!m) return [];
    let state;
    try {
        state = JSON.parse(m[1]);
    } catch {
        return [];
    }
    if (!state || state.status !== 'ready' || !state.src || state.source !== 'uqload') return [];

    const embedHtml = await fetchTextSafe(state.src, {
        headers: { 'User-Agent': USER_AGENT },
    });
    const unpacked = unpackPacker(embedHtml);
    const f = unpacked && /file:"(https:[^"]+master\.m3u8[^"]*)"/.exec(unpacked);
    if (!f) return [];

    return [{
        url: f[1],
        server: 'AniCine - AnimeTVPlus (SUB)',
        quality: '1080p',
        type: 'hls',
        headers: { 'User-Agent': USER_AGENT },
    }];
}

export async function getStream(args) {
    const { id, s, e, audio, sdk } = args || {};
    if (!id) return null;

    const isTv = s != null && e != null;
    const season = isTv ? (parseInt(s, 10) || 1) : 1;
    const episode = isTv ? (parseInt(e, 10) || 1) : 1;
    const lang = audio === 'dub' ? 'dub' : 'sub';

    try {
        const tasks = [
            resolveVidrift(id, isTv, season, episode),
            resolveVumeto(id, isTv, season, episode),
            resolveVidbolt(id, isTv, season, episode),
        ];

        const apiKey = resolveTmdbKey(args, sdk);
        const meta = apiKey ? await getTmdbMetadata(id, isTv, apiKey).catch(() => null) : null;
        if (meta?.isAnime && meta.title) {
            const malId = await resolveMalId(meta.title);
            if (malId) {
                tasks.push(
                    resolveZokoanime(malId, episode, lang),
                    resolveMegaplay(malId, episode, lang),
                    resolveAnimetvplus(malId, episode, lang)
                );
            }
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

        allUrls.sort((a, b) => parseHeight(b.quality) - parseHeight(a.quality));

        return formatStreamResult(allUrls);
    } catch {
        return null;
    }
}