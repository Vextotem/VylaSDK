import { formatStreamResult, USER_AGENT } from '../utils/helpers.js';

const BASE_URL = 'https://braflix.dev';

const PLAYBACK_HEADERS = {
    'User-Agent': USER_AGENT,
    Origin: BASE_URL,
    Referer: `${BASE_URL}/`,
};

function detectStreamType(file, url) {
    const playback = String(file?.playback || '').toLowerCase();
    const mime = String(file?.mime || '').toLowerCase();
    if (playback === 'hls' || mime.includes('mpegurl') || url.includes('.m3u8')) return 'hls';
    if (playback === 'dash' || mime.includes('dash') || url.includes('.mpd')) return 'dash';
    if (playback === 'direct' || playback === 'mp4' || mime.includes('mp4') || url.includes('.mp4')) return 'mp4';
    return 'hls';
}

export async function getStream(args) {
    const { id, s, e, config } = args || {};
    const idNum = parseInt(id, 10);
    if (!idNum) return null;

    const isTv = s != null && e != null;
    const targetSeason = isTv ? s : 1;
    const targetEpisode = isTv ? e : 1;

    const path = isTv
        ? `/api/play/tv/${idNum}/${targetSeason}/${targetEpisode}`
        : `/api/play/movie/${idNum}`;

    const referer = isTv
        ? `${BASE_URL}/embed/tv/${idNum}/${targetSeason}/${targetEpisode}`
        : `${BASE_URL}/embed/movie/${idNum}`;

    const timeoutMs = Math.max(1, Math.min(args.timeoutMs || config?.timeout || 20000, 22000) - 100);
    const signal = AbortSignal.timeout(timeoutMs);
    const read = async path => {
        const res = await fetch(BASE_URL + path, {
            headers: {
                Origin: BASE_URL,
                Referer: referer,
                'User-Agent': USER_AGENT,
                Accept: 'application/json, text/plain, */*',
            },
            signal,
        });
        if (!res.ok) return null;
        return res.json();
    };

    try {
        let data = await read(path + '?async=1&wait=1');
        // The initial long poll can time out before the job becomes ready.
        for (let i = 0; i < 3 && data?.status === 'running' && data.jobId; i++) {
            if (i) await new Promise(resolve => setTimeout(resolve, 300));
            if (signal.aborted) return null;
            data = await read('/api/jobs/' + encodeURIComponent(data.jobId) + '?wait=1');
        }
        if (!data || data.status === 'error') return null;

        const payload = data.result || data;
        const file = payload?.file;
        const rawStreamPath = file?.playback === 'direct' ? file.stream || file.playlist : file?.playlist || file?.stream;
        if (!rawStreamPath || typeof rawStreamPath !== 'string') return null;
        const fullStreamUrl = new URL(rawStreamPath, BASE_URL).href;
        if (!/^https?:\/\//i.test(fullStreamUrl)) return null;

        const qualityRaw = String(payload.source?.quality || payload.source?.release?.quality || '');
        const qualityParts = qualityRaw.split(',').map(q => q.trim()).filter(Boolean);
        const maxQ = qualityParts.reduce((acc, curr) => {
            const num = parseInt(curr, 10);
            return num > acc ? num : acc;
        }, 0);

        const quality = maxQ > 0 ? `${maxQ}p` : 'Auto';
        const streamType = detectStreamType(file, fullStreamUrl);
        const qualitySummary = qualityParts.length > 0
            ? qualityParts.map(q => (/^\d+$/.test(q) ? `${q}p` : q)).join('/')
            : streamType.toUpperCase();

        const allUrls = [{
            url: fullStreamUrl,
            server: `Braflix - ${streamType.toUpperCase()} (${qualitySummary})`,
            quality,
            type: streamType,
            headers: PLAYBACK_HEADERS,
        }];

        return formatStreamResult(allUrls);
    } catch {
        return null;
    }
}