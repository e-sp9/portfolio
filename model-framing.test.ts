import { expect, test } from 'bun:test';
import { chromium, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import { instrumentHomeScript, startHomeTestServer } from './home-test-server';
import * as THREE from 'three';
import { MODELS } from './models';
import { CAMERA, FLOAT, POLAR, ROOM, SPEC_GAP, frameView } from './view';

/** What the page draws, read back from the canvas in CSS px from the canvas's top left */
interface Framing {
    box: { width: number; height: number };
    buffer: [number, number];
    zoom: number;
    /** The view offset's y (main.ts shifts the view down by its negative), or null without one */
    offsetY: number | null;
    /** Where any pixel of the model is drawn, or null without one */
    drawn: { left: number; right: number; top: number; bottom: number } | null;
    /** The room around the model on the canvas: below the header, above the model selector and the spec window, between the sidebars */
    room: { top: number; bottom: number; left: number; right: number };
    /** Where the spec window starts, from the canvas's top */
    specTop: number;
}

// Exposes main.ts's renderer and camera: finishes the drag's inertia as animate() would;
// turns the camera to a user's angle
// (polar angle cut at the controls' limits, the model's lookUp on top) as animate() would; and draws
// a frame, the model raised by bob, and reads it back in the same task
const PROBE = `function handleResize() { window.__settle = () => {
    if (!shown) return false;
    lowerCamera(-applied);
    controls.update(15);
    applied = lowerCamera(lookUp);
    camera.lookAt(controls.target);
    renderDirty = true;
    return true;
};
window.__angles = () => ({ azimuth: controls.getAzimuthalAngle(), polar: controls.getPolarAngle() });
window.__orbit = (theta, phi) => {
    lowerCamera(-applied);
    orbit.setFromVector3(offset.subVectors(camera.position, controls.target));
    orbit.theta = theta;
    orbit.phi = phi;
    camera.position.copy(controls.target).add(offset.setFromSpherical(orbit));
    controls.update(15);
    applied = lowerCamera(lookUp);
    camera.lookAt(controls.target);
};
window.__framing = (bob = 0) => {
    const c = renderer.domElement, box = c.getBoundingClientRect();
    const model = shown.root;
    const y = model.position.y;
    model.position.y = y + bob;
    renderer.render(scene, camera);
    model.position.y = y;
    const o = document.createElement('canvas'); o.width = c.width; o.height = c.height;
    const g = o.getContext('2d'); g.drawImage(c, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) if (d[(y * c.width + x) * 4 + 3] > 0) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const sx = box.width / c.width, sy = box.height / c.height;
    const rect = (id) => document.getElementById(id).getBoundingClientRect();
    const bars = [rect('sidebar-l'), rect('sidebar-r')].filter((r) => r.width);
    return {
        box: { width: box.width, height: box.height }, buffer: [c.width, c.height], zoom: camera.zoom,
        offsetY: camera.view && camera.view.enabled ? camera.view.offsetY : null,
        drawn: x1 < 0 ? null : { left: x0 * sx, right: (x1 + 1) * sx, top: y0 * sy, bottom: (y1 + 1) * sy },
        specTop: rect('model-spec').top - box.top,
        room: {
            top: document.getElementById('exp-header').offsetHeight,
            bottom: Math.min(box.height, rect('model-selector').top - box.top, rect('model-spec').top - box.top),
            left: Math.max(0, ...bars.filter((r) => r.right <= box.width / 2).map((r) => r.right - box.left)),
            right: Math.min(box.width, ...bars.filter((r) => r.left >= box.width / 2).map((r) => r.left - box.left)),
        },
    };
};`;

async function open(browser: Browser, url: string, options: BrowserContextOptions) {
    const page = await browser.newPage({ reducedMotion: 'reduce', ...options });
    await instrumentHomeScript(page, new URL(url).origin, script => script.replace('function handleResize() {', PROBE));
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

/** The model is drawn, and every pixel of it, its edge lines and their antialiasing too, keeps 1px clear of its room's sides */
function expectInRoom({ drawn, room }: Framing) {
    expect(drawn).not.toBeNull();
    const { left, right, top, bottom } = drawn!;
    expect(right - left).toBeGreaterThan(0);
    expect(bottom - top).toBeGreaterThan(0);
    const gaps = { top: top - room.top, bottom: room.bottom - bottom, left: left - room.left, right: room.right - right };
    expect(Object.entries(gaps).filter(([, gap]) => gap < 1).map(([side, gap]) => `${side} ${gap}px clear`)).toEqual([]);
}

/** The same drawing, give or take a pixel of antialiasing at its edge */
function expectSameDrawing(a: Framing, b: Framing) {
    expect(a.drawn && b.drawn).not.toBeNull();
    for (const key of ['left', 'right', 'top', 'bottom'] as const) expect(Math.abs(a.drawn![key] - b.drawn![key])).toBeLessThanOrEqual(1);
}

/** The camera's angles around the model once the drag's inertia has run out */
async function angles(page: Page) {
    await page.waitForFunction(() => (window as unknown as { __settle(): boolean }).__settle());
    return page.evaluate(() => (window as unknown as { __angles(): { azimuth: number; polar: number } }).__angles());
}

/** Moves a finger from (x, y) by (dx, dy) in the viewport, through the browser's own touch input, which scrolls the page where it may */
async function swipe(page: Page, x: number, y: number, dx: number, dy: number) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 1; i <= 10; i++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx * i / 10, y: y + dy * i / 10 }] });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
    await page.waitForTimeout(500);
}

