import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { basename } from 'node:path';
import { chromium, type Browser, type BrowserContextOptions, type Page, type Route } from '@playwright/test';
import post from './blog/fixtures/theme-toggle/post.json';
import { renderIndex as renderBlogIndex, renderPost } from './blog/pages';
import { POSTS_PER_PAGE } from './blog/pagination';
import { blogFiles } from './blog/site';
import { SEED } from './cms/seed';
import hire from './hire.html';
import index from './index.html';
import { serveNotFound, serveNotFoundStyles } from './not-found/page';
import { formatListViews, formatViews, isShownCount } from './page-views';
import things from './things.html';
import { renderCase, renderIndex as renderWorkIndex } from './work/pages';
import { workFiles } from './work/site';
import worker from './worker';

// Counts on blog lists and articles: requests, layout, and visibility. /api/views is mocked in the
// browser except for the test that goes through the Worker and SQLite.

const tagSets = [
    ['TypeScript', 'JavaScript', 'Cloudflare Workers', '長いタグを含む検証', 'アクセシビリティ'],
    [],
    ['ガジェット', 'キーボード', 'デスク'],
    ['Playwright'],
];
const posts = Array.from({ length: POSTS_PER_PAGE + 4 }, (_, i) => ({
    ...post,
    id: `post-${i}`,
    title: `閲覧数を控えめに表示する記事 ${i + 1}`,
    category: i === 0 ? 'productivity' : post.category,
    tags: tagSets[i % POSTS_PER_PAGE % tagSets.length]!,
    content: '<p>本文の段落です。閲覧数はシートの右下に出ます。</p>'.repeat(3),
}));
const works = SEED.works;
const slug = works[0]!.slug;
const article = `/blog/${posts[0]!.id}`;
/** Where a post shows its count: the corner of its sheet */
const MARK = '.article > .article-views';
/** Every other page: none shows a count */
const OTHERS = ['/', '/work', `/work/${slug}`, '/things', '/hire', '/404'];
const LIST_MARK = '.post-foot > .post-views';

const html = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const css = (body: string) => () => new Response(body, { headers: { 'Content-Type': 'text/css; charset=utf-8' } });

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
const pages = new Map<string, () => Response>();
const batchPaths = Array.from({ length: 21 }, (_, i) => `/blog/batch-${i}`);

beforeAll(async () => {
    const [blogCss, workCss, articleHtml, themeSwitch] = await Promise.all([
        blogFiles(posts).get('blog.css')!() as Promise<string>,
        workFiles(works).get('work.css')!() as Promise<string>,
        renderPost(posts, 0),
        Bun.build({ entrypoints: [`${import.meta.dir}/theme-switch.ts`], minify: true, splitting: true, naming: { chunk: '[name]-[hash].[ext]' } }),
    ]);
    pages.set('/blog', html(renderBlogIndex(posts)));
    pages.set('/blog/page/2', html(renderBlogIndex(posts, 2)));
    pages.set('/fixture/batches', html(`<!doctype html><script type="module" src="/theme-switch.js"></script>${
        [...batchPaths, batchPaths[0]].map(path => `<span class="post-views" data-page-views="${path}" hidden></span>`).join('')
    }`));
    pages.set(article, html(articleHtml));
    pages.set(`${article}.html`, html(articleHtml));
    pages.set('/work', html(renderWorkIndex(works)));
    pages.set(`/work/${slug}`, html(renderCase(works, 0)));
    pages.set('/blog.css', css(blogCss));
    pages.set('/work.css', css(workCss));
    for (const output of themeSwitch.outputs) {
        pages.set(`/${basename(output.path)}`, () => new Response(output, { headers: { 'Content-Type': 'text/javascript' } }));
    }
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
    browser = await chromium.launch({ headless: true });
}, 60_000);

afterAll(async () => {
    await browser?.close();
    server?.stop(true);
});

