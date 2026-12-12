import { expect, test } from 'bun:test';
import { chromium, type Page } from 'playwright';
import { LINEUP, instrumentHomeScript, startHomeTestServer } from './home-test-server';
import { MODELS } from './models';

async function holdWarmup(page: Page) {
    await page.addInitScript(() => {
        const proto = WebGL2RenderingContext.prototype;
        const wait = proto.clientWaitSync;
        proto.clientWaitSync = function (...args) {
            // Hold the first fence until the selection changes or the context is lost.
            if (this.canvas instanceof HTMLCanvasElement && this.canvas.id === 'three-canvas') {
                this.canvas.dataset.waiting = 'true';
                return this.TIMEOUT_EXPIRED;
            }
            return wait.apply(this, args);
        };
    });
}

test('losing the context during first-frame warm-up releases the loader and the model redraws on restore', async () => {
    const server = startHomeTestServer();
    const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
    try {
        const page = await browser.newPage({ viewport: { width: 375, height: 667 } });
        await page.route(url => url.origin !== server.url.origin, route => route.abort());
        await holdWarmup(page);
        await page.goto(server.url.href, { waitUntil: 'domcontentloaded' });
        const canvas = page.locator('#three-canvas[data-waiting]');
        await canvas.waitFor();
        expect(await page.locator('#loader').evaluate(el => el.classList.contains('hidden'))).toBe(false);
        await canvas.evaluate(async element => {
            const gl = (element as HTMLCanvasElement).getContext('webgl2')!;
            const lost = new Promise(resolve => element.addEventListener('webglcontextlost', resolve, { once: true }));
            const extension = gl.getExtension('WEBGL_lose_context')!;
            Object.assign(element, { restore: () => extension.restoreContext() });
            extension.loseContext();
            await lost;
        });
        await page.getByText(MODELS[0]!.label, { exact: true }).waitFor();
        await page.locator('#loader').waitFor({ state: 'hidden' });
        await canvas.evaluate(async element => {
            const restored = new Promise(resolve => element.addEventListener('webglcontextrestored', resolve, { once: true }));
            (element as HTMLCanvasElement & { restore(): void }).restore();
            await restored;
        });
        // Read back the next drawn frame before the browser clears its default framebuffer.
        await page.waitForFunction(() => {
            const canvas = document.querySelector<HTMLCanvasElement>('#three-canvas')!;
            const gl = canvas.getContext('webgl2')!;
            const pixels = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
            gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            return pixels.some((value, i) => i % 4 === 3 && value > 0);
        });
    } finally {
        await browser.close();
        await server.stop(true);
    }
}, 60_000);

test('switching during warm-up leaves the latest selection on screen', async () => {
    const server = startHomeTestServer();
    const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
    try {
        const page = await browser.newPage({ viewport: { width: 375, height: 667 } });
        await page.route(url => url.origin !== server.url.origin, route => route.abort());
        await instrumentHomeScript(page, server.url.origin, script => script, LINEUP);
        await holdWarmup(page);
        await page.goto(server.url.href, { waitUntil: 'domcontentloaded' });
        await page.locator('#three-canvas[data-waiting]').waitFor();
        // A reduced-motion selection has no entrance to warm. The old selection
        // must retire even while its fence continues to report TIMEOUT_EXPIRED.
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.locator('#model-next').click();
        await page.locator('#model-label').filter({ hasText: LINEUP[1]!.label }).waitFor();
        await page.locator('#loader').waitFor({ state: 'hidden' });
        expect(await page.locator('#model-count').textContent()).toBe(`2/${LINEUP.length}`);
    } finally {
        await browser.close();
        await server.stop(true);
    }
}, 60_000);
