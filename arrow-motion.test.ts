import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chromium, type Browser, type Page } from '@playwright/test';
import basePost from './blog/fixtures/theme-toggle/post.json';
import { startBuiltSite } from './built-site-test-server';
import { SEED } from './cms/seed';

// The arrow after a title (→, ↗) moves on hover with transform. The title ends in the arrow's room,
// glued to its last word by a no-break space, as the arrow itself was before; the arrow is a box of
// no width laid over that room. So titles wrap as they did, the arrow never goes to a line of its own,
// and it is drawn where it was. Japanese titles that wrap are set at many widths to see it.

const LONG = 'UIアニメーションの技法を読んで、サイト全体の動きを見直した記録';
const posts = [
    { ...basePost, id: 'long', title: LONG, tags: ['おすすめ'] },
    { ...basePost, id: 'latin', title: 'Building a quiet portfolio with a CRT monitor look', tags: ['おすすめ'] },
];
const works = [
    ...SEED.works,
    { ...SEED.works[0]!, slug: 'long-title', title: '大手人材会社向けの人材紹介データベースと、請求までの帳票を一つにまとめた事例' },
];

interface Arrow {
    path: string;
    /** A card, and in it the title, the element whose ::after is the arrow's room, and the arrow's move on hover */
    card: string;
    title: string;
    room: string;
    shift: number;
}

const ARROWS: Record<string, Arrow> = {
    'WORK on the top page': { path: '/', card: '#works .work-entry', title: '.work-name', room: '.work-name > span', shift: 3 },
    'WRITING picks on the top page': { path: '/', card: '#writing-picks .writing-entry', title: '.writing-title', room: '.writing-title > span', shift: 3 },
    'WRITING elsewhere on the top page (↗)': { path: '/', card: '#writing-elsewhere .writing-entry', title: '.writing-title', room: '.writing-title > span', shift: 3 },
    '/blog cards': { path: '/blog', card: '.post', title: '.post-title', room: '.post-link', shift: 4 },
    '/work cards': { path: '/work', card: '.case', title: '.case-title', room: '.case-link', shift: 4 },
};

let browser: Browser;
let site: Awaited<ReturnType<typeof startBuiltSite>>;

beforeAll(async () => {
    site = await startBuiltSite({ works, posts });
    browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
    try {
        await browser?.close();
    } finally {
        await site?.stop(true);
    }
});

