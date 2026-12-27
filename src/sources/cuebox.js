import crypto from 'node:crypto';
import { formatStreamResult, USER_AGENT } from '../utils/helpers.js';

const SITE = 'https://cuebox.tv';
const ACCEPT_LANGUAGE = 'en-US,en;q=0.9';
const DEFAULT_HOSTS = { vidrock: 'https://vidrock.net', vidsrc: 'https://vidsrc.sh' };
const VIDROCK_KEY = Buffer.from('7f3e9c2a8b5d1f4e6a9c3b7d2e5f8a1c4b6d9e2f5a8c1b4d7e9f2a5c8b1d4e7f', 'hex');
const HOSTS_TTL_MS = 30 * 60 * 1000;

let hostCache = null;

function originOf(u) {
    const m = /^(https?:\/\/[^/?#]+)/i.exec(String(u || ''));
    return m ? m[1] : '';
}

function unescapeJsonUrl(s) {
    return String(s || '').replace(/\\u0026/g, '&').replace(/\\\//g, '/');
}

function mkHeaders(extra = {}) {
    return {
        'User-Agent': USER_AGENT,
        'Accept-Language': ACCEPT_LANGUAGE,
        Accept: '*/*',
        ...extra,
    };
}

async function fetchJsonSafe(url, headers = {}, timeoutMs = 7000) {
    try {
        const res = await fetch(url, {
            headers: mkHeaders(headers),
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return null;
        return await res.json().catch(() => null);
    } catch {
        return null;
    }
}

async function fetchTextSafe(url, headers = {}, timeoutMs = 7000) {
    try {
        const res = await fetch(url, {
            headers: mkHeaders(headers),
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return '';
        return await res.text();
    } catch {
        return '';
    }
}

function vidrockDecrypt(b64u) {
    let t = String(b64u || '').replace(/-/g, '+').replace(/_/g, '/');
    while (t.length % 4) t += '=';
    const raw = Buffer.from(t, 'base64');
    if (raw.length < 29) return '';
    const counter = Buffer.concat([raw.subarray(0, 12), Buffer.from([0, 0, 0, 2])]);
    const ciphertext = raw.subarray(12, raw.length - 16);
    const decipher = crypto.createDecipheriv('aes-256-ctr', VIDROCK_KEY, counter);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

async function resolveHosts(type, id, s, e) {
    if (hostCache && Date.now() - hostCache.t < HOSTS_TTL_MS) {
        return hostCache.hosts;
    }
    const q = type === 'tv' ? `?season=${s}&episode=${e}` : '';
    const data = await fetchJsonSafe(`${SITE}/api/catalog/playback/${type}/${id}${q}`, { Referer: `${SITE}/` }, 3000);
    const hosts = { ...DEFAULT_HOSTS };
    let found = false;
    if (Array.isArray(data?.embeds)) {
        for (const emb of data.embeds) {
            const o = emb?.src ? originOf(emb.src) : '';
            if (o.startsWith('https://') && (emb.id === 'vidrock' || emb.id === 'vidsrc')) {
                hosts[emb.id] = o;
                found = true;
            }
        }
    }
    if (found) hostCache = { t: Date.now(), hosts };
    return hosts;
}

async function sourceVidrock(type, id, s, e, origin) {
    const path = type === 'movie' ? `movie/${id}` : `tv/${id}/${s}/${e}`;
    const data = await fetchJsonSafe(`${origin}/api/${path}`, { Referer: `${origin}/${path}` }, 8000);
    if (!data || typeof data !== 'object') return [];

    const out = [];
    for (const [server, v] of Object.entries(data)) {
        if (!v || typeof v.url !== 'string') continue;
        let url = '';
        try {
            url = vidrockDecrypt(v.url);
        } catch {
            continue;
        }
        if (!/^https?:\/\//.test(url)) continue;

        const m = /\/(\d{3,4})\/[^/]*$/.exec(url.split('?')[0]);
        const quality = m ? `${m[1]}p` : 'Auto';
        const lang = v.language ? ` (${v.language})` : '';

        out.push({
            url,
            server: `Cuebox - Vidrock ${server}${lang}`,
            quality,
            type: url.includes('.mpd') ? 'dash' : (url.includes('.mp4') ? 'mp4' : 'hls'),
            headers: {
                'User-Agent': USER_AGENT,
                Referer: `${origin}/`,
                Origin: origin,
            },
        });
    }
    return out;
}

async function decryptVidsrcUrls(encB64, vs, headers) {
    let bytes;
    if (vs.wasm) {
        bytes = Buffer.from(vs.wasm, 'base64');
    } else if (vs.wasm_url) {
        const res = await fetch(vs.wasm_url, {
            headers: mkHeaders(headers),
            signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) return [];
        bytes = await res.arrayBuffer();
    } else {
        return [];
    }

    const mod = await WebAssembly.compile(bytes);
    const inst = await WebAssembly.instantiate(mod, {});
    const ex = inst.exports;
    const enc = new Uint8Array(Buffer.from(encB64, 'base64'));
    const ptr = ex.alloc(enc.length);
    new Uint8Array(ex.memory.buffer, ptr, enc.length).set(enc);
    const outLen = ex.decrypt(ptr, enc.length);
    if (!outLen || outLen <= 0) return [];
    const text = new TextDecoder().decode(new Uint8Array(ex.memory.buffer, ptr + 12, outLen));
    return text.split('\n').map(u => u.trim()).filter(u => /^https?:\/\//.test(u));
}

async function sourceVidsrc(type, id, s, e, origin) {
    const path = type === 'movie' ? `movie/${id}` : `tv/${id}/${s}/${e}`;
    const q = `type=${type}&id=${id}${type === 'tv' ? `&season=${s}&episode=${e}` : ''}&po=${encodeURIComponent(SITE)}`;

    const srcData = await fetchJsonSafe(`${origin}/vs_src.php?${q}`, { Referer: `${origin}/embed/${path}` }, 6000);
    if (!srcData?.src) return [];

    const base = originOf(srcData.src);
    const embedHtml = await fetchTextSafe(srcData.src, { Referer: `${origin}/` }, 6000);
    const playerMatch = /"playerUrl":"([^"]+)"/.exec(embedHtml);
    if (!playerMatch) return [];

    const playerHtml = await fetchTextSafe(`${base}${unescapeJsonUrl(playerMatch[1])}`, { Referer: `${base}/` }, 6000);
    const tokMatch = /"apiToken":"([^"]+)"/.exec(playerHtml);
    const apiMatch = /"api":"([^"]+)"/.exec(playerHtml);
    const sbMatch = /"streamBase":"([^"]+)"/.exec(playerHtml);
    if (!tokMatch || !(apiMatch || sbMatch)) return [];

    let apiUrl = apiMatch
        ? unescapeJsonUrl(apiMatch[1])
        : `${unescapeJsonUrl(sbMatch[1])}&season=${s}&episode=${e}&stream_urls`;
    apiUrl += `${apiUrl.includes('?') ? '&' : '?'}api_token=${encodeURIComponent(tokMatch[1])}`;

    const apiHeaders = { Referer: `${base}/`, Origin: base };
    const apiJson = await fetchJsonSafe(apiUrl, apiHeaders, 8000);
    const raw = apiJson?.data?.stream_urls;
    if (!raw) return [];

    let urls = [];
    if (Array.isArray(raw)) {
        urls = raw.filter(u => typeof u === 'string' && /^https?:\/\//.test(u));
    } else if (typeof raw === 'string' && apiJson?.vs) {
        urls = await decryptVidsrcUrls(raw, apiJson.vs, apiHeaders);
    }
    if (!urls.length) return [];

    const host = originOf(urls[0]);
    const gen = apiJson.gen_token || '';
    const tokText = (await fetchTextSafe(`${host}/generate.php?api_token=${encodeURIComponent(gen)}`, apiHeaders, 6000)).trim();
    let tk = tokText;
    if (tk.startsWith('"') || tk.startsWith('{')) {
        try {
            const parsed = JSON.parse(tk);
            tk = typeof parsed === 'string' ? parsed : (parsed.token || parsed.data || '');
        } catch { }
    }
    if (!tk) return [];

    const out = [];
    urls.forEach((u, i) => {
        const pm = /\/(?:plp|pl|pla|pli|plai)\/([A-Za-z0-9_-]{40,160})/.exec(u);
        if (!pm) return;
        const streamUrl = `${originOf(u)}/plai/${pm[1]}/master.m3u8?token=${encodeURIComponent(tk)}`;
        out.push({
            url: streamUrl,
            server: urls.length > 1 ? `Cuebox - VidSrc #${i + 1}` : 'Cuebox - VidSrc',
            quality: 'Auto',
            type: 'hls',
            headers: {
                'User-Agent': USER_AGENT,
                Referer: `${base}/`,
                Origin: base,
            },
        });
    });

    return out;
}

function qualityWeight(q) {
    const s = String(q || '').toLowerCase();
    if (s.includes('2160') || s.includes('4k')) return 2160;
    if (s.includes('1440') || s.includes('2k')) return 1440;
    if (s.includes('1080')) return 1080;
    if (s.includes('720')) return 720;
    if (s.includes('480')) return 480;
    return parseInt(s, 10) || 0;
}

export async function getStream(args) {
    const { id, s, e } = args || {};
    if (!/^\d{1,9}$/.test(String(id || ''))) return null;

    const isTv = s != null && e != null;
    const type = isTv ? 'tv' : 'movie';
    const season = isTv ? (parseInt(s, 10) || 1) : 0;
    const episode = isTv ? (parseInt(e, 10) || 1) : 0;

    try {
        const hosts = await resolveHosts(type, String(id), season, episode);
        const results = await Promise.allSettled([
            sourceVidrock(type, String(id), season, episode, hosts.vidrock),
            sourceVidsrc(type, String(id), season, episode, hosts.vidsrc),
        ]);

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

        allUrls.sort((a, b) => qualityWeight(b.quality) - qualityWeight(a.quality));

        return formatStreamResult(allUrls);
    } catch {
        return null;
    }
}