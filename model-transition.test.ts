import { expect, test } from 'bun:test';
import { chromium, type BrowserContextOptions, type Page } from '@playwright/test';
import { LINEUP, instrumentHomeScript, startHomeTestServer } from './home-test-server';
import { ROOM } from './view';

interface Pose {
    x: number;
    z: number;
    scale: number;
    id: number;
    edge: number;
}
interface Framing {
    zoom: number;
    offsetY: number | null;
}
/** The frame's framing, and the model's drawn width and how far it keeps from either sidebar, in CSS px */
interface Drawn extends Framing {
    width: number;
    left: number;
    right: number;
}
interface MotionProbe {
    sample(time: number): {
        poses: Record<string, Pose>;
        framing: Framing;
        renders: number;
        lookUp: number;
    };
    drawn(time: number): Drawn;
    cached(label: string): boolean;
    framing(): Framing;
    reducesMotion(): boolean;
}

// Give the page a manual render clock so the assertions can see the first frame and
// interrupt a transition at the same instant under hardware and software WebGL.
const probe = `const restingPositions = new WeakMap();
window.__motion = {
    sample: time => {
        animate(time, 0);
        return {
            poses: Object.fromEntries(Array.from(modelCache.values())
                .filter(entry => entry.root.parent === scene)
                .map(({ def, root, scale, edgeMaterial }) => [def.label, {
                    x: root.position.x - restingPositions.get(root).x,
                    z: root.position.z - restingPositions.get(root).z,
                    scale: root.scale.x / scale,
                    id: root.id,
                    edge: edgeMaterial.color.getHex(),
                }])),
            framing: window.__motion.framing(),
            renders: window.__renders || 0,
            lookUp,
        };
    },
    drawn: time => {
        animate(time, 0);
        // Read back in the same task as the frame was drawn
        const c = renderer.domElement, box = c.getBoundingClientRect();
        const o = document.createElement('canvas');
        o.width = c.width;
        o.height = c.height;
        const g = o.getContext('2d');
        g.drawImage(c, 0, 0);
        const d = g.getImageData(0, 0, c.width, c.height).data;
        let x0 = c.width, x1 = -1;
        for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
            if (d[(y * c.width + x) * 4 + 3] > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; }
        }
        const px = box.width / c.width, edge = id => document.getElementById(id).getBoundingClientRect();
        return {
            ...window.__motion.framing(),
            width: (x1 + 1 - x0) * px,
            left: box.left + x0 * px - edge('sidebar-l').right,
            right: edge('sidebar-r').left - box.left - (x1 + 1) * px,
        };
    },
    cached: label => Array.from(modelCache.keys()).some(def => def.label === label),
    framing: () => ({ zoom: camera.zoom, offsetY: camera.view?.enabled ? camera.view.offsetY : null }),
    reducesMotion: () => reducedMotion,
};
function animate(t, delta) {`;

async function withHome(options: BrowserContextOptions, run: (page: Page) => Promise<void>) {
    const server = startHomeTestServer();
    try {
        await using browser = await chromium.launch({
            args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
        });
        const page = await browser.newPage(options);
        await page.route(url => url.origin !== server.url.origin, route => route.abort());
        await instrumentHomeScript(page, server.url.origin, script => script
            .replace('const scale = placeModel(root, def);',
                'const scale = placeModel(root, def); restingPositions.set(root, root.position.clone());')
            .replace('function animate(t, delta) {', probe)
            .replace('createRenderLoop(animate)', 'createRenderLoop(() => {})')
            .replace('\n  renderer.render(scene, camera);',
                '\n  window.__renders = (window.__renders || 0) + 1; renderer.render(scene, camera);'), LINEUP);
        await page.goto(server.url.href);
        await waitForModel(page, 0);
        await run(page);
    } finally {
        await server.stop(true);
    }
}

/** The camera angles of the first two models: the keyboard is seen from above, the next from below */
const [firstLookUp, secondLookUp] = LINEUP.map(def => def.lookUp ?? 0) as [number, number, ...number[]];

const waitForModel = (page: Page, index: number) =>
    page.locator('#model-label').filter({ hasText: LINEUP[index]!.label }).waitFor({ timeout: 15_000 });
