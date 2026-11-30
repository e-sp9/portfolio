import { chromium, expect } from '@playwright/test';
import { test } from 'bun:test';
import { startDevServer } from './dev-server';
import { MODELS } from './models';

test('at 390×844, a two-finger spread starting on the model zooms the page', async () => {
    const server = await startDevServer(['bun', './index.ts'], 3194);
    try {
        const browser = await chromium.launch({
            args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
        });
        try {
            const page = await browser.newPage({
                viewport: { width: 390, height: 844 },
                hasTouch: true,
                isMobile: true,
                reducedMotion: 'reduce',
            });
            await page.route(url => url.origin !== server.url, route => route.abort());
            await page.goto(server.url);
            await page.locator('#model-label').filter({ hasText: MODELS[0]!.label }).waitFor();

            const canvas = page.locator('#three-canvas');
            const box = (await canvas.boundingBox())!;
            const x = box.x + box.width / 2;
            const y = box.y + box.height / 2;
            const points = (offset: number) => [{ x: x - offset, y, id: 0 }, { x: x + offset, y, id: 1 }];
            const start = points(20);
            expect(await canvas.evaluate((element, touches) =>
                touches.every(({ x, y }) => document.elementFromPoint(x, y) === element), start)).toBe(true);
            const scale = () => page.evaluate(() => window.visualViewport!.scale);
            expect(await scale()).toBe(1);

            const cdp = await page.context().newCDPSession(page);
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: start });
            for (let offset = 30; offset <= 120; offset += 10) {
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(offset) });
            }
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

            await expect.poll(scale).toBeGreaterThan(1);
        } finally {
            await browser.close();
        }
    } finally {
        await server.stop();
    }
}, 60_000);