async function open(path: string, width = 1280, height = 800): Promise<Page> {
    // Reduced motion: hover moves land at once (the cards' entrance only fades)
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(5_000);
    // Other hosts and the 3D models stay out (a model drawn without a GPU takes some 160ms a frame)
    await page.route(url => url.origin !== site.url.origin || url.pathname.startsWith('/models/'), route => route.abort());
    await page.goto(new URL(path, site.url).href, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    return page;
}

describe.each(Object.entries(ARROWS))('the arrow of %s', (_, arrow) => {
    test('is a box of no width over its room, moved by transform, never by left', async () => {
        const page = await open(arrow.path);
        try {
            const card = page.locator(arrow.card).first();
            const read = () => card.evaluate((card, { title, room }) => {
                const seen = getComputedStyle(card.querySelector(title)!, '::after');
                const kept = getComputedStyle(card.querySelector(room)!, '::after');
                return {
                    arrow: { content: seen.content, display: seen.display, width: seen.width, pointer: seen.pointerEvents, transform: seen.transform, moves: seen.transitionProperty, left: seen.left, position: seen.position },
                    room: { content: kept.content, color: kept.color, position: kept.position, left: kept.left, moves: kept.transitionProperty, transform: kept.transform },
                };
            }, arrow);
            const glyph = arrow.card.includes('elsewhere') ? '↗' : '→';
            const atRest = await read();
            // The arrow is left out of the name for assistive tech: the room's arrow is read, as before
            expect(atRest.arrow).toEqual({ content: `"${glyph}" / ""`, display: 'inline-flex', width: '0px', pointer: 'none', transform: 'none', moves: 'transform', left: 'auto', position: 'static' });
            expect(atRest.room).toEqual({ content: `" ${glyph}"`, color: 'rgba(0, 0, 0, 0)', position: 'static', left: 'auto', moves: 'all', transform: 'none' });
            await card.hover();
            const hovered = await read();
            expect(hovered.arrow.transform).toBe(`matrix(1, 0, 0, 1, ${arrow.shift}, 0)`);
            expect(hovered.room).toEqual(atRest.room);
            // Each name (the link's, the heading's) has the arrow once, read from the room, as before
            const names = [...(await card.ariaSnapshot()).matchAll(/- (?:link|heading) "([^"]*)"/g)].map(match => match[1]!);
            expect(names.length).toBeGreaterThan(0);
            for (const name of names) expect(name.split(glyph), name).toHaveLength(2);
        } finally {
            await page.close();
        }
    }, 30_000);

    test('stays at the end of the last line, where the room is, at every width', async () => {
        const page = await open(arrow.path, 1280, 3000);
        try {
            const widths = Array.from({ length: 30 }, (_, index) => 100 + index * 9);
            // Copies of each card's title at each width, on a white sheet above the page
            const count = await page.evaluate(({ card, title, widths }) => {
                const sheet = document.createElement('div');
                sheet.id = 'arrow-sheet';
                sheet.style.cssText = 'position:fixed;inset:0 auto auto 0;z-index:10000;display:flex;flex-flow:column wrap;align-content:flex-start;align-items:flex-start;gap:8px;padding:8px;height:3000px;background:#fff';
                // The two cards with the longest titles
                const cards = Array.from(document.querySelectorAll(card))
                    .sort((a, b) => b.querySelector(title)!.textContent!.length - a.querySelector(title)!.textContent!.length)
                    .slice(0, 2);
                for (const original of cards) {
                    for (const width of widths) {
                        const copy = original.cloneNode(true) as HTMLElement;
                        const heading = copy.querySelector<HTMLElement>(title)!;
                        // Only the title: the rest of the card goes
                        for (const element of Array.from(copy.querySelectorAll('*'))) {
                            if (element !== heading && !element.contains(heading) && !heading.contains(element)) element.remove();
                        }
                        copy.style.animation = 'none';
                        copy.style.transform = 'none';
                        heading.style.width = `${width}px`;
                        heading.dataset.copy = '';
                        sheet.append(copy);
                    }
                }
                document.body.append(sheet);
                return sheet.querySelectorAll('[data-copy]').length;
            }, { card: arrow.card, title: arrow.title, widths });
            expect(count).toBeGreaterThanOrEqual(widths.length * 2);

            /** Each copy: its height, and the box of the red ink in it */
            const look = async (css: string) => {
                await page.evaluate((css) => {
                    let style = document.getElementById('arrow-probe');
                    if (!style) {
                        style = document.createElement('style');
                        style.id = 'arrow-probe';
                        document.head.append(style);
                    }
                    style.textContent = css;
                }, css);
                const boxes = await page.$$eval('#arrow-sheet [data-copy]', headings => headings.map(heading => {
                    const box = heading.getBoundingClientRect();
                    // Room for the arrow past the box, where it would hang if it overflowed
                    return { x: Math.floor(box.left), y: Math.floor(box.top), width: Math.ceil(box.width) + 24, height: Math.ceil(box.height) + 1, exact: box.height };
                }));
                const shot = await page.screenshot({ clip: { x: 0, y: 0, width: 1280, height: 3000 } });
                return red(page, shot, boxes);
            };
            // As before: the arrow is the room, drawn (the arrow over it taken out)
            const before = await look(`${arrow.title}::after { display: none !important } ${arrow.room}::after { color: rgb(255, 0, 0) !important }`);
            // Now: the arrow over the room, which is clear
            const now = await look(`${arrow.title}::after { color: rgb(255, 0, 0) !important }`);
            const lines = new Set(before.map(copy => copy.height));
            // Some titles do wrap
            expect(lines.size).toBeGreaterThan(1);
            for (const [index, copy] of now.entries()) {
                const was = before[index]!;
                expect(was.ink, `copy ${index} drew the arrow as before`).not.toBeNull();
                expect(copy.ink, `copy ${index} draws the arrow`).not.toBeNull();
                expect(copy.height, `copy ${index}: no line of its own for the arrow`).toBe(was.height);
                for (const edge of ['left', 'top', 'right', 'bottom'] as const) {
                    expect(Math.abs(copy.ink![edge] - was.ink![edge]), `copy ${index} ${edge}: ${JSON.stringify(copy.ink)} against ${JSON.stringify(was.ink)}`).toBeLessThanOrEqual(1);
                }
            }

            // On hover the arrow moves right, on its line
            const hovered = now.length - 1;
            await page.locator('#arrow-sheet [data-copy]').nth(hovered).hover();
            const moved = (await look(`${arrow.title}::after { color: rgb(255, 0, 0) !important }`))[hovered]!;
            expect(moved.height).toBe(now[hovered]!.height);
            expect(Math.abs(moved.ink!.left - now[hovered]!.ink!.left - arrow.shift)).toBeLessThanOrEqual(1);
            expect(Math.abs(moved.ink!.top - now[hovered]!.ink!.top)).toBeLessThanOrEqual(1);
        } finally {
            await page.close();
        }
    }, 60_000);
});

interface Ink {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

/** In each box of the screenshot, the box of the red pixels (null without any), and the box's height */
async function red(page: Page, png: Buffer, boxes: { x: number; y: number; width: number; height: number; exact: number }[]): Promise<{ height: number; ink: Ink | null }[]> {
    return page.evaluate(async ({ png, boxes }) => {
        const image = new Image();
        image.src = `data:image/png;base64,${png}`;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d')!;
        context.drawImage(image, 0, 0);
        return boxes.map(box => {
            const { data, width } = context.getImageData(box.x, box.y, box.width, box.height);
            let ink: { left: number; top: number; right: number; bottom: number } | null = null;
            for (let at = 0; at < data.length; at += 4) {
                const [r, g, b] = [data[at]!, data[at + 1]!, data[at + 2]!];
                if (r < 160 || r - g < 90 || r - b < 90) continue;
                const x = box.x + (at / 4) % width;
                const y = box.y + Math.floor(at / 4 / width);
                ink = ink
                    ? { left: Math.min(ink.left, x), top: Math.min(ink.top, y), right: Math.max(ink.right, x), bottom: Math.max(ink.bottom, y) }
                    : { left: x, top: y, right: x, bottom: y };
            }
            return { height: box.exact, ink };
        });
    }, { png: png.toString('base64'), boxes });
}
