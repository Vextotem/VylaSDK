// Normalize the documented string and object forms without changing provider-owned objects.
const decoy = /\/bumper\.(?:m3u8|ts)(?:[?#]|$)|\/banner\/[^/?#]+\.(?:mp4|m3u8)(?:[?#]|$)|\/slowdown(?:[/?#]|$)/i;

export function normalizeResult(result) {
    if (!result) return null;
    const top = typeof result === 'string' ? { url: result } : result;
    const { allUrls, ...primary } = top;
    const entries = Array.isArray(allUrls) ? [...allUrls] : [];
    if (primary.url && !entries.some(x => (x?.url ?? x) === primary.url)) entries.unshift(primary);
    const items = [];
    for (const entry of entries) {
        const raw = typeof entry === 'string' ? { url: entry } : entry;
        const url = typeof raw?.url === 'string' ? raw.url.trim() : '';
        if (!/^https?:\/\//i.test(url) || decoy.test(url)) continue;
        try { new URL(url); } catch { continue; }
        const item = raw.url === primary.url ? { ...primary, ...raw } : { ...raw };
        // Separate candidates may have different destinations and credentials.
        if (!item.headers && (!primary.url || raw.url === primary.url)) item.headers = primary.headers;
        item.headers ??= {};
        item.url = url;
        items.push(item);
    }
    if (!items.length) return null;
    const first = items.find(item => item.url === primary.url) || items[0];
    return { ...first, allUrls: items };
}
