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

// The view count on the pages (Issue #137): where it shows, when it stays hidden, and that
// showing it moves nothing. /api/views is answered in the browser (page.route), except in the
// last test, which goes through worker.ts and a D1 of SQLite.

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

/** Every page that shows the count, and where */
const SHOWN = [
    ['/', '#exp-footer > .ef-views'],
    ['/blog', '#exp-footer > .ef-views'],
    [article, '.article > .article-views'],
    ['/work', '#exp-footer > .ef-views'],
    [`/work/${slug}`, '#exp-footer > .ef-views'],
    ['/things', '#exp-footer > .ef-views'],
    ['/hire', '#exp-footer > .ef-views'],
] as const;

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

test.each(SHOWN)('%s shows its count once, in %s', async (path, selector) => {
    const { page, asked, close } = await open(path, json(1712));
    try {
        await page.locator(`${selector}:not([hidden])`).waitFor();
        expect(asked).toEqual([path]);
        expect(await page.locator('[data-page-views]').count()).toBe(1);
        expect(await page.locator(selector).textContent()).toBe('1,712 views');
        expect(await page.locator(selector).evaluate(el => getComputedStyle(el).fontVariantNumeric)).toBe('tabular-nums');
        // Read once, as text: no live region, label or hidden copy
        expect((await page.locator('body').ariaSnapshot()).split('1,712 views')).toHaveLength(2);
        expect(await page.locator(selector).evaluate(el => Array.from(el.attributes, a => a.name).sort())).toEqual(['class', 'data-page-views']);
    } finally {
        await close();
    }
}, 60_000);

test.each(['/blog/page/2', '/404'])('%s has no count and never asks for one', async path => {
    const { page, asked, close } = await open(path, json(1712));
    try {
        await page.waitForLoadState('networkidle');
        expect([await page.locator('[data-page-views]').count(), asked]).toEqual([0, []]);
    } finally {
        await close();
    }
}, 30_000);

test('the post cards of /blog carry no count', async () => {
    const { page, close } = await open('/blog', json(1712));
    try {
        await page.locator('.ef-views:not([hidden])').waitFor();
        expect(await page.locator('.post [data-page-views], .posts-grid [data-page-views]').count()).toBe(0);
    } finally {
        await close();
    }
}, 30_000);

