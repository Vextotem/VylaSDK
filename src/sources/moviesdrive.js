import {
    extractAnchors,
    formatStreamResult,
    resolveImdbId,
    resolveTmdbKey,
    stripTags,
    USER_AGENT,
} from '../utils/helpers.js';

const DOMAINS_URL = 'https://raw.githubusercontent.com/phisher98/TVVVV/refs/heads/main/domains.json';
const FALLBACK_URL = 'https://new6.moviesdrive.cyou';

const HEADERS = {
    'User-Agent': USER_AGENT,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
};

let cachedMainUrl = '';
let cachedMainUrlAt = 0;

async function getMainUrl() {
    if (cachedMainUrl && Date.now() - cachedMainUrlAt < 3600000) {
        return cachedMainUrl;
    }
    try {
        const res = await fetch(DOMAINS_URL, {
            headers: { 'User-Agent': USER_AGENT },
            signal: AbortSignal.timeout(5000),
        });
        if (res.ok) {
            const data = await res.json();
            if (data?.moviesdrive) {
                cachedMainUrl = String(data.moviesdrive).replace(/\/+$/, '');
                cachedMainUrlAt = Date.now();
                return cachedMainUrl;
            }
        }
    } catch { }
    return FALLBACK_URL;
}

async function fetchTextSafe(url, referer, timeoutMs = 10000) {
    try {
        const res = await fetch(url, {
            headers: {
                ...HEADERS,
                ...(referer ? { Referer: referer } : {}),
            },
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return '';
        return await res.text();
    } catch {
        return '';
    }
}

async function hubCloudExtractor(url, referer) {
    try {
        const currentUrl = url.replace('hubcloud.ink', 'hubcloud.dad');
        let pageData = await fetchTextSafe(currentUrl, referer, 10000);
        if (!pageData) return [];

        if (!currentUrl.includes('hubcloud.php')) {
            let nextHref = '';
            const idMatch = pageData.match(/id=["']download["'][^>]*href=["']([^"']+)["']/i)
                || pageData.match(/href=["']([^"']+)["'][^>]*id=["']download["']/i);
            if (idMatch?.[1]) {
                nextHref = idMatch[1];
            } else {
                const scriptMatch = pageData.match(/var\s+url\s*=\s*['"]([^'"]+)['"]/i);
                if (scriptMatch?.[1]) nextHref = scriptMatch[1];
            }

            if (nextHref) {
                if (!nextHref.startsWith('http')) {
                    nextHref = new URL(nextHref, currentUrl).href;
                }
                const secondData = await fetchTextSafe(nextHref, currentUrl, 10000);
                if (secondData) pageData = secondData;
            }
        }

        const headerMatch = pageData.match(/<div[^>]*class=["'][^"']*card-header[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
        const headerText = headerMatch ? stripTags(headerMatch[1]).trim() : '';
        const qualityMatch = headerText.match(/(\d{3,4})p/i);
        const quality = qualityMatch ? `${qualityMatch[1]}p` : '1080p';

        const links = [];
        for (const a of extractAnchors(pageData, currentUrl)) {
            const link = a.href;
            const text = (a.text || '').toLowerCase();
            if (!link || !/^https?:\/\//i.test(link)) continue;
            if (
                text.includes('download file') ||
                text.includes('fsl server') ||
                text.includes('s3 server') ||
                text.includes('fslv2') ||
                text.includes('mega server') ||
                link.includes('r2.dev')
            ) {
                let label = 'HubCloud';
                if (link.includes('r2.dev')) label = 'Direct R2';
                else if (link.includes('workers.dev')) label = 'ZipDisk Server';
                else if (text.includes('fsl server')) label = 'HubCloud - FSL';
                else if (text.includes('s3 server')) label = 'HubCloud - S3';
                else if (text.includes('fslv2')) label = 'HubCloud - FSLv2';
                else if (text.includes('mega server')) label = 'HubCloud - Mega';

                links.push({
                    url: link,
                    server: `MoviesDrive - ${label} (${quality})`,
                    quality,
                    type: link.includes('.m3u8') ? 'hls' : 'mp4',
                    headers: { 'User-Agent': USER_AGENT },
                });
            }
        }

        return links;
    } catch {
        return [];
    }
}

async function loadExtractor(url, referer) {
    try {
        const hostname = new URL(url).hostname;
        if (hostname.includes('hubcloud')) {
            return await hubCloudExtractor(url, referer);
        }
        if (hostname.includes('gdflix') || hostname.includes('gdlink')) {
            return [{
                url,
                server: 'MoviesDrive - Google Drive (1080p)',
                quality: '1080p',
                type: 'mp4',
                headers: { 'User-Agent': USER_AGENT },
            }];
        }
        return [];
    } catch {
        return [];
    }
}

async function extractMdrive(url, referer) {
    const html = await fetchTextSafe(url, referer, 8000);
    if (!html) return [];

    if (url.includes('search-recover.php')) {
        const qMatch = html.match(/const\s+Q_INITIAL\s*=\s*"([^"]+)"/);
        const tokenMatch = html.match(/const\s+FROM_AC_TOKEN\s*=\s*"([^"]+)"/);
        if (qMatch && tokenMatch) {
            try {
                const apiBase = url.split('?')[0];
                const params = new URLSearchParams({
                    api: 'search',
                    q: qMatch[1],
                    page: '1',
                    from_ac: tokenMatch[1],
                });
                const res = await fetch(`${apiBase}?${params.toString()}`, {
                    headers: {
                        ...HEADERS,
                        Accept: 'application/json',
                    },
                    signal: AbortSignal.timeout(8000),
                });
                if (res.ok) {
                    const data = await res.json();
                    if (Array.isArray(data?.hits)) {
                        return data.hits.map(h => h?.url).filter(Boolean);
                    }
                }
            } catch { }
        }
    }

    const regex = /hubcloud|gdflix|gdlink/i;
    return extractAnchors(html, url)
        .map(a => a.href)
        .filter(href => href && regex.test(href));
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
    const { id, s, e, sdk } = args || {};
    if (!id) return null;

    const isTv = s != null && e != null;
    const seasonNum = isTv ? (parseInt(s, 10) || 1) : 1;
    const episodeNum = isTv ? (parseInt(e, 10) || 1) : 1;

    try {
        const apiKey = resolveTmdbKey(args, sdk);
        const imdbId = await resolveImdbId(id, isTv, apiKey);
        if (!imdbId) return null;

        const mainUrl = await getMainUrl();
        const searchRes = await fetch(`${mainUrl}/search.php?q=${encodeURIComponent(imdbId)}`, {
            headers: HEADERS,
            signal: AbortSignal.timeout(8000),
        });
        if (!searchRes.ok) return null;

        const searchData = await searchRes.json().catch(() => null);
        const hits = Array.isArray(searchData?.hits) ? searchData.hits : [];
        const match = hits.map(h => h?.document).find(d => d?.imdb_id === imdbId);
        if (!match?.permalink) return null;

        const pageUrl = match.permalink.startsWith('http')
            ? match.permalink
            : `${mainUrl}${match.permalink.startsWith('/') ? '' : '/'}${match.permalink}`;

        const pageHtml = await fetchTextSafe(pageUrl, `${mainUrl}/`, 10000);
        if (!pageHtml) return null;

        const allUrls = [];
        const seen = new Set();

        const pushStreams = list => {
            for (const item of list) {
                if (!item?.url || seen.has(item.url)) continue;
                seen.add(item.url);
                allUrls.push(item);
            }
        };

        if (!isTv) {
            const h5Links = [...new Set(
                [...pageHtml.matchAll(/<h5[^>]*>[\s\S]*?<a\b[^>]*href=["']([^"']+)["']/gi)]
                    .map(m => (m[1].startsWith('http') ? m[1] : new URL(m[1], pageUrl).href))
            )];

            const extractedLists = await Promise.allSettled(
                h5Links.slice(0, 4).map(link => extractMdrive(link, pageUrl))
            );
            const serverLinks = [...new Set(
                extractedLists.flatMap(r => (r.status === 'fulfilled' ? r.value : []))
            )];

            const results = await Promise.allSettled(
                serverLinks.slice(0, 6).map(srv => loadExtractor(srv, pageUrl))
            );
            for (const r of results) {
                if (r.status === 'fulfilled' && Array.isArray(r.value)) {
                    pushStreams(r.value);
                }
            }
        } else {
            const stagRe = new RegExp(`Season\\s*${seasonNum}\\b`, 'i');
            const sepRe = new RegExp(`Ep0*${episodeNum}\\b`, 'i');

            const seasonMatches = [...pageHtml.matchAll(/<h5[^>]*>([\s\S]*?)<\/h5>[\s\S]{0,400}?<a\b[^>]*href=["']([^"']+)["']/gi)]
                .filter(m => stagRe.test(stripTags(m[1])))
                .map(m => (m[2].startsWith('http') ? m[2] : new URL(m[2], pageUrl).href));

            for (const epPageUrl of [...new Set(seasonMatches)].slice(0, 3)) {
                const epPageHtml = await fetchTextSafe(epPageUrl, pageUrl, 10000);
                if (!epPageHtml) continue;

                const epBlocks = [...epPageHtml.matchAll(/<h5[^>]*>([\s\S]*?)<\/h5>([\s\S]*?)(?=<h5\b|$)/gi)]
                    .filter(m => sepRe.test(stripTags(m[1])));

                const epLinks = [];
                for (const blk of epBlocks) {
                    for (const a of extractAnchors(blk[2], epPageUrl)) {
                        if (a.href && !epLinks.includes(a.href)) {
                            epLinks.push(a.href);
                        }
                    }
                }

                const results = await Promise.allSettled(
                    epLinks.slice(0, 4).map(link => loadExtractor(link, epPageUrl))
                );
                for (const r of results) {
                    if (r.status === 'fulfilled' && Array.isArray(r.value)) {
                        pushStreams(r.value);
                    }
                }
                if (allUrls.length) break;
            }
        }

        if (!allUrls.length) return null;

        allUrls.sort((a, b) => qualityWeight(b.quality) - qualityWeight(a.quality));

        return formatStreamResult(allUrls);
    } catch {
        return null;
    }
}