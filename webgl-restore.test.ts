import { expect, test } from 'bun:test';
import { chromium, type Page } from 'playwright';
import index from './index.html';
import { MODELS } from './models';

async function modelBrightness(page: Page) {
    // Where the first model, the keyboard, is drawn at 900×600
    const screenshot = await page.screenshot({ clip: { x: 240, y: 150, width: 420, height: 220 }, timeout: 60_000 });
    return page.evaluate(async (png) => {
        const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
        const canvas = new OffscreenCanvas(image.width, image.height);
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(image, 0, 0);
        const { data } = ctx.getImageData(0, 0, image.width, image.height);
        let brightness = 0;
        for (let i = 0; i < data.length; i += 4) {
            brightness += 0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!;
        }
        return brightness / (data.length / 4);
    }, screenshot.toString('base64'));
}

test('home model reflections recover after WebGL context restoration', async () => {
    // This checkout's home page on a free port the OS picks, so the browser cannot reach
    // a server another checkout left on a fixed port
    let modelRequests = 0;
    const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        routes: {
            '/': index,
            '/models/*': (request) => {
                modelRequests++;
                return new Response(Bun.file(`${import.meta.dir}/public${new URL(request.url).pathname}`));
            },
        },
        fetch: () => new Response(null, { status: 404 }),
    });
    try {
        const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
        try {
            const page = await browser.newPage({ viewport: { width: 900, height: 600 }, reducedMotion: 'reduce' });
            await page.route('https://**/*', route => route.abort());
            await page.addInitScript(() => localStorage.setItem('portfolio-theme', 'dark'));
            await page.goto(server.url.href);
            await page.getByText(MODELS[0]!.label, { exact: true }).waitFor();
            await page.locator('#loader').waitFor({ state: 'hidden' });
            await page.evaluate(async () => {
                for (let frame = 0; frame < 60; frame++) await new Promise(requestAnimationFrame);
            });
            const before = await modelBrightness(page);
            expect(before).toBeGreaterThan(30);

            const status = await page.locator('#three-canvas').evaluate(async (canvas) => {
                const gl = (canvas as HTMLCanvasElement).getContext('webgl2')!;
                const extension = gl.getExtension('WEBGL_lose_context')!;
                const specVisibility = () => getComputedStyle(document.getElementById('model-spec')!).visibility;
                const lost = new Promise<Event>(resolve =>
                    canvas.addEventListener('webglcontextlost', resolve, { once: true }));
                extension.loseContext();
                const lossPrevented = (await lost).defaultPrevented && gl.isContextLost();
                const specWhileLost = specVisibility();
                const restored = new Promise(resolve =>
                    canvas.addEventListener('webglcontextrestored', resolve, { once: true }));
                await new Promise(resolve => setTimeout(resolve, 500));
                extension.restoreContext();
                await restored;
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                return { lossPrevented, restored: !gl.isContextLost(), specWhileLost, specRestored: specVisibility() };
            });
            expect(status).toEqual({ lossPrevented: true, restored: true, specWhileLost: 'visible', specRestored: 'visible' });
            expect(await modelBrightness(page) / before).toBeCloseTo(1, 1);
            // The model came from this server, once: the restore does not fetch it again
            expect(modelRequests).toBe(1);
        } finally {
            await browser.close();
        }
    } finally {
        await server.stop(true);
    }
}, 120_000);
