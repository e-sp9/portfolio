import { expect, test } from 'bun:test';
import { chromium } from '@playwright/test';
import { startDevServer } from './dev-server';
import { MODELS } from './models';

test('model switch buttons extend their hit area on a wide touch viewport only', async () => {
    const server = await startDevServer(['bun', './index.ts'], 3198);
    const browser = await chromium.launch();
    try {
        for (const touch of [true, false]) {
            const page = await browser.newPage({
                viewport: { width: 844, height: 390 },
                hasTouch: touch,
                isMobile: touch,
                javaScriptEnabled: false,
            });
            await page.route(url => url.origin !== server.url, route => route.abort());
            await page.goto(server.url);
            expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(touch);
            for (const id of ['model-prev', 'model-next']) {
                const { width, height, hitHeight } = await page.locator(`#${id}`).evaluate(button => {
                    const { left, top, bottom, width, height } = button.getBoundingClientRect();
                    let hitHeight = 0;
                    for (let y = Math.floor(top) - 14; y < bottom + 14; y++) {
                        if (document.elementFromPoint(left + width / 2, y) === button) hitHeight++;
                    }
                    return { width, height, hitHeight };
                });
                expect({ width, height, hitHeight }).toEqual({ width: 30, height: 30, hitHeight: touch ? 44 : 30 });
            }
            await page.close();
        }
    } finally {
        await browser.close();
        await server.stop();
    }
}, 30_000);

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
