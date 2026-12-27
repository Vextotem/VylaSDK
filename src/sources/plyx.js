import { formatStreamResult, USER_AGENT } from '../utils/helpers.js';

const META_BASE = 'https://db.wecollege.net/3';
const API_BASE = 'https://api.wecollege.net';
const VIDY_REFERER = 'https://www.vidy.st/';
const SEED_TTL_MS = 25000;

const API_HEADERS = {
    'User-Agent': USER_AGENT,
    Origin: 'https://www.vidy.st',
    Referer: VIDY_REFERER,
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
};

const STREAM_HEADERS = {
    'User-Agent': USER_AGENT,
    Referer: VIDY_REFERER,
};

const CORE_SERVERS = [
    { id: 'miami', name: 'Miami' },
    { id: 'boise', name: 'Boise' },
    { id: 'phoenix', name: 'Phoenix' },
    { id: 'reno', name: 'Reno' },
    { id: 'nashville', name: 'Nashville' },
];

const seedCache = new Map();
const metaCache = new Map();

function mix(e) {
    e >>>= 0;
    e ^= e >>> 16;
    e = Math.imul(e, 2246822507) >>> 0;
    e ^= e >>> 13;
    e = Math.imul(e, 3266489909) >>> 0;
    return (e ^ (e >>> 16)) >>> 0;
}

function rotl(e, t) {
    e >>>= 0;
    t &= 31;
    return t === 0 ? e : ((e << t) | (e >>> (32 - t))) >>> 0;
}

function cipherInit(seed, mediaId) {
    let h = 2166136261;
    for (let i = 0; i < seed.length; i++) {
        h = Math.imul(h ^ seed.charCodeAt(i), 16777619) >>> 0;
    }
    h = mix(h);
    let s = mix(h ^ mix((mediaId >>> 0) ^ 2654435769)) >>> 0;
    const S = new Array(61);
    for (let e = 0; e < 8; e++) {
        const t = s % 61;
        s = rotl((s + 2654435769) >>> 0, 7 + (7 & e));
        S[t] = (s ^ mix(s)) >>> 0;
        s = mix((s + t) >>> 0);
    }
    return { S, acc: mix(2779096485 ^ s) >>> 0 };
}

function cipherStep(st, n) {
    const o = st.S;
    let acc = st.acc;
    const d = acc % 61;
    const r = 0 - Number(d in o);
    const i = o[d] >>> 0;
    const s = (i ^ (Math.imul(2654435769, n + 1) >>> 0)) >>> 0;
    let l = (((acc ^ s) >>> 0) | ((acc & s & r) >>> 0)) >>> 0;
    l = (rotl((l + acc) >>> 0, 31 & d) ^ rotl(acc, 31 & Math.imul(d, 7))) >>> 0;
    acc = mix((l + 2654435769) >>> 0);
    o[d] = acc >>> 0;
    st.acc = acc;
    return acc >>> 0;
}

function decryptPayload(b64, seed, mediaId) {
    let t = String(b64 || '').replace(/-/g, '+').replace(/_/g, '/');
    while (t.length % 4) t += '=';
    const data = new Uint8Array(Buffer.from(t, 'base64'));
    const st = cipherInit(seed, mediaId);
    let n = 0;
    let e = 0;
    while (e < data.length) {
        const v = cipherStep(st, n++);
        data[e++] ^= v & 255;
        if (e < data.length) data[e++] ^= (v >>> 8) & 255;
        if (e < data.length) data[e++] ^= (v >>> 16) & 255;
        if (e < data.length) data[e++] ^= (v >>> 24) & 255;
    }
    if (data[0] !== 109 || data[1] !== 118 || data[2] !== 109 || data[3] !== 49) {
        throw new Error('bad seed or payload');
    }
    return new TextDecoder('utf-8').decode(data.subarray(4));
}

async function getSeed(mediaId, fresh = false) {
    const cached = seedCache.get(mediaId);
    if (!fresh && cached && cached.exp > Date.now()) {
        return cached.promise;
    }
    const promise = (async () => {
        const res = await fetch(`${API_BASE}/seed?mediaId=${encodeURIComponent(mediaId)}`, {
            headers: API_HEADERS,
            signal: AbortSignal.timeout(6000),
        });
        if (!res.ok) throw new Error(`seed HTTP ${res.status}`);
        const j = await res.json();
        if (!j?.seed) throw new Error('seed missing');
        return String(j.seed);
    })();

    seedCache.set(mediaId, { exp: Date.now() + SEED_TTL_MS, promise });
    promise.catch(() => {
        if (seedCache.get(mediaId)?.promise === promise) seedCache.delete(mediaId);
    });
    return promise;
}

