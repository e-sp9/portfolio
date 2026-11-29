import { expect, test } from 'bun:test';
import { chromium, type Page } from '@playwright/test';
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

test('a card of /work opens its case wherever it is pressed, on its border too: clicked at 1280px, tapped at 375px', async () => {
    // /work and the pages of the cases, rendered once, at the paths the static assets serve them
    const files = new Map(await Promise.all([...workFiles(SEED)].map(async ([path, render]) => [path, await render()] as const)));
    const server = Bun.serve({
        port: 0,
        fetch(req) {
            const path = new URL(req.url).pathname.slice(1);
            const file = /\.\w+$/.test(path) ? path : `${path}.html`;
            const body = files.get(file);
            const type = file.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/html; charset=utf-8';
            return body === undefined ? new Response('', { status: 404 }) : new Response(body, { headers: { 'Content-Type': type } });
        },
    });
    const browser = await chromium.launch();
    try {
        for (const width of [1280, 375]) {
            const touch = width === 375;
            const page = await browser.newPage({
                viewport: { width, height: 800 }, deviceScaleFactor: 2, isMobile: touch, hasTouch: touch, reducedMotion: 'reduce',
            });
            // Nothing from other hosts (the web fonts): the cards are laid out the same without them
            await page.route((url) => url.host !== server.url.host, (route) => route.abort());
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
                const [{ x, y }] = spot.points as [{ x: number; y: number }];
                if (touch) {
                    await page.touchscreen.tap(x, y);
                } else {
                    // As a hand does it: the pointer comes, the card lifts 2px on hover (200ms), then the click
                    await page.mouse.move(x, y);
                    await page.waitForTimeout(300);
                    await page.mouse.down();
                    await page.mouse.up();
                }
                await page.waitForURL((url) => url.pathname !== '/work', { timeout: 2000 }).catch(() => {});
                const went = new URL(page.url()).pathname;
                if (went !== spot.href) missed.push(`${where}: went to ${went}`);
            }
            expect(missed).toEqual([]);
            await page.close();
        }
    } finally {
        await browser.close();
        server.stop();
    }
}, 120_000);
