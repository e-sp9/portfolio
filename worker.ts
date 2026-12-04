import { classifyReferrer, classifyVisitor, isHtmlPageRequest, pageviewPath, validateBeaconBody } from './analytics';

interface DataPoint {
    blobs: string[];
    indexes: string[];
    doubles: number[];
}

// The part of Cloudflare D1 the view count uses
interface D1Statement {
    bind(...values: unknown[]): D1Statement;
    run(): Promise<unknown>;
    first<T>(): Promise<T | null>;
}

interface D1Database {
    prepare(query: string): D1Statement;
}

interface Env {
    ASSETS: { fetch: (req: Request) => Promise<Response> };
    EVENTS?: { writeDataPoint: (point: DataPoint) => void };
    // The view count each page shows (migrations/0001_page_views.sql)
    VIEWS_DB?: D1Database;
}

interface Context {
    waitUntil: (promise: Promise<unknown>) => void;
}

// Every other host the Worker answers (www.e-sp9.dev, the old esp-9.dev and www.esp-9.dev in wrangler.jsonc) redirects here
const CANONICAL_HOST = 'e-sp9.dev';

function record(env: Env, point: DataPoint): void {
    try { env.EVENTS?.writeDataPoint(point); } catch { }
}

// One statement, so views that come at the same time are all added. first_counted_at is set by the
// first view of a path only: the backfill counts the views before the earliest of them.
const COUNT_VIEW = 'INSERT INTO page_views (path, views, updated_at, first_counted_at) VALUES (?1, 1, ?2, ?2) ' +
    'ON CONFLICT(path) DO UPDATE SET views = views + 1, updated_at = excluded.updated_at';
const READ_VIEWS = 'SELECT views FROM page_views WHERE path = ?1';

// Adds a view of `path` to the count. Without the binding, or when D1 fails, the view is not counted.
async function countView(env: Env, path: string): Promise<void> {
    try { await env.VIEWS_DB?.prepare(COUNT_VIEW).bind(path, new Date().toISOString()).run(); } catch { }
}

// Longer than any path of the site; a longer one is refused before it is read
const MAX_VIEWS_PATH = 256;
// The counts D1 keeps for every pageview path, but /api/views answers for blog posts only: the
// only pages that show one. Normalized paths, so not /blog/page/<n>.
const SHOWN_VIEWS_PATH = /^\/blog\/[A-Za-z0-9_-]+$/;
const VIEWS_CACHE_CONTROL = 'public, max-age=60, s-maxage=60';

function viewsJson(body: object, status: number, cacheControl: string): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cacheControl, 'X-Content-Type-Options': 'nosniff' },
    });
}

// The Workers cache of the data center; undefined where there is none (tests, other runtimes)
function edgeCache(): Cache | undefined {
    try { return (globalThis as { caches?: { default?: Cache } }).caches?.default; } catch { return undefined; }
}

/**
 * GET /api/views?path=<pathname>: the count of a blog post, read only. `path` is normalized like
 * the pageviews (pageviewPath), so the count of /blog/abc.html is that of /blog/abc; any other
 * page is refused. Without the binding, or when D1 fails, views is null and nothing is cached, so
 * the post shows nothing and the browser logs no error.
 */
async function readViews(url: URL, env: Env, ctx: Context): Promise<Response> {
    const asked = url.searchParams.get('path');
    const path = asked && asked.length <= MAX_VIEWS_PATH ? pageviewPath(asked) : 'unknown';
    if (!SHOWN_VIEWS_PATH.test(path)) return viewsJson({ error: 'invalid_path' }, 400, 'no-store');
    const db = env.VIEWS_DB;
    if (!db) return viewsJson({ path, views: null }, 200, 'no-store');
    // Keyed by the normalized path alone, so /api/views?path=/blog/abc.html&x=1 reads the same entry
    const cache = edgeCache();
    const key = `https://${CANONICAL_HOST}/api/views?path=${encodeURIComponent(path)}`;
    try {
        const cached = await cache?.match(key);
        if (cached) return cached;
    } catch { }
    let views: unknown;
    try {
        views = (await db.prepare(READ_VIEWS).bind(path).first<{ views: unknown }>())?.views ?? 0;
    } catch {
        return viewsJson({ path, views: null }, 200, 'no-store');
    }
    if (!Number.isSafeInteger(views) || (views as number) < 0) return viewsJson({ path, views: null }, 200, 'no-store');
    const response = viewsJson({ path, views }, 200, VIEWS_CACHE_CONTROL);
    if (cache) {
        try { ctx.waitUntil(cache.put(key, response.clone()).catch(() => { })); } catch { }
    }
    return response;
}

async function readBeacon(request: Request): Promise<ReturnType<typeof validateBeaconBody>> {
    try {
        const origin = request.headers.get('Origin');
        const site = request.headers.get('Sec-Fetch-Site');
        if (origin ? origin !== new URL(request.url).origin : site !== 'same-origin') return null;
        if (site && site !== 'same-origin') return null;
        if (Number(request.headers.get('Content-Length')) > 2048) return null;
        const reader = request.body?.getReader();
        if (!reader) return null;
        const chunks: Uint8Array[] = [];
        let size = 0;
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > 2048) { await reader.cancel(); return null; }
            chunks.push(value);
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        return validateBeaconBody(JSON.parse(new TextDecoder().decode(bytes)));
    } catch { return null; }
}

export default {
    async fetch(request: Request, env: Env, ctx: Context): Promise<Response> {
        const url = new URL(request.url);
        if (url.hostname !== CANONICAL_HOST) {
            // Straight to https and the default port, so http://esp-9.dev/x takes one hop, not two
            return Response.redirect(`https://${CANONICAL_HOST}${url.pathname}${url.search}`, 301);
        }
        if (url.pathname === '/api/event' && request.method === 'POST') {
            const body = await readBeacon(request);
            if (body) ctx.waitUntil(Promise.resolve().then(() => record(env, {
                blobs: [body.event, body.page], indexes: [body.event], doubles: [1],
            })));
            return new Response(null, { status: 204 });
        }
        if (url.pathname === '/api/views') {
            if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } });
            return readViews(url, env, ctx);
        }
        const response = await env.ASSETS.fetch(request);
        if (isHtmlPageRequest(request, response)) {
            ctx.waitUntil(Promise.resolve().then(() => {
                const page = response.status === 404 ? 'not_found' : pageviewPath(url.pathname);
                const visitor = classifyVisitor({
                    userAgent: request.headers.get('User-Agent'), acceptLanguage: request.headers.get('Accept-Language'),
                    httpProtocol: (request as Request & { cf?: { httpProtocol?: string } }).cf?.httpProtocol,
                });
                record(env, {
                    blobs: ['pageview', page, classifyReferrer(request.headers.get('Referer'), url.searchParams.get('utm_source'), url.hostname), visitor],
                    indexes: ['pageview'], doubles: [1],
                });
                // The count the pages show (GET /api/views): human views of a page that was served
                if (response.status === 200 && page !== 'unknown' && visitor === 'human') return countView(env, page);
            }));
        }
        return response;
    },
};
