import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chromium, type Browser, type Page } from 'playwright';
import { blogFiles } from './blog/site';
import { SEED } from './cms/seed';
import { notFoundFiles } from './not-found/page';
import { workFiles } from './work/site';

type Theme = 'light' | 'dark';

interface ThemeFrame {
    background: string;
    transitioning: boolean;
}

declare global {
    interface Window {
        themeSwitchFrames: ThemeFrame[];
    }
}

let server: ReturnType<typeof Bun.serve>;
let browser: Browser;
let isSwitchScript: (url: URL) => boolean;

beforeAll(async () => {
    const built = await Bun.build({
        entrypoints: ['./index.html', './things.html', './hire.html', './theme-switch.ts'],
        minify: true,
        splitting: true,
        naming: { chunk: '[name]-[hash].[ext]' },
    });
    if (!built.success) throw new AggregateError(built.logs, 'build failed');
    const files = new Map<string, Blob | string>();
    const switchScripts = new Set<string>();
    for (const output of built.outputs) {
        const path = output.path.replace(/^\.\//, '/');
        files.set(path, output);
        if (path.startsWith('/theme-switch-3d-')
            || (output.kind === 'chunk' && (await output.text()).includes('THREE.WebGLRenderer:'))) {
            switchScripts.add(path);
        }
    }
    expect([...switchScripts].some(path => !path.startsWith('/theme-switch-3d-'))).toBe(true);
    isSwitchScript = url => switchScripts.has(url.pathname);

    const blog = blogFiles([{
        id: 'fixture',
        title: 'Fixture',
        description: 'A local post',
        content: '<p>Fixture body.</p>',
        publishedAt: '2026-12-01T00:00:00Z',
        revisedAt: '2026-12-01T00:00:00Z',
        category: null,
        tags: [],
        eyecatch: null,
        ogImage: null,
    }]);
    for (const [path, render] of [...blog, ...workFiles(SEED.works), ...notFoundFiles()]) {
        files.set('/' + path, await render());
    }
    server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        development: false,
        fetch(request) {
            const { pathname } = new URL(request.url);
            if (pathname === '/api/views') return Response.json({ views: {} });
            const filename = pathname.includes('.') ? pathname : pathname + '.html';
            const file = files.get(filename);
            if (!file) return new Response(null, { status: 404 });
            const contentType = filename.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/css';
            return typeof file === 'string'
                ? new Response(file, { headers: { 'Content-Type': contentType }, status: pathname === '/404' ? 404 : 200 })
                : new Response(file);
        },
    });
    browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
}, 30_000);

afterAll(async () => {
    await browser?.close();
    server?.stop(true);
});

async function openPage(theme: Theme) {
    const page = await browser.newPage();
    await page.route(url => url.origin !== server.url.origin, route => route.abort());
    await page.addInitScript(theme => {
        localStorage.setItem('portfolio-theme', theme);
        const frames: ThemeFrame[] = [];
        window.themeSwitchFrames = frames;
        const sample = () => {
            if (document.body) {
                frames.push({
                    background: getComputedStyle(document.body).backgroundColor,
                    transitioning: document.body.getAnimations().some(animation => animation instanceof CSSTransition),
                });
            }
            if (frames.length < 30) requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
    }, theme);
    return page;
}

async function expectTheme(page: Page, theme: Theme) {
    expect(await page.evaluate(() => ({
        dark: document.body.classList.contains('dark-mode'),
        checked: document.getElementById('theme-toggle')?.getAttribute('aria-checked'),
        saved: localStorage.getItem('portfolio-theme'),
    }))).toEqual({ dark: theme === 'dark', checked: String(theme === 'dark'), saved: theme });
}

for (const [path, initial, key] of [
    ['/things', 'light', 'Space'],
    ['/hire', 'dark', 'Enter'],
    ['/blog', 'dark', 'Space'],
    ['/work', 'light', 'Enter'],
    ['/404', 'dark', 'Enter'],
] as const) {
    test(`${path} loads Three.js only on the first theme change`, async () => {
        const page = await openPage(initial);
        const requests: string[] = [];
        const releaseImport = Promise.withResolvers<void>();
        await page.route(isSwitchScript, async route => {
            await releaseImport.promise;
            await route.continue();
        });
        page.on('request', request => {
            const url = new URL(request.url());
            if (isSwitchScript(url)) requests.push(url.pathname);
        });
        await page.route('**/*.css', async route => {
            await Bun.sleep(120);
            await route.continue();
        });
        try {
            await page.goto(new URL(path, server.url).href);
            await page.waitForFunction(() => window.themeSwitchFrames.length === 30
                && performance.getEntriesByName('first-paint', 'paint').length > 0);
            const frames = await page.evaluate(() => window.themeSwitchFrames);
            const background = initial === 'dark' ? 'rgb(10, 10, 10)' : 'rgb(245, 245, 245)';
            expect(frames.every(frame => frame.background === background && !frame.transitioning)).toBe(true);
            expect(requests).toEqual([]);

            const next = initial === 'dark' ? 'light' : 'dark';
            const button = page.getByRole('switch', { name: 'Dark mode' });
            await button.press(key);
            await expectTheme(page, next);
            expect(await button.locator('canvas').count()).toBe(0);
            await button.evaluate(element => {
                const toggle = element as HTMLButtonElement;
                toggle.click();
                toggle.click();
                toggle.click();
            });
            await expectTheme(page, initial);
            releaseImport.resolve();
            await button.locator('canvas').waitFor({ state: 'visible' });
            expect(requests).toHaveLength(2);
            expect(new Set(requests).size).toBe(2);

            await page.emulateMedia({ reducedMotion: 'reduce' });
            await button.click();
            await expectTheme(page, next);
            await button.press(key);
            await expectTheme(page, initial);
            expect(await button.locator('canvas').count()).toBe(1);
            expect(requests).toHaveLength(2);
        } finally {
            releaseImport.resolve();
            await page.close();
        }
    }, 15_000);
}

test('theme changes still work when the 3D switch cannot load', async () => {
    const page = await openPage('light');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const importFailed = Promise.withResolvers<void>();
    const errors: Error[] = [];
    page.on('pageerror', error => errors.push(error));
    await page.route(isSwitchScript, async route => {
        await route.abort();
        importFailed.resolve();
    });
    try {
        await page.goto(new URL('/404', server.url).href);
        const button = page.getByRole('switch', { name: 'Dark mode' });
        await button.click();
        await importFailed.promise;
        await expectTheme(page, 'dark');
        await button.press('Space');
        await expectTheme(page, 'light');
        expect(await button.locator('canvas').count()).toBe(0);
        expect(errors).toEqual([]);
    } finally {
        await page.close();
    }
}, 15_000);