const sample = (page: Page, time: number) =>
    page.evaluate(time => (window as unknown as { __motion: MotionProbe }).__motion.sample(time), time);
const press = (page: Page, direction: 'prev' | 'next') => page.locator(`#model-${direction}`).dispatchEvent('click');

test('next and previous replace the visible model with a centered 350ms EaseOutQuint entrance', async () => {
    await withHome({ reducedMotion: 'no-preference' }, async page => {
        const [first, second] = LINEUP.map(def => def.label) as [string, string, ...string[]];
        expect((await sample(page, 0)).poses[first]).toMatchObject({ x: 0, z: 0, scale: 0.85 });
        const initial = (await sample(page, 0.36)).poses[first]!;
        await press(page, 'next');
        await waitForModel(page, 1);
        const start = await sample(page, 1);
        // The stand-ins' scales come out within a rounding of 85% and 100%
        expect(start.poses).toEqual({ [second]: expect.objectContaining({ x: 0, z: 0, scale: expect.closeTo(0.85, 12) }) });

        const elapsed = 0.07;
        const eased = 1 - (1 - elapsed / 0.35) ** 5;
        const midpoint = await sample(page, 1 + elapsed);
        expect(midpoint.poses).toEqual({ [second]: expect.objectContaining({ x: 0, z: 0 }) });
        expect(midpoint.poses[second]!.scale).toBeCloseTo(0.85 + 0.15 * eased, 12);
        // From the first model's angle toward the second's, with the scale
        expect(firstLookUp).not.toBe(secondLookUp);
        expect(midpoint.lookUp).toBeCloseTo(firstLookUp + (secondLookUp - firstLookUp) * eased, 12);

        await press(page, 'prev');
        await waitForModel(page, 0);
        const restart = await sample(page, 1 + elapsed);
        expect(restart.poses).toEqual({ [first]: { ...initial, scale: 0.85 } });
        expect(restart.lookUp).toBe(midpoint.lookUp);
        const reversing = await sample(page, 1.14);
        expect(reversing.poses).toEqual({ [first]: expect.objectContaining({ x: 0, z: 0, id: initial.id }) });
        expect(reversing.poses[first]!.scale).toBeCloseTo(0.85 + 0.15 * eased, 12);
        expect(reversing.lookUp).toBeCloseTo(midpoint.lookUp + (firstLookUp - midpoint.lookUp) * eased, 12);
        expect((await sample(page, 1.40)).poses[first]!.scale).toBeLessThan(1);
        expect((await sample(page, 1.43)).poses).toEqual({ [first]: initial });
        expect((await sample(page, 1.80)).poses).toEqual({ [first]: initial });

        await press(page, 'prev');
        await waitForModel(page, LINEUP.length - 1);
        const previous = LINEUP.at(-1)!.label;
        expect((await sample(page, 2)).poses[previous]).toMatchObject({ x: 0, z: 0, scale: expect.closeTo(0.85, 12) });
        expect((await sample(page, 2.35)).poses[previous]).toMatchObject({ x: 0, z: 0, scale: expect.closeTo(1, 12) });
    });
}, 60_000);

