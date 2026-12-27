import { createStreamArgs } from './utils/helpers.js';
import { normalizeResult } from './utils/results.js';

// Health checks report candidate availability, not verified playback.
export async function probeSource(sdk, cfg, mod, id = null, s = null, e = null) {
    const start = Date.now();
    const timeout = Number(cfg.timeout) || 25000;
    const test = async (target, season = null, episode = null) => {
        const check = async () => {
            const args = await createStreamArgs(cfg, sdk, target, season, episode);
            const attempts = Math.max(1, cfg.retries ?? 2);
            for (let i = 0; i < attempts && Date.now() - start < timeout; i++) {
                if (i) await new Promise(resolve => setTimeout(resolve, 300));
                if (Date.now() - start >= timeout) break;
                try {
                    if (normalizeResult(await mod.getStream(args))) return true;
                } catch { /* Keep the other media type independent. */ }
            }
            return false;
        };
        let timer;
        try {
            return await Promise.race([check(), new Promise(resolve => {
                timer = setTimeout(() => resolve(false), timeout);
            })]);
        } catch {
            return false;
        } finally {
            clearTimeout(timer);
        }
    };
    if (id != null) {
        const ok = await test(id, s, e);
        return { ok, [s != null && e != null ? 'tv' : 'movie']: ok, ms: Date.now() - start };
    }
    const [movie, tv] = await Promise.all([test('936075'), test('37854', '1', '1')]);
    return { ok: movie || tv, movie, tv, ms: Date.now() - start };
}
