import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import SDK from '../src/sdk.js';
import { probeSource } from '../src/health.js';
import { normalizeResult } from '../src/utils/results.js';
import { collect } from '../src/utils/collect.js';
import { getTmdbMetadata, createStreamArgs, resolveImdbId } from '../src/utils/helpers.js';

const sdk = new SDK({ tmdbApiKey: 'offline-fixture' });
const link = 'https://video.example/stream.m3u8';
const media = { title: 'Example', year: 1982, imdbId: 'tt1234567', originalLanguage: 'ja' };
const title = { title: media.title, original_language: 'ja', genres: [{ id: 16 }], release_date: '1982-01-01', imdb_id: media.imdbId };
const json = data => Response.json(data);
const stub = (t, fn) => t.mock.method(globalThis, 'fetch', async (url, init) => fn(String(url), init));
const get = (key, id = 7, s = null, e = null) => sdk.getStream(key, id, s, e, null, { media, audio: 'dub' });

test('96 unique providers with callable exports', async () => {
    const providers = sdk.getSources(true);
    assert.equal(new Set(providers.map(c => c.key)).size, 96);
    for (const c of providers) {
        const mod = await import('../src/sources/' + c.sourceFile + '.js');
        assert.equal(typeof mod.getStream, 'function', c.key);
    }
});

test('parallel title requests share one TMDB call and preserve original language', async t => {
    const fetch = stub(t, () => json(title));
    const data = await Promise.all(Array.from({ length: 25 }, () => getTmdbMetadata(8881, false)));
    assert.equal(fetch.mock.calls.length, 1);
    assert.equal(data[0].originalLanguage, 'ja');
    const args = await createStreamArgs({ key: 'thugtv' }, sdk, 8881, null, null);
    assert.equal(args.imdb, media.imdbId);
    assert.equal(args.title, media.title);
    assert.equal(args.year, 1982);
});

test('missing external ID does not turn a TMDB number into an unrelated IMDb title', async t => {
    stub(t, () => json({}));
    assert.equal(await resolveImdbId(8882, true), null);
    assert.equal(await resolveImdbId('tt0987654', true), 'tt0987654');
});

test('candidate shape, decoy filtering, per-link headers and subtitles', () => {
    const alternatives = [null, 'https://x.example/bumper.m3u8', { url: link, subtitles: [{ lang: 'en' }] }];
    const result = normalizeResult({ url: alternatives[1], headers: { Cookie: 'private' }, allUrls: alternatives });
    assert.equal(result.url, link);
    assert.equal(result.allUrls.length, 1);
    assert.equal(result.allUrls[0].subtitles[0].lang, 'en');
    assert.deepEqual(result.headers, {});
    assert.equal(normalizeResult({ url: link, allUrls: [] }).url, link);
    assert.equal(normalizeResult({ allUrls: [link] }).url, link);
    assert.equal(normalizeResult({ url: 'about:blank' }), null);
});

test('health checks keep movie success when TV throws, and use explicit titles', async t => {
    const r = await probeSource(sdk, { key: 'test', retries: 0, timeout: 400 }, {
        getStream: async a => {
            if (a.s) throw Error('series not supported');
            return { allUrls: [link] };
        }
    });
    assert.equal(r.movie, true);
    assert.equal(r.tv, false);
    assert.equal(r.ok, true);
    const fetch = stub(t, () => json({ streams: [{ url: link }] }));
    const custom = await sdk.probeSource('hyper', 72, 2, 4);
    assert.equal(custom.tv, true);
    assert.equal(fetch.mock.calls.length, 1);
    assert.match(fetch.mock.calls[0].arguments[0], /72:2:4/);
});

test('MovieNerds accepts missing rawUrl and preserves server headers', async t => {
    stub(t, () => json({ sources: [
        { url: 'https://x.example/player', type: 'embed' },
        { url: link, type: 'hls', headers: { referer: 'https://origin.example/', Cookie: 'bad' } },
        { url: link + '?2', rawUrl: 'https://x.example/trailer.mp4' }
    ] }));
    const r = await get('movienerds');
    assert.equal(r.allUrls.length, 1);
    assert.equal(r.headers.Referer, 'https://origin.example/');
    assert.equal(r.headers.Cookie, undefined);
});

test('MoveNerds picks up nested alternate providers if primary sources are empty', async t => {
    stub(t, url => url.includes('themoviedb') ? json(title) : json({ primarySources: [], allProviders: { a: [{ url: link }], b: [{ url: link }] } }));
    const r = await get('movenerds', 883);
    assert.equal(r.url, link);
    assert.equal(r.allUrls.length, 1);
});

test('Braflix awaits running jobs, preserves specials and identifies direct files', async t => {
    const calls = [];
    stub(t, url => {
        calls.push(url);
        return calls.length === 1 ? json({ status: 'running', jobId: 'job/1' })
            : json({ status: 'ready', result: { file: { stream: '/v/one/stream', playback: 'direct' } } });
    });
    const r = await get('braflix', 8, 0, 2);
    assert.match(calls[0], /tv\/8\/0\/2/);
    assert.match(calls[1], /jobs\/job%2F1\?wait=1/);
    assert.equal(r.url, 'https://braflix.dev/v/one/stream');
    assert.equal(r.type, 'mp4');
});

