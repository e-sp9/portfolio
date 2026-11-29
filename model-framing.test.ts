import { expect, test } from 'bun:test';
import { chromium, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import { startDevServer } from './dev-server';

/** What the page draws, read back from the canvas in CSS px from the canvas's top left */
interface Framing {
    box: { width: number; height: number };
    buffer: [number, number];
    zoom: number;
    /** The view offset's y (main.ts shifts the view down by its negative), or null without one */
    offsetY: number | null;
    drawn: { left: number; right: number; top: number; bottom: number };
    /** The room around the model on the canvas: below the header, above the model selector, between the sidebars */
    room: { top: number; bottom: number; left: number; right: number };
}

// Exposes main.ts's renderer and camera: ends the model's pop-in and swing at once (software WebGL
// draws them slowly) and the drag's inertia as animate() would, and draws a frame and reads it back in the same task
const PROBE = `function handleResize() { window.__settle = () => {
    if (!model) return false;
    model.scale.setScalar(targetScale);
    lookUp = targetLookUp;
    lowerCamera(-applied);
    for (let i = 0; i < 400; i++) controls.update();
    applied = lowerCamera(lookUp);
    camera.lookAt(controls.target);
    renderDirty = true;
    return true;
};
window.__framing = () => {
    const c = renderer.domElement, box = c.getBoundingClientRect();
    renderer.render(scene, camera);
    const o = document.createElement('canvas'); o.width = c.width; o.height = c.height;
    const g = o.getContext('2d'); g.drawImage(c, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) if (d[(y * c.width + x) * 4 + 3] > 8) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const sx = box.width / c.width, sy = box.height / c.height;
    const rect = (id) => document.getElementById(id).getBoundingClientRect();
    const bars = [rect('sidebar-l'), rect('sidebar-r')].filter((r) => r.width);
    return {
        box: { width: box.width, height: box.height }, buffer: [c.width, c.height], zoom: camera.zoom,
        offsetY: camera.view && camera.view.enabled ? camera.view.offsetY : null,
        drawn: { left: x0 * sx, right: (x1 + 1) * sx, top: y0 * sy, bottom: (y1 + 1) * sy },
        room: {
            top: document.getElementById('exp-header').offsetHeight, bottom: Math.min(box.height, rect('model-selector').top - box.top),
            left: Math.max(0, ...bars.filter((r) => r.right <= box.width / 2).map((r) => r.right - box.left)),
            right: Math.min(box.width, ...bars.filter((r) => r.left >= box.width / 2).map((r) => r.left - box.left)),
        },
    };
};`;

async function open(browser: Browser, url: string, options: BrowserContextOptions) {
    const page = await browser.newPage({ reducedMotion: 'reduce', ...options });
    await page.route('**/*.js', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, body: (await response.text()).replace('function handleResize() {', PROBE) });
    });
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.locator('#loader.hidden').waitFor({ state: 'attached' });
    return page;
}

/** Reads the framing with the model eased in, once a frame has placed the camera for its angle */
async function framing(page: Page): Promise<Framing> {
    await page.waitForFunction(() => (window as unknown as { __settle(): boolean }).__settle());
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    return page.evaluate(() => (window as unknown as { __framing(): Framing }).__framing());
}

/** The model as drawn stays in its room, give or take the antialiasing of its edge lines */
function expectInRoom({ drawn, room }: Framing) {
    expect(drawn.top).toBeGreaterThanOrEqual(room.top - 0.5);
    expect(drawn.bottom).toBeLessThanOrEqual(room.bottom + 0.5);
    expect(drawn.left).toBeGreaterThanOrEqual(room.left - 0.5);
    expect(drawn.right).toBeLessThanOrEqual(room.right + 0.5);
}

/** The same drawing, give or take a pixel of antialiasing at its edge */
function expectSameDrawing(a: Framing, b: Framing) {
    for (const key of ['left', 'right', 'top', 'bottom'] as const) expect(Math.abs(a.drawn[key] - b.drawn[key])).toBeLessThanOrEqual(1);
}

// At 1x, which software WebGL draws in a fraction of the time
const phone = { isMobile: true, hasTouch: true };

/** Drags across the canvas from its middle: across turns the model, up and down tilts the camera */
async function drag(page: Page, dx: number, dy: number) {
    const box = (await page.locator('#three-canvas').boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 8 });
    await page.mouse.up();
}

async function withPage(viewport: { width: number; height: number }, options: BrowserContextOptions, run: (page: Page) => Promise<void>) {
    const server = await startDevServer(['bun', './index.ts'], 3197);
    const browser = await chromium.launch({ args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
    try {
        await run(await open(browser, server.url, { viewport, ...options }));
    } finally {
        await browser.close();
        await server.stop();
    }
}

test('the model is drawn for the canvas as shown, whatever the height of the window', async () => {
    await withPage({ width: 390, height: 844 }, phone, async (page) => {
        const before = await framing(page);
        expectInRoom(before);
        // A phone's address bar coming or going: the window's height changes, while
        // the canvas (70svh, of the window with the bar) keeps its own
        await page.addStyleTag({ content: `#three-canvas { height: ${before.box.height}px !important; }` });
        await page.setViewportSize({ width: 390, height: 780 });
        await page.waitForTimeout(300);
        const after = await framing(page);
        expect(after.box.height).toBeCloseTo(before.box.height, 3);
        expect(after.buffer).toEqual(before.buffer);
        expect(after.zoom).toBeCloseTo(before.zoom, 6);
        expectSameDrawing(before, after);
    });
}, 60_000);

test('crossing between 768px and 769px frames the view for the layout, and back as it was', async () => {
    await withPage({ width: 768, height: 1024 }, {}, async (page) => {
        const mobile = await framing(page);
        expect(mobile.offsetY).not.toBeNull();
        expectInRoom(mobile);
        await page.setViewportSize({ width: 769, height: 1024 });
        await page.waitForTimeout(300);
        const desktop = await framing(page);
        // Framed by frameZoom for the virtual screen, which leaves a screen this tall as it is
        expect(desktop.offsetY).toBeNull();
        expect(desktop.zoom).toBe(1);
        expect(desktop.box.height).toBe(1024);
        await page.setViewportSize({ width: 768, height: 1024 });
        await page.waitForTimeout(300);
        const back = await framing(page);
        expect(back.zoom).toBeCloseTo(mobile.zoom, 6);
        expect(back.offsetY!).toBeCloseTo(mobile.offsetY!, 6);
        expectSameDrawing(mobile, back);
    });
}, 60_000);

test('held sideways, wider than 768px, a phone shows every model between the header, the model name and the sidebars, turned and tilted', async () => {
    await withPage({ width: 844, height: 390 }, phone, async (page) => {
        for (let k = 0; k < 6; k++) {
            if (k > 0) {
                const label = await page.locator('#model-label').textContent();
                await page.locator('#model-next').click();
                await page.waitForFunction((last) => !['LOADING...', last].includes(document.getElementById('model-label')!.textContent!), label);
            }
            const shown = await framing(page);
            expect(shown.offsetY).not.toBeNull();
            expectInRoom(shown);
            // Turned about 60° (a sixth of a turn per sixth of the canvas's height), where the
            // near corners rise most, and tilted up and down past the limits
            await drag(page, -shown.box.height / 6, 0);
            for (const dy of [-shown.box.height, shown.box.height]) {
                await drag(page, 0, dy / 2);
                expectInRoom(await framing(page));
            }
        }
    });
}, 180_000);
