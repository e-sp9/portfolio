import { join } from 'node:path';
import { BlogSourceError } from '../blog/microcms';
import type { SiteContent } from '../cms/content';
import { loadSiteContent } from '../cms/dev';
import { renderCase, renderIndex } from './pages';

/** work.css imports style.css, so the pages load one stylesheet. */
async function bundleStyles(): Promise<string> {
    const { outputs } = await Bun.build({ entrypoints: [join(import.meta.dir, '../work.css')] });
    return outputs[0]!.text();
}

/**
 * Every file /work adds to the site, by its path under dist/.
 * The build writes them all; the dev server renders the one that is asked for.
 */
export function workFiles({ works, profile }: SiteContent): Map<string, () => string | Promise<string>> {
    return new Map<string, () => string | Promise<string>>([
        ['work.html', () => renderIndex(works, profile.operations)],
        ['work.css', bundleStyles],
        ...works.map((item, index) => [`work/${item.slug}.html`, () => renderCase(works, index)] as const),
    ]);
}

const CONTENT_TYPES: Record<string, string> = {
    html: 'text/html; charset=utf-8',
    css: 'text/css; charset=utf-8',
};

/**
 * Serves /work in development, rendered on request from microCMS.
 * Paths resolve the way Cloudflare's static assets do (/work → work.html).
 */
export function serveWork(req: Request): Promise<Response> {
    return workResponse(req, loadSiteContent);
}

/** What the dev server answers for `req`, with the content from `load` */
export async function workResponse(req: Request, load: () => Promise<SiteContent>): Promise<Response> {
    const path = new URL(req.url).pathname.replace(/^\/|\/$/g, '');
    const file = /\.\w+$/.test(path) ? path : `${path}.html`;
    const type = CONTENT_TYPES[file.slice(file.lastIndexOf('.') + 1)];
    const headers = type ? { 'Content-Type': type } : undefined;
    // The stylesheet needs no content, so it is there without the credentials too
    if (file === 'work.css') return new Response(await bundleStyles(), { headers });
    try {
        const render = workFiles(await load()).get(file);
        if (!render) return new Response('Not Found', { status: 404 });
        return new Response(await render(), { headers });
    } catch (error) {
        if (!(error instanceof BlogSourceError)) throw error;
        return new Response(error.message, { status: 500 });
    }
}
