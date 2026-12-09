import { expect, test } from 'bun:test';
import { chromium, type Page } from '@playwright/test';
import { instrumentHomeScript, startHomeTestServer } from './home-test-server';
import { MODELS } from './models';

interface Pose {
    x: number;
    scale: number;
    id: number;
    edge: number;
}
interface MotionProbe {
    sample(time: number): { poses: Record<string, Pose>; renders: number; lookUp: number };
    cached(label: string): boolean;
}

// Give the page a manual render clock so the assertions can see the first frame and
// interrupt a transition at the same instant under hardware and software WebGL.
const probe = `window.__motion = {
    sample: time => {
        animate(time, 0);
        return {
            poses: typeof visibleModels === 'undefined'
                ? (model ? { [shown.label]: { x: model.position.x, scale: model.scale.x / targetScale } } : {})
                : Object.fromEntries(Array.from(visibleModels.keys(), entry => [entry.def.label, {
                    x: entry.root.position.x - entry.centerX,
                    scale: entry.root.scale.x / entry.scale,
                    id: entry.root.id,
                    edge: entry.edgeMaterial.color.getHex(),
                }])),
            renders: window.__renders || 0,
            lookUp,
        };
    },
    cached: label => typeof modelCache !== 'undefined'
        && Array.from(modelCache.keys()).some(def => def.label === label),
};
function animate(t, delta) {`;

async function withHome(reducedMotion: 'reduce' | 'no-preference', run: (page: Page) => Promise<void>) {
    const server = startHomeTestServer();
    try {
        await using browser = await chromium.launch({
            args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
        });
        const page = await browser.newPage({ reducedMotion });
        await page.route(url => url.origin !== server.url.origin, route => route.abort());
        await instrumentHomeScript(page, server.url.origin, script => script
            .replace('function animate(t, delta) {', probe)
            .replace('createRenderLoop(animate)', 'createRenderLoop(() => {})')
            .replace('\n  renderer.render(scene, camera);',
                '\n  window.__renders = (window.__renders || 0) + 1; renderer.render(scene, camera);'));
        await page.goto(server.url.href);
        await waitForModel(page, 0);
        await run(page);
    } finally {
        await server.stop(true);
    }
}

const waitForModel = (page: Page, index: number) =>
    page.locator('#model-label').filter({ hasText: MODELS[index]!.label }).waitFor({ timeout: 15_000 });
const sample = (page: Page, time: number) =>
    page.evaluate(time => (window as unknown as { __motion: MotionProbe }).__motion.sample(time), time);
const press = (page: Page, direction: 'prev' | 'next') => page.locator(`#model-${direction}`).dispatchEvent('click');

test('next and previous slide with EaseOutQuint and reverse from the visible poses', async () => {
    await withHome('no-preference', async page => {
        const [first, second] = MODELS.map(def => def.label) as [string, string, ...string[]];
        const startup = await sample(page, 0);
        const initial = (await sample(page, 0.36)).poses[first]!;
        await press(page, 'next');
        await waitForModel(page, 1);
        const start = await sample(page, 1);
        expect(start.poses[second]!.x).toBeCloseTo(0.65, 12);
        expect(startup.poses[first]!.scale).toBeCloseTo(0.85, 12);
        expect(start.poses[first]!.scale).toBeCloseTo(1, 12);

        const elapsed = 0.07;
        const eased = 1 - (1 - elapsed / 0.35) ** 5;
        const midpoint = await sample(page, 1 + elapsed);
        expect(midpoint.poses[first]!.x).toBeCloseTo(-0.65 * eased, 12);
        expect(midpoint.poses[first]!.scale).toBeCloseTo(1 - eased, 12);
        expect(midpoint.poses[second]!.x).toBeCloseTo(0.65 * (1 - eased), 12);
        expect(midpoint.poses[second]!.scale).toBeCloseTo(0.85 + 0.15 * eased, 12);
        expect(midpoint.lookUp).toBeCloseTo(MODELS[1]!.lookUp! * eased, 12);

        await press(page, 'prev');
        await waitForModel(page, 0);
        expect((await sample(page, 1 + elapsed)).poses).toEqual(midpoint.poses);
        const reversing = await sample(page, 1.14);
        expect(reversing.poses[first]!.x).toBeGreaterThan(midpoint.poses[first]!.x);
        expect(reversing.poses[first]!.x).toBeLessThan(0);
        expect(reversing.poses[second]!.x).toBeGreaterThan(midpoint.poses[second]!.x);
        expect((await sample(page, 1.43)).poses).toEqual({ [first]: initial });
        expect((await sample(page, 1.80)).poses).toEqual({ [first]: initial });

        await press(page, 'prev');
        await waitForModel(page, MODELS.length - 1);
        const previous = MODELS.at(-1)!.label;
        expect((await sample(page, 2)).poses[previous]!.x).toBeCloseTo(-0.65, 12);
        expect((await sample(page, 2.36)).poses[previous]).toMatchObject({ x: 0, scale: 1 });
    });
}, 60_000);

test('pending model loads can be overtaken and reused without another request', async () => {
    await withHome('reduce', async page => {
        const first = MODELS[0]!.label;
        const second = MODELS[1]!.label;
        const third = MODELS[2]!.label;
        const requests: string[] = [];
        page.on('request', req => {
            const path = new URL(req.url()).pathname;
            if (path.endsWith('.glb')) requests.push(path);
        });

        const gate = Promise.withResolvers<void>();
        const loading = page.waitForRequest('**' + MODELS[1]!.path);
        await page.route('**' + MODELS[1]!.path, async route => {
            await gate.promise;
            await route.continue();
        });
        try {
            await press(page, 'next');
            await loading;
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
            expect(loaded.poses[second]).toMatchObject({ x: 0, scale: 1, edge: 0x222222 });
            expect(loaded.lookUp).toBe(MODELS[1]!.lookUp!);
            expect(loaded.renders).toBe(settled.renders + 1);
            expect((await sample(page, 4)).renders).toBe(loaded.renders);
            await press(page, 'prev');
            expect((await sample(page, 5)).poses[first]).toMatchObject({ x: 0, scale: 1 });
            await page.locator('#theme-toggle').dispatchEvent('click');
            await press(page, 'next');
            expect((await sample(page, 6)).poses[second]).toMatchObject({ ...loaded.poses[second], edge: 0xaaaaaa });
            expect(requests).toEqual([MODELS[1]!.path, MODELS[2]!.path]);
        } finally {
            gate.resolve();
        }
    });
}, 60_000);
