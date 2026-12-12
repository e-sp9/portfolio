import { expect, test } from 'bun:test';
import { chromium } from '@playwright/test';
import { startHomeTestServer } from './home-test-server';

test('homepage has a main landmark and an ordered heading hierarchy', async () => {
    const server = startHomeTestServer();
    try {
        await using browser = await chromium.launch({ args: ['--no-sandbox'] });
        const page = await browser.newPage();
        await page.route('**/*.js', route => route.abort());
        await page.goto(server.url.href, { waitUntil: 'networkidle' });
        expect(await page.getByRole('banner').count()).toBe(1);
        expect(await page.getByRole('navigation', { name: 'Main' }).count()).toBe(1);
        expect(await page.getByRole('main').count()).toBe(1);
        expect(await page.getByRole('contentinfo').count()).toBe(1);
        for (const id of ['model-prev', 'model-next', 'model-count']) {
            expect(await page.locator(`#${id}`).isVisible()).toBe(false);
        }
        expect(await page.getByRole('heading', { level: 1 }).allTextContents()).toEqual(['RYOTA KATADA']);
        expect(await page.getByRole('heading').evaluateAll(headings => headings.map(heading => [
            heading.tagName, heading.textContent?.trim(),
        ]))).toEqual([
            ['H1', 'RYOTA KATADA'],
            ['H2', 'SKILLS'],
            ['H2', 'CAREER'],
            ['H2', 'WORK'],
            ['H2', 'MAKING'],
            ['H2', 'WRITING'],
            ['H2', 'LINKS'],
        ]);
        expect(await page.getByRole('heading', { level: 2, name: 'WORK', exact: true }).count()).toBe(1);
        expect(await page.getByRole('heading', { name: 'WORK', exact: true }).getByRole('link').count()).toBe(0);
    } finally {
        await server.stop(true);
    }
}, 30_000);