async function open(path: string, answer: (route: Route) => Promise<void>, options: BrowserContextOptions & {
    dark?: boolean;
    init?: (page: Page) => Promise<unknown>;
} = {}) {
    const { dark, init, ...contextOptions } = options;
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce', ...contextOptions });
    if (dark) await context.addInitScript(() => localStorage.setItem('portfolio-theme', 'dark'));
    const page = await context.newPage();
    await init?.(page);
    // Web fonts and the 3D models stay out: the fallback fonts are the wider ones
    await page.route('https://**/*', route => route.abort());
    await page.route('**/models/**', route => route.fulfill({ status: 404 }));
    const asked: string[] = [];
    const beacons: { body: unknown; type: string | undefined }[] = [];
    const scripts: string[] = [];
    page.on('request', request => {
        const { pathname } = new URL(request.url());
        if (/\/page-views-[^/]+\.js$/.test(pathname)) scripts.push(pathname);
    });
    await page.route(url => url.pathname === '/api/views', route => {
        if (route.request().method() === 'POST') {
            beacons.push({ body: route.request().postDataJSON(), type: route.request().headers()['content-type'] });
            return route.fulfill({ status: 204 });
        }
        const params = new URL(route.request().url()).searchParams;
        asked.push(params.get('path') ?? `paths=${params.get('paths')}`);
        return answer(route);
    });
    await page.goto(new URL(path, server.url).href);
    return { page, asked, beacons, scripts, close: () => context.close() };
}

const json = (views: unknown) => (route: Route) => route.fulfill({ json: { path: '/', views }, headers: { 'Cache-Control': 'no-store' } });
const listJson = (views: Record<string, unknown>) => (route: Route) => route.fulfill({ json: { views } });
const listCounts = (start: number) => ({
    [`/blog/post-${start}`]: 1926,
    [`/blog/post-${start + 1}`]: 1,
    [`/blog/post-${start + 2}`]: 0,
    [`/blog/post-${start + 3}`]: null,
});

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
    const { page, asked, scripts, close } = await open(path, json(1712));
    try {
        await page.waitForLoadState('networkidle');
        if (path === '/') await page.locator('#model-retry:not([hidden])').waitFor();
        expect([await page.locator('[data-page-views], .ef-views, .article-views').count(), asked, scripts]).toEqual([0, [], []]);
    } finally {
        await close();
    }
}, 30_000);

test('the list uses compact notation for counts of a million or more', () => {
    expect([1, 1926, 999_999, 1_000_000, 1_200_000, Number.MAX_SAFE_INTEGER].map(formatListViews)).toEqual([
        '1 view', '1,926 views', '999,999 views', '1M views', '1.2M views', '9007.2T views',
    ]);
});

