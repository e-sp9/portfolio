import { classifyReferrer, classifyVisitor, isHtmlPageRequest, pageviewPath, validateBeaconBody } from './analytics';
import { answerViews, type Context, type D1Database } from './page-views-api';

interface DataPoint {
    blobs: string[];
    indexes: string[];
    doubles: number[];
}

interface Env {
    ASSETS: { fetch: (req: Request) => Promise<Response> };
    EVENTS?: { writeDataPoint: (point: DataPoint) => void };
    // The view counts (migrations/0001_page_views.sql); /api/views tells blog posts' only (page-views-api.ts)
    VIEWS_DB?: D1Database;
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

// Adds a view of `path` to the count. Without the binding, or when D1 fails, the view is not counted.
async function countView(env: Env, path: string): Promise<void> {
    try { await env.VIEWS_DB?.prepare(COUNT_VIEW).bind(path, new Date().toISOString()).run(); } catch { }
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
        if (url.pathname === '/api/views') return answerViews(request, env.VIEWS_DB, ctx);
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
                // The view count: human views of a page that was served, every page (only blog posts show theirs)
                if (response.status === 200 && page !== 'unknown' && visitor === 'human') return countView(env, page);
            }));
        }
        return response;
    },
};
