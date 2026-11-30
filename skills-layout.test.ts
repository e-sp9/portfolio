import { expect, test } from 'bun:test';
import { chromium } from '@playwright/test';
import { renderHome } from './cms/home';
import { SEED } from './cms/seed';
import { startDevServer } from './dev-server';

test.each([[844, 390], [820, 1180]])('skill names and bars fit the narrow sidebar at %d×%d', async (width, height) => {
    const server = await startDevServer(['bun', './index.ts'], 3196);
    try {
        const browser = await chromium.launch({ args: ['--no-sandbox'] });
        try {
            const page = await browser.newPage({ viewport: { width, height }, javaScriptEnabled: false });
            await page.route('https://**/*', route => route.abort());
            await page.route(`${server.url}/`, async route => {
                const response = await route.fetch();
                await route.fulfill({ response, body: renderHome(await response.text(), SEED) });
            });
            await page.goto(server.url);

            const rows = page.locator('#skills .skill-row');
            await expect(rows.count()).resolves.toBe(SEED.profile.skills.length);
            const failures = await rows.evaluateAll(rows => rows.flatMap(row => {
                const name = row.querySelector<HTMLElement>('.skill-name')!;
                const bar = row.querySelector<HTMLElement>('.skill-bar')!;
                const rowRect = row.getBoundingClientRect();
                const nameRect = name.getBoundingClientRect();
                const barRect = bar.getBoundingClientRect();
                const text = name.firstChild!;
                const range = document.createRange();
                const splitWords = [...text.textContent!.matchAll(/\S+/g)].filter(word => {
                    range.setStart(text, word.index!);
                    range.setEnd(text, word.index! + word[0].length);
                    return range.getClientRects().length > 1;
                });
                return [
                    ...(name.scrollWidth > name.clientWidth || nameRect.right > rowRect.right
                        ? [`${name.textContent}: name overflows`] : []),
                    ...(barRect.width < 80 || barRect.width !== rowRect.width || barRect.top < nameRect.bottom
                        ? [`${name.textContent}: bar is ${barRect.width}px or not below its name`] : []),
                    ...splitWords.map(word => `${name.textContent}: ${word[0]} splits across lines`),
                ];
            }));
            expect(failures).toEqual([]);
        } finally {
            await browser.close();
        }
    } finally {
        await server.stop();
    }
}, 30_000);