/** The page's scroll position once a fling has come to rest */
async function scrollAtRest(page: Page) {
    let last = NaN;
    for (;;) {
        const y = await page.evaluate(() => window.scrollY);
        if (y === last) return y;
        last = y;
        await page.waitForTimeout(300);
    }
}

/** Switches to the next model and waits until it is shown */
async function next(page: Page) {
    const label = await page.locator('#model-label').textContent();
    await page.locator('#model-next').click();
    await page.waitForFunction((last) => !['LOADING...', last].includes(document.getElementById('model-label')!.textContent!), label);
}

/** Steps from the first model to the one named `label` */
async function show(page: Page, label: string) {
    const steps = MODELS.findIndex((def) => def.label === label);
    expect(steps).toBeGreaterThanOrEqual(0);
    for (let k = 0; k < steps; k++) await next(page);
    expect(await page.locator('#model-label').textContent()).toBe(label);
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
    const server = startHomeTestServer();
    const browser = await chromium.launch({ args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
    try {
        await run(await open(browser, server.url.href, { viewport, ...options }));
    } finally {
        await browser.close();
        await server.stop(true);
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
        // A model narrow enough to stand between the sidebars at 769px, where the desktop
        // layout frames a model by the height alone and the wide ones reach under them
        await show(page, 'GAME BOY COLOR');
        const mobile = await framing(page);
        expect(mobile.offsetY).not.toBeNull();
        expectInRoom(mobile);
        await page.setViewportSize({ width: 769, height: 1024 });
        await page.waitForTimeout(300);
        const desktop = await framing(page);
        // Framed by frameView for the virtual screen above the spec window, which stands in it
        // over the 40px band: the view rises by half of what the window takes, unzoomed on a
        // screen this tall, and the model keeps clear of the window
        expect(desktop.offsetY).toBeGreaterThan(0);
        expect(desktop.offsetY!).toBeCloseTo((desktop.box.height - 40 - (desktop.specTop - SPEC_GAP)) / 2, 6);
        expect(desktop.zoom).toBe(1);
        expect(desktop.box.height).toBe(1024);
        expectInRoom(desktop);
        expect(desktop.drawn!.bottom).toBeLessThanOrEqual(desktop.specTop - SPEC_GAP);
        await page.setViewportSize({ width: 768, height: 1024 });
        await page.waitForTimeout(300);
        const back = await framing(page);
        expect(back.zoom).toBeCloseTo(mobile.zoom, 6);
        expect(back.offsetY!).toBeCloseTo(mobile.offsetY!, 6);
        expectSameDrawing(mobile, back);
    });
}, 60_000);

test('on the desktop layout the keyboard keeps clear of the sidebars where they leave it little room, and back as it was across 768px; with room enough, the height alone frames it', async () => {
    await withPage({ width: 768, height: 1024 }, {}, async (page) => {
        expect(await page.locator('#model-label').textContent()).toBe('OMNIS KEYBOARD');
        const mobile = await framing(page);
        expect(mobile.offsetY).not.toBeNull();
        expectInRoom(mobile);
        /** The view the virtual screen's frame alone gives (frameView, as for the consoles) */
        const byHeight = (f: Framing) => frameView(f.box.height, f.room.top, f.specTop - SPEC_GAP);
        // The user's own polar angle, before the keyboard's lookUp: as the camera stands, not dragged
        const own = new THREE.Spherical().setFromVector3(new THREE.Vector3(...CAMERA.desktop.position)).phi;
        for (const [width, height] of [[769, 1024], [768, 1024], [769, 800], [1001, 700]] as const) {
            await page.setViewportSize({ width, height });
            await page.waitForTimeout(300);
            const shown = await framing(page);
            expectInRoom(shown);
            if (width === 768) {
                // Back as it was before 769px
                expect(shown.zoom).toBeCloseTo(mobile.zoom, 6);
                expect(shown.offsetY!).toBeCloseTo(mobile.offsetY!, 6);
                expectSameDrawing(mobile, shown);
                continue;
            }
            // Smaller than the height alone would make it, in the same place: the view centered on the frame above the spec window
            const frame = byHeight(shown);
            expect(shown.zoom).toBeLessThan(frame.zoom - 0.05);
            expect(shown.offsetY!).toBeCloseTo(-frame.shift, 6);
            // Through a whole turn as shown, ROOM.gap clear of the sidebars, and turned up or down as far as it goes,
            // ROOM.edge, give or take the pixel of the edge lines and their antialiasing past the vertices
            const views = Array.from({ length: 24 }, (_, k) => k * 15 * Math.PI / 180).flatMap((theta, k) => [
                { theta, phi: own, gap: ROOM.gap - 1 },
                ...(k % 2 ? [] : [{ theta, phi: POLAR.min, gap: ROOM.edge - 1 }, { theta, phi: POLAR.max, gap: ROOM.edge - 1 }]),
            ]);
            const shots = await page.evaluate((views) => views.map(({ theta, phi }) => {
                const probe = window as unknown as { __orbit(theta: number, phi: number): void; __framing(): Framing };
                probe.__orbit(theta, phi);
                return probe.__framing();
            }), views);
            const near = shots.flatMap(({ drawn, room }, k) => {
                const sides = { left: drawn!.left - room.left, right: room.right - drawn!.right };
                return Object.entries(sides).filter(([, gap]) => gap < views[k]!.gap).map(([side, gap]) => `${width}×${height} at ${views[k]!.theta.toFixed(2)}, ${views[k]!.phi.toFixed(2)}: ${side} ${gap}px clear`);
            });
            expect(near).toEqual([]);
            // As large as the sidebars let it be: its widest turn as shown comes within a few px of ROOM.gap
            const closest = Math.min(...shots.filter((_, k) => views[k]!.phi === own).flatMap(({ drawn, room }) => [drawn!.left - room.left, room.right - drawn!.right]));
            expect(closest).toBeLessThan(ROOM.gap + 4);
            await page.evaluate((own) => (window as unknown as { __orbit(theta: number, phi: number): void }).__orbit(0, own), own);
        }
        // Where the sidebars leave it room, as large as before: the frame alone frames it
        for (const [width, height] of [[1280, 720], [1440, 900], [1920, 1080], [2560, 1600]] as const) {
            await page.setViewportSize({ width, height });
            await page.waitForTimeout(300);
            const wide = await framing(page);
            expectInRoom(wide);
            const frame = byHeight(wide);
            expect([width, height, wide.zoom]).toEqual([width, height, expect.closeTo(frame.zoom, 6)]);
            expect(wide.offsetY!).toBeCloseTo(-frame.shift, 6);
        }
    });
}, 240_000);

