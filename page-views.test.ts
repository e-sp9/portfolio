import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chromium, type Browser, type BrowserContextOptions, type Page, type Route } from '@playwright/test';
import post from './blog/fixtures/theme-toggle/post.json';
import { renderIndex as renderBlogIndex, renderPost } from './blog/pages';
import { POSTS_PER_PAGE } from './blog/pagination';
import { blogFiles } from './blog/site';
import { SEED } from './cms/seed';
import hire from './hire.html';
import index from './index.html';
import { serveNotFound, serveNotFoundStyles } from './not-found/page';
import { formatViews, isShownCount } from './page-views';
import things from './things.html';
import { renderCase, renderIndex as renderWorkIndex } from './work/pages';
import { workFiles } from './work/site';
import worker from './worker';

// The view count on blog posts (Issue #137): where it shows, when it stays hidden, that showing it
// moves nothing, and that no other page shows or asks for one. /api/views is answered in the
// browser (page.route), except in the last test, which goes through worker.ts and a D1 of SQLite.

const posts = Array.from({ length: POSTS_PER_PAGE + 1 }, (_, i) => ({
    ...post,
    id: `post-${i}`,
    title: `閲覧数を控えめに表示する記事 ${i + 1}`,
    category: i === 0 ? 'productivity' : post.category,
    content: '<p>本文の段落です。閲覧数はシートの右下に出ます。</p>'.repeat(3),
}));
const works = SEED.works;
const slug = works[0]!.slug;
const article = `/blog/${posts[0]!.id}`;
/** Where a post shows its count: the corner of its sheet */
const MARK = '.article > .article-views';
/** Every other page: none shows a count */
const OTHERS = ['/', '/blog', '/blog/page/2', '/work', `/work/${slug}`, '/things', '/hire', '/404'];

const html = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const css = (body: string) => () => new Response(body, { headers: { 'Content-Type': 'text/css; charset=utf-8' } });

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
const pages = new Map<string, () => Response>();

beforeAll(async () => {
    const [blogCss, workCss, articleHtml, themeSwitch] = await Promise.all([
        blogFiles(posts).get('blog.css')!() as Promise<string>,
        workFiles(works).get('work.css')!() as Promise<string>,
        renderPost(posts, 0),
        Bun.build({ entrypoints: [`${import.meta.dir}/theme-switch.ts`], minify: true }).then(({ outputs }) => outputs[0]!.text()),
    ]);
    pages.set('/blog', html(renderBlogIndex(posts)));
    pages.set('/blog/page/2', html(renderBlogIndex(posts, 2)));
    pages.set(article, html(articleHtml));
    pages.set('/work', html(renderWorkIndex(works)));
    pages.set(`/work/${slug}`, html(renderCase(works, 0)));
    pages.set('/blog.css', css(blogCss));
    pages.set('/work.css', css(workCss));
    pages.set('/theme-switch.js', () => new Response(themeSwitch, { headers: { 'Content-Type': 'text/javascript' } }));
    server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        development: false,
        routes: {
            '/': index,
            '/things': things,
            '/hire': hire,
            '/404': serveNotFound,
            '/not-found.css': serveNotFoundStyles,
            ...Object.fromEntries(pages),
        },
        fetch: () => new Response(null, { status: 404 }),
    });
    browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
    await browser?.close();
    server?.stop(true);
});

async function open(path: string, answer: (route: Route) => Promise<void>, options: BrowserContextOptions & { dark?: boolean } = {}) {
    const { dark, ...contextOptions } = options;
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce', ...contextOptions });
    if (dark) await context.addInitScript(() => localStorage.setItem('portfolio-theme', 'dark'));
    const page = await context.newPage();
    // Web fonts and the 3D models stay out: the fallback fonts are the wider ones
    await page.route('https://**/*', route => route.abort());
    await page.route('**/models/**', route => route.fulfill({ status: 404 }));
    const asked: string[] = [];
    await page.route(url => url.pathname === '/api/views', route => {
        asked.push(new URL(route.request().url()).searchParams.get('path') ?? '');
        return answer(route);
    });
    await page.goto(new URL(path, server.url).href);
    return { page, asked, close: () => context.close() };
}

const json = (views: unknown) => (route: Route) => route.fulfill({ json: { path: '/', views }, headers: { 'Cache-Control': 'no-store' } });

test('a count reads 1 view, 1,712 views; only a whole number of 1 or more is shown', () => {
    expect([1, 2, 1712, 1234567].map(formatViews)).toEqual(['1 view', '2 views', '1,712 views', '1,234,567 views']);
    expect([1, 1712, Number.MAX_SAFE_INTEGER].every(isShownCount)).toBe(true);
    expect([0, -1, 1.5, NaN, Infinity, 2 ** 53, '12', null, undefined, {}].some(isShownCount)).toBe(false);
});

