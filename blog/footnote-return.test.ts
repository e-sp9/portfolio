import { expect, test } from 'bun:test';
import { chromium } from '@playwright/test';
import { renderPost } from './pages';
import { serveBlogStyles } from './site';
import post from './fixtures/theme-toggle/post.json';

test.each([
    [390, 844, 64],
    [768, 844, 64],
    [769, 844, 56],
    [1440, 900, 88],
])('footnote returns and heading deep links clear the fixed blog header at %dpx', async (width, height, headingOffset) => {
    const prose = '<p>ブログ記事内のリンクから、注釈と本文の間を移動できます。</p>'.repeat(18);
    const content = [
        '<h2 id="reading-notes">記事内の注釈</h2>',
        '<p>本文の参照位置<sup id="fnref:one"><a href="#fn:one">1</a></sup>に戻ります。</p>',
        prose,
        '<ol><li id="fn:one">注釈です。 <a href="#fnref:one">↩</a></li></ol>',
        prose,
    ].join('');
    const html = await renderPost([{ ...post, content }], 0);
    const browser = await chromium.launch();
    const server = Bun.serve({
        port: 0,
        routes: {
            [`/blog/${post.id}`]: new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } }),
            '/blog.css': serveBlogStyles,
        },
        fetch: () => new Response(null, { status: 404 }),
    });
    try {
        const path = new URL(`/blog/${post.id}`, server.url).href;
        const page = await browser.newPage({ viewport: { width, height } });
        await page.route('https://**/*', route => route.abort());
        await page.goto(`${path}#reading-notes`);

        const headerBottom = await page.locator('#exp-header').evaluate(el => el.getBoundingClientRect().bottom);
        const headingTop = await page.locator('#reading-notes').evaluate(el => el.getBoundingClientRect().top);
        expect(headingTop).toBeGreaterThanOrEqual(headerBottom);
        expect(Math.round(headingTop)).toBe(headingOffset);

        await Promise.all([
            page.waitForURL(`${path}#fn:one`, { waitUntil: 'commit' }),
            page.locator('a[href="#fn:one"]').click({ noWaitAfter: true }),
        ]);
        await Promise.all([
            page.waitForURL(`${path}#fnref:one`, { waitUntil: 'commit' }),
            page.locator('a[href="#fnref:one"]').click({ noWaitAfter: true }),
        ]);

        const reference = await page.locator('sup[id="fnref:one"]').evaluate(el => {
            const { x, y, width, height } = el.getBoundingClientRect();
            const hit = document.elementFromPoint(x + width / 2, y + height / 2);
            return { top: y, hitReference: el.contains(hit) };
        });
        expect(reference.top).toBeGreaterThanOrEqual(headerBottom);
        expect(reference.hitReference).toBe(true);
    } finally {
        await browser.close();
        server.stop(true);
    }
}, 30_000);
