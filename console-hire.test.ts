import { afterAll, beforeAll, expect, test, describe } from 'bun:test';
import { runInNewContext } from 'node:vm';
import { chromium, type Browser } from 'playwright';
import post from './blog/fixtures/theme-toggle/post.json';
import { POSTS_PER_PAGE } from './blog/pagination';
import { blogFiles } from './blog/site';
import { SEED } from './cms/seed';
import { notFoundFiles } from './not-found/page';
import { workFiles } from './work/site';

function expectHireMessage(calls: unknown[][]): void {
    expect(calls).toEqual([[
        `%cHIRE ME!\n%cZero console errors. 100% open for work.\nDev, AI workflows, consulting & teaching — let's ship something cool.\n%c→ https://e-sp9.dev/hire`,
        'font-size: 48px; font-weight: 900; font-family: system-ui, sans-serif; color: #fff; background: #0a0a0a; padding: 0 8px;',
        'font-size: 14px; line-height: 1.6;',
        '',
    ]]);
}

test('logs once per window even when independent bundles evaluate the module', async () => {
    const build = await Bun.build({ entrypoints: ['./console-hire.ts'], format: 'iife' });
    const script = await build.outputs[0]!.text();
    const calls: unknown[][] = [];
    const console = { log: (...args: unknown[]) => calls.push(args) };
    const window = {};

    runInNewContext(script, { console, window });
    runInNewContext(script, { console, window });
    expectHireMessage(calls);
    expect(Reflect.ownKeys(window)).toEqual([Symbol.for('e-sp9.dev/console-hire')]);

    calls.length = 0;
    runInNewContext(script, { console, window: {} });
    expectHireMessage(calls);
});

test('a failure accessing window or logging cannot stop the importing module', async () => {
    const build = await Bun.build({ entrypoints: ['./console-hire.ts'], format: 'iife' });
    const script = await build.outputs[0]!.text();
    const console = { log: () => { throw new Error('Logging unavailable'); } };

    expect(() => runInNewContext(script, { console })).not.toThrow();
    expect(() => runInNewContext(script, { console, window: {} })).not.toThrow();
});

describe('console message on the built site', () => {
    let browser: Browser;
    let server: ReturnType<typeof Bun.serve>;

    beforeAll(async () => {
        const base = await Bun.build({
            entrypoints: ['./index.html', './things.html', './hire.html', './omnis.html', './theme-switch.ts'],
            minify: true,
            splitting: true,
        });
        if (!base.success) throw new AggregateError(base.logs, 'Frontend build failed');
        const bundled = new Map(base.outputs.map(output => [output.path.replace(/^\.\//, ''), output]));
        const posts = Array.from({ length: POSTS_PER_PAGE + 1 }, (_, index) => ({ ...post, id: `${post.id}-${index}` }));
        const generated = new Map([...blogFiles(posts), ...workFiles(SEED.works), ...notFoundFiles()]);
        const notFound = await generated.get('404.html')!();

        server = Bun.serve({
            hostname: '127.0.0.1',
            port: 0,
            async fetch(request) {
                const path = new URL(request.url).pathname.slice(1) || 'index.html';
                const filename = path.includes('.') ? path : `${path}.html`;
                const bundle = bundled.get(filename);
                if (bundle) return new Response(bundle);
                const render = generated.get(filename);
                if (render) {
                    const type = filename.endsWith('.css') ? 'text/css' : 'text/html';
                    return new Response(await render(), { headers: { 'Content-Type': `${type}; charset=utf-8` } });
                }
                const asset = Bun.file(`public/${path}`);
                if (await asset.exists()) return new Response(asset);
                return new Response(notFound, { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
            },
        });
        browser = await chromium.launch({
            headless: true,
            args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
        });
    }, 30_000);

    afterAll(async () => {
        try {
            await browser?.close();
        } finally {
            await server?.stop(true);
        }
    });

    test.each([
        ['/', 200],
        ['/things', 200],
        ['/hire', 200],
        ['/omnis', 200],
        ['/work', 200],
        [`/work/${SEED.works[0]!.slug}`, 200],
        ['/blog', 200],
        ['/blog/page/2', 200],
        [`/blog/${post.id}-0`, 200],
        ['/missing/nested/page', 404],
    ] as const)('%s logs one styled message and a plain URL', async (path, status) => {
        const page = await browser.newPage();
        const calls: Promise<unknown[]>[] = [];
        const errors: string[] = [];
        try {
            // Keep the fixture independent of Google's font servers.
            await page.route(url => url.origin !== server.url.origin, route => route.fulfill({ contentType: 'text/css', body: '' }));
            page.on('console', message => {
                if (message.type() === 'log' && message.text().includes('HIRE ME!')) {
                    calls.push(Promise.all(message.args().map(arg => arg.jsonValue())));
                }
                // Browser-generated network errors (including the expected 404) have no arguments.
                if (message.type() === 'error' && message.args().length) errors.push(message.text());
            });
            page.on('pageerror', error => errors.push(error.message));

            const response = await page.goto(new URL(path, server.url).href);
            expect(response?.status()).toBe(status);
            expectHireMessage(await Promise.all(calls));
            expect(errors).toEqual([]);
        } finally {
            await page.close();
        }
    }, 15_000);
});
