import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chromium, type Browser, type Locator, type Page } from '@playwright/test';
import index from './index.html';
import hire from './hire.html';

let server: ReturnType<typeof Bun.serve>;
let browser: Browser;

beforeAll(async () => {
    // This checkout's pages on a free port the OS picks, so the browser cannot reach
    // a server another checkout left on a fixed port
    server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        development: false,
        routes: { '/': index, '/hire': hire },
        fetch: () => new Response(null, { status: 404 }),
    });
    browser = await chromium.launch({ args: ['--no-sandbox'] });
}, 20_000);

afterAll(async () => {
    await browser?.close();
    server?.stop(true);
});

const CONTACT = 'a.link-row[href="https://x.com/e___sp9"]';
const BEACON_TIMEOUT_MS = 3_000;
// After the expected beacons, long enough for an extra one to show up.
const SETTLE_MS = 500;

type Activation = (link: Locator, page: Page) => Promise<void>;

// Each activation that sends a beacon also opens X in a new tab; right click opens neither.
const ACTIVATIONS: [name: string, activate: Activation, beacons: number][] = [
    ['primary click', link => link.click({ noWaitAfter: true }), 1],
    ['middle click', link => link.click({ button: 'middle', noWaitAfter: true }), 1],
    ['Enter key', async (link, page) => { await link.focus(); await page.keyboard.press('Enter'); }, 1],
    ['right click', link => link.click({ button: 'right', noWaitAfter: true }), 0],
];

for (const path of ['/', '/hire']) {
    for (const [name, activate, beacons] of ACTIVATIONS) {
        test(`${path}: ${name} on the X contact link sends ${beacons} contact beacon(s)`, async () => {
            const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
            try {
                const sent: unknown[] = [];
                const opened: string[] = [];
                await context.route(url => url.hostname === 'x.com', route => {
                    opened.push(route.request().url());
                    return route.fulfill({ contentType: 'text/html', body: '' });
                });
                await context.route(url => url.origin === server.url.origin && url.pathname === '/api/event', route => {
                    sent.push(JSON.parse(route.request().postData() ?? 'null'));
                    return route.fulfill({ status: 204 });
                });
                await context.route(url => url.origin !== server.url.origin && url.hostname !== 'x.com', route => route.abort());
                const page = await context.newPage();
                await page.goto(new URL(path, server.url).href, { waitUntil: 'domcontentloaded' });

                await activate(page.locator(CONTACT), page);
                const deadline = Date.now() + BEACON_TIMEOUT_MS;
                while ((sent.length < beacons || opened.length < beacons) && Date.now() < deadline) await Bun.sleep(25);
                await Bun.sleep(SETTLE_MS);

                expect(sent).toEqual(Array(beacons).fill({ event: 'contact_click_x', page: path }));
                expect(opened).toEqual(Array(beacons).fill('https://x.com/e___sp9'));
            } finally {
                await context.close();
            }
        }, 20_000);
    }
}
