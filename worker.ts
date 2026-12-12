import { answerEvent, answerViews, type Context, type D1Database } from './analytics-api';
import { answerWaitlist, isLocalRequest, serveOmnisPage, siteKeyFor } from './waitlist-api';

interface Env {
    ASSETS: { fetch: (req: Request) => Promise<Response> };
    /** The site's D1 database: view counts, daily events and the /omnis release notice (migrations/) */
    VIEWS_DB?: D1Database;
    /** Turnstile for the /omnis form (docs/WAITLIST.md): the site key is public, the secret is a secret */
    TURNSTILE_SITE_KEY?: string;
    TURNSTILE_SECRET_KEY?: string;
    /** Key of the hash the form's rate limit keeps senders under (secret) */
    WAITLIST_IP_SALT?: string;
}

// Every other host the Worker answers (www.e-sp9.dev, the old esp-9.dev and www.esp-9.dev in wrangler.jsonc) redirects here
const CANONICAL_HOST = 'e-sp9.dev';
/** /omnis as the assets answer it: the page, and the two paths that redirect to it */
const OMNIS_PAGE = new Set(['/omnis', '/omnis/', '/omnis.html']);

export default {
    async fetch(request: Request, env: Env, ctx: Context): Promise<Response> {
        const url = new URL(request.url);
        // localhost: wrangler dev with --local-upstream 127.0.0.1 (docs/WAITLIST.md), never reached at Cloudflare's edge
        if (url.hostname !== CANONICAL_HOST && !isLocalRequest(request)) {
            // Straight to https and the default port, so http://esp-9.dev/x takes one hop, not two
            return Response.redirect(`https://${CANONICAL_HOST}${url.pathname}${url.search}`, 301);
        }
        if (url.pathname === '/api/event') return answerEvent(request, env.VIEWS_DB, ctx);
        if (url.pathname === '/api/views') {
            return answerViews(request, env.VIEWS_DB, ctx, async path => {
                const article = await env.ASSETS.fetch(new Request(new URL(path, url), { method: 'HEAD', redirect: 'manual' }));
                const mediaType = article.headers.get('Content-Type')?.split(';', 1)[0]?.trim().toLowerCase();
                return article.status === 200 && mediaType === 'text/html';
            });
        }
        if (url.pathname === '/api/waitlist') {
            return answerWaitlist(request, {
                db: env.VIEWS_DB,
                turnstileSiteKey: env.TURNSTILE_SITE_KEY,
                turnstileSecret: env.TURNSTILE_SECRET_KEY,
                ipSalt: env.WAITLIST_IP_SALT,
            }, ctx);
        }
        if (OMNIS_PAGE.has(url.pathname)) return serveOmnisPage(request, env.ASSETS, siteKeyFor(request, env.TURNSTILE_SITE_KEY));
        return env.ASSETS.fetch(request);
    },
};
