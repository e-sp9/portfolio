import { expect, test } from 'bun:test';
import { chromium } from 'playwright';
import index from './index.html';

test.each([
    ['dark', 'rgb(10, 10, 10)'],
    ['light', 'rgb(245, 245, 245)'],
])('home first paints the saved %s theme before the main bundle runs', async (theme, background) => {
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, routes: { '/': index } });
    try {
        const browser = await chromium.launch();
        try {
            const page = await browser.newPage();
            await page.addInitScript(value => localStorage.setItem('portfolio-theme', value), theme);
            await page.route(url => url.origin !== server.url.origin, route => route.abort());
            const isBundle = (url: URL) => url.origin === server.url.origin && url.pathname.endsWith('.js');
            await page.route(isBundle, () => {});

            await Promise.all([
                page.waitForRequest(request => isBundle(new URL(request.url())) && request.resourceType() === 'script'),
                page.goto(server.url.href, { waitUntil: 'commit' }),
            ]);
            await page.waitForFunction(() => performance.getEntriesByName('first-paint', 'paint').length > 0);
            expect(await page.locator('body').evaluate(body => getComputedStyle(body).backgroundColor)).toBe(background);
        } finally {
            await browser.close();
        }
    } finally {
        await server.stop(true);
    }
}, 15_000);
