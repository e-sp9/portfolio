import { chromium, expect, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, test } from 'bun:test';
import { startDevServer, type DevServer } from './dev-server';
import { MODELS } from './models';

type Finger = { x: number; y: number; id: number };
/** Where the fingers are, frame by frame; a number waits that many milliseconds */
type Gesture = (Finger[] | number)[];

// Exposes main.ts's controls: the camera's angle around the model once the inertia of a turn
// has run out, as animate() would let it
const PROBE = `function handleResize() { window.__azimuth = () => {
    for (let i = 0; i < 400; i++) controls.update();
    return controls.getAzimuthalAngle();
};`;

let server: DevServer;
let browser: Browser;

beforeAll(async () => {
    server = await startDevServer(['bun', './index.ts'], 3194);
    browser = await chromium.launch({
        channel: 'chromium',
        args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    });
}, 20_000);

afterAll(async () => {
    await browser?.close();
    await server?.stop();
});

async function openHome(viewport: { width: number; height: number }) {
    const page = await browser.newPage({ viewport, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
    await page.route(url => url.origin !== server.url, route => route.abort());
    await page.route(url => url.origin === server.url && url.pathname.endsWith('.js'), async route => {
        const response = await route.fetch();
        await route.fulfill({ response, body: (await response.text()).replace('function handleResize() {', PROBE) });
    });
    await page.goto(server.url);
    await page.locator('#model-label').filter({ hasText: MODELS[0]!.label }).waitFor();
    const box = (await page.locator('#three-canvas').boundingBox())!;
    return { page, x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Moves the fingers through the browser's own touch input, which zooms the page for a pinch; every finger lands on the model */
async function touch(page: Page, gesture: Gesture) {
    const canvas = page.locator('#three-canvas');
    const cdp = await page.context().newCDPSession(page);
    let down: Finger[] = [];
    for (const frame of gesture) {
        if (typeof frame === 'number') {
            await page.waitForTimeout(frame);
            continue;
        }
        const landing = frame.filter(finger => !down.some(({ id }) => id === finger.id));
        if (landing.length) {
            expect(await canvas.evaluate((canvas, fingers) =>
                fingers.every(({ x, y }) => document.elementFromPoint(x, y) === canvas), landing)).toBe(true);
        }
        await cdp.send('Input.dispatchTouchEvent', { type: landing.length ? 'touchStart' : 'touchMove', touchPoints: frame });
        down = frame;
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
}

const scale = (page: Page) => page.evaluate(() => window.visualViewport!.scale);
const azimuth = (page: Page) => page.evaluate(() => (window as unknown as { __azimuth(): number }).__azimuth());
const frames = (count: number, frame: (i: number) => Finger[]) => Array.from({ length: count }, (_, i) => frame(i));

// Two fingers 40px apart around (x, y), as a pinch starts
const PINCHES: Record<string, (x: number, y: number) => Gesture> = {
    'both fingers spread': (x, y) => [
        [{ x: x - 20, y, id: 0 }, { x: x + 20, y, id: 1 }],
        ...frames(10, i => [{ x: x - 30 - 10 * i, y, id: 0 }, { x: x + 30 + 10 * i, y, id: 1 }]),
    ],
    'one finger stays and the other moves away': (x, y) => [
        [{ x: x - 20, y, id: 0 }, { x: x + 20, y, id: 1 }],
        ...frames(12, i => [{ x: x - 20, y, id: 0 }, { x: x + 30 + 10 * i, y, id: 1 }]),
    ],
    'the second finger lands 300ms after the first': (x, y) => [
        [{ x: x - 20, y, id: 0 }],
        300,
        [{ x: x - 20, y, id: 0 }, { x: x + 20, y, id: 1 }],
        ...frames(10, i => [{ x: x - 30 - 10 * i, y, id: 0 }, { x: x + 30 + 10 * i, y, id: 1 }]),
    ],
};

test('at 390×844, a two-finger spread starting on the model zooms the page', async () => {
    const { page, x, y } = await openHome({ width: 390, height: 844 });
    try {
        expect(await scale(page)).toBe(1);
        await touch(page, PINCHES['both fingers spread']!(x, y));
        await expect.poll(() => scale(page)).toBeGreaterThan(1);
    } finally {
        await page.close();
    }
}, 60_000);

// OrbitControls kept turning with the first finger when the second landed, and swung the model
// to the fingers' midpoint on their first move (12–15° for these spreads)
for (const [width, height] of [[375, 667], [390, 844]] as const) {
    for (const [name, pinch] of Object.entries(PINCHES)) {
        test(`at ${width}×${height}, a pinch starting on the model zooms the page without turning the model: ${name}`, async () => {
            const { page, x, y } = await openHome({ width, height });
            try {
                const before = await azimuth(page);
                await touch(page, pinch(x, y));
                await expect.poll(() => scale(page)).toBeGreaterThan(1);
                expect(await azimuth(page)).toBeCloseTo(before, 6);
            } finally {
                await page.close();
            }
        }, 60_000);
    }
}