test('a blog post shows its count once, in the corner of its sheet', async () => {
    const { page, asked, close } = await open(article, json(1712));
    try {
        await page.locator(`${MARK}:not([hidden])`).waitFor();
        expect(asked).toEqual([article]);
        expect(await page.locator('[data-page-views]').count()).toBe(1);
        expect(await page.locator(MARK).textContent()).toBe('1,712 views');
        expect(await page.locator(MARK).evaluate(el => getComputedStyle(el).fontVariantNumeric)).toBe('tabular-nums');
        // Read once, as text: no live region, label or hidden copy
        expect((await page.locator('body').ariaSnapshot()).split('1,712 views')).toHaveLength(2);
        expect(await page.locator(MARK).evaluate(el => Array.from(el.attributes, a => a.name).sort())).toEqual(['class', 'data-page-views']);
        // Nothing in the footer
        expect(await page.locator('#exp-footer [data-page-views], #exp-footer .ef-views').count()).toBe(0);
    } finally {
        await close();
    }
}, 60_000);

test.each(OTHERS)('%s has no count and never asks for one', async path => {
    const { page, asked, close } = await open(path, json(1712));
    try {
        await page.waitForLoadState('networkidle');
        if (path === '/') await page.locator('#model-retry:not([hidden])').waitFor();
        expect([await page.locator('[data-page-views], .ef-views, .article-views').count(), asked]).toEqual([0, []]);
    } finally {
        await close();
    }
}, 30_000);

test('a count of 1 reads 1 view', async () => {
    const { page, close } = await open(article, json(1));
    try {
        await page.locator(`${MARK}:not([hidden])`).waitFor();
        expect([await page.locator(MARK).textContent(), await page.locator(MARK).isVisible()]).toEqual(['1 view', true]);
    } finally {
        await close();
    }
}, 30_000);

const NOT_SHOWN: [string, (route: Route) => Promise<void>][] = [
    ['0', json(0)],
    ['null', json(null)],
    ['-1', json(-1)],
    ['1.5', json(1.5)],
    ['"12"', json('12')],
    ['no views', route => route.fulfill({ json: { path: article } })],
    ['400', route => route.fulfill({ status: 400, json: { error: 'invalid_path' } })],
    ['500', route => route.fulfill({ status: 500, json: { path: article, views: 5 } })],
    ['not JSON', route => route.fulfill({ body: '<!DOCTYPE html>', contentType: 'text/html' })],
    ['a failed request', route => route.abort()],
];

test.each(NOT_SHOWN)('with %s, the count stays hidden', async (_, answer) => {
    const { page, asked, close } = await open(article, answer);
    try {
        await page.waitForLoadState('networkidle');
        expect(asked).toEqual([article]);
        const mark = page.locator('[data-page-views]');
        expect([await mark.isVisible(), await mark.textContent(), await mark.getAttribute('hidden')]).toEqual([false, '', '']);
    } finally {
        await close();
    }
}, 30_000);

test('with scripts off, the count stays hidden', async () => {
    const { page, close } = await open(article, json(1712), { javaScriptEnabled: false });
    try {
        expect(await page.locator(MARK).isVisible()).toBe(false);
    } finally {
        await close();
    }
}, 30_000);

/** Where everything near the count is, to compare before and after it shows */
function layout(page: Page) {
    return page.evaluate(() => {
        const boxes: Record<string, number[]> = {};
        for (const selector of ['#exp-footer', '.ef-credit', '.ef-copy', '.article', '.article-head', '.post-meta', '.post-date',
            '.article-sub', '.article-body', '.article-nav', 'main']) {
            const element = document.querySelector(selector);
            if (element) { const r = element.getBoundingClientRect(); boxes[selector] = [r.x, r.y + scrollY, r.width, r.height]; }
        }
        return { boxes, scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight };
    });
}

test.each([375, 1280])('at %dpx, showing the count of a post moves nothing', async width => {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const { page, close } = await open(article, async route => { await held; await json(1712)(route); }, { viewport: { width, height: 800 } });
    try {
        await page.evaluate(() => {
            const shifts: { value: number; startTime: number }[] = [];
            (window as unknown as { shifts: typeof shifts }).shifts = shifts;
            new PerformanceObserver(list => { for (const entry of list.getEntries()) shifts.push(entry as never); }).observe({ type: 'layout-shift', buffered: true });
        });
        await page.evaluate(() => document.fonts.ready.then(() => new Promise(requestAnimationFrame)));
        const before = await layout(page);
        const releasedAt = await page.evaluate(() => performance.now());
        release();
        await page.locator(`${MARK}:not([hidden])`).waitFor();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const after = await layout(page);
        const shifted = await page.evaluate(since => (window as unknown as { shifts: { value: number; startTime: number }[] }).shifts
            .filter(shift => shift.startTime >= since).reduce((sum, shift) => sum + shift.value, 0), releasedAt);
        expect(shifted).toBe(0);
        expect(after).toEqual(before);
        expect(after.scrollWidth).toBe(width);
        // In the bottom padding of the sheet, below the text, inside the screen
        const mark = (await page.locator(MARK).boundingBox())!;
        const sheet = (await page.locator('.article').boundingBox())!;
        const body = (await page.locator('.article-body').boundingBox())!;
        expect([mark.x >= 0, mark.x + mark.width <= Math.min(width, sheet.x + sheet.width), mark.y >= body.y + body.height,
            mark.y + mark.height <= sheet.y + sheet.height]).toEqual([true, true, true, true]);
    } finally {
        release();
        await close();
    }
}, 60_000);

