import { answerEvent, answerViews, type Context, type D1Database } from './analytics-api';

interface Env {
    ASSETS: { fetch: (req: Request) => Promise<Response> };
    VIEWS_DB?: D1Database;
}

// Every other host the Worker answers (www.e-sp9.dev, the old esp-9.dev and www.esp-9.dev in wrangler.jsonc) redirects here
const CANONICAL_HOST = 'e-sp9.dev';

export default {
    async fetch(request: Request, env: Env, ctx: Context): Promise<Response> {
        const url = new URL(request.url);
        if (url.hostname !== CANONICAL_HOST) {
            // Straight to https and the default port, so http://esp-9.dev/x takes one hop, not two
            return Response.redirect(`https://${CANONICAL_HOST}${url.pathname}${url.search}`, 301);
        }
        if (url.pathname === '/api/event') return answerEvent(request, env.VIEWS_DB, ctx);
        if (url.pathname === '/api/views') return answerViews(request, env.VIEWS_DB, ctx);
        return env.ASSETS.fetch(request);
    },
};