test('pending model loads can be overtaken and reused without another request', async () => {
    await withHome({ reducedMotion: 'reduce' }, async page => {
        const first = LINEUP[0]!.label;
        const second = LINEUP[1]!.label;
        const third = LINEUP[2]!.label;
        const requests: string[] = [];
        page.on('request', req => {
            const { pathname, search } = new URL(req.url());
            if (pathname.endsWith('.glb')) requests.push(pathname + search);
        });

        const gate = Promise.withResolvers<void>();
        const loading = page.waitForRequest('**' + LINEUP[1]!.path);
        await page.route('**' + LINEUP[1]!.path, async route => {
            await gate.promise;
            await route.continue();
        });
        try {
            await press(page, 'next');
            await loading;
            expect(Object.keys((await sample(page, 0)).poses)).toEqual([first]);
            await press(page, 'prev');
            expect(await page.locator('#model-label').textContent()).toBe(first);
            await press(page, 'next');
            await press(page, 'next');
            await waitForModel(page, 2);
            expect((await sample(page, 0)).poses[third]).toMatchObject({ x: 0, scale: 1 });

            gate.resolve();
            await page.waitForFunction(label =>
                (window as unknown as { __motion: MotionProbe }).__motion.cached(label), second, { timeout: 15_000 });
            expect(await page.locator('#model-label').textContent()).toBe(third);
            const settled = await sample(page, 1);
            expect(Object.keys(settled.poses)).toEqual([third]);
            expect((await sample(page, 2)).renders).toBe(settled.renders);

            await press(page, 'prev');
            await waitForModel(page, 1);
            const loaded = await sample(page, 3);
            expect(loaded.poses[second]).toMatchObject({ x: 0, scale: 1, edge: 0x111111 });
            expect(loaded.lookUp).toBe(secondLookUp);
            expect(loaded.renders).toBe(settled.renders + 1);
            expect((await sample(page, 4)).renders).toBe(loaded.renders);
            await press(page, 'prev');
            expect((await sample(page, 5)).poses[first]).toMatchObject({ x: 0, scale: 1 });
            await page.locator('#theme-toggle').dispatchEvent('click');
            await press(page, 'next');
            expect((await sample(page, 6)).poses[second]).toMatchObject({ ...loaded.poses[second], edge: 0xffffff });
            expect(requests).toEqual([LINEUP[1]!.path, LINEUP[2]!.path]);
            for (let index = 2; index < LINEUP.length; index++) {
                await press(page, 'next');
                await waitForModel(page, index);
            }
            const expectedRequests = LINEUP.slice(1).map(def => def.path);
            expect(requests).toEqual(expectedRequests);
            for (let index = 0; index < LINEUP.length; index++) {
                await press(page, 'next');
                await waitForModel(page, index);
            }
            expect(requests).toEqual(expectedRequests);
        } finally {
            gate.resolve();
        }
    });
}, 60_000);

test('mobile framing eases from the current projection and lands at the new model’s fit', async () => {
    await withHome({ viewport: { width: 375, height: 812 }, reducedMotion: 'no-preference' }, async page => {
        // The keyboard, then a model with a smaller fit and a different camera angle
        const first = (await sample(page, 0)).framing;
        expect(first.zoom).toBeGreaterThan(0);
        expect(first.offsetY).toBeGreaterThan(0);
        expect((await sample(page, 0.36)).framing).toEqual(first);

        await press(page, 'next');
        await waitForModel(page, 1);
        expect((await sample(page, 1)).framing).toEqual(first);
        const middle = (await sample(page, 1.07)).framing;
        const eased = 1 - (1 - 0.07 / 0.35) ** 5;

        await press(page, 'prev');
        expect((await sample(page, 1.07)).framing).toEqual({ ...middle, zoom: first.zoom });
        const reversing = (await sample(page, 1.14)).framing;
        expect(reversing.zoom).toBeCloseTo(first.zoom, 12);
        expect(reversing.offsetY).toBeCloseTo(middle.offsetY! + (first.offsetY! - middle.offsetY!) * eased, 12);
        expect((await sample(page, 1.43)).framing).toEqual(first);

        await press(page, 'next');
        expect((await sample(page, 2)).framing).toEqual(first);
        expect((await sample(page, 2.07)).framing.zoom).toBeCloseTo(middle.zoom, 12);
        // The second model's own framing, as when the page opens on it
        const settled = (await sample(page, 2.36)).framing;
        expect(settled.zoom).toBeGreaterThan(first.zoom);
        expect(settled.offsetY).not.toBe(first.offsetY);
        expect(middle.zoom).toBeCloseTo(first.zoom + (settled.zoom - first.zoom) * eased, 12);
        expect(middle.offsetY).toBeCloseTo(first.offsetY! + (settled.offsetY! - first.offsetY!) * eased, 12);

        await press(page, 'prev');
        expect((await sample(page, 3)).framing).toEqual({ ...settled, zoom: first.zoom });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.waitForFunction(() =>
            (window as unknown as { __motion: MotionProbe }).__motion.reducesMotion());
        expect((await sample(page, 3)).framing).toEqual(first);
        await press(page, 'next');
        expect((await sample(page, 3)).framing).toEqual(settled);

        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await page.waitForFunction(() =>
            !(window as unknown as { __motion: MotionProbe }).__motion.reducesMotion());
        await press(page, 'prev');
        const beforeResize = (await sample(page, 4)).framing;
        expect(beforeResize).toEqual({ ...settled, zoom: first.zoom });
        await page.setViewportSize({ width: 844, height: 390 });
        await page.waitForFunction(previous => {
            const current = (window as unknown as { __motion: MotionProbe }).__motion.framing();
            return current.zoom !== previous.zoom || current.offsetY !== previous.offsetY;
        }, beforeResize);
        const resized = (await sample(page, 4)).framing;
        expect(resized.offsetY).not.toBeNull();
        expect((await sample(page, 4.36)).framing).toEqual(resized);
        await press(page, 'next');
        expect((await sample(page, 5)).framing).toEqual(resized);
        const lowMiddle = (await sample(page, 5.07)).framing;
        const lowSettled = (await sample(page, 5.35)).framing;
        expect(lowMiddle.zoom).toBeCloseTo(resized.zoom + (lowSettled.zoom - resized.zoom) * eased, 12);
        expect(lowMiddle.offsetY).toBeCloseTo(resized.offsetY! + (lowSettled.offsetY! - resized.offsetY!) * eased, 12);
    });
}, 60_000);