test('a post does not print its count', async () => {
    const { page, close } = await open(article, json(1712));
    try {
        await page.locator(`${MARK}:not([hidden])`).waitFor();
        await page.emulateMedia({ media: 'print' });
        expect(await page.locator(MARK).evaluate(el => getComputedStyle(el).display)).toBe('none');
    } finally {
        await close();
    }
}, 30_000);

/** WCAG contrast of the count against what is painted behind it */
function contrast(page: Page, selector: string) {
    return page.locator(selector).evaluate(el => {
        const rgb = (color: string) => {
            const canvas = new OffscreenCanvas(1, 1);
            const context = canvas.getContext('2d')!;
            context.fillStyle = color;
            context.fillRect(0, 0, 1, 1);
            return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
        };
        const luminance = (color: string) => {
            const [r, g, b] = rgb(color).map(c => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
            return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
        };
        let back: Element | null = el;
        while (back && ['rgba(0, 0, 0, 0)', 'transparent'].includes(getComputedStyle(back).backgroundColor)) back = back.parentElement;
        const [a, b] = [luminance(getComputedStyle(el).color), luminance(getComputedStyle(back ?? document.body).backgroundColor)];
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    });
}

for (const dark of [false, true]) {
    test.each([375, 1280])(`in the ${dark ? 'dark' : 'light'} theme at %dpx, a post shows its count at 4.5:1 or more`, async width => {
        const { page, close } = await open(article, json(1712), { dark, viewport: { width, height: 800 } });
        try {
            await page.locator(`${MARK}:not([hidden])`).waitFor();
            // The theme is on before the count shows, and the colors have finished turning
            expect(await page.evaluate(() => document.body.classList.contains('dark-mode'))).toBe(dark);
            await page.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => { }))));
            expect(await contrast(page, MARK)).toBeGreaterThanOrEqual(4.5);
        } finally {
            await close();
        }
    }, 30_000);
}

test('through worker.ts and D1, a person\'s view is counted and shown; the headless browser\'s is not', async () => {
    const db = new Database(':memory:');
    db.run(await Bun.file(`${import.meta.dir}/migrations/0001_page_views.sql`).text());
    const VIEWS_DB = {
        prepare: (query: string) => {
            let values: unknown[] = [];
            const statement = {
                bind(...args: unknown[]) { values = args; return statement; },
                run: async () => db.query(query).run(...(values as never[])),
                first: async () => db.query(query).get(...(values as never[])) ?? null,
            };
            return statement;
        },
    };
    const pending: Promise<unknown>[] = [];
    // Bun.serve answers 127.0.0.1; the Worker answers e-sp9.dev only
    const site = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        development: false,
        fetch: request => {
            const url = new URL(request.url);
            return worker.fetch(new Request(`https://e-sp9.dev${url.pathname}${url.search}`, request), {
                ASSETS: { fetch: async (asset: Request) => fetch(new URL(new URL(asset.url).pathname, server.url)) },
                VIEWS_DB,
            } as never, { waitUntil: promise => { pending.push(promise); } });
        },
    });
    const visit = async (userAgent?: string) => {
        const context = await browser.newContext({ userAgent, locale: 'ja-JP', reducedMotion: 'reduce' });
        const page = await context.newPage();
        await page.route('https://**/*', route => route.abort());
        await page.goto(new URL(article, site.url).href);
        await page.waitForLoadState('networkidle');
        await Promise.all(pending);
        const shown = await page.locator('.article-views').isVisible() ? await page.locator('.article-views').textContent() : null;
        await context.close();
        return shown;
    };
    try {
        // HeadlessChrome in the User-Agent: a bot
        expect(await visit()).toBeNull();
        expect(db.query('SELECT views FROM page_views').all()).toEqual([]);
        await visit('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
        expect(db.query('SELECT path, views FROM page_views').all()).toEqual([{ path: article, views: 1 }]);
        expect(await visit()).toBe('1 view');
        expect(db.query('SELECT path, views FROM page_views').all()).toEqual([{ path: article, views: 1 }]);
    } finally {
        site.stop(true);
        db.close();
    }
}, 60_000);
