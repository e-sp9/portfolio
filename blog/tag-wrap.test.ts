import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chromium, type Browser, type Page } from '@playwright/test';
import { formatListViews } from '../page-views';
import { renderIndex, renderPost } from './pages';
import { serveBlogStyles } from './site';
import basePost from './fixtures/theme-toggle/post.json';

// Tags come from microCMS as they were typed: one long word, Latin or Japanese, has no space to break at.
// On a card and above an article, every tag stays inside its frame and clear of what sits beside it.

const LONG_LATIN = 'CloudflareWorkersDurableObjectsWebSocketHibernationAPIPerformanceTuningAndObservabilityBestPractices';
const LONG_JAPANESE = 'スペースのない長い日本語のタグ名を一語としてそのまま入力した場合の折り返し確認用タグ';
const SHORT = ['ガジェット', 'キーボード', 'デスク'];

const posts = [
    { ...basePost, id: 'latin', title: '長い英数字のタグ', description: '一語の長いタグ', tags: ['Bun', LONG_LATIN, 'TypeScript'], revisedAt: '2024-09-01T00:00:00.000Z' },
    { ...basePost, id: 'japanese', title: '長い日本語のタグ', description: '一語の長いタグ', tags: [LONG_JAPANESE], revisedAt: '2024-09-01T00:00:00.000Z' },
    { ...basePost, id: 'short', title: '短いタグ', description: 'いつものタグ', tags: SHORT },
    { ...basePost, id: 'none', title: 'タグなし', description: 'タグのない記事', tags: [] },
];
const tagged = posts.filter(post => post.tags.length > 0);
const widths = [375, 390, 768, 769, 1280, 1440];
/** The widest count a card shows (blog.css sizes the mark for it) */
const WIDEST_COUNT = formatListViews(Number.MAX_SAFE_INTEGER);

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
    const css = await (await serveBlogStyles()).text();
    const routes: Record<string, Response> = {
        '/blog': new Response(renderIndex(posts), { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
        '/blog.css': new Response(css, { headers: { 'Content-Type': 'text/css; charset=utf-8' } }),
    };
    for (const [index, post] of posts.entries()) {
        routes[`/blog/${post.id}`] = new Response(await renderPost(posts, index), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
    server = Bun.serve({ hostname: '127.0.0.1', port: 0, development: false, routes, fetch: () => new Response(null, { status: 404 }) });
    browser = await chromium.launch();
}, 30_000);

afterAll(async () => {
    try {
        await browser?.close();
    } finally {
        server?.stop(true);
    }
});

interface Box {
    left: number;
    right: number;
    top: number;
    bottom: number;
}

interface TagRow {
    /** The content box of the card body or the article sheet */
    frame: Box;
    /** .post-foot or .article-sub, and the list of tags in it */
    holder: { scrollWidth: number; clientWidth: number };
    list: { scrollWidth: number; clientWidth: number };
    /** The view count of a card, or the revision date of an article */
    beside: Box | null;
    /** Each tag as its text, and the boxes of its lines */
    tags: { text: string; lines: Box[] }[];
}

async function open(path: string, width: number): Promise<Page> {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    await page.route('**/*', route => (new URL(route.request().url()).origin === server.url.origin ? route.continue() : route.abort()));
    const response = await page.goto(new URL(path, server.url).href);
    expect(response?.ok()).toBe(true);
    return page;
}

/** Every row of tags on the page, with each card showing the widest count */
async function tagRows(page: Page, count: string): Promise<{ viewport: number; scrollWidth: number; rows: TagRow[] }> {
    return page.evaluate(async count => {
        await document.fonts.ready;
        // The cards fade in; the blinking dots never end
        await Promise.all(document.getAnimations()
            .filter(animation => animation.effect?.getComputedTiming().endTime !== Infinity)
            .map(animation => animation.finished));
        for (const mark of Array.from(document.querySelectorAll<HTMLElement>('.post-views'))) {
            mark.textContent = count;
            mark.hidden = false;
        }
        const box = (rect: DOMRect) => ({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
        const contentBox = (el: Element) => {
            const rect = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            return {
                left: rect.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
                right: rect.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight),
                top: rect.top,
                bottom: rect.bottom,
            };
        };
        const scroll = (el: Element) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth });
        const rows = Array.from(document.querySelectorAll('.post-tags'), list => {
            const holder = list.parentElement!;
            const beside = holder.querySelector('.post-views, .article-revised');
            return {
                frame: contentBox(list.closest('.post-body, .article')!),
                holder: scroll(holder),
                list: scroll(list),
                beside: beside && box(beside.getBoundingClientRect()),
                tags: Array.from(list.querySelectorAll('li'), tag => {
                    const text = document.createRange();
                    text.selectNodeContents(tag);
                    return { text: tag.textContent ?? '', lines: Array.from(text.getClientRects(), box) };
                }),
            };
        });
        return { viewport: window.innerWidth, scrollWidth: document.documentElement.scrollWidth, rows };
    }, count);
}

const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

function expectInside({ viewport, scrollWidth, rows }: Awaited<ReturnType<typeof tagRows>>): void {
    expect(scrollWidth).toBeLessThanOrEqual(viewport);
    for (const row of rows) {
        expect(row.holder.scrollWidth).toBeLessThanOrEqual(row.holder.clientWidth);
        expect(row.list.scrollWidth).toBeLessThanOrEqual(row.list.clientWidth);
        for (const { lines } of row.tags) {
            expect(lines.length).toBeGreaterThan(0);
            for (const line of lines) {
                // Rounded glyph edges may pass the box by a fraction of a pixel
                expect(line.right).toBeLessThanOrEqual(row.frame.right + 0.5);
                expect(line.left).toBeGreaterThanOrEqual(row.frame.left - 0.5);
                expect(line.right).toBeLessThanOrEqual(viewport);
                if (row.beside) expect(overlaps(line, row.beside)).toBe(false);
            }
        }
        if (row.beside) {
            expect(row.beside.left).toBeGreaterThanOrEqual(row.frame.left - 0.5);
            expect(row.beside.right).toBeLessThanOrEqual(row.frame.right + 0.5);
        }
    }
}

/** A short tag keeps to one line, as before */
function expectShortTagsWhole(rows: TagRow[]): void {
    const short = rows.flatMap(row => row.tags).filter(tag => SHORT.some(name => tag.text === `#${name}`));
    expect(short.length).toBeGreaterThan(0);
    for (const tag of short) expect({ text: tag.text, lines: tag.lines.length }).toEqual({ text: tag.text, lines: 1 });
}

describe.each(widths)('at %dpx', width => {
    test('every tag on the list stays inside its card, clear of the view count', async () => {
        const page = await open('/blog', width);
        try {
            const layout = await tagRows(page, WIDEST_COUNT);
            expect(layout.rows.map(row => row.tags.length)).toEqual(tagged.map(post => post.tags.length));
            expect(layout.rows.every(row => row.beside !== null)).toBe(true);
            expectInside(layout);
            expectShortTagsWhole(layout.rows);
            for (const row of layout.rows) {
                for (const line of row.tags.flatMap(tag => tag.lines)) expect(line.right).toBeLessThanOrEqual(row.beside!.left);
            }
        } finally {
            await page.close();
        }
    }, 30_000);

    test.each(tagged.map(post => post.id))('every tag above the article /blog/%s stays inside the sheet', async id => {
        const page = await open(`/blog/${id}`, width);
        try {
            const layout = await tagRows(page, WIDEST_COUNT);
            expect(layout.rows).toHaveLength(1);
            expect(layout.rows[0]!.tags.map(tag => tag.text)).toEqual(posts.find(post => post.id === id)!.tags.map(tag => `#${tag}`));
            expectInside(layout);
            if (id === 'short') {
                expectShortTagsWhole(layout.rows);
                // The three fit on one line at every width
                expect(new Set(layout.rows[0]!.tags.map(tag => tag.lines[0]!.top)).size).toBe(1);
            } else {
                expect(layout.rows[0]!.beside).not.toBeNull();
            }
        } finally {
            await page.close();
        }
    }, 30_000);
});

test('on A4 paper the tags of an article stay inside the sheet', async () => {
    // A4 less the 0.4in margins of Chrome's print dialog is about 718px wide
    const page = await open('/blog/latin', 718);
    try {
        await page.emulateMedia({ media: 'print' });
        expectInside(await tagRows(page, WIDEST_COUNT));
    } finally {
        await page.close();
    }
}, 30_000);