test('held sideways, wider than 768px, a phone shows every model between the header, the spec window over the model name and the sidebars, turned and tilted', async () => {
    await withPage({ width: 844, height: 390 }, phone, async (page) => {
        for (let k = 0; k < MODELS.length; k++) {
            if (k > 0) await next(page);
            expect(await page.locator('#model-label').textContent()).toBe(MODELS[k]!.label);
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

test('at 2x, turned 60° to 90° either way and tilted as far as it goes, the 3DS keeps 1px clear of the header and the bottom edge at either end of its bob', async () => {
    await withPage({ width: 375, height: 667 }, { ...phone, deviceScaleFactor: 2 }, async (page) => {
        await show(page, 'NINTENDO 3DS');
        await framing(page);
        // Looking up at the top of the bob, where its near top corners rise most (75° in review),
        // and looking down at the bottom of it
        const views = [60, 65, 70, 75, 80, 85, 90].flatMap((deg) => [1, -1].flatMap((side) => [
            { theta: side * deg * Math.PI / 180, phi: POLAR.max, bob: FLOAT.bob },
            { theta: side * deg * Math.PI / 180, phi: POLAR.min, bob: -FLOAT.bob },
        ]));
        const shots = await page.evaluate((views) => views.map(({ theta, phi, bob }) => {
            const probe = window as unknown as { __orbit(theta: number, phi: number): void; __framing(bob: number): Framing };
            probe.__orbit(theta, phi);
            return probe.__framing(bob);
        }), views);
        for (const shot of shots) expectInRoom(shot);
    });
}, 120_000);

for (const [width, height] of [[375, 667], [390, 844]] as const) {
    test(`at ${width}×${height}, a finger moving up the model scrolls the page, one moving across turns the model without tilting it, and the mouse still tilts it`, async () => {
        await withPage({ width, height }, phone, async (page) => {
            const start = await angles(page);
            const box = (await page.locator('#three-canvas').boundingBox())!;
            // Up from the middle of the model, at the top of the page
            await swipe(page, box.width / 2, box.height / 2, 0, -200);
            expect(await scrollAtRest(page)).toBeGreaterThan(100);
            const scrolled = await angles(page);
            expect(scrolled.azimuth).toBeCloseTo(start.azimuth, 6);
            expect(scrolled.polar).toBeCloseTo(start.polar, 6);
            // Across, a little slanted
            await page.evaluate(() => window.scrollTo(0, 0));
            expect(await scrollAtRest(page)).toBe(0);
            await swipe(page, box.width * 0.75, box.height / 2, -box.width / 2, 30);
            expect(await scrollAtRest(page)).toBe(0);
            const turned = await angles(page);
            expect(Math.abs(turned.azimuth - start.azimuth)).toBeGreaterThan(0.3);
            expect(turned.polar).toBeCloseTo(start.polar, 6);
            // The mouse turns and tilts as before
            await drag(page, 0, -box.height / 4);
            expect(Math.abs((await angles(page)).polar - start.polar)).toBeGreaterThan(0.1);
        });
    }, 60_000);
}
