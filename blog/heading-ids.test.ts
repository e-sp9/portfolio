import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chromium, type Browser } from '@playwright/test';
import { unescUrl } from './html';
import post from './fixtures/theme-toggle/post.json';
import { renderPost } from './pages';
import { serveBlogStyles } from './site';

const headings = '.article-body h2, .article-body h3, .article-body h4, .article-body h5, .article-body h6';
const render = (content: string) => renderPost([{ ...post, content }], 0);

function headingIds(html: string): (string | null)[] {
    const ids: (string | null)[] = [];
    new HTMLRewriter().on(headings, {
        element(el) {
            const id = el.getAttribute('id');
            ids.push(id === null ? null : unescUrl(id));
        },
    }).transform(html);
    return ids;
}

test('article headings get IDs from decoded Unicode text, with a fallback for empty headings', async () => {
    const content = [
        '<h1>Getting Started 123</h1>',
        '<h3>　実践：ＣＳＳ &amp; JavaScript！</h3>',
        '<h4><a href="#details">実装</a> <code>Bun</code> <em>テスト</em></h4>',
        '<h5>Caf&eacute;&nbsp;&#x7D9A;&#12365; &copy; &quot; &lt; &gt;</h5>',
        '<h6>&lt;tag title=&quot;unsafe&quot;&gt;</h6>',
        '<h6></h6><h6 id=""> &#x2605; &amp; ! </h6>',
        '<h2 id="invalid id">Blank ID</h2>',
    ].join('');
    const html = await render(content);
    expect(headingIds(html)).toEqual([
        'getting-started-123', '実践-css-javascript', '実装-bun-テスト', 'café-続き',
        'tag-title-unsafe', 'heading', 'heading-2', 'blank-id',
    ]);
    expect(html).toContain('<h1 class="article-title">');
    expect(html).toContain('<h2 id="getting-started-123">Getting Started 123</h2>');
});

test('authored heading IDs and other anchors reserve their original targets before new IDs are assigned', async () => {
    const html = await render([
        '<a href="#foo">目次</a><a href="#fn:1">脚注</a><a href="#legacy">以前のリンク</a>',
        '<h2>Foo</h2><h3 id="foo">目次のリンク先</h3><h4 id="foo-2">別のリンク先</h4><h5 id="foo">重複</h5>',
        '<h2>まとめ</h2><h2>まとめ</h2>',
        '<h2 id="fn:1">脚注と重複</h2><h2 id="exp-header">ページ枠と重複</h2><h2>Legacy</h2>',
        '<aside id="fn:1">脚注のリンク先</aside><a name="legacy">以前のリンク先</a>',
    ].join(''));
    expect(headingIds(html)).toEqual([
        'foo-3', 'foo', 'foo-2', 'foo-4', 'まとめ', 'まとめ-2', 'fn:1-2', 'exp-header-2', 'legacy-2',
    ]);
    expect(html).toContain('<a href="#foo">目次</a><a href="#fn:1">脚注</a><a href="#legacy">以前のリンク</a>');
    expect(html).toContain('<h3 id="foo">目次のリンク先</h3>');
    expect(html).toContain('<aside id="fn:1">脚注のリンク先</aside><a name="legacy">以前のリンク先</a>');
    expect(html).toContain('<header id="exp-header">');
});

test('duplicate authored IDs are escaped and headings inside code are untouched', async () => {
    const html = await render([
        '<h2 id=\'a&quot;&amp;&lt;&#39;\'>First</h2>',
        '<h3 id="a&#34;&amp;&lt;&apos;">Duplicate</h3>',
        '<pre><code>&lt;h2&gt;example&lt;/h2&gt;</code></pre>',
        '<code>&lt;h2&gt;example&lt;/h2&gt;<h3>Literal markup</h3></code>',
        '<h2>Real heading</h2>',
    ].join(''));
    expect(html).toContain('<h2 id=\'a&quot;&amp;&lt;&#39;\'>First</h2>');
    expect(html).toContain('<h3 id="a&quot;&amp;&lt;&#39;-2">Duplicate</h3>');
    expect(html).toContain('<code>&lt;h2&gt;example&lt;/h2&gt;<h3>Literal markup</h3></code>');
    expect(html).toContain('example&#x3C;/h2>');
    expect(headingIds(html).slice(1)).toEqual(['a"&<\'-2', null, 'real-heading']);
});

describe('rendered article fragments', () => {
    let browser: Browser;
    let server: ReturnType<typeof Bun.serve>;

    beforeAll(async () => {
        const prose = '<p>見出しへのリンクを確かめるための本文です。</p>'.repeat(32);
        const html = await render([
            '<a href="#existing">既存の目次</a> <a href="#fn:1">脚注へ</a> <a href="#まとめ-2">二つ目のまとめへ</a>',
            '<h2 id="existing">既存の見出し</h2>',
            prose,
            '<h2>まとめ</h2><h2>まとめ</h2><h3>Related notes</h3>',
            '<aside id="fn:1">脚注</aside>', prose,
        ].join(''));
        server = Bun.serve({
            hostname: '127.0.0.1',
            port: 0,
            development: false,
            routes: {
                '/blog/fixture': new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
                '/blog.css': serveBlogStyles,
            },
            fetch: () => new Response(null, { status: 404 }),
        });
        browser = await chromium.launch();
    }, 30_000);

    afterAll(async () => {
        await browser?.close();
        server?.stop(true);
    });

    test.each([390, 768, 769, 1440])('generated fragments scroll ordinary headings below the fixed header at %dpx', async (width) => {
        const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: 'reduce' });
        try {
            await page.route('https://**/*', route => route.abort());
            const url = new URL('/blog/fixture', server.url).href;
            await page.goto(url);
            const ids = await page.locator(headings).evaluateAll(elements => elements.map(el => el.id));
            expect(ids).toEqual(['existing', 'まとめ', 'まとめ-2', 'related-notes']);
            const documentIds = await page.locator('[id]').evaluateAll(elements => elements.map(el => el.id));
            expect(new Set(documentIds).size).toBe(documentIds.length);

            for (const target of ['existing', 'fn:1']) {
                await page.locator(`a[href="#${target}"]`).click();
                expect(await page.locator(':target').getAttribute('id')).toBe(target);
            }

            const expectHeadingBelowHeader = async (id: string) => {
                const target = page.locator('h2:target');
                expect(await target.getAttribute('id')).toBe(id);
                expect(await target.getAttribute('tabindex')).toBeNull();
                const { top, headerBottom } = await target.evaluate(el => ({
                    top: el.getBoundingClientRect().top,
                    headerBottom: document.querySelector('#exp-header')!.getBoundingClientRect().bottom,
                }));
                expect(top).toBeGreaterThan(headerBottom);
            };
            for (const id of ['まとめ', 'まとめ-2']) {
                await page.goto(`${url}#${encodeURIComponent(id)}`);
                await expectHeadingBelowHeader(id);
            }

            await page.goto(url);
            await page.locator('a[href="#まとめ-2"]').click();
            await expectHeadingBelowHeader('まとめ-2');
        } finally {
            await page.close();
        }
    }, 30_000);
});
