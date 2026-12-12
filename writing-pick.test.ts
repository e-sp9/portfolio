import { afterAll, beforeAll, expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { chromium, type Browser } from '@playwright/test';
import type { Post } from './blog/microcms';
import { startBuiltSite } from './built-site-test-server';

/** A plain PNG of the size of an eyecatch, 1200 × 630, for the image API to "serve" */
function eyecatchPng(): Uint8Array {
    const [width, height] = [1200, 630];
    const table = Array.from({ length: 256 }, (_, n) => {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        return c >>> 0;
    });
    const chunk = (type: string, data: Uint8Array) => {
        const bytes = new Uint8Array(12 + data.length);
        const view = new DataView(bytes.buffer);
        view.setUint32(0, data.length);
        bytes.set(new TextEncoder().encode(type), 4);
        bytes.set(data, 8);
        let crc = ~0;
        for (const byte of bytes.subarray(4, 8 + data.length)) crc = table[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
        view.setUint32(8 + data.length, ~crc >>> 0);
        return bytes;
    };
    const header = new Uint8Array(13);
    const view = new DataView(header.buffer);
    view.setUint32(0, width);
    view.setUint32(4, height);
    header.set([8, 2, 0, 0, 0], 8);
    // Rows of one sage green, each after its filter byte
    const rows = new Uint8Array(height * (1 + width * 3));
    for (let i = 0; i < rows.length; i++) rows[i] = i % (1 + width * 3) === 0 ? 0 : [0xa3, 0xb3, 0x9c][(i % (1 + width * 3) - 1) % 3]!;
    const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', new Uint8Array(0))];
    const png = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
    let at = 0;
    for (const part of parts) {
        png.set(part, at);
        at += part.length;
    }
    return png;
}

const EYECATCH = { url: 'https://images.microcms-assets.io/assets/test/eyecatch.png', width: 1200, height: 630 };

function post(fields: Partial<Post>): Post {
    return {
        id: 'post',
        title: 'ブログの記事',
        description: '',
        content: '<p>本文</p>',
        publishedAt: '2026-11-20T03:00:00.000Z',
        revisedAt: '2026-11-20T03:00:00.000Z',
        category: 'technology',
        tags: [],
        eyecatch: EYECATCH,
        ogImage: null,
        ...fields,
    };
}

// What the build makes of the blog, in three states of it
const BLOGS = {
    // No post tagged おすすめ: the post published last stands in
    newest: [
        post({ id: 'older', title: '前の記事', publishedAt: '2026-10-01T03:00:00.000Z' }),
        post({ id: 'newest', title: '本音もAIのコンテキストにする。Orca Botsと「じぶん経営会議」やってみた', publishedAt: '2026-12-08T18:42:07.057Z' }),
    ],
    // Tagged posts, in their order: one without an eyecatch, one whose title and category are single long words
    tagged: [
        post({ id: 'plain', title: 'アイキャッチのない記事', tags: ['おすすめ'], eyecatch: null, category: 'diary' }),
        post({ id: 'long', title: 'Supercalifragilisticexpialidocious_and_a_URL_like_https://example.com/a/very/long/path', tags: ['おすすめ'], category: 'averyveryverylongcategoryname' }),
        post({ id: 'untagged', title: 'タグのない新しい記事', publishedAt: '2026-12-09T00:00:00.000Z' }),
    ],
    empty: [],
} satisfies Record<string, Post[]>;

/** How wide the build tells the browser the eyecatch is (`sizes` in blog/entrance.ts), by viewport */
function promisedWidth(width: number, height: number): number {
    if (width <= 768) return 0.4 * width - 18;
    if (width <= 1000) return 98;
    if (width >= 1441) return width / height >= 15 / 8 ? 414 : 273;
    return 208;
}

const VIEWPORTS = [
    { width: 375, height: 812 },
    { width: 768, height: 1024 },
    { width: 900, height: 700 },
    { width: 1001, height: 700 },
    { width: 1280, height: 800 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
    { width: 2560, height: 1340 },
    { width: 2560, height: 1440 },
];

let browser: Browser;
let sites: Record<keyof typeof BLOGS, Awaited<ReturnType<typeof startBuiltSite>>>;
const png = eyecatchPng();

beforeAll(async () => {
    sites = {
        newest: await startBuiltSite({ posts: BLOGS.newest }),
        tagged: await startBuiltSite({ posts: BLOGS.tagged }),
        empty: await startBuiltSite({ posts: BLOGS.empty }),
    };
    browser = await chromium.launch();
});

afterAll(async () => {
    try {
        await browser?.close();
    } finally {
        for (const site of Object.values(sites ?? {})) await site.stop(true);
    }
});

async function open(blog: keyof typeof BLOGS, viewport: { width: number; height: number }, dark = false) {
    const site = sites[blog];
    const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
    if (dark) await context.addInitScript(() => localStorage.setItem('portfolio-theme', 'dark'));
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const requested: string[] = [];
    await page.route((url) => url.origin !== site.url.origin, (route) => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'images.microcms-assets.io') return route.abort();
        requested.push(url.search);
        return route.fulfill({ contentType: 'image/png', body: Buffer.from(png) });
    });
    // The layout is the same without the 3D models, and a frame takes a few ms instead of 160
    await page.route('**/models/**', (route) => route.abort());
    await page.goto(site.url.href);
    await page.locator('#model-label').filter({ hasText: 'MODEL LOAD FAILED' }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    return { page, requested, close: () => context.close() };
}

/** The cards of the WRITING panel as they are laid out, once it is scrolled to and its pictures are in */
async function measure(page: import('@playwright/test').Page) {
    await page.locator('#writing').scrollIntoViewIfNeeded();
    await page.waitForFunction(() => Array.from(document.querySelectorAll<HTMLImageElement>('#writing img')).every((image) => image.complete && image.naturalWidth > 0));
    return page.evaluate(() => {
        const panel = document.getElementById('writing')!;
        const body = panel.querySelector('.pc')!;
        const content = body.getBoundingClientRect();
        const box = (element: Element) => {
            const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
            return { left, right, top, bottom, width, height };
        };
        // Everything in the panel stays inside its content box
        const outside: string[] = [];
        for (const element of Array.from(panel.querySelectorAll('.pc *'))) {
            const { left, right, width } = element.getBoundingClientRect();
            if (width > 0 && (left < content.left - 0.5 || right > content.right + 0.5)) outside.push(`${element.tagName.toLowerCase()}.${element.className}`);
        }
        const sidebar = document.getElementById('sidebar-r')!;
        const cards = Array.from(panel.querySelectorAll('.writing-pick'), (card) => {
            const image = card.querySelector('img');
            const frame = card.querySelector('.writing-pick-image');
            const title = card.querySelector('.writing-title')!;
            const meta = card.querySelector('.writing-meta')!;
            const titleStyle = getComputedStyle(title);
            const range = document.createRange();
            range.selectNodeContents(title);
            return {
                href: card.getAttribute('href'),
                card: box(card),
                frame: frame && box(frame),
                image: image && { ...box(image), src: image.currentSrc, fit: getComputedStyle(image).objectFit },
                meta: { ...box(meta), text: meta.textContent, ink: getComputedStyle(meta).color },
                title: { ...box(title), fontSize: parseFloat(titleStyle.fontSize), lineHeight: parseFloat(titleStyle.lineHeight), lines: new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size },
                text: box(card.querySelector('.writing-pick-text')!),
            };
        });
        return {
            content: box(body),
            contentWidth: content.width,
            outside,
            cards,
            slot: getComputedStyle(document.getElementById('writing-picks')!).display,
            all: box(panel.querySelector('.link-row')!),
            elsewhere: box(document.getElementById('writing-elsewhere')!),
            // No sideways scroll: in the sidebar on wide screens, in the page on phones
            sideways: [sidebar.scrollWidth - sidebar.clientWidth, panel.scrollWidth - panel.clientWidth],
        };
    });
}

test.each(VIEWPORTS)('with no post tagged, the newest post shows as a card with its eyecatch at $width × $height', async (viewport) => {
    const { page, requested, close } = await open('newest', viewport);
    try {
        const { contentWidth, outside, cards, all, elsewhere, sideways, content } = await measure(page);
        expect(outside).toEqual([]);
        expect(sideways).toEqual([0, 0]);
        expect(cards).toHaveLength(1);
        const [card] = cards;
        expect(card!.href).toBe('/blog/newest');
        expect(card!.meta.text).toBe('TECHNOLOGY2026.12.09');

        // The eyecatch in its proportions, filling its frame
        const { frame, image } = card!;
        expect(Math.abs(frame!.width / frame!.height - 1200 / 630)).toBeLessThan(0.02);
        expect(image!.fit).toBe('cover');
        expect(Math.abs(image!.width - (frame!.width - 2))).toBeLessThan(0.6);
        expect(Math.abs(image!.height - (frame!.height - 2))).toBeLessThan(0.6);
        // As wide as the build tells the browser, or narrower: the picture it picks is never too small.
        // In the sidebar, 4px more here: the room it keeps for its scrollbar, which this browser does not draw.
        const promised = promisedWidth(viewport.width, viewport.height);
        const scrollbar = viewport.width > 768 ? 4 : 0;
        expect(frame!.width).toBeLessThanOrEqual(promised + scrollbar + 0.5);
        if (viewport.width > 768) {
            // Across the panel in the sidebar, the text below it
            expect(Math.abs(frame!.width - contentWidth)).toBeLessThan(0.6);
            expect(card!.text.top).toBeGreaterThanOrEqual(frame!.bottom);
            if (viewport.width <= 1440) expect(frame!.width).toBe(promised + scrollbar);
        } else {
            // Beside the text on a phone, two fifths of the panel
            expect(Math.abs(frame!.width - contentWidth * 0.4)).toBeLessThan(0.6);
            expect(card!.text.left).toBeGreaterThanOrEqual(frame!.right + 11.5);
            expect(Math.abs(card!.text.top - frame!.top)).toBeLessThan(0.6);
        }
        // AVIF or WebP from the image API, at one of the widths of the box
        expect(image!.src).toMatch(/^https:\/\/images\.microcms-assets\.io\/assets\/test\/eyecatch\.png\?fm=(avif|webp)&w=(208|416|624|832)$/);
        expect(requested.length).toBeGreaterThan(0);

        // Room for the text: the title is not squeezed into slivers, and its lines do not run into each other
        expect(card!.text.width).toBeGreaterThanOrEqual(viewport.width > 768 ? Math.min(contentWidth, 98) - 0.5 : 180);
        expect(card!.title.lineHeight).toBeGreaterThanOrEqual(card!.title.fontSize * 1.3);
        expect(Math.abs(card!.title.height - card!.title.lines * card!.title.lineHeight)).toBeLessThan(1);
        expect(card!.meta.bottom).toBeLessThanOrEqual(card!.title.top + 0.5);

        // Above the link to /blog and the posts on other sites, clear of both
        expect(all.top).toBeGreaterThanOrEqual(card!.card.bottom);
        expect(elsewhere.top).toBeGreaterThanOrEqual(all.bottom);
        expect(card!.card.left).toBeGreaterThanOrEqual(content.left - 0.5);
        expect(card!.card.right).toBeLessThanOrEqual(content.right + 0.5);
    } finally {
        await close();
    }
}, 60_000);

test.each(VIEWPORTS)('tagged posts go before the newest one; no eyecatch and long words keep the card whole at $width × $height', async (viewport) => {
    const { page, close } = await open('tagged', viewport);
    try {
        const { contentWidth, outside, cards, all, sideways } = await measure(page);
        expect(outside).toEqual([]);
        expect(sideways).toEqual([0, 0]);
        expect(cards.map((card) => card.href)).toEqual(['/blog/plain', '/blog/long']);
        const [plain, long] = cards;

        // Without an eyecatch: no frame, the text across the panel
        expect(plain!.frame).toBeNull();
        expect(plain!.image).toBeNull();
        expect(Math.abs(plain!.text.width - contentWidth)).toBeLessThan(0.6);
        expect(plain!.meta.text).toBe('DIARY2026.11.20');

        // Long words break inside the card instead of running out of it
        expect(long!.title.lines).toBeGreaterThan(1);
        expect(long!.title.right).toBeLessThanOrEqual(long!.text.right + 0.5);
        expect(long!.meta.right).toBeLessThanOrEqual(long!.text.right + 0.5);
        // One after the other, then the link to /blog
        expect(long!.card.top).toBeGreaterThanOrEqual(plain!.card.bottom);
        expect(all.top).toBeGreaterThanOrEqual(long!.card.bottom);
    } finally {
        await close();
    }
}, 60_000);

test.each([{ width: 375, height: 812 }, { width: 1280, height: 800 }])('while the blog has no post, the panel opens on the link to /blog at $width × $height', async (viewport) => {
    const { page, close } = await open('empty', viewport);
    try {
        const { cards, slot, outside, all, content } = await measure(page);
        expect(cards).toEqual([]);
        expect(slot).toBe('none');
        expect(outside).toEqual([]);
        expect(Math.abs(all.top - content.top)).toBeLessThan(1);
    } finally {
        await close();
    }
}, 60_000);

test.each([false, true])('the home picture and arrow are monochrome while the blog keeps its colours (dark: %p)', async (dark) => {
    const { page, close } = await open('newest', { width: 1280, height: 800 }, dark);
    try {
        // Sample the rendered picture: drawing the source to a canvas would
        // miss CSS filters applied to the picture or any of its ancestors.
        const colourSpread = async (selector: string) => {
            const picture = page.locator(selector);
            await picture.scrollIntoViewIfNeeded();
            await picture.evaluate((img: HTMLImageElement) => img.decode());
            const shot = await picture.screenshot({ animations: 'disabled' });
            return page.evaluate(async (png) => {
                const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0));
                const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
                const context = new OffscreenCanvas(1, 1).getContext('2d')!;
                context.drawImage(image, -Math.floor(image.width / 2), -Math.floor(image.height / 2));
                const rgb = context.getImageData(0, 0, 1, 1).data.slice(0, 3);
                return Math.max(...rgb) - Math.min(...rgb);
            }, shot.toString('base64'));
        };
        expect(await colourSpread('.writing-pick-image img')).toBeLessThanOrEqual(1);
        const arrow = await page.locator('.writing-pick .title-arrow').evaluate(element => {
            const filters = [];
            for (let node: Element | null = element; node; node = node.parentElement) {
                const filter = getComputedStyle(node).filter;
                if (filter !== 'none') filters.push(filter);
            }
            return { filters, color: getComputedStyle(element, '::after').color };
        });
        expect(arrow).toEqual({ filters: [], color: dark ? 'rgb(221, 221, 221)' : 'rgb(34, 34, 34)' });

        await page.goto(new URL('/blog', sites.newest.url).href);
        const accent = () => page.locator('body').evaluate(body => getComputedStyle(body).getPropertyValue('--accent').trim());
        const blue = dark ? '#60a5fa' : '#3b82f6';
        expect(await accent()).toBe(blue);
        // The sage green fixture has 23 levels between its strongest and weakest channels.
        expect(await colourSpread('.post:has([href="/blog/newest"]) .post-eyecatch img')).toBeGreaterThan(18);
        await page.goto(new URL('/blog/newest', sites.newest.url).href);
        expect(await accent()).toBe(blue);
        expect(await colourSpread('.article-eyecatch img')).toBeGreaterThan(18);
    } finally {
        await close();
    }
}, 60_000);

