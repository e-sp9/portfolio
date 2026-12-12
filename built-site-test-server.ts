// A built site for browser tests, on 127.0.0.1 at a free port: the pages bundled as
// `bun run build` bundles them (minified, split), the top page filled in as the build fills
// it (cms/home.ts, blog/entrance.ts), and /blog with its articles, /work and the 404 page
// from their renderers.

import { join } from 'node:path';
import { renderIndex, renderPost } from './blog/pages';
import { picks, renderPicks } from './blog/entrance';
import type { Post } from './blog/microcms';
import { serveBlogStyles } from './blog/site';
import type { Profile, Work } from './cms/content';
import { renderHome } from './cms/home';
import { SEED } from './cms/seed';
import { notFoundFiles } from './not-found/page';
import { workFiles } from './work/site';

const TYPES: Record<string, string> = {
    html: 'text/html; charset=utf-8',
    css: 'text/css; charset=utf-8',
    js: 'text/javascript; charset=utf-8',
};

/** The bundles of package.json's build: path (as the HTML refers to it) → contents */
async function bundles(): Promise<Map<string, string | Blob>> {
    const root = import.meta.dir;
    const built = await Bun.build({
        entrypoints: ['index.html', 'things.html', 'hire.html', 'omnis.html', 'theme-switch.ts'].map(name => join(root, name)),
        splitting: true,
        minify: true,
    });
    if (!built.success) throw new AggregateError(built.logs, 'The test build failed');
    return new Map(built.outputs.map(output => [output.path.replace(/^\.\//, '/'), output]));
}

export async function startBuiltSite({ works = SEED.works, profile = SEED.profile, posts }: { works?: Work[]; profile?: Profile; posts: Post[] }) {
    const files = await bundles();
    // As cms/build.ts fills the top page: the panels (cms/home.ts), then the picks (blog/entrance.ts)
    const home = renderHome(await (files.get('/index.html') as Blob).text(), { works, profile });
    const filled = new HTMLRewriter()
        .on('#writing-picks', { element: slot => void slot.setInnerContent(renderPicks(picks(posts)), { html: true }) })
        .transform(home);
    const pages = new Map<string, () => string | Blob | Promise<string>>([
        ['/', () => filled],
        ['/things', () => files.get('/things.html')!],
        ['/hire', () => files.get('/hire.html')!],
        ['/omnis', () => files.get('/omnis.html')!],
        ['/blog', () => renderIndex(posts)],
        ...posts.map((post, index) => [`/blog/${post.id}`, () => renderPost(posts, index)] as const),
        ['/blog.css', async () => (await serveBlogStyles()).text()],
        ...[...workFiles(works)].map(([path, render]) => [`/${path.replace(/\.html$/, '')}`, render] as const),
        ...[...notFoundFiles()].map(([path, render]) => [`/${path.replace(/\.html$/, '')}`, render] as const),
    ]);
    return Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        development: false,
        async fetch(request) {
            const path = decodeURIComponent(new URL(request.url).pathname);
            const page = pages.get(path);
            const type = (name: string) => TYPES[/\.(\w+)$/.exec(name)?.[1] ?? 'html'];
            if (page) return new Response(await page(), { headers: { 'Content-Type': type(path.includes('.') ? path : 'x.html')! } });
            const bundled = files.get(path);
            if (bundled) return new Response(bundled, { headers: type(path) ? { 'Content-Type': type(path)! } : {} });
            if (!path.includes('..')) {
                const file = Bun.file(join(import.meta.dir, 'public', path));
                if (await file.exists()) return new Response(file);
            }
            return new Response(await pages.get('/404')!(), { status: 404, headers: { 'Content-Type': TYPES.html! } });
        },
    });
}
