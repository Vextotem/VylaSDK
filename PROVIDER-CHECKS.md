# Provider repairs and checks

26 December 2026 · Vyla SDK 1.45.0 with local changes

The complete Streams build already contains the patched providers and retains its startup timing, lookup queue and retry controls. The standalone SDK is for clients importing the library directly. Keep the Streams-specific SDK loader when updating Streams.

## Code changes

| Provider keys | Repairs |
|---|---|
| movienerds, movenerds | Handle missing raw URLs, explicit media types, per-stream playback headers and alternate provider lists. |
| braflix | Follow pending jobs within a single time budget, retain season zero and distinguish direct files from HLS. |
| lookmovie | Use the shared key fallback and read nested season data without confusing adjacent episodes. |
| anizone, vidly | Resolve HLS variant URLs against the master. Keep the master available. Limit delays from extra Vidly servers. |
| 4movies, fmovies4u | Supply available title data. Handle malformed and relative 4Movies links. Bound parallel FMovies4U lookups. |
| bikiniflix, chillflix, cyneva, framextv | Keep partial results when a sibling stalls. Handle language, source and alternate response formats. |
| fsonline | Prevent an endless loop on truncated markup and parse escaped links. |
| nhdapi, torrentio | Handle split event data, URL lists and final events without a newline. Support the optional NHD key. |
| vidrift | Try the second host on empty metadata. Keep fallback URLs and avoid rejecting GET-only candidates. |
| netplayz, lmscript, purstream | Avoid wrong episode or title matches. Keep PurStream backups. |
| flaxmovies | Try alternate URL fields while excluding banner placeholders. |

Shared changes include simultaneous TMDB request reuse, original language, missing IMDb ID handling, passing audio preferences to supporting providers and keeping movie and TV health results independent. The existing five arguments to getStream still work. The optional sixth argument accepts audio, media and timeoutMs. The timeout hint is used by the affected adapters. Streams enforces its own outer timeout.

Streams also retries failed range verification on compatible responses, rejects empty or misleading content and checks four additional candidates when all first choices fail. The optional NHD_API_KEY is only needed if your NHD service requires it.

## Automated checks

- SDK from the standalone project root — run `npm test` or `npm run test:offline`. All 27 tests passed.
- Streams from the application root — run `npm ci`, `npm run check` and `npm test`. All 57 tests passed, including the same 27 provider tests.
- All 96 modules loaded. With network calls simulated, each adapter was given a movie and a TV request with unavailable upstreams. All 192 cases returned no candidates without uncaught failures. These checks exercise failure handling.
- Tested locally with Node 24. No production deployment or real-device playback test was performed.

## Live sample

The General (1926), TMDB movie 961. The latest check per provider used the standalone SDK, a 15-second limit and up to 12 upstream requests per provider. It allowed public HTTPS GET and HEAD requests, without following redirects or submitting POST forms. It skipped known video and playlist extensions. These restrictions can exclude normal provider steps, especially FSOnline and NetPlayz. Counts measure candidate URLs only. No first frame, sustained playback, subtitle sync, or live TV episode was verified.

| Result | Provider keys |
|---|---|
| Three candidates each | hyper, lmscript, vidly |
| Two candidates | chillflix |
| One candidate each | 1337embed, anthra, braflix, cyneva, framextv |
| No candidate in the latest check, but earlier calls returned links | movenerds, movienerds |
| No candidate, with HTTP errors on some or all upstream calls | 3eyedraven, bikiniflix, cinezo, flaxmovies, watchout |
| No candidate under these test conditions | 4movies, fmovies4u, fsonline, hdhub, lime, netplayz, purstream, streamrip, vidrift, yastream |

Lime listed its four upstreams as offline during inspection. A FlaxMovies upstream returned banner clips. The test left providers enabled because catalog coverage and availability can vary. The other 70 providers were checked offline only.