async function getMeta(type, id) {
    const key = `${type}:${id}`;
    if (metaCache.has(key)) return metaCache.get(key);

    const res = await fetch(`${META_BASE}/${type}/${id}?append_to_response=external_ids&language=en`, {
        headers: {
            'User-Agent': USER_AGENT,
            Accept: 'application/json',
        },
        signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return null;
    const j = await res.json().catch(() => null);
    const title = j?.title || j?.name || '';
    if (!title) return null;

    const date = j.release_date || j.first_air_date || '';
    const year = parseInt(String(date).slice(0, 4), 10) || '';
    const imdb = j.imdb_id || j.external_ids?.imdb_id || '';
    const meta = { title, year, imdb, seasons: j.number_of_seasons || '' };
    metaCache.set(key, meta);
    return meta;
}

async function fetchServer(server, meta, ctx, retried = false) {
    const seed = await getSeed(ctx.id, retried);
    const q =
        `title=${encodeURIComponent(encodeURIComponent(meta.title))}` +
        `&mediaType=${ctx.type}` +
        `&year=${meta.year}` +
        (ctx.type === 'tv' && meta.seasons ? `&totalSeasons=${meta.seasons}` : '') +
        `&episodeId=${ctx.episode}&seasonId=${ctx.season}` +
        `&tmdbId=${ctx.id}&imdbId=${encodeURIComponent(meta.imdb)}` +
        `&enc=2&seed=${encodeURIComponent(seed)}`;

    const res = await fetch(`${API_BASE}/${server.id}/sources?${q}`, {
        headers: API_HEADERS,
        signal: AbortSignal.timeout(8000),
    });
    if (res.status === 401 && !retried) {
        return fetchServer(server, meta, ctx, true);
    }
    if (!res.ok) return null;
    const body = (await res.text()).trim();
    if (!body) return null;
    return JSON.parse(decryptPayload(body, seed, Number(ctx.id)));
}

function qualityWeight(q) {
    const m = /(\d{3,4})\s*p?/i.exec(String(q || ''));
    return m ? parseInt(m[1], 10) : 0;
}

export async function getStream(args) {
    const { id, s, e } = args || {};
    if (!/^\d{1,9}$/.test(String(id || ''))) return null;

    const isTv = s != null && e != null;
    const ctx = {
        id: String(id),
        type: isTv ? 'tv' : 'movie',
        season: isTv ? (parseInt(s, 10) || 1) : 1,
        episode: isTv ? (parseInt(e, 10) || 1) : 1,
    };

    try {
        const meta = await getMeta(ctx.type, ctx.id);
        if (!meta) return null;

        await getSeed(ctx.id);

        const settled = await Promise.allSettled(
            CORE_SERVERS.map(async server => {
                const data = await fetchServer(server, meta, ctx, false);
                return { server, data };
            })
        );

        const allUrls = [];
        const seen = new Set();

        for (const r of settled) {
            if (r.status !== 'fulfilled' || !r.value?.data) continue;
            const { server, data } = r.value;
            const srcs = Array.isArray(data.sources) ? data.sources.filter(src => src?.url) : [];

            for (const src of srcs) {
                if (!src.url.startsWith('http') || seen.has(src.url)) continue;
                seen.add(src.url);
                const qNum = qualityWeight(src.quality);
                const quality = qNum ? `${qNum}p` : 'Auto';
                allUrls.push({
                    url: src.url,
                    server: `Plyx - ${server.name} (${quality})`,
                    quality,
                    type: src.url.includes('.mpd') ? 'dash' : (src.url.includes('.mp4') ? 'mp4' : 'hls'),
                    headers: STREAM_HEADERS,
                });
            }

            if (data.playlist && typeof data.playlist === 'string' && data.playlist.startsWith('http') && !seen.has(data.playlist)) {
                seen.add(data.playlist);
                allUrls.push({
                    url: data.playlist,
                    server: `Plyx - ${server.name} (Auto)`,
                    quality: 'Auto',
                    type: 'hls',
                    headers: STREAM_HEADERS,
                });
            }
        }

        if (!allUrls.length) return null;

        allUrls.sort((a, b) => qualityWeight(b.quality) - qualityWeight(a.quality));

        return formatStreamResult(allUrls);
    } catch {
        return null;
    }
}