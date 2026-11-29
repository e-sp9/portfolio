import { expect, test } from 'bun:test';
import { chromium, type Browser, type Page } from '@playwright/test';
import type { Work } from '../cms/content';
import { SEED } from '../cms/seed';
import { workFiles } from './site';

/**
 * A place of a card: its 1px border at each corner and in the middle of each side, and its centre.
 * A place on the border is looked at in two points: at the outer edge (left and top: the edge itself;
 * right and bottom, which a box does not include: 0.1px in), then half a pixel in. The first is pressed.
 */
interface Spot {
    card: number;
    name: string;
    points: { x: number; y: number }[];
    href: string;
}

/** /work and the pages of `works`, rendered once, at the paths the static assets serve them */
async function serve(works: Work[]) {
    const files = new Map(await Promise.all([...workFiles({ ...SEED, works })].map(async ([path, render]) => [path, await render()] as const)));
    return Bun.serve({
        port: 0,
        fetch(req) {
            const path = new URL(req.url).pathname.slice(1);
            const file = /\.\w+$/.test(path) ? path : `${path}.html`;
            const body = files.get(file);
            const type = file.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/html; charset=utf-8';
            return body === undefined ? new Response('', { status: 404 }) : new Response(body, { headers: { 'Content-Type': type } });
        },
    });
}

/** A phone (375px, touch) or a desktop (1280px, mouse), with nothing from other hosts: the web fonts do not change where the cards are */
async function screen(browser: Browser, host: string, width: 375 | 1280): Promise<Page> {
    const touch = width === 375;
    const page = await browser.newPage({ viewport: { width, height: 800 }, deviceScaleFactor: 2, isMobile: touch, hasTouch: touch, reducedMotion: 'reduce' });
    await page.route((url) => url.host !== host, (route) => route.abort());
    return page;
}

/** The cards slide in from 8px above (fadeSlideIn): they are measured once they are in place, the slide run to its end */
async function open(page: Page, url: string): Promise<void> {
    await page.goto(url, { waitUntil: 'load' });
    await page.evaluate(() => {
        for (const animation of document.getAnimations()) {
            if ((animation.effect as KeyframeEffect | null)?.target?.classList.contains('case')) animation.finish();
        }
    });
}

function spots(page: Page): Promise<Spot[]> {
    return page.$$eval('.case', (cards) => cards.flatMap((card, index) => {
        const box = card.getBoundingClientRect();
        const href = card.querySelector('a')!.getAttribute('href')!;
        const left = [box.left, box.left + 0.5];
        const top = [box.top, box.top + 0.5];
        const right = [box.right - 0.1, box.right - 0.5];
        const bottom = [box.bottom - 0.1, box.bottom - 0.5];
        const middleX = [box.left + box.width / 2, box.left + box.width / 2];
        const middleY = [box.top + box.height / 2, box.top + box.height / 2];
        return ([
            ['top left', left, top], ['top', middleX, top], ['top right', right, top], ['right', right, middleY],
            ['bottom right', right, bottom], ['bottom', middleX, bottom], ['bottom left', left, bottom], ['left', left, middleY],
            ['centre', middleX.slice(1), middleY.slice(1)],
        ] as const).map(([name, xs, ys]) => ({ card: index + 1, name, points: xs.map((x, i) => ({ x, y: ys[i]! })), href }));
    }));
}

const linkAt = (page: Page, { x, y }: { x: number; y: number }) =>
    page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('a')?.getAttribute('href') ?? null, [x, y]);

/** Presses the point as a hand does: a tap on the phone; on the desktop the pointer comes, the card lifts 2px on hover (200ms), then the click */
async function press(page: Page, { x, y }: { x: number; y: number }, touch: boolean): Promise<void> {
    if (touch) return page.touchscreen.tap(x, y);
    await page.mouse.move(x, y);
    await page.waitForTimeout(300);
    await page.mouse.down();
    await page.mouse.up();
}

