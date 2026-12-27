// Keep partial answers from a multi-source provider. A single slow upstream
// must not cause the outer Streams timeout to discard completed responses.
export async function collect(items, task, { timeoutMs, limit = 8, useful = () => false }) {
    const out = [];
    let next = 0, settle;
    const controller = new AbortController();
    const { signal } = controller;
    const stop = () => controller.abort();
    const deadline = setTimeout(stop, Math.max(1, timeoutMs - 150));
    async function worker() {
        while (!signal.aborted && next < items.length) {
            const i = next++;
            try {
                const value = await task(items[i], signal);
                if (value == null || signal.aborted) continue;
                out[i] = value;
                if (!settle && useful(value)) settle = setTimeout(stop, 900);
            } catch { /* A failed upstream does not invalidate its peers. */ }
        }
    }
    try {
        const stopped = new Promise(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        await Promise.race([stopped, Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))]);
        return out.filter(Boolean);
    } finally {
        clearTimeout(deadline);
        clearTimeout(settle);
        stop();
    }
}