test('an article shows a count of a million or more in full', async () => {
    const { page, asked, close } = await open(article, json(1_200_000));
    try {
        await page.locator(MARK).waitFor();
        expect(await page.locator(MARK).textContent()).toBe('1,200,000 views');
        expect(asked).toEqual([article]);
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

test.each([['/blog', 0, POSTS_PER_PAGE], ['/blog/page/2', POSTS_PER_PAGE, 4]] as const)(
    '%s asks for one batch and shows positive counts only', async (path, start, size) => {
        const { page, asked, scripts, close } = await open(path, listJson(listCounts(start)));
        try {
            await page.locator(LIST_MARK).first().waitFor();
            await page.waitForLoadState('networkidle');
            const marks = page.locator(LIST_MARK);
            expect(await marks.allTextContents()).toEqual(['1,926 views', '1 view', ...Array(size - 2).fill('')]);
            expect(await page.locator(`${LIST_MARK}:visible`).count()).toBe(2);
            expect(asked).toEqual([`paths=${Array.from({ length: size }, (_, i) => `/blog/post-${start + i}`).join(',')}`]);
            expect(scripts).toHaveLength(1);
        } finally {
            await close();
        }
    }, 30_000,
);

test.each([
    ['a failed request', (route: Route) => route.abort(), true],
    ['an invalid count', listJson({ '/blog/post-0': 1.5, '/blog/post-1': '13' }), true],
    ['scripts off', listJson(listCounts(0)), false],
] as const)('the list keeps its counts hidden with %s', async (_, answer, javaScriptEnabled) => {
    const { page, asked, close } = await open('/blog', answer, { javaScriptEnabled });
    try {
        await page.waitForLoadState('networkidle');
        expect(await page.locator(`${LIST_MARK}:visible`).count()).toBe(0);
        expect(await page.locator(LIST_MARK).allTextContents()).toEqual(Array(POSTS_PER_PAGE).fill(''));
        expect(asked).toHaveLength(javaScriptEnabled ? 1 : 0);
    } finally {
        await close();
    }
}, 30_000);

test('repeated marks share a count and 21 unique paths use two requests', async () => {
    const { page, asked, close } = await open('/fixture/batches', route => {
        const paths = new URL(route.request().url()).searchParams.get('paths')!.split(',');
        return listJson(Object.fromEntries(paths.map(path => [path, Number(path.split('-').at(-1)) + 1])))(route);
    });
    try {
        await page.waitForLoadState('networkidle');
        expect(asked.sort()).toEqual([`paths=${batchPaths.slice(0, 20).join(',')}`, `paths=${batchPaths[20]}`]);
        const marks = page.locator('[data-page-views]');
        expect(await marks.allTextContents()).toEqual([...batchPaths.map((_, i) => formatViews(i + 1)), '1 view']);
        expect(await page.locator('[data-page-views][hidden]').count()).toBe(0);
    } finally {
        await close();
    }
}, 30_000);

function listLayout(page: Page) {
    return page.locator('.post').evaluateAll(cards => cards.map(card => {
        const box = (el: Element | Range) => el.getBoundingClientRect().toJSON();
        const mark = card.querySelector('.post-views')!;
        const tags = Array.from(card.querySelectorAll('.post-tags li'), tag => {
            const range = document.createRange();
            range.selectNodeContents(tag);
            return Array.from(range.getClientRects(), rect => rect.toJSON());
        });
        return { card: box(card), mark: box(mark), tags };
    }));
}

for (const dark of [false, true]) {
    test.each([375, 768, 1280])(`the ${dark ? 'dark' : 'light'} list at %dpx shows counts without shifts, overlap or overflow`, async width => {
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const counts = { ...listCounts(0), '/blog/post-4': 999_999, '/blog/post-5': Number.MAX_SAFE_INTEGER };
        const { page, close } = await open('/blog', async route => {
            await held;
            await listJson(counts)(route);
        }, { dark, viewport: { width, height: 800 } });
        try {
            const readShifts = await page.evaluateHandle(() => {
                const shifts: { startTime: number; value: number }[] = [];
                new PerformanceObserver(list => {
                    shifts.push(...list.getEntries() as unknown as typeof shifts);
                }).observe({ type: 'layout-shift', buffered: true });
                return shifts;
            });
            await page.locator('.posts-grid').evaluate(async grid => {
                await document.fonts.ready;
                await Promise.all(grid.getAnimations({ subtree: true }).map(animation => animation.finished));
            });
            const before = await listLayout(page);
            expect(before.slice(0, 3).map(item => item.tags.length)).toEqual([5, 0, 3]);
            expect(await page.locator(`${LIST_MARK}:visible`).count()).toBe(0);
            const releasedAt = await page.evaluate(() => performance.now());
            release();
            const marks = page.locator(LIST_MARK);
            await marks.nth(5).waitFor();
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const after = await listLayout(page);
            expect(after).toEqual(before);
            expect(await readShifts.evaluate((shifts, since) => shifts.filter(shift => shift.startTime >= since)
                .reduce((sum, shift) => sum + shift.value, 0), releasedAt)).toBe(0);
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
            for (const { card, mark, tags } of after) {
                expect(mark.right).toBeLessThan(card.right);
                expect(mark.left).toBeGreaterThan(card.left);
                expect(mark.bottom).toBeLessThan(card.bottom);
                for (const tag of tags.flat()) expect(tag.right).toBeLessThanOrEqual(mark.left);
            }
            for (const a of after) {
                for (const b of after.filter(other => other.card.top === a.card.top)) {
                    expect(a.mark.bottom).toBeCloseTo(b.mark.bottom, 1);
                }
            }
            for (const [i, label] of [[4, '999,999 views'], [5, '9007.2T views']] as const) {
                const mark = marks.nth(i);
                expect(await mark.textContent()).toBe(label);
                expect(await mark.evaluate(el => {
                    const text = document.createRange();
                    text.selectNodeContents(el);
                    const textBounds = text.getBoundingClientRect();
                    const markBounds = el.getBoundingClientRect();
                    return {
                        leftFits: textBounds.left >= markBounds.left - 0.01,
                        rightFits: textBounds.right <= markBounds.right + 0.01,
                        scrollFits: el.scrollWidth <= el.clientWidth,
                    };
                })).toEqual({ leftFits: true, rightFits: true, scrollFits: true });
            }
            if (width === 1280) {
                const shortTags = after[2]!.tags.flat();
                expect(shortTags).toHaveLength(3);
                expect(new Set(shortTags.map(tag => tag.top)).size).toBe(1);
            }
            expect(await page.evaluate(() => document.body.classList.contains('dark-mode'))).toBe(dark);
            expect(await contrast(page, `${LIST_MARK}:not([hidden]) >> nth=0`)).toBeGreaterThanOrEqual(4.5);
        } finally {
            release();
            await close();
        }
    }, 60_000);
}

test('a list card can be opened from its count and does not print it', async () => {
    const { page, close } = await open('/blog', listJson(listCounts(0)));
    try {
        const mark = page.locator(LIST_MARK).first();
        await mark.waitFor();
        await page.emulateMedia({ media: 'print' });
        expect(await mark.evaluate(el => getComputedStyle(el).display)).toBe('none');
        const pdftotext = Bun.which('pdftotext');
        if (pdftotext) {
            const pdf = await page.pdf({ format: 'A4' });
            const command = Bun.spawn([pdftotext, '-', '-'], { stdin: pdf, stdout: 'pipe' });
            const text = await new Response(command.stdout).text();
            expect(await command.exited).toBe(0);
            expect(text).toContain(posts[0]!.title);
            expect(text).not.toContain('1,926 views');
        }
        await page.emulateMedia({ media: 'screen' });
        const link = page.locator('.post-link').first();
        await link.focus();
        expect(await link.evaluate(el => el.matches(':focus-visible'))).toBe(true);
        const box = (await mark.boundingBox())!;
        await page.mouse.move(box.x + box.width - 8, box.y + box.height / 2);
        expect(await link.evaluate(el => el.matches(':hover'))).toBe(true);
        await Promise.all([page.waitForURL(url => url.pathname === article), page.mouse.click(box.x + box.width - 8, box.y + box.height / 2)]);
    } finally {
        await close();
    }
}, 30_000);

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

test('through the Worker and D1, a browser view is counted and displayed on a later visit', async () => {
    const db = new Database(':memory:');
    db.run(await Bun.file(`${import.meta.dir}/migrations/0001_page_views.sql`).text());
    const VIEWS_DB = {
        prepare: (query: string) => {
            let values: unknown[] = [];
            const statement = {
                bind(...args: unknown[]) { values = args; return statement; },
                run: async () => db.query(query).run(...(values as never[])),
                first: async <T>() => db.query(query).get(...(values as never[])) as T | null,
                all: async <T>() => ({ results: db.query(query).all(...(values as never[])) as T[] }),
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
            const canonical = new URL(url.pathname + url.search, 'https://e-sp9.dev');
            const forwarded = new Request(canonical, request);
            if (request.headers.get('Origin') === url.origin) forwarded.headers.set('Origin', canonical.origin);
            return worker.fetch(forwarded, {
                ASSETS: {
                    fetch: async (asset: Request) => fetch(new URL(new URL(asset.url).pathname, server.url), {
                        method: asset.method,
                        redirect: asset.redirect,
                    }),
                },
                VIEWS_DB,
            }, { waitUntil: promise => { pending.push(promise); } });
        },
    });
    const visit = async (webdriver: boolean) => {
        const context = await browser.newContext({ reducedMotion: 'reduce' });
        await context.addInitScript(value => Object.defineProperty(navigator, 'webdriver', { value }), webdriver);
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
        expect(await visit(true)).toBeNull();
        expect(db.query('SELECT views FROM page_views').all()).toEqual([]);
        await visit(false);
        expect(db.query('SELECT path, views FROM page_views').all()).toEqual([{ path: article, views: 1 }]);
        expect(await visit(true)).toBe('1 view');
        expect(db.query('SELECT path, views FROM page_views').all()).toEqual([{ path: article, views: 1 }]);
    } finally {
        site.stop(true);
        db.close();
    }
}, 60_000);

const viewBeacon = { body: { path: article }, type: 'application/json' };

test('a visible article sends a normalized beacon once per tab, including across path aliases', async () => {
    const { page, beacons, close } = await open(`${article}.html`, json(1), {
        init: page => page.addInitScript(() => {
            Object.defineProperty(navigator, 'webdriver', { value: false });
        }),
    });
    try {
        await page.waitForLoadState('networkidle');
        expect(beacons).toEqual([viewBeacon]);
        expect(await page.evaluate(path => sessionStorage.getItem(`viewed:${path}`), article)).toBe('1');
        await page.goto(new URL('/blog', server.url).href);
        await page.goto(new URL(article, server.url).href);
        await page.waitForLoadState('networkidle');
        expect(beacons).toEqual([viewBeacon]);
    } finally {
        await close();
    }
}, 30_000);

test.each(['reload', 'back_forward'] as const)('an article viewed via %s does not send a beacon', async type => {
    const { page, beacons, close } = await open(article, json(1), {
        init: page => page.addInitScript(navigationType => {
            Object.defineProperty(navigator, 'webdriver', { value: false });
            performance.getEntriesByType = () => [{ type: navigationType }] as unknown as PerformanceEntry[];
        }, type),
    });
    try {
        await page.locator(MARK).waitFor();
        await page.waitForLoadState('networkidle');
        expect(beacons).toEqual([]);
        expect(await page.evaluate(path => sessionStorage.getItem(`viewed:${path}`), article)).toBeNull();
    } finally {
        await close();
    }
}, 30_000);

test.each(['/blog', '/blog/page/2'])('%s sends no view beacon even when webdriver is false', async path => {
    const counts = listCounts(path === '/blog' ? 0 : POSTS_PER_PAGE);
    const { page, beacons, close } = await open(path, listJson(counts), {
        init: page => page.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { value: false })),
    });
    try {
        await page.locator(LIST_MARK).first().waitFor();
        await page.waitForLoadState('networkidle');
        expect(beacons).toEqual([]);
    } finally {
        await close();
    }
}, 30_000);

test('a hidden article sends once after becoming visible even when sessionStorage throws', async () => {
    const { page, beacons, close } = await open(article, json(1), {
        init: page => page.addInitScript(() => {
            Object.defineProperty(navigator, 'webdriver', { value: false });
            Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
            Object.defineProperty(window, 'sessionStorage', { get() { throw new Error('storage unavailable'); } });
        }),
    });
    try {
        await page.locator(MARK).waitFor();
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await page.waitForLoadState('networkidle');
        expect(beacons).toEqual([]);
        await Promise.all([
            page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/api/views')),
            page.evaluate(() => {
                Object.defineProperty(document, 'visibilityState', { value: 'visible' });
                document.dispatchEvent(new Event('visibilitychange'));
                document.dispatchEvent(new Event('visibilitychange'));
            }),
        ]);
        expect(beacons).toEqual([viewBeacon]);
    } finally {
        await close();
    }
}, 30_000);

test.each(['missing', 'false'] as const)('uses a keepalive POST when sendBeacon is %s and navigation timing is unavailable', async support => {
    const { page, beacons, close } = await open(article, json(1), {
        init: page => page.addInitScript(beaconSupport => {
            Object.defineProperty(navigator, 'webdriver', { value: false });
            Object.defineProperty(navigator, 'sendBeacon', { value: beaconSupport === 'missing' ? undefined : () => false });
            Object.defineProperty(performance, 'getEntriesByType', { value: undefined });
            const fetchFromPage = window.fetch;
            Object.defineProperty(window, 'fetch', {
                value(input: RequestInfo | URL, init?: RequestInit) {
                    if (init?.method === 'POST') document.documentElement.dataset.keepalive = String(init.keepalive);
                    return fetchFromPage(input, init);
                },
            });
        }, support),
    });
    try {
        await page.locator(MARK).waitFor();
        await page.waitForLoadState('networkidle');
        expect(beacons).toEqual([viewBeacon]);
        expect(await page.locator('html').getAttribute('data-keepalive')).toBe('true');
    } finally {
        await close();
    }
}, 30_000);
