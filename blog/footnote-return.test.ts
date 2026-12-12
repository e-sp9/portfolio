import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chromium, type Browser } from '@playwright/test';
import { renderIndex, renderPost } from './pages';
import { serveBlogStyles } from './site';
import post from './fixtures/theme-toggle/post.json';

const viewports = [
    [390, 844, 80],
    [768, 844, 80],
    [769, 844, 104],
    [1440, 900, 104],
] as const;
const focusPostId = 'keyboard-focus';
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
    const prose = '<p>ブログ記事内のリンクから、注釈と本文の間を移動できます。</p>'.repeat(18);
    const content = [
        '<h2 id="reading-notes">記事内の注釈</h2>',
        '<p>本文の参照位置<sup id="fnref:one"><a href="#fn:one">1</a></sup>に戻ります。</p>',
        prose,
        '<ol><li id="fn:one">注釈です。 <a href="#fnref:one">↩</a></li></ol>',
        prose,
    ].join('');
    const focusContent = [
        '<p>ブログ本文の表示・印刷の検証。This is the article body.</p><h2>テーブル</h2>',
        '<table><thead><tr><th>名前</th><th>URL</th></tr></thead><tbody><tr><td>サンプル</td>',
        '<td><a href="https://example.com">https://example.com/very-long-name-with-project-documentation-and-another-part</a></td>',
        '</tr></tbody></table><p>続きの文章。</p>',
    ].join('').repeat(15);
    const focusPosts = [{ ...post, id: focusPostId, content: focusContent }, post];
    const [footnoteHtml, focusHtml] = await Promise.all([
        renderPost([{ ...post, content }], 0),
        renderPost(focusPosts, 0),
    ]);
    const htmlResponse = (html: string) => new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    browser = await chromium.launch();
    server = Bun.serve({
        port: 0,
        routes: {
            '/blog': htmlResponse(renderIndex(focusPosts)),
            [`/blog/${post.id}`]: htmlResponse(footnoteHtml),
            [`/blog/${focusPostId}`]: htmlResponse(focusHtml),
            '/blog.css': serveBlogStyles,
        },
        fetch: () => new Response(null, { status: 404 }),
    });
}, 30_000);

afterAll(async () => {
    await browser?.close();
    server?.stop(true);
});

test.each(viewports)('footnote returns and heading deep links clear the fixed blog header at %dpx', async (width, height, headingOffset) => {
    const page = await browser.newPage({ viewport: { width, height } });
    try {
        const path = new URL(`/blog/${post.id}`, server.url).href;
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
        await page.close();
    }
}, 30_000);

test.each(viewports)('Shift+Tab keeps the ordinary body link focus ring below the fixed blog header at %dpx', async (width, height) => {
    const page = await browser.newPage({ viewport: { width, height } });
    try {
        await page.route('https://**/*', route => route.abort());
        await page.goto(new URL(`/blog/${focusPostId}`, server.url).href);

        await page.locator('.article-nav-link[rel="prev"]').focus();
        const links = page.locator('.article-body a[href="https://example.com"]:not([id])');
        for (let step = 0; step < 4; step++) {
            await page.keyboard.press('Shift+Tab');
        }
        const link = links.nth(-4);
        const position = await link.evaluate(el => {
            const style = getComputedStyle(el);
            const headerBottom = document.querySelector('#exp-header')!.getBoundingClientRect().bottom;
            const outlineTop = el.getBoundingClientRect().top - parseFloat(style.outlineWidth) - parseFloat(style.outlineOffset);
            return { focused: el === document.activeElement && el.matches(':focus-visible'), headerBottom, outlineTop };
        });
        expect(position.focused).toBe(true);
        expect(position.outlineTop).toBeGreaterThanOrEqual(position.headerBottom);
    } finally {
        await page.close();
    }
}, 30_000);

test('the blog index does not use the article scroll padding', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
        await page.route('https://**/*', route => route.abort());
        await page.goto(new URL('/blog', server.url).href);
        expect(await page.locator('html').evaluate(el => getComputedStyle(el).scrollPaddingTop)).toBe('68px');
    } finally {
        await page.close();
    }
}, 30_000);