test('a card of /work opens its case wherever it is pressed, on its border too: clicked at 1280px, tapped at 375px', async () => {
    const server = await serve(SEED.works);
    const titles = new Map(SEED.works.map((item) => [`/work/${item.slug}`, item.title]));
    const browser = await chromium.launch();
    try {
        for (const width of [1280, 375] as const) {
            const touch = width === 375;
            const page = await screen(browser, server.url.host, width);
            await open(page, `${server.url.href}work`);
            const all = await spots(page);
            expect(all).toHaveLength(SEED.works.length * 9);
            const missed: string[] = [];
            for (const spot of all) {
                await open(page, `${server.url.href}work`);
                const where = `${width}px, card ${spot.card}, ${spot.name}`;
                for (const point of spot.points) {
                    if ((await linkAt(page, point)) !== spot.href) missed.push(`${where} (${point.x}, ${point.y}): not on the link`);
                }
                await press(page, spot.points[0]!, touch);
                await page.waitForURL((url) => url.pathname !== '/work', { timeout: 2000 }).catch(() => {});
                const went = new URL(page.url()).pathname;
                if (went !== spot.href) missed.push(`${where}: went to ${went}`);
                // The page of the case itself, not only its address
                const heading = await page.locator('h1.sheet-title').textContent({ timeout: 2000 }).catch(() => null);
                if (heading !== titles.get(spot.href)) missed.push(`${where}: opened a page headed ${JSON.stringify(heading)}`);
            }
            expect(missed).toEqual([]);
            await page.close();
        }
    } finally {
        await browser.close();
        server.stop();
    }
}, 120_000);

test('a long run of letters in a title or a summary wraps inside its card: nothing reaches past it, between the cards or off a phone', async () => {
    // The works API takes any text for both: an English name with no space in it is one word as long as the card is wide
    const long = 'AWSCloudFormationStackSetAdministrationRole';
    const works = [{ ...SEED.works[0]!, title: long, summary: `${long}ForTheOrganizationManagementAccountAndEveryMemberAccount` }, SEED.works[1]!];
    const server = await serve(works);
    const browser = await chromium.launch();
    try {
        for (const width of [1280, 375] as const) {
            const page = await screen(browser, server.url.host, width);
            await open(page, `${server.url.href}work`);
            const layout = await page.evaluate(() => ({
                page: document.documentElement.scrollWidth,
                cards: Array.from(document.querySelectorAll('.case'), (card) => {
                    const box = card.getBoundingClientRect();
                    // How far the text of the title and the summary reaches, line by line
                    const reach = ['.case-title', '.case-summary'].map((part) => {
                        const range = document.createRange();
                        range.selectNodeContents(card.querySelector(part)!);
                        return Math.max(...Array.from(range.getClientRects(), (line) => line.right));
                    });
                    return { left: box.left, right: box.right, width: box.width, reach: Math.max(...reach) };
                }),
            }));
            for (const card of layout.cards) {
                expect(card.reach).toBeLessThanOrEqual(card.right);
                expect(card.right).toBeLessThanOrEqual(width);
            }
            expect(layout.page).toBeLessThanOrEqual(width);
            if (width === 375) {
                // One column: the long title leaves both cards as wide as the column
                expect(layout.cards[1]!.width).toBe(layout.cards[0]!.width);
            } else {
                // Two columns: the gap between the cards is no link, and a click there stays on /work
                const [first, second] = layout.cards as [typeof layout.cards[0], typeof layout.cards[0]];
                expect(second.left).toBeGreaterThan(first.right);
                const titleY = await page.locator('.case-title').first().evaluate((title) => {
                    const box = title.getBoundingClientRect();
                    return box.top + box.height / 2;
                });
                const gap = { x: (first.right + second.left) / 2, y: titleY };
                expect(await linkAt(page, gap)).toBeNull();
                await press(page, gap, false);
                await page.waitForURL((url) => url.pathname !== '/work', { timeout: 1000 }).catch(() => {});
                expect(new URL(page.url()).pathname).toBe('/work');
            }
            await page.close();
        }
    } finally {
        await browser.close();
        server.stop();
    }
}, 60_000);
