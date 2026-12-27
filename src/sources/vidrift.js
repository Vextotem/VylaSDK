import { formatStreamResult } from '../utils/helpers.js';

const EMBEDS = ['https://embed.vidrift.in', 'https://embed.vidrift.net'];
const PARENT_ORIGIN = 'https://vidrift.net';
const UA = 'Mozilla/5.0 (Linux; Android 13; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';

export async function getStream(args) {
    const { id, s, e } = args || {};
    if (!id) return null;

    const isTv = s != null && e != null;
    const path = isTv
        ? `/api/boot/tv/${encodeURIComponent(id)}/${encodeURIComponent(s)}/${encodeURIComponent(e)}`
        : `/api/boot/movie/${encodeURIComponent(id)}`;

    try {
        let data = null;
        let activeEmbedHost = EMBEDS[0];

        for (const embedHost of EMBEDS) {
            try {
                const res = await fetch(`${embedHost}${path}`, {
                    headers: {
                        'User-Agent': UA,
                        Accept: '*/*',
                        'Accept-Language': 'en-US,en;q=0.9',
                        Referer: `${embedHost}/embed2/play`,
                        'x-embed-parent': PARENT_ORIGIN,
                        'sec-fetch-mode': 'cors',
                        'sec-fetch-site': 'same-origin',
                        'sec-fetch-dest': 'empty',
                    },
                    signal: AbortSignal.timeout(8000),
                });
                if (!res.ok) continue;

                const parsed = await res.json().catch(() => null);
                const candidate = parsed?.meta;
                if (candidate && (candidate.bigbangUrl || candidate.bigbangFallback ||
                    candidate.bigbangLast || candidate.evionUrl || candidate.vexonUrl ||
                    candidate.selfhostUrl || (Array.isArray(candidate.orionStreams) && candidate.orionStreams.some(item => item?.url)))) {
                    data = parsed;
                    activeEmbedHost = embedHost;
                    break;
                }
            } catch { }
        }

        const meta = data?.meta;
        if (!meta) return null;

        const allUrls = [];
        const seen = new Set();

        // HEAD is not reliable on signed or GET-only resources. Streams verifies
        // each candidate with a bounded GET before handing it to the player.
        for (const [name, path, kind] of [
            ['BigBang', meta.bigbangUrl],
            ['BigBang fallback', meta.bigbangFallback],
            ['BigBang backup', meta.bigbangLast],
            ['Evion', meta.evionUrl],
            ['Vexon', meta.vexonUrl],
            ['Self-hosted', meta.selfhostUrl, meta.selfhostKind],
        ]) {
            if (typeof path !== 'string' || !/^(?:https?:\/\/|\/)/i.test(path)) continue;
            let url;
            try { url = new URL(path, activeEmbedHost).href; } catch { continue; }
            if (seen.has(url)) continue;
            seen.add(url);
            allUrls.push({
                url,
                server: 'ViDrift - ' + name,
                quality: 'Auto',
                type: kind || (/\.mp4\b/i.test(url) ? 'mp4' : 'hls'),
                headers: { 'User-Agent': UA, Referer: activeEmbedHost + '/' },
            });
        }

        if (Array.isArray(meta.orionStreams)) {
            for (const item of meta.orionStreams) {
                if (!item?.url || typeof item.url !== 'string') continue;
                let streamUrl;
                try { streamUrl = new URL(item.url, activeEmbedHost).href; } catch { continue; }
                if (!streamUrl.startsWith('http') || seen.has(streamUrl)) continue;
                seen.add(streamUrl);

                let height = 0;
                if (Array.isArray(item.rungs)) {
                    for (const r of item.rungs) {
                        if (r?.height) height = Math.max(height, r.height);
                    }
                }

                const quality = height >= 2000
                    ? '4K'
                    : height >= 1000
                        ? '1080p'
                        : height > 0
                            ? `${height}p`
                            : 'Auto';
                const rawName = item.name ? item.name.replace(/^Orion\s*[·-]\s*/i, '').trim() : 'Orion';

                allUrls.push({
                    url: streamUrl,
                    server: `ViDrift - Orion ${rawName} (${quality})`,
                    quality,
                    type: item.type === 'mp4' ? 'mp4' : 'hls',
                    headers: {
                        Referer: `${activeEmbedHost}/`,
                        'User-Agent': UA,
                    },
                });
            }
        }

        if (!allUrls.length) return null;

        return formatStreamResult(allUrls);
    } catch {
        return null;
    }
}