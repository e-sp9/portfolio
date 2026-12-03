import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chromium, type Browser } from '@playwright/test';
import post from './blog/fixtures/theme-toggle/post.json';
import { renderIndex as renderBlogIndex } from './blog/pages';
import { blogFiles } from './blog/site';
import { SEED } from './cms/seed';
import { renderIndex as renderWorkIndex } from './work/pages';
import { workFiles } from './work/site';

const viewports = [[390, 844], [768, 844], [769, 844], [1440, 900]] as const;
const blogCount = 10;
const workCount = 20;
const shortWorkCount = 24;
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
    const posts = Array.from({ length: blogCount }, (_, index) => ({
        ...post,
        id: `post-${index}`,
        title: `キーボード操作で記事一覧を読む ${index + 1}`,
        description: 'ポートフォリオのブログ一覧でキーボードを使って移動します。固定ヘッダーがフォーカスされたリンクを隠さないことを確認できます。',
    }));
    const shortWorks = Array.from({ length: shortWorkCount }, (_, index) => ({
        ...SEED.works[index % SEED.works.length]!,
        slug: `case-${index}`,
    }));
    const works = shortWorks.slice(0, workCount).map((work, index) => ({
        ...work,
        summary: work.summary + '既存のデータを整理し、現場の業務に合わせて改善を進めました。'.repeat(index % 5),
    }));
    const workHtml = renderWorkIndex(works);
    const shortWorkHtml = renderWorkIndex(shortWorks);
    const html = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    const css = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/css; charset=utf-8' } });
    const [blogCss, workCss] = await Promise.all([
        blogFiles(posts).get('blog.css')!(),
        workFiles(works).get('work.css')!(),
    ]);
    browser = await chromium.launch();
    server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        routes: {
            '/blog': html(renderBlogIndex(posts)),
            '/blog.css': css(blogCss),
            '/work': req => html(new URL(req.url).searchParams.has('short-summaries') ? shortWorkHtml : workHtml),
            '/work.css': css(workCss),
        },
        fetch: () => new Response(null, { status: 404 }),
    });
}, 30_000);

afterAll(async () => {
    await browser?.close();
    server?.stop(true);
});

const lists = [
    ['/blog', '.post-link', [['/blog', blogCount]]],
    ['/work', '.case-link', [['/work', workCount], ['/work?short-summaries', shortWorkCount]]],
] as const;

for (const [path, selector, variants] of lists) {
    test.each(viewports)(`Shift+Tab keeps ${path} card links clear of the fixed header at %dpx`, async (width, height) => {
        const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
        try {
            await page.route('https://**/*', route => route.abort());
            for (const [url, cardCount] of variants) {
                await page.goto(new URL(url, server.url).href);
                await page.locator('main').evaluate(async main => {
                    await Promise.all(main.getAnimations({ subtree: true }).map(animation => animation.finished));
                });

                await page.locator('#exp-footer').evaluate(footer => {
                    footer.setAttribute('tabindex', '-1');
                    footer.focus();
                    window.scrollTo(0, document.documentElement.scrollHeight);
                });
                const links = page.locator(selector);
                expect(await links.count()).toBe(cardCount);

                for (let index = cardCount - 1; index >= 0; index--) {
                    await page.keyboard.press('Shift+Tab');
                    const position = await links.nth(index).evaluate(el => {
                        const style = getComputedStyle(el);
                        const rect = el.getBoundingClientRect();
                        return {
                            focused: el === document.activeElement && el.matches(':focus-visible'),
                            linkTop: rect.top,
                            outlineTop: rect.top - parseFloat(style.outlineWidth) - parseFloat(style.outlineOffset),
                            linkBottom: rect.bottom,
                            headerBottom: document.querySelector('#exp-header')!.getBoundingClientRect().bottom,
                        };
                    });
                    expect(position.focused).toBe(true);
                    expect(position.linkTop).toBeGreaterThanOrEqual(position.headerBottom);
                    expect(position.outlineTop).toBeGreaterThanOrEqual(position.headerBottom);
                    expect(position.linkBottom).toBeLessThanOrEqual(height);
                }
            }
        } finally {
            await page.close();
        }
    }, 30_000);
}
