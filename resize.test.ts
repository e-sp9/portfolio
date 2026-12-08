import { expect, test } from 'bun:test';
import { chromium } from '@playwright/test';
import { startHomeTestServer } from './home-test-server';

test('height-only resizes preserve the dragged orbit on mobile and desktop', async () => {
    // Bun.serve minifies the HTML bundle with development disabled. Keep the
    // function name available in the test's instrumented copy of the script.
    const built = await Bun.build({ entrypoints: ['./main.ts'], minify: false });
    const source = await built.outputs[0]!.text();
    const script = source.replace('function handleResize() {',
        'function handleResize() { window.readAzimuth = (settle = false) => { if (settle) for (let i = 0; i < 400; i++) controls.update(); return controls.getAzimuthalAngle(); };');
    const server = startHomeTestServer();
    try {
        await using browser = await chromium.launch({
            args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
        });
        for (const [width, height, resizedHeight] of [[390, 844, 780], [1440, 900, 800]] as const) {
            const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
            await page.route(`${server.url.origin}/*.js`, route =>
                route.fulfill({ contentType: 'text/javascript', body: script }));
            await page.goto(server.url.href, { waitUntil: 'networkidle' });
            await page.locator('#loader.hidden').waitFor({ state: 'attached' });
            const angle = (settle = false) => page.evaluate(settle =>
                (window as unknown as { readAzimuth(settle: boolean): number }).readAzimuth(settle), settle);
            const initial = await angle();
            const box = (await page.locator('#three-canvas').boundingBox())!;
            await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.5);
            await page.mouse.down();
            await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.5, { steps: 12 });
            await page.mouse.up();
            // Advance drag damping deterministically, independent of software WebGL's frame rate.
            const before = await angle(true);
            expect(Math.abs(before - initial)).toBeGreaterThan(0.2);
            await page.setViewportSize({ width, height: resizedHeight });
            await page.waitForTimeout(500);
            const after = await angle();
            console.log(`${width}px azimuth: ${before} -> ${after}`);
            expect(after).toBeCloseTo(before, 3);
            await page.close();
        }
    } finally {
        await server.stop(true);
    }
}, 60_000);