test('on narrow desktop screens the keyboard comes in at its own zoom, clear of the sidebars from its first frame, and the next model eases to the zoom the height gives it', async () => {
    await withHome({ viewport: { width: 769, height: 1024 }, reducedMotion: 'no-preference' }, async page => {
        const eased = 1 - (1 - 0.07 / 0.35) ** 5;
        let t = 0;
        for (const [width, height] of [[769, 1024], [769, 800], [1001, 700]] as const) {
            if (t) {
                const before = (await sample(page, t)).framing;
                await page.setViewportSize({ width, height });
                await page.waitForFunction(previous =>
                    (window as unknown as { __motion: MotionProbe }).__motion.framing().zoom !== previous.zoom, before);
            }
            const first = (await sample(page, t)).framing;
            expect(first.offsetY).not.toBeNull();

            // From the keyboard's zoom up to the one the frame's height gives the next model
            await press(page, 'next');
            await waitForModel(page, 1);
            expect((await sample(page, t + 1)).framing).toEqual(first);
            const middle = (await sample(page, t + 1.07)).framing;
            const settled = (await sample(page, t + 1.36)).framing;
            expect(settled.zoom).toBeGreaterThan(first.zoom);
            // Both the zoom and the offset follow the new model’s silhouette.
            expect(settled.offsetY).not.toBe(first.offsetY);
            expect(middle.zoom).toBeCloseTo(first.zoom + (settled.zoom - first.zoom) * eased, 12);
            expect(middle.offsetY).toBeCloseTo(first.offsetY! + (settled.offsetY! - first.offsetY!) * eased, 12);

            // Back to the keyboard: at its own zoom from the first frame, growing from 85% to its full
            // size as every model comes in, ROOM.gap clear of either sidebar all the way
            await press(page, 'prev');
            await waitForModel(page, 0);
            const frames: Drawn[] = [];
            for (const ms of [0, 70, 175, 350]) frames.push(await page.evaluate(time =>
                (window as unknown as { __motion: MotionProbe }).__motion.drawn(time), t + 2 + ms / 1000));
            const size = `${width}×${height}`;
            for (const [k, frame] of frames.entries()) {
                expect([size, k, frame.zoom]).toEqual([size, k, first.zoom]);
                if (k === 0) expect(frame.offsetY).toBe(settled.offsetY);
                if (k === 3) expect(frame.offsetY).toBeCloseTo(first.offsetY!, 10);
                expect([size, k, frame.left >= ROOM.gap - 1, frame.right >= ROOM.gap - 1]).toEqual([size, k, true, true]);
                if (k) expect([size, k, frame.width > frames[k - 1]!.width]).toEqual([size, k, true]);
            }
            expect(frames[0]!.width).toBeLessThan(0.9 * frames[3]!.width);
            t += 3;
        }
    });
}, 90_000);
