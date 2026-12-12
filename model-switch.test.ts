import { expect, test } from 'bun:test';
import { chromium } from '@playwright/test';
import { LINEUP, instrumentHomeScript, startHomeTestServer } from './home-test-server';
import { MODELS } from './models';

// Where a button takes taps: scans the lines through its center with elementFromPoint.
// Returns its drawn box and the range of points that hit it, with holes counting the
// points missed inside that range.
function hitArea(button: HTMLElement) {
    const { top, left, width, height } = button.getBoundingClientRect();
    const span = (from: number, size: number, hits: (at: number) => boolean) => {
        const at = [];
        for (let i = Math.floor(from) - 14; i < from + size + 14; i++) if (hits(i)) at.push(i);
        return { start: at[0]!, end: at.at(-1)! + 1, holes: at.at(-1)! + 1 - at[0]! - at.length };
    };
    const x = span(left, width, x => document.elementFromPoint(x, top + height / 2) === button);
    const y = span(top, height, y => document.elementFromPoint(left + width / 2, y) === button);
    return {
        box: { top, left, width, height },
        hit: { left: x.start, right: x.end, top: y.start, bottom: y.end, holes: x.holes + y.holes },
        innerHeight,
    };
}

// Around the breakpoints: up to 768px the selector sits in the page below the canvas,
// from 769 to 1000px in a 40px footer, from 1001px in a 72px one.
const VIEWPORTS = [
    { width: 768, height: 900 },
    { width: 769, height: 900 },
    { width: 844, height: 390 },
    { width: 1024, height: 768 },
];

test('model switch buttons take taps over 44px on touch and narrow viewports, and over their box elsewhere', async () => {
    // The dev server sends media queries as written, but the build rewrites some
    // ((width > 768px) became (min-width: 768.001px), true at 768px in Chromium).
    // So the page gets the stylesheet the build makes.
    const built = await Bun.build({ entrypoints: ['./index.html'], minify: true });
    const css = await built.outputs.find(output => output.path.endsWith('.css'))!.text();
    const server = startHomeTestServer();
    try {
        await using browser = await chromium.launch({
            args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
        });
        for (const viewport of VIEWPORTS) {
            for (const touch of [true, false]) {
                const page = await browser.newPage({ viewport, hasTouch: touch, isMobile: touch });
                await page.route(url => url.origin !== server.url.origin, route => route.abort());
                await page.route('**/*.css', route => route.fulfill({ contentType: 'text/css', body: css }));
                // With models to switch between, and the scene not drawn: only the page around it is measured
                await instrumentHomeScript(page, server.url.origin, script => script.replace('createRenderLoop(animate)', 'createRenderLoop(() => {})'), LINEUP);
                // The first model's request is held, then fails
                const failing = Promise.withResolvers<void>();
                await page.route('**' + LINEUP[0]!.path, async route => {
                    await failing.promise;
                    await route.abort();
                });
                const measure = async (ids: string[]) => {
                    const areas = [];
                    for (const id of ids) areas.push({ id, ...await page.locator(`#${id}`).evaluate(hitArea) });
                    return areas;
                };
                await page.goto(server.url.href);
                expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(touch);
                // The arrows show while the first model loads
                await page.locator('#model-label').filter({ hasText: 'LOADING...' }).waitFor();
                const arrows = await measure(['model-prev', 'model-next']);
                // The retry button, once it fails
                failing.resolve();
                await page.locator('#model-label').filter({ hasText: 'MODEL LOAD FAILED' }).waitFor();
                const areas = [...arrows, ...await measure(['model-retry'])];
                await page.close();
                for (const { id, box, hit, innerHeight } of areas) {
                    const where = { viewport: `${viewport.width}x${viewport.height}`, touch, id };
                    // The buttons look the same; the retry button is as wide as its text
                    expect({ ...where, height: box.height, width: box.width })
                        .toEqual({ ...where, height: 30, width: id === 'model-retry' ? box.width : 30 });
                    const spread = touch || viewport.width <= 768;
                    const width = spread ? Math.max(box.width, 44) : box.width;
                    const height = spread ? 44 : box.height;
                    // Centered on the button, and lifted where that would run past the bottom
                    // of the screen. Points on a fractional edge hit, so the edges round outward.
                    const x = box.left + box.width / 2;
                    const y = Math.min(box.top + box.height / 2, innerHeight - height / 2);
                    expect({ ...where, ...hit }).toEqual({
                        ...where,
                        left: Math.floor(x - width / 2),
                        right: Math.ceil(x + width / 2),
                        top: Math.floor(y - height / 2),
                        bottom: Math.ceil(y + height / 2),
                        holes: 0,
                    });
                }
            }
        }
    } finally {
        await server.stop(true);
    }
}, 120_000);

test('failed switches preserve the displayed selection and allow switching and wraparound', async () => {
    const server = startHomeTestServer();
    try {
        await using browser = await chromium.launch({
            args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
        });
        const page = await browser.newPage();
        await instrumentHomeScript(page, server.url.origin, script => script, LINEUP);
        await page.goto(server.url.href, { waitUntil: 'networkidle' });
        const label = page.locator('#model-label');
        const count = page.locator('#model-count');
        const expectSelection = async (index: number) => {
            await label.filter({ hasText: LINEUP[index]!.label }).waitFor();
            expect(await label.textContent()).toBe(LINEUP[index]!.label);
            expect(await count.textContent()).toBe(`${index + 1}/${LINEUP.length}`);
        };
        await expectSelection(0);
        await page.route('**' + LINEUP[1]!.path, route => route.abort(), { times: 1 });
        const failure = page.waitForEvent('requestfailed', request => request.url().endsWith(LINEUP[1]!.path));
        await page.locator('#model-next').click();
        await failure;
        await page.waitForFunction(() => !document.querySelector('#model-label')?.classList.contains('loading'));
        expect(await label.textContent()).toBe(LINEUP[0]!.label);
        expect(await count.textContent()).toBe(`1/${LINEUP.length}`);
        await page.locator('#model-next').click();
        await expectSelection(1);
        await page.locator('#model-prev').click();
        await expectSelection(0);
        await page.locator('#model-prev').click();
        await expectSelection(LINEUP.length - 1);
        await page.locator('#model-next').click();
        await expectSelection(0);
    } finally {
        await server.stop(true);
    }
}, 60_000);

