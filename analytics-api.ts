import { dateInJst, pageviewPath, readBeacon, validateBeaconBody } from './analytics';

// The part of Cloudflare D1 the analytics endpoints use
export interface D1Statement {
    bind(...values: unknown[]): D1Statement;
    run(): Promise<unknown>;
    first<T>(): Promise<T | null>;
    all<T>(): Promise<{ results: T[] }>;
}

export interface D1Database {
    prepare(query: string): D1Statement;
}

export interface Context {
    waitUntil: (promise: Promise<unknown>) => void;
}

const READ_VIEWS = 'SELECT views FROM page_views WHERE path = ?1';
const ADD_VIEW = 'INSERT INTO page_views (path, views, updated_at, first_counted_at) VALUES (?1, 1, ?2, ?2) ' +
    'ON CONFLICT(path) DO UPDATE SET views = views + 1, updated_at = excluded.updated_at';
const ADD_EVENT = 'INSERT INTO daily_events (event, page, date_jst, count, updated_at) VALUES (?1, ?2, ?3, 1, ?4) ' +
    'ON CONFLICT(event, page, date_jst) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at';
// Longer than any path of the site; a longer one is refused before it is read
const MAX_VIEWS_PATH = 256;
const MAX_VIEWS_PATHS = 20;
const MAX_VIEWS_LIST = MAX_VIEWS_PATHS * (MAX_VIEWS_PATH + 1) - 1;
const VIEWS_CACHE_CONTROL = 'public, max-age=60, s-maxage=60';
// Cache by normalized paths, independent of the request origin and extra parameters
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

function normalizeViewsPath(path: string): string | null {
    if (path.length > MAX_VIEWS_PATH || /[\x00-\x1f\x7f-\x9f]/.test(path)) return null;
    return pageviewPath(path);
}

function readPaths(params: URLSearchParams): { mode: 'path' | 'paths'; paths: string[] } | null {
    const single = params.getAll('path');
    const batch = params.getAll('paths');
    if (single.length + batch.length !== 1) return null;
    const raw = batch[0];
    if (raw !== undefined && raw.length > MAX_VIEWS_LIST) return null;
    const requested = raw === undefined ? single : raw.split(',');
    if (requested.length > MAX_VIEWS_PATHS) return null;
    const paths: string[] = [];
    for (const item of requested) {
        const path = normalizeViewsPath(item);
        if (!path) return null;
        paths.push(path);
    }
    return { mode: raw === undefined ? 'path' : 'paths', paths: [...new Set(paths)].sort() };
}

function safeCount(views: unknown): number | null {
    return typeof views === 'number' && Number.isSafeInteger(views) && views >= 0 ? views : null;
}

async function readCounts(db: D1Database, mode: 'path' | 'paths', paths: string[]): Promise<Record<string, number | null>> {
    if (mode === 'path') {
        const path = paths[0]!;
        const row = await db.prepare(READ_VIEWS).bind(path).first<{ views: unknown }>();
        return { [path]: safeCount(row?.views ?? 0) };
    }
    const placeholders = paths.map(() => '?').join(', ');
    const { results } = await db.prepare(`SELECT path, views FROM page_views WHERE path IN (${placeholders})`)
        .bind(...paths).all<{ path: string; views: unknown }>();
    const counts = new Map<string, number | null>(paths.map(path => [path, 0]));
    for (const row of results) {
        if (counts.has(row.path)) counts.set(row.path, safeCount(row.views));
    }
    return Object.fromEntries(counts);
}

function noContent(): Response {
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}

function methodNotAllowed(allow: string): Response {
    return new Response(null, { status: 405, headers: { Allow: allow, 'Cache-Control': 'no-store' } });
}

function deferWrite(ctx: Context, write: () => Promise<unknown>): void {
    ctx.waitUntil(Promise.resolve().then(write).catch(() => { }));
}

export async function answerEvent(request: Request, db?: D1Database, ctx?: Context): Promise<Response> {
    if (request.method !== 'POST') return methodNotAllowed('POST');
    const body = validateBeaconBody(await readBeacon(request));
    if (body && db && ctx) {
        const now = new Date();
        deferWrite(ctx, () => db.prepare(ADD_EVENT).bind(body.event, body.page, dateInJst(now), now.toISOString()).run());
    }
    return noContent();
}

export async function answerViews(
    request: Request,
    db?: D1Database,
    ctx?: Context,
    articleExists?: (path: string) => Promise<boolean>,
): Promise<Response> {
    if (request.method === 'POST') {
        const body = await readBeacon(request) as { path?: unknown } | null;
        const path = typeof body?.path === 'string' ? normalizeViewsPath(body.path) : null;
        if (path && db && ctx && articleExists) {
            const now = new Date().toISOString();
            deferWrite(ctx, async () => {
                if (await articleExists(path)) await db.prepare(ADD_VIEW).bind(path, now).run();
            });
        }
        return noContent();
    }
    if (request.method !== 'GET') return methodNotAllowed('GET, POST');
    const asked = readPaths(new URL(request.url).searchParams);
    if (!asked) return viewsJson({ error: 'invalid_path' }, 400, 'no-store');
    const { mode, paths } = asked;
    const path = paths[0]!;
    const body = (counts: Record<string, number | null>) => mode === 'path' ? { path, views: counts[path] } : { views: counts };
    const unavailable = () => viewsJson(body(Object.fromEntries(paths.map(path => [path, null]))), 200, 'no-store');
    if (!db) return unavailable();

    const cache = edgeCache();
    const key = `${VIEWS_CACHE_ORIGIN}/api/views?${mode}=${encodeURIComponent(paths.join(','))}`;
    try {
        const cached = await cache?.match(key);
        if (cached) return cached;
    } catch { }
    let counts: Record<string, number | null>;
    try {
        counts = await readCounts(db, mode, paths);
    } catch {
        return unavailable();
    }
    const cacheControl = Object.values(counts).includes(null) ? 'no-store' : VIEWS_CACHE_CONTROL;
    const response = viewsJson(body(counts), 200, cacheControl);
    if (cache && cacheControl === VIEWS_CACHE_CONTROL) {
        try { ctx?.waitUntil(cache.put(key, response.clone()).catch(() => { })); } catch { }
    }
    return response;
}
