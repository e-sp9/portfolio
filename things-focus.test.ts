import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chromium, type Browser, type Locator, type Page } from '@playwright/test';
import { startHomeTestServer } from './home-test-server';
import { THINGS } from './things';

let server: ReturnType<typeof startHomeTestServer>;
let browser: Browser;

beforeAll(async () => {
    server = startHomeTestServer();
    browser = await chromium.launch({ args: ['--no-sandbox'] });
}, 20_000);

afterAll(async () => {
    try {
        await browser?.close();
    } finally {
        await server?.stop(true);
    }
});

async function tabTo(page: Page, target: Locator) {
    for (let i = 0; i < THINGS.length + 8; i++) {
        await page.keyboard.press('Tab');
        if (await target.evaluate(el => el === document.activeElement)) return;
    }
    throw new Error('Tab did not reach the target product link');
}

async function focusPosition(link: Locator) {
    return link.evaluate(el => ({
        name: el.textContent,
        focused: el === document.activeElement && el.matches(':focus-visible'),
        clearance: el.getBoundingClientRect().top - document.querySelector('#exp-header')!.getBoundingClientRect().bottom,
    }));
}

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    for (const key of ['Tab', 'Shift+Tab'] as const) {
        test(`/things keeps product links below the header with ${key} at ${width}×${height}`, async () => {
            const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
            try {
                await page.route(url => url.origin !== server.url.origin, route => route.abort());
                await page.goto(new URL('/things', server.url).href);
                const links = page.locator('#things-grid .thing-name');
                await links.last().waitFor();

                const positions: Awaited<ReturnType<typeof focusPosition>>[] = [];
                if (key === 'Tab') {
                    await tabTo(page, links.nth(2));
                    const next = links.nth(3);
                    // Scroll between keystrokes so the next title sits inside the header.
                    await next.evaluate(el => {
                        const headerBottom = document.querySelector('#exp-header')!.getBoundingClientRect().bottom;
                        window.scrollBy(0, el.getBoundingClientRect().top - headerBottom / 2);
                    });
                    expect((await focusPosition(next)).clearance).toBeLessThan(0);
                    await page.keyboard.press(key);
                    positions.push(await focusPosition(next));
                } else {
                    await tabTo(page, links.last());
                    for (let i = THINGS.length - 2; i >= 0; i--) {
                        await page.keyboard.press(key);
                        positions.push(await focusPosition(links.nth(i)));
                    }
                }
                expect(positions.filter(({ focused, clearance }) => !focused || clearance < 0)).toEqual([]);
            } finally {
                await page.close();
            }
        }, 20_000);
    }
}