test('LookMovie matches the exact episode inside nested storage', async t => {
    const storage = { seasons: [{ season: 1, episodes: [{ episode: 10, id_episode: 4 }, { episode: 1, id_episode: 9 }] }], hash: 'test', expires: 123 };
    let requested;
    stub(t, url => {
        if (url.includes('themoviedb')) return json(title);
        if (url.includes('do-search')) return json({ result: [{ slug: 'sample', year: 1982 }] });
        if (url.includes('/play/')) return new Response("window['show_storage'] = " + JSON.stringify(storage));
        requested = new URL(url).searchParams.get('id_episode');
        return json({ streams: { hd: link } });
    });
    assert.equal((await get('lookmovie', 1, 1, 1)).url, link);
    assert.equal(requested, '9');
});

test('4Movies skips malformed entries and resolves protocol-relative URLs', async t => {
    let query;
    stub(t, url => {
        query = new URL(url).searchParams;
        return json({ ok: true, streams: [null, { url: 77 }, { url: '//video.example/stream.m3u8' }] });
    });
    assert.equal((await get('4movies')).url, link);
    assert.equal(query.get('title'), media.title);
    assert.equal(query.get('year'), '1982');
});

test('FMovies4U receives dub, episode and external ID', async t => {
    let query;
    stub(t, url => {
        query = new URL(url).searchParams;
        return json({ sources: [link] });
    });
    assert.equal((await get('fmovies4u', 32, 1, 2)).url, link);
    assert.equal(query.get('audioPreference'), 'dub');
    assert.equal(query.get('imdbId'), media.imdbId);
    assert.equal(query.get('episode'), '2');
});

test('FSOnline handles truncated markup before a valid server', async t => {
    stub(t, url => {
        if (url.includes('themoviedb')) return json(title);
        if (url.includes('?s=')) return new Response('<a href="https://www3.fsonline.app/film/example/">');
        if (url.includes('/film/')) return new Response('<i movie-id="4">');
        if (url.includes('ajax')) return new Response('<a data-vs="broken"><a data-vs="/server"><span class="name">Filesun</span>');
        return new Response('file: "' + link + '"');
    });
    assert.equal((await get('fsonline', 999)).url, link);
});

for (const source of ['vidly', 'anizone']) {
    test(source + ' resolves HLS root paths and CDN-relative URLs', async t => {
        stub(t, url => {
            if (url.includes('themoviedb')) return json(title);
            if (url.includes('search=')) return new Response('items: JSON.parse(\'[{"slug":"example","main_title":"Example"}]\')');
            if (url.includes('anizone.to')) return new Response('vidstackPlayer(JSON.parse(\'{"src":"https://cdn.example/folder/master.m3u8"}\'))');
            if (url.includes('vidly.pro')) return new Response('https://cdn.example/media/abc/thumbs');
            return new Response('#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1280x720\n# note\n/720.m3u8\n#EXT-X-STREAM-INF:RESOLUTION=640x360\n//second.example/360.m3u8');
        });
        const r = await get(source, 8831);
        const urls = r.allUrls.map(item => item.url);
        assert.ok(urls.includes('https://cdn.example/720.m3u8'));
        assert.ok(urls.includes('https://second.example/360.m3u8'));
    });
}

test('ViDrift continues past empty metadata and keeps GET-only paths', async t => {
    const calls = [];
    stub(t, url => {
        calls.push(url);
        return json({ meta: calls.length === 1 ? {} : { evionUrl: '/playlist', bigbangFallback: link, selfhostUrl: '/file.mp4' } });
    });
    const r = await get('vidrift');
    assert.equal(calls.length, 2);
    assert.equal(r.allUrls.length, 3);
    assert.equal(r.allUrls[1].url, 'https://embed.vidrift.net/playlist');
});

test('Cyneva preserves language and handles multiple sources per SSE block', async t => {
    let query;
    stub(t, url => {
        query = new URL(url).searchParams;
        return new Response('data: ' + JSON.stringify({ sources: [{ url: link }] }) + '\r\ndata: ' + JSON.stringify({ bestSource: { url: link + '?2' } }) + '\r\n');
    });
    assert.equal((await get('cyneva')).allUrls.length, 2);
    assert.equal(query.get('ol'), 'ja');
});

test('FrameXTV considers alternates when initial sources are empty', async t => {
    stub(t, url => {
        if (url.includes('/providers')) return json({ providers: [{ id: 'one', status: 'available' }] });
        if (url.includes('provider=one')) return json({ success: false, alternates: ['two'] });
        return json({ success: true, sources: [{ url: link }] });
    });
    assert.equal((await get('framextv')).url, link);
});

test('ChillFlix accepts VAPlayer objects as well as URL strings', async t => {
    stub(t, url => json(url.includes('vaplayer') ? { streams: [{ file: link }] } : {}));
    assert.equal((await get('chillflix')).url, link);
});

