// GET /api/views: the count of a blog post, read only. The Worker answers it from D1 (worker.ts),
// and the dev server, which has no D1, with the same code (index.ts), so the two refuse and answer
// alike. The counts are written by worker.ts.

import { pageviewPath } from './analytics';

// The part of Cloudflare D1 the view count uses
export interface D1Statement {
    bind(...values: unknown[]): D1Statement;
    run(): Promise<unknown>;
    first<T>(): Promise<T | null>;
}

export interface D1Database {
    prepare(query: string): D1Statement;
}

export interface Context {
    waitUntil: (promise: Promise<unknown>) => void;
}

const READ_VIEWS = 'SELECT views FROM page_views WHERE path = ?1';
// Longer than any path of the site; a longer one is refused before it is read
const MAX_VIEWS_PATH = 256;
// The counts D1 keeps for every pageview path, but /api/views answers for blog posts only: the
// only pages that show one. Normalized paths, so not /blog/page/<n>.
const SHOWN_VIEWS_PATH = /^\/blog\/[A-Za-z0-9_-]+$/;
const VIEWS_CACHE_CONTROL = 'public, max-age=60, s-maxage=60';
// The edge cache keys: one per normalized path, whatever the scheme, port or query of the request
const VIEWS_CACHE_ORIGIN = 'https://e-sp9.dev';

function viewsJson(body: object, status: number, cacheControl: string): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cacheControl, 'X-Content-Type-Options': 'nosniff' },
    });
}

// The Workers cache of the data center; undefined where there is none (tests, the dev server)
function edgeCache(): Cache | undefined {
    try { return (globalThis as { caches?: { default?: Cache } }).caches?.default; } catch { return undefined; }
}

/**
 * Answers GET /api/views?path=<pathname>. `path` is normalized like the pageviews (pageviewPath),
 * so the count of /blog/abc.html is that of /blog/abc; any other page is refused. Without `db`, or
 * when D1 fails, views is null and nothing is cached, so the post shows nothing and the browser
 * logs no error.
 */
export async function answerViews(request: Request, db: D1Database | undefined, ctx: Context): Promise<Response> {
    if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET', 'Cache-Control': 'no-store' } });
    const asked = new URL(request.url).searchParams.get('path');
    const path = asked && asked.length <= MAX_VIEWS_PATH ? pageviewPath(asked) : 'unknown';
    if (!SHOWN_VIEWS_PATH.test(path)) return viewsJson({ error: 'invalid_path' }, 400, 'no-store');
    if (!db) return viewsJson({ path, views: null }, 200, 'no-store');
    // Keyed by the normalized path alone, so /api/views?path=/blog/abc.html&x=1 reads the same entry
    const cache = edgeCache();
    const key = `${VIEWS_CACHE_ORIGIN}/api/views?path=${encodeURIComponent(path)}`;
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

/** /api/views on the dev server: the Worker's answers without its D1 binding */
export function answerViewsWithoutD1(request: Request): Promise<Response> {
    return answerViews(request, undefined, { waitUntil() { } });
}