test('a count of 1 reads 1 view', async () => {
    const { page, close } = await open(article, json(1));
    try {
        await page.locator('.article-views:not([hidden])').waitFor();
        expect([await page.locator('.article-views').textContent(), await page.locator('.article-views').isVisible()]).toEqual(['1 view', true]);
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
    ['no views', route => route.fulfill({ json: { path: '/hire' } })],
    ['400', route => route.fulfill({ status: 400, json: { error: 'invalid_path' } })],
    ['500', route => route.fulfill({ status: 500, json: { path: '/hire', views: 5 } })],
    ['not JSON', route => route.fulfill({ body: '<!DOCTYPE html>', contentType: 'text/html' })],
    ['a failed request', route => route.abort()],
];

test.each(NOT_SHOWN)('with %s, the count stays hidden', async (_, answer) => {
    for (const path of ['/hire', article]) {
        const { page, asked, close } = await open(path, answer);
        try {
            await page.waitForLoadState('networkidle');
            expect(asked).toEqual([path]);
            const mark = page.locator('[data-page-views]');
            expect([await mark.isVisible(), await mark.textContent(), await mark.getAttribute('hidden')]).toEqual([false, '', '']);
        } finally {
            await close();
        }
    }
}, 30_000);

test('with scripts off, the count stays hidden', async () => {
    for (const [path, selector] of SHOWN) {
        const { page, close } = await open(path, json(1712), { javaScriptEnabled: false });
        try {
            expect([path, await page.locator(selector).isVisible()]).toEqual([path, false]);
        } finally {
            await close();
        }
    }
}, 60_000);

/** Where everything near the count is, to compare before and after it shows */
function layout(page: Page) {
    return page.evaluate(() => {
        const boxes: Record<string, number[]> = {};
        for (const selector of ['#exp-footer', '.ef-credit', '.ef-copy', '#model-selector', '.article', '.article-head', '.post-meta',
            '.post-date', '.article-sub', '.article-body', '.article-nav', 'main']) {
            const element = document.querySelector(selector);
            if (element) { const r = element.getBoundingClientRect(); boxes[selector] = [r.x, r.y + scrollY, r.width, r.height]; }
        }
        return { boxes, scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight };
    });
}

// Phones and wide screens on four pages; on the top page also the widths where the count goes under the copyright
const SHIFT_CASES: [number, string, string][] = [
    ...[375, 1280].flatMap(width => SHOWN.filter(([path]) => ['/', article, '/work', '/hire'].includes(path))
        .map(([path, selector]): [number, string, string] => [width, path, selector])),
    ...[769, 834, 899].map((width): [number, string, string] => [width, '/', '#exp-footer > .ef-views']),
];

test.each(SHIFT_CASES)('at %dpx, showing the count on %s moves nothing', async (width, path, selector) => {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const { page, close } = await open(path, async route => { await held; await json(1712)(route); }, { viewport: { width, height: 800 } });
    try {
        await page.evaluate(() => {
            const shifts: { value: number; startTime: number }[] = [];
            (window as unknown as { shifts: typeof shifts }).shifts = shifts;
            new PerformanceObserver(list => { for (const entry of list.getEntries()) shifts.push(entry as never); }).observe({ type: 'layout-shift', buffered: true });
        });
        // The top page settles once its model has failed to load (no models here)
        if (path === '/') await page.locator('#model-retry:not([hidden])').waitFor();
        await page.evaluate(() => document.fonts.ready.then(() => new Promise(requestAnimationFrame)));
        const before = await layout(page);
        const releasedAt = await page.evaluate(() => performance.now());
        release();
        await page.locator(`${selector}:not([hidden])`).waitFor();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const after = await layout(page);
        const shifted = await page.evaluate(since => (window as unknown as { shifts: { value: number; startTime: number }[] }).shifts
            .filter(shift => shift.startTime >= since).reduce((sum, shift) => sum + shift.value, 0), releasedAt);
        expect(shifted).toBe(0);
        expect(after).toEqual(before);
        expect(after.scrollWidth).toBe(width);
        const mark = await page.locator(selector).boundingBox();
        expect(mark!.x).toBeGreaterThanOrEqual(0);
        expect(mark!.x + mark!.width).toBeLessThanOrEqual(width);
        if (selector.includes('ef-views')) {
            const copy = (await page.locator('.ef-copy').boundingBox())!;
            // Under the copyright on phones and on the top page up to 899px, beside it on wider screens
            if (width <= 899) expect(mark!.y).toBeGreaterThanOrEqual(copy.y + copy.height);
            else expect([Math.round(mark!.x + mark!.width) <= Math.round(copy.x), Math.abs((mark!.y + mark!.height / 2) - (copy.y + copy.height / 2)) < 2]).toEqual([true, true]);
        } else {
            // In the bottom padding of the sheet, below the text
            const sheet = (await page.locator('.article').boundingBox())!;
            const body = (await page.locator('.article-body').boundingBox())!;
            expect(mark!.y).toBeGreaterThanOrEqual(body.y + body.height);
            expect(mark!.y + mark!.height).toBeLessThanOrEqual(sheet.y + sheet.height);
        }
    } finally {
        release();
        await close();
    }
}, 60_000);

test('on the top page the count shows at every width, clear of the model selector and the copyright', async () => {
    for (const width of [769, 800, 834, 899, 900, 1001, 1024, 1280, 1441, 1920]) {
        const { page, close } = await open('/', json(123456), { viewport: { width, height: 800 } });
        try {
            await page.locator('#model-retry:not([hidden])').waitFor();
            await page.locator('.ef-views:not([hidden])').waitFor();
            expect([width, await page.locator('.ef-views').textContent(), await page.locator('.ef-views').isVisible()]).toEqual([width, '123,456 views', true]);
            const [mark, selector, copy, footer] = (await Promise.all(['.ef-views', '#model-selector', '.ef-copy', '#exp-footer']
                .map(s => page.locator(s).boundingBox()))).map(box => box!);
            const right = (box: typeof mark) => box!.x + box!.width;
            const bottom = (box: typeof mark) => box!.y + box!.height;
            if (width <= 899) {
                // Under the copyright, aligned right with it, both inside the footer and clear of the selector
                expect([width, mark!.y >= bottom(copy), Math.abs(right(mark) - right(copy)) <= 1, copy!.y >= footer!.y,
                    bottom(mark) <= bottom(footer), mark!.x >= right(selector), copy!.x >= right(selector)]).toEqual([width, true, true, true, true, true, true]);
            } else {
                // Beside the copyright, clear of the selector
                expect([width, mark!.x >= right(selector), right(mark) <= copy!.x]).toEqual([width, true, true]);
            }
            expect([width, right(mark) <= width, await page.evaluate(() => document.documentElement.scrollWidth)]).toEqual([width, true, width]);
        } finally {
            await close();
        }
    }
}, 120_000);

test.each(SHOWN)('%s does not print its count', async (path, selector) => {
    const { page, close } = await open(path, json(1712));
    try {
        await page.locator(`${selector}:not([hidden])`).waitFor();
        await page.emulateMedia({ media: 'print' });
        expect(await page.locator(selector).evaluate(el => getComputedStyle(el).display)).toBe('none');
    } finally {
        await close();
    }
}, 60_000);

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
    test.each(SHOWN.filter(([path]) => ['/', article, '/work'].includes(path)))(`in the ${dark ? 'dark' : 'light'} theme, %s shows its count at 4.5:1 or more`, async (path, selector) => {
        for (const width of [375, 1280]) {
            const { page, close } = await open(path, json(1712), { dark, viewport: { width, height: 800 } });
            try {
                await page.locator(`${selector}:not([hidden])`).waitFor();
                // The theme is on before the count shows, and the colors have finished turning
                expect(await page.evaluate(() => document.body.classList.contains('dark-mode'))).toBe(dark);
                await page.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => { }))));
                expect([width, await contrast(page, selector) >= 4.5]).toEqual([width, true]);
            } finally {
                await close();
            }
        }
    }, 60_000);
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
