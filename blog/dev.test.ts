import { expect, spyOn, test } from 'bun:test';
import { serveBlog } from './dev';
import post from './fixtures/theme-toggle/post.json';

test('the dev server serves blog.css without microCMS credentials', async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, PORT: '3198' };
    delete env.MICROCMS_SERVICE_DOMAIN;
    delete env.MICROCMS_API_KEY;
    const server = Bun.spawn(['bun', './index.ts'], {
        cwd: new URL('..', import.meta.url).pathname,
        env,
        stdout: 'ignore',
        stderr: 'ignore',
    });
    try {
        let response: Response | undefined;
        for (let attempt = 0; attempt < 100; attempt++) {
            response = await fetch('http://localhost:3198/blog.css').catch(() => undefined);
            if (response) break;
            await Bun.sleep(50);
        }
        expect(response).toBeDefined();
        expect(response!.status).toBe(200);
        expect(response!.headers.get('Content-Type')).toContain('text/css');
        expect((await response!.text()).trim().length).toBeGreaterThan(0);
    } finally {
        server.kill();
        await server.exited;
    }
});

test('only article requests load link previews in development', async () => {
    const { MICROCMS_SERVICE_DOMAIN, MICROCMS_API_KEY } = process.env;
    process.env.MICROCMS_SERVICE_DOMAIN = 'blog-dev-fixture';
    process.env.MICROCMS_API_KEY = 'fixture';
    const url = 'http://93.184.215.14/';
    const contents = Array.from({ length: 11 }, (_, index) => ({
        ...post,
        id: `fixture-${index}`,
        category: { slug: post.category },
        tags: post.tags.map((name) => ({ name })),
        content: index === 0 ? `<p><a href="${url}">${url}</a></p>` : post.content,
    }));
    let previewRequests = 0;
    const fetched = spyOn(globalThis, 'fetch').mockImplementation((async (input: string | URL) => {
        const target = new URL(input);
        if (target.hostname === 'blog-dev-fixture.microcms.io') {
            return Response.json({ contents, totalCount: contents.length });
        }
        if (target.href !== url) throw new Error(`Unexpected fetch: ${input}`);
        previewRequests++;
        await Bun.sleep(150);
        return new Response('<head><title>Fixture link preview</title></head>', { headers: { 'Content-Type': 'text/html' } });
    }) as typeof fetch);
    const request = (path: string) => serveBlog(new Request(`http://localhost${path}`));
    try {
        for (const [path, status] of [['/blog/feed.xml', 200], ['/blog', 200], ['/blog/page/2', 200], ['/blog/missing', 404]] as const) {
            expect((await request(path)).status).toBe(status);
            expect(previewRequests).toBe(0);
        }

        const article = await request('/blog/fixture-0');
        expect(article.status).toBe(200);
        expect(await article.text()).toContain('<span class="link-card-title">Fixture link preview</span>');
        expect(previewRequests).toBe(1);
    } finally {
        fetched.mockRestore();
        if (MICROCMS_SERVICE_DOMAIN === undefined) delete process.env.MICROCMS_SERVICE_DOMAIN;
        else process.env.MICROCMS_SERVICE_DOMAIN = MICROCMS_SERVICE_DOMAIN;
        if (MICROCMS_API_KEY === undefined) delete process.env.MICROCMS_API_KEY;
        else process.env.MICROCMS_API_KEY = MICROCMS_API_KEY;
    }
});