test('slow sibling requests are cancelled without losing completed results', async () => {
    let cancelled = false;
    const r = await collect([0, 1], async (item, signal) => {
        if (item) return link;
        return new Promise(resolve => signal.addEventListener('abort', () => { cancelled = true; resolve(null); }));
    }, { timeoutMs: 200 });
    assert.deepEqual(r, [link]);
    assert.equal(cancelled, true);
});

for (const key of ['nhdapi', 'torrentio']) {
    test(key + ' reads split SSE chunks with no final newline', async t => {
        let sent;
        t.mock.method(https, 'request', (options, callback) => {
            sent = options.headers['x-vyla-key'];
            const req = new EventEmitter();
            req.destroy = () => {};
            req.end = () => {
                const res = Object.assign(new EventEmitter(), { statusCode: 200, setEncoding() {} });
                callback(res);
                const event = key === 'nhdapi' ? { type: 'source', source: { allUrls: [link] } } : { sources: [{ url: link }] };
                res.emit('data', 'event: source\r');
                res.emit('data', '\ndata:' + JSON.stringify(event));
                res.emit('end');
            };
            return req;
        });
        const r = await new SDK({ nhdApiKey: 'fixture' }).getStream(key, 7);
        assert.equal(r.url, link);
        if (key === 'nhdapi') assert.equal(sent, 'fixture');
    });
}

test('all providers handle movie and TV upstream failures without false successes', { timeout: 30000 }, async t => {
    t.mock.method(console, 'error', () => {});
    t.mock.method(console, 'warn', () => {});
    t.mock.method(console, 'log', () => {});
    stub(t, url => url.includes('api.themoviedb.org') ? json(title) : new Response('', { status: 503 }));
    t.mock.method(https, 'request', () => Object.assign(new EventEmitter(), {
        destroy() {},
        end() { queueMicrotask(() => this.emit('error', Error('unavailable'))); }
    }));
    const count = await Promise.all(sdk.getSources(true).map(async cfg => {
        const mod = await import('../src/sources/' + cfg.sourceFile + '.js');
        for (const season of [null, 1]) {
            const args = await createStreamArgs(cfg, sdk, 993377, season, season, null, { timeoutMs: 800 });
            assert.equal(normalizeResult(await mod.getStream(args)), null, cfg.key);
        }
        return 2;
    }));
    assert.equal(count.reduce((sum, n) => sum + n, 0), 192);
});

test('NetPlayz never substitutes the first episode for a missing one', async () => {
    const { selectEpisode } = await import('../src/sources/netplayz.js');
    const list = [{ id: 4, number: 1 }, { id: 7, number: '2' }];
    assert.equal(selectEpisode(list, 8), null);
    assert.equal(selectEpisode(list, 2).id, 7);
    assert.equal(selectEpisode(list, null).id, 4);
});

test('PurStream matches TV by TMDB ID before unrelated items and keeps backups', async t => {
    let target;
    stub(t, url => {
        if (url.includes('themoviedb')) return json(title);
        if (url.includes('search-bar')) return json({ data: { items: { tv: { items: [
            { id: 1, type: 'tv', title: 'Wrong' }, { id: 9, type: 'tv', tmdb_id: 8821 }
        ] } } } });
        target = url;
        return json({ type: 'success', data: { items: { sources: [{ stream_url: link }, { stream_url: link + '?2' }] } } });
    });
    assert.equal((await get('purstream', 8821, 2, 5)).allUrls.length, 2);
    assert.match(target, /stream\/9\/episode\?season=2&episode=5/);
});

test('LMScript prioritizes the matching external ID over a same-title remake', async t => {
    stub(t, url => url.includes('themoviedb') ? json(title) : json({ items: [
        { title: 'Example', tmdb_id: 9, streams: { hd: link + '?wrong' } },
        { title: 'Example', tmdb_id: 731, streams: { hd: link } }
    ] }));
    assert.equal((await get('lmscript', 731)).url, link);
});

test('FlaxMovies drops banner entries but keeps a valid alternate URL', async t => {
    const banner = 'https://themoviebox.uk/banner/index.m3u8';
    stub(t, () => json({ success: true, sources: [{ url: banner }, { url: banner, original_url: link }] }));
    const result = await get('flaxmovies');
    assert.equal(result.url, link);
    assert.equal(result.allUrls.length, 1);
});

test('BikiniFlix returns a completed answer when the first endpoint hangs', async t => {
    let aborted = false;
    stub(t, (url, init) => {
        if (url.includes('/source1/')) return new Promise((_, reject) => {
            init.signal.addEventListener('abort', () => { aborted = true; reject(new Error('cancelled')); });
        });
        return json(url.includes('/source2/') ? { url: link } : {});
    });
    const answer = await sdk.getStream('bikiniflix', 29, null, null, null, { timeoutMs: 300, media });
    assert.equal(answer.url, link);
    assert.equal(aborted, true);
});