test.each([false, true])('the category and the date of a card meet 4.5:1 on the panel (dark: %p)', async (dark) => {
    const { page, close } = await open('newest', { width: 1280, height: 800 }, dark);
    try {
        const { cards } = await measure(page);
        const panel = await page.locator('#writing').evaluate((element) => getComputedStyle(element).backgroundColor);
        const ground = dark ? [10, 10, 10] : [245, 245, 245];
        const [red, green, blue, alpha] = panel.match(/[\d.]+/g)!.map(Number);
        const surface = [red!, green!, blue!].map((value, channel) => value * alpha! + ground[channel]! * (1 - alpha!));
        const light = (colour: number[]) => {
            const [r, g, b] = colour.map((value) => {
                const channel = value / 255;
                return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
        };
        const [ink, back] = [light(cards[0]!.meta.ink.match(/[\d.]+/g)!.map(Number)), light(surface)];
        expect((Math.max(ink, back) + 0.05) / (Math.min(ink, back) + 0.05)).toBeGreaterThanOrEqual(4.5);
    } finally {
        await close();
    }
}, 60_000);

test.each(['a click', 'the keyboard'])('a card leads to its article, which the site serves (by %s)', async (by) => {
    const { page, close } = await open('newest', { width: 1280, height: 800 });
    try {
        const card = page.locator('#writing-picks .writing-pick');
        const article = new URL('/blog/newest', sites.newest.url).href;
        const served = page.waitForResponse((response) => response.url() === article);
        if (by === 'a click') {
            await card.click();
        } else {
            await card.focus();
            expect(await card.evaluate((element) => element === document.activeElement)).toBe(true);
            await page.keyboard.press('Enter');
        }
        expect((await served).status()).toBe(200);
        await page.waitForURL(article);
        expect(await page.locator('h1.article-title').textContent()).toBe(BLOGS.newest[1]!.title);
    } finally {
        await close();
    }
}, 60_000);
