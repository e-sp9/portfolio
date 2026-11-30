import { expect, test } from 'bun:test';
import { chromium } from '@playwright/test';
import { startDevServer } from './dev-server';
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
    const server = await startDevServer(['bun', './index.ts'], 3198);
    const browser = await chromium.launch({
        args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    });
    try {
        for (const viewport of VIEWPORTS) {
            for (const touch of [true, false]) {
                const measure = async (javaScriptEnabled: boolean, ids: string[]) => {
                    const page = await browser.newPage({ viewport, hasTouch: touch, isMobile: touch, javaScriptEnabled });
                    await page.route(url => url.origin !== server.url, route => route.abort());
                    await page.route('**/*.css', route => route.fulfill({ contentType: 'text/css', body: css }));
                    // With scripts on, the first model fails to load, which shows the retry button
                    await page.route('**' + MODELS[0]!.path, route => route.abort());
                    await page.goto(server.url);
                    if (javaScriptEnabled) await page.locator('#model-label').filter({ hasText: 'MODEL LOAD FAILED' }).waitFor();
                    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(touch);
                    const areas = [];
                    for (const id of ids) areas.push({ id, ...await page.locator(`#${id}`).evaluate(hitArea) });
                    await page.close();
                    return areas;
                };
                const areas = [
                    ...await measure(false, ['model-prev', 'model-next']),
                    ...await measure(true, ['model-retry']),
                ];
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
        await browser.close();
        await server.stop();
    }
}, 120_000);

test('failed switches preserve the displayed selection and allow switching and wraparound', async () => {
    const server = await startDevServer(['bun', 'run', 'dev'], 3199);
    const browser = await chromium.launch({
        args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    });
    try {
        const page = await browser.newPage();
        await page.goto(server.url, { waitUntil: 'networkidle' });
        const label = page.locator('#model-label');
        const count = page.locator('#model-count');
        const expectSelection = async (index: number) => {
            await label.filter({ hasText: MODELS[index]!.label }).waitFor();
            expect(await label.textContent()).toBe(MODELS[index]!.label);
            expect(await count.textContent()).toBe(`${index + 1}/${MODELS.length}`);
        };
        await expectSelection(0);
        await page.route('**' + MODELS[1]!.path, route => route.abort(), { times: 1 });
        const failure = page.waitForEvent('requestfailed', request => request.url().endsWith(MODELS[1]!.path));
        await page.locator('#model-next').click();
        await failure;
        await page.waitForFunction(() => !document.querySelector('#model-label')?.classList.contains('loading'));
        expect(await label.textContent()).toBe(MODELS[0]!.label);
        expect(await count.textContent()).toBe(`1/${MODELS.length}`);
        await page.locator('#model-next').click();
        await expectSelection(1);
        await page.locator('#model-prev').click();
        await expectSelection(0);
        await page.locator('#model-prev').click();
        await expectSelection(MODELS.length - 1);
        await page.locator('#model-next').click();
        await expectSelection(0);
    } finally {
        await browser.close();
        await server.stop();
    }
}, 60_000);