/** Where the selector's parts are, whether they are shown, and what has the focus */
const selector = () => {
    const box = (id: string) => {
        const element = document.getElementById(id)!;
        const r = element.getBoundingClientRect();
        return { visible: element.checkVisibility(), center: r.left + r.width / 2 };
    };
    const active = document.activeElement!;
    return {
        prev: box('model-prev'), next: box('model-next'), count: box('model-count'), retry: box('model-retry'),
        label: box('model-label'), spec: box('model-spec'), middle: document.documentElement.clientWidth / 2,
        focused: active.id, focusVisible: active.matches(':focus-visible'),
    };
};

test('with the one model the page has, the selector shows its name alone over the middle of the page, and RETRY hands the focus to the name', async () => {
    expect(MODELS.length).toBe(1);
    const server = startHomeTestServer();
    try {
        await using browser = await chromium.launch({
            args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
        });
        for (const viewport of [{ width: 375, height: 667 }, { width: 769, height: 1024 }, { width: 1280, height: 720 }]) {
            for (const by of ['keyboard', 'mouse'] as const) {
                const where = `${viewport.width}x${viewport.height} ${by}`;
                const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
                await page.route(url => url.origin !== server.url.origin, route => route.abort());
                // Not shown before the page's script runs either
                let release!: () => void;
                const held = new Promise<void>(resolve => { release = resolve; });
                await page.route('**/*.js', async route => {
                    await held;
                    await route.continue();
                });
                await page.goto(server.url.href, { waitUntil: 'commit' });
                // The page's stylesheet applied (the selector is a flex row only with it)
                await page.waitForFunction(() => {
                    const element = document.getElementById('model-selector');
                    return !!element && getComputedStyle(element).display === 'flex';
                });
                const before = await page.evaluate(selector);
                expect([where, before.prev.visible, before.next.visible, before.count.visible])
                    .toEqual([where, false, false, false]);
                await page.route('**' + MODELS[0]!.path, route => route.abort(), { times: 1 });
                release();
                await page.locator('#model-label').filter({ hasText: 'MODEL LOAD FAILED' }).waitFor();
                expect([where, (await page.evaluate(selector)).retry.visible]).toEqual([where, true]);
                if (by === 'keyboard') {
                    await page.locator('#model-retry').focus();
                    await page.keyboard.press('Enter');
                } else {
                    await page.locator('#model-retry').click();
                }
                await page.locator('#model-label').filter({ hasText: MODELS[0]!.label }).waitFor();
                await page.locator('#model-spec:not(.off)').waitFor();
                const shown = await page.evaluate(selector);
                expect([where, shown.prev.visible, shown.next.visible, shown.count.visible, shown.retry.visible])
                    .toEqual([where, false, false, false, false]);
                // The name and the spec window under it, both over the middle of the page
                expect([where, Math.abs(shown.label.center - shown.middle) < 0.5, Math.abs(shown.spec.center - shown.middle) < 0.5])
                    .toEqual([where, true, true]);
                // The focus is not lost with the button: on the name, which reads the model; its ring
                // shows as the button's did, from the keyboard only
                expect([where, shown.focused, shown.focusVisible]).toEqual([where, 'model-label', by === 'keyboard']);
                // And Tab goes on from there
                await page.keyboard.press('Tab');
                expect([where, await page.evaluate(() => document.activeElement !== document.body)]).toEqual([where, true]);
                await page.close();
            }
        }
    } finally {
        await server.stop(true);
    }
}, 120_000);

test('with models to switch between, the arrows and the count show, and RETRY hands the focus to the next arrow', async () => {
    const server = startHomeTestServer();
    try {
        await using browser = await chromium.launch({
            args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
        });
        for (const by of ['keyboard', 'mouse'] as const) {
            const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' });
            await page.route(url => url.origin !== server.url.origin, route => route.abort());
            await instrumentHomeScript(page, server.url.origin, script => script.replace('createRenderLoop(animate)', 'createRenderLoop(() => {})'), LINEUP);
            await page.route('**' + LINEUP[0]!.path, route => route.abort(), { times: 1 });
            await page.goto(server.url.href);
            await page.locator('#model-label').filter({ hasText: 'MODEL LOAD FAILED' }).waitFor();
            const failed = await page.evaluate(selector);
            expect([by, failed.prev.visible, failed.next.visible, failed.count.visible, failed.retry.visible])
                .toEqual([by, false, false, false, true]);
            if (by === 'keyboard') {
                await page.locator('#model-retry').focus();
                await page.keyboard.press('Enter');
            } else {
                await page.locator('#model-retry').click();
            }
            await page.locator('#model-label').filter({ hasText: LINEUP[0]!.label }).waitFor();
            const shown = await page.evaluate(selector);
            expect([by, shown.prev.visible, shown.next.visible, shown.count.visible, shown.retry.visible])
                .toEqual([by, true, true, true, false]);
            expect(await page.locator('#model-count').textContent()).toBe(`1/${LINEUP.length}`);
            expect([by, shown.focused, shown.focusVisible]).toEqual([by, 'model-next', by === 'keyboard']);
            await page.close();
        }
    } finally {
        await server.stop(true);
    }
}, 60_000);
