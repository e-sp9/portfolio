import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderArticle } from './article';
import { buildBlog } from './build';
import { picks, renderPicks, writeEntrance } from './entrance';
import { renderFeed } from './feed';
import { unesc } from './html';
import { BlogSourceError, fetchPosts, type Post } from './microcms';
import { renderIndex, renderPost, SITE_URL } from './pages';

function post(fields: Partial<Post> = {}): Post {
    return {
        id: 'abc123',
        title: 'Another post',
        description: 'About something',
        content: '<p>Hello</p>',
        publishedAt: '2024-08-22T18:40:36.470Z',
        revisedAt: '2024-08-22T18:40:36.470Z',
        category: 'technology',
        tags: ['Remix'],
        eyecatch: null,
        ogImage: null,
        ...fields,
    };
}

const titles = new Map([['abc123', 'Another post']]);

/** What a reader sees: tags dropped, character references decoded */
const text = (html: string) => unesc(html.replace(/<[^>]+>/g, ''));

describe('article body', () => {
    test('highlights a code block under its file name', async () => {
        const html = await renderArticle(
            '<div data-filename="app/a.ts"><pre><code class="language-typescript">const a = &apos;x&apos; &lt; 1 &amp;&amp; b</code></pre></div>',
            titles,
        );
        expect(html).toStartWith(
            '<div class="code-block"><div class="code-head"><span class="code-file">app/a.ts</span><span class="code-lang">typescript</span></div><pre class="shiki',
        );
        expect(html).toContain('var(--code-token-keyword)');
        expect(text(html)).toBe("app/a.tstypescriptconst a = 'x' < 1 && b");
    });

    test('goes by the file extension when no language is given', async () => {
        const html = await renderArticle('<div data-filename="wrangler.toml"><pre><code>[vars]\nKEY = "value"</code></pre></div>', titles);
        expect(html).toContain('var(--code-token-string');
        expect(html).not.toContain('code-lang');
    });

    test('reads a .tsx file marked as TypeScript with the JSX grammar', async () => {
        const block = (file: string) => `<div data-filename="${file}"><pre><code class="language-typescript">const a = &lt;p&gt;Don&apos;t&lt;/p&gt;</code></pre></div>`;
        const tsx = await renderArticle(block('a.tsx'), titles);
        const ts = await renderArticle(block('a.ts'), titles);
        expect(text(tsx)).toBe("a.tsxtypescriptconst a = <p>Don't</p>");
        expect(tsx).not.toBe(ts.replace('a.ts', 'a.tsx'));
    });

    test('leaves an unlabelled code block plain', async () => {
        const html = await renderArticle('<pre><code>&lt;b&gt; stays text<br>on two lines\n</code></pre>', titles);
        expect(html).not.toContain('code-head');
        expect(html).not.toContain('--code-token');
        expect(text(html)).toBe('<b> stays text\non two lines');
    });

    test('asks microCMS for AVIF and WebP images at the widths of the column', async () => {
        const html = await renderArticle('<figure><img src="https://images.microcms-assets.io/assets/a/b/shot.png" alt="" width="2000" height="1000"></figure>', titles);
        const at = (format: string, w: number) => `https://images.microcms-assets.io/assets/a/b/shot.png?fm=${format}&amp;w=${w}`;
        const sizes = 'sizes="(min-width: 1441px) 922px, (min-width: 860px) 720px, (min-width: 769px) calc(100vw - 140px), calc(100vw - 72px)"';
        expect(html).toBe(
            '<figure><picture>' +
            `<source type="image/avif" srcset="${at('avif', 360)} 360w, ${at('avif', 720)} 720w, ${at('avif', 1080)} 1080w, ${at('avif', 1440)} 1440w" ${sizes}>` +
            `<img src="${at('webp', 1440)}" alt="" width="2000" height="1000" loading="lazy" decoding="async" ` +
            `srcset="${at('webp', 360)} 360w, ${at('webp', 720)} 720w, ${at('webp', 1080)} 1080w, ${at('webp', 1440)} 1440w" ${sizes}>` +
            '</picture></figure>',
        );
    });

    test('never upscales an image', async () => {
        const html = await renderArticle('<img src="https://images.microcms-assets.io/assets/a/b/small.webp" width="330" height="180">', titles);
        expect(html).toContain('<source type="image/avif" srcset="https://images.microcms-assets.io/assets/a/b/small.webp?fm=avif&amp;w=330">');
        expect(html).toContain('src="https://images.microcms-assets.io/assets/a/b/small.webp?fm=webp&amp;w=330"');
        expect(html).not.toContain(' sizes=');

        const medium = await renderArticle('<img src="https://images.microcms-assets.io/assets/a/b/small.webp" width="480" height="270">', titles);
        const at = (format: string, w: number) => `https://images.microcms-assets.io/assets/a/b/small.webp?fm=${format}&amp;w=${w}`;
        expect(medium).toContain(`<source type="image/avif" srcset="${at('avif', 360)} 360w, ${at('avif', 480)} 480w"`);
        expect(medium).toContain(`src="${at('webp', 480)}"`);
        expect(medium).toContain(`srcset="${at('webp', 360)} 360w, ${at('webp', 480)} 480w"`);
    });

    test('leaves GIFs and images from elsewhere as they are', async () => {
        const html = await renderArticle(
            '<img src="https://images.microcms-assets.io/assets/a/b/anim.gif" width="900" height="600"><img src="https://example.com/a.png" width="900" height="600">',
            titles,
        );
        expect(html).toContain('src="https://images.microcms-assets.io/assets/a/b/anim.gif"');
        expect(html).toContain('src="https://example.com/a.png"');
        expect(html).not.toContain('<picture>');
    });

    test('loads images lazily, all but the first when asked, which goes first', async () => {
        const images = '<img src="https://example.com/a.png"><img src="https://example.com/b.png">';
        const lazy = await renderArticle(images, titles);
        expect(lazy.match(/loading="lazy"/g)).toHaveLength(2);
        expect(lazy).not.toContain('fetchpriority');
        const eager = await renderArticle(images, titles, { eagerFirstImage: true });
        expect(eager).toBe(
            '<img src="https://example.com/a.png" fetchpriority="high" decoding="async">' +
            '<img src="https://example.com/b.png" loading="lazy" decoding="async">',
        );
    });

    test('the first image goes first even when the editor marked it lazy', async () => {
        const images = '<img src="https://example.com/a.png" loading="lazy" alt="A"><img src="https://example.com/b.png" loading="lazy" alt="B">';
        expect(await renderArticle(images, titles, { eagerFirstImage: true })).toBe(
            '<img src="https://example.com/a.png" alt="A" fetchpriority="high" decoding="async">' +
            '<img src="https://example.com/b.png" loading="lazy" alt="B" decoding="async">',
        );
        // Not asked: the editor's lazy stays
        expect((await renderArticle(images, titles)).match(/loading="lazy"/g)).toHaveLength(2);
    });

    test('brings links to posts on the old blog along', async () => {
        const html = await renderArticle(
            '<p><a href="https://www.kissa-katada.com/technology/abc123">https://www.kissa-katada.com/technology/abc123</a></p>' +
            '<p><a href="https://www.kissa-katada.com/technology/abc123#part" target="_blank" rel="noopener noreferrer nofollow">こちら</a></p>',
            titles,
        );
        expect(html).toBe('<p><a href="/blog/abc123">Another post</a></p><p><a href="/blog/abc123#part">こちら</a></p>');
    });

    test('keeps own-origin links internal without changing editor attributes', async () => {
        const html = await renderArticle(
            `<a href="${SITE_URL}/blog/abc123#part">own</a>` +
            `<a href="${SITE_URL}/blog/abc123" target="_self" rel="author">editor</a>` +
            '<a href="https://example.com/">external</a>' +
            '<a href="https://kissa-katada.com/technology/abc123" target="_blank" rel="noopener">old</a>',
            titles,
        );
        expect(html).toBe(
            `<a href="${SITE_URL}/blog/abc123#part">own</a>` +
            `<a href="${SITE_URL}/blog/abc123" target="_self" rel="author">editor</a>` +
            '<a href="https://example.com/" target="_blank" rel="noopener">external</a>' +
            '<a href="/blog/abc123">old</a>',
        );
    });

    test('keeps links written with the old domain (esp-9.dev) within the site, as they were before the move', async () => {
        const own = '<a href="https://esp-9.dev/blog/abc123#part">own</a><a href="https://esp-9.dev/hire" target="_self">hire</a>';
        expect(await renderArticle(own, titles)).toBe(own);
        // Its other addresses were opened in a new tab before the move too
        expect(await renderArticle('<a href="https://www.esp-9.dev/">www</a>', titles)).toBe('<a href="https://www.esp-9.dev/" target="_blank" rel="noopener">www</a>');
    });

    test('opens other sites in a new tab', async () => {
        const html = await renderArticle(
            '<a href="https://example.com/?a=1&amp;b=2">x</a><a href="https://www.kissa-katada.com/technology/gone">y</a><a href="#part">z</a>',
            titles,
        );
        expect(html).toBe(
            '<a href="https://example.com/?a=1&amp;b=2" target="_blank" rel="noopener">x</a>' +
            '<a href="https://www.kissa-katada.com/technology/gone" target="_blank" rel="noopener">y</a>' +
            '<a href="#part">z</a>',
        );
    });

    test('keeps one h1 per page and lets tables scroll', async () => {
        const html = await renderArticle('<h1 id="a">Top</h1><table><tr><td>1</td></tr></table>', titles);
        expect(html).toBe('<h2 id="a">Top</h2><div class="table-scroll"><table><tr><td>1</td></tr></table></div>');
    });
});

describe('pages', () => {
    const posts = [post({ id: 'newer', title: 'Newer <b>&</b>' }), post({ publishedAt: '2024-08-22T15:00:00.000Z', revisedAt: '2024-09-08T12:00:00.000Z' })];

    test('the list links every post and escapes what comes from the CMS', () => {
        const html = renderIndex(posts);
        expect(html).toContain('<a class="post-link" href="/blog/newer">Newer &lt;b&gt;&amp;&lt;/b&gt;<span class="title-arrow" aria-hidden="true"></span></a>');
        expect(html).toContain('<a class="post-link" href="/blog/abc123">Another post<span class="title-arrow" aria-hidden="true"></span></a>');
        expect(html).toContain('02 POSTS');
    });

    test('an article shows its dates in Japan time, its number and its neighbours', async () => {
        const html = await renderPost(posts, 1);
        expect(html).toContain('<title>Another post | RYOTA KATADA</title>');
        expect(html).toContain('<link rel="canonical" href="https://e-sp9.dev/blog/abc123">');
        // 15:00 UTC is already the next day in Japan
        expect(html).toContain('<time class="post-date" datetime="2024-08-22T15:00:00.000Z">2024.08.23</time>');
        expect(html).toContain('UPDATED <time datetime="2024-09-08T12:00:00.000Z">2024.09.08</time>');
        expect(html).toContain('POST 01 / 02');
        expect(html).toContain('href="/blog/newer" rel="next"');
        expect(html).not.toContain('rel="prev"');
    });

    const IMAGES = 'https://images.microcms-assets.io/assets/a/b';
    /** An eyecatch as they are made for the posts: 1200×630 */
    const eyecatch = { url: `${IMAGES}/eyecatch-newer.png`, width: 1200, height: 630 };
    /** An OGP image, the picture of a shared link: as large, with the title on it */
    const ogImage = { url: `${IMAGES}/ogp-newer.png`, width: 1200, height: 630 };

    test('a card shows the eyecatch small, as AVIF or WebP, and keeps the frame when there is none', () => {
        const html = renderIndex([
            post({ id: 'newer', title: 'Newer <b>&</b>', eyecatch }),
            post({ eyecatch: { url: `${IMAGES}/small.webp`, width: 330, height: 180 } }),
            post({ id: 'bare' }),
        ]);
        const at = (format: string, w: number) => `${IMAGES}/eyecatch-newer.png?fm=${format}&amp;w=${w}`;
        const srcset = (format: string) => [400, 600, 800].map((w) => `${at(format, w)} ${w}w`).join(', ');
        const sizes = 'sizes="(min-width: 1100px) calc((100vw - 204px) / 3), (min-width: 640px) calc(50vw - 28px), calc(100vw - 40px)"';
        expect(html).toContain(
            `<div class="post-eyecatch"><picture><source type="image/avif" srcset="${srcset('avif')}" ${sizes}>` +
            `<img src="${at('webp', 800)}" srcset="${srcset('webp')}" ${sizes} width="1200" height="630" ` +
            'alt="" fetchpriority="high" decoding="async"></picture></div>',
        );
        // Never wider than the picture itself
        expect(html).toContain(
            `<picture><source type="image/avif" srcset="${IMAGES}/small.webp?fm=avif&amp;w=330">` +
            `<img src="${IMAGES}/small.webp?fm=webp&amp;w=330" width="330" height="180" alt="" decoding="async"></picture>`,
        );
        expect(html).toContain('<div class="post-eyecatch post-eyecatch-none" aria-hidden="true">NO SIGNAL</div>');
        expect(html.match(/class="post-eyecatch/g)).toHaveLength(3);
    });

    test('a card shows the eyecatch, never the OGP image', () => {
        const html = renderIndex([post({ id: 'newer', eyecatch, ogImage }), post({ ogImage })]);
        expect(html).toContain(`<div class="post-eyecatch"><picture><source type="image/avif" srcset="${IMAGES}/eyecatch-newer.png?fm=avif&amp;w=400 400w, `);
        expect(html).toContain('<div class="post-eyecatch post-eyecatch-none" aria-hidden="true">NO SIGNAL</div>');
        expect(html).not.toContain('ogp-newer');
    });

    test('the cards of the first screen load at once, the first one first, and the rest lazily', () => {
        const html = renderIndex(Array.from({ length: 8 }, (_, i) => post({ id: `p${i}`, eyecatch })));
        const loading = [...html.matchAll(/<img [^>]*>/g)].map(([img]) => /fetchpriority="high"|loading="lazy"/.exec(img)?.[0] ?? 'eager');
        expect(loading).toEqual(['fetchpriority="high"', 'eager', 'eager', 'eager', 'eager', 'eager', 'loading="lazy"', 'loading="lazy"']);
    });

    test('an article shows its eyecatch above the title, and nothing when it has none', async () => {
        const html = await renderPost([post({ eyecatch })], 0);
        const at = (format: string, w: number) => `${IMAGES}/eyecatch-newer.png?fm=${format}&amp;w=${w}`;
        const sizes = 'sizes="(min-width: 1441px) 1024px, (min-width: 860px) 800px, (min-width: 769px) calc(100vw - 60px), calc(100vw - 40px)"';
        expect(html).toContain(
            `<div class="article-eyecatch"><picture><source type="image/avif" srcset="${at('avif', 400)} 400w, ${at('avif', 800)} 800w, ${at('avif', 1200)} 1200w" ${sizes}>` +
            `<img src="${at('webp', 1200)}" srcset="${at('webp', 400)} 400w, ${at('webp', 800)} 800w, ${at('webp', 1200)} 1200w" ${sizes} ` +
            'width="1200" height="630" alt="" fetchpriority="high" decoding="async"></picture></div>',
        );
        expect(html.indexOf('class="article-eyecatch"')).toBeLessThan(html.indexOf('class="article-title"'));
        expect(html).not.toContain('loading="lazy"');

        // Never wider than the picture itself
        const small = await renderPost([post({ eyecatch: { url: `${IMAGES}/small.webp`, width: 330, height: 180 } })], 0);
        expect(small).toContain(
            `<div class="article-eyecatch"><picture><source type="image/avif" srcset="${IMAGES}/small.webp?fm=avif&amp;w=330">` +
            `<img src="${IMAGES}/small.webp?fm=webp&amp;w=330" width="330" height="180" alt="" fetchpriority="high" decoding="async"></picture></div>`,
        );

        const medium = await renderPost([post({ eyecatch: { url: `${IMAGES}/medium.webp`, width: 600, height: 315 } })], 0);
        const medAt = (format: string, w: number) => `${IMAGES}/medium.webp?fm=${format}&amp;w=${w}`;
        expect(medium).toContain(
            `<div class="article-eyecatch"><picture><source type="image/avif" srcset="${medAt('avif', 400)} 400w, ${medAt('avif', 600)} 600w" ${sizes}>` +
            `<img src="${medAt('webp', 600)}" srcset="${medAt('webp', 400)} 400w, ${medAt('webp', 600)} 600w" ${sizes} ` +
            'width="600" height="315" alt="" fetchpriority="high" decoding="async"></picture></div>',
        );

        const bare = await renderPost([post()], 0);
        expect(bare).not.toContain('eyecatch');
        expect(bare).not.toContain('<img');
    });

    test('without an eyecatch, the first image of the article loads at once and first', async () => {
        const content = '<p>Hello</p><figure><img src="https://example.com/a.png"></figure><figure><img src="https://example.com/b.png"></figure>';
        const bare = await renderPost([post({ content })], 0);
        expect(bare).toContain('<img src="https://example.com/a.png" fetchpriority="high" decoding="async">');
        expect(bare).toContain('<img src="https://example.com/b.png" loading="lazy" decoding="async">');

        // With one, the eyecatch is the only image that goes first
        const withEyecatch = await renderPost([post({ content, eyecatch })], 0);
        expect(withEyecatch.match(/loading="lazy"/g)).toHaveLength(2);
        expect(withEyecatch.match(/fetchpriority="high"/g)).toHaveLength(1);
        expect(withEyecatch.indexOf('fetchpriority="high"')).toBeLessThan(withEyecatch.indexOf('class="article-body"'));
    });

    test('without an OGP image, a shared article shows its eyecatch as it is in microCMS, on the large card when it is big enough', async () => {
        const html = await renderPost([post({ eyecatch })], 0);
        expect(html).toContain(
            `<meta property="og:image" content="${IMAGES}/eyecatch-newer.png">\n` +
            '    <meta property="og:image:width" content="1200">\n' +
            '    <meta property="og:image:height" content="630">\n' +
            '    <meta property="og:image:alt" content="Another post">\n' +
            '    <meta name="twitter:card" content="summary_large_image">\n' +
            '    <meta name="twitter:site" content="@e___sp9">\n' +
            `    <meta name="twitter:image" content="${IMAGES}/eyecatch-newer.png">\n` +
            '    <meta name="twitter:image:alt" content="Another post">',
        );

        // A small picture is not stretched: it makes the small card
        const small = await renderPost([post({ eyecatch: { url: `${IMAGES}/small.webp`, width: 330, height: 180 } })], 0);
        expect(small).toContain(`<meta property="og:image" content="${IMAGES}/small.webp">`);
        expect(small).toContain('<meta property="og:image:width" content="330">');
        expect(small).toContain('<meta name="twitter:card" content="summary">');

        // With neither there is no picture: the site has none of its own for shared links, and the list has none either
        for (const page of [await renderPost([post()], 0), renderIndex([post({ eyecatch, ogImage })])]) {
            expect(page).not.toContain('og:image');
            expect(page).not.toContain('twitter:image');
            expect(page).toContain('<meta name="twitter:card" content="summary">');
        }
    });

    test('a shared article shows its OGP image when it has one, at its own size, while the page shows the eyecatch', async () => {
        const html = await renderPost([post({ eyecatch, ogImage })], 0);
        expect(html).toContain(
            `<meta property="og:image" content="${IMAGES}/ogp-newer.png">\n` +
            '    <meta property="og:image:width" content="1200">\n' +
            '    <meta property="og:image:height" content="630">\n' +
            '    <meta property="og:image:alt" content="Another post">\n' +
            '    <meta name="twitter:card" content="summary_large_image">\n' +
            '    <meta name="twitter:site" content="@e___sp9">\n' +
            `    <meta name="twitter:image" content="${IMAGES}/ogp-newer.png">\n` +
            '    <meta name="twitter:image:alt" content="Another post">',
        );
        // In the head only: the page shows the eyecatch, as it does without an OGP image
        expect(html.match(/ogp-newer/g)).toHaveLength(2);
        const body = (page: string) => page.slice(page.indexOf('<body'));
        expect(body(html)).toBe(body(await renderPost([post({ eyecatch })], 0)));

        // The size and the card go by the OGP image: a small one makes the small card, whatever the eyecatch
        const small = await renderPost([post({ eyecatch, ogImage: { url: `${IMAGES}/ogp-small.png`, width: 330, height: 180 } })], 0);
        expect(small).toContain(`<meta property="og:image" content="${IMAGES}/ogp-small.png">`);
        expect(small).toContain('<meta property="og:image:width" content="330">');
        expect(small).toContain('<meta property="og:image:height" content="180">');
        expect(small).toContain('<meta name="twitter:card" content="summary">');

        // Without an eyecatch, the OGP image is still shared, and the page has nothing above the title
        const noEyecatch = await renderPost([post({ ogImage })], 0);
        expect(noEyecatch).toContain(`<meta property="og:image" content="${IMAGES}/ogp-newer.png">`);
        expect(noEyecatch).toContain(`<meta name="twitter:image" content="${IMAGES}/ogp-newer.png">`);
        expect(noEyecatch).not.toContain('eyecatch');
        expect(noEyecatch).not.toContain('<img');
    });

    test.each(['eyecatch', 'ogImage'] as const)('the large card takes a shared %s from 600×315, and a smaller one makes the small card', async (field) => {
        const card = async (width: number, height: number) => {
            const html = await renderPost([post({ [field]: { url: `${IMAGES}/shared.png`, width, height } })], 0);
            return /<meta name="twitter:card" content="([^"]+)">/.exec(html)![1];
        };
        expect(await card(600, 315)).toBe('summary_large_image');
        expect(await card(599, 315)).toBe('summary');
        expect(await card(600, 314)).toBe('summary');
    });

    test('the feed lists every post', () => {
        const xml = renderFeed(posts);
        expect(xml).toContain('<title>Newer &lt;b&gt;&amp;&lt;/b&gt;</title>');
        expect(xml).toContain('<link>https://e-sp9.dev/blog/abc123</link>');
        expect(xml).toContain('<pubDate>Thu, 22 Aug 2024 15:00:00 GMT</pubDate>');
        expect(xml.match(/<item>/g)).toHaveLength(2);
    });
});

describe('top page entrance', () => {
    let dist: string;
    /** The slot as the bundled page has it, with what an earlier run put in */
    const page = '<body><div id="writing-picks" lang="ja">left by an earlier build</div><a href="/blog">All posts</a></body>';
    const written = () => Bun.file(join(dist, 'index.html')).text();

    beforeEach(async () => {
        dist = await mkdtemp(join(tmpdir(), 'blog-entrance-'));
    });

    afterEach(async () => {
        await rm(dist, { recursive: true, force: true });
    });

    test('recommends the posts tagged おすすめ, by the name of the tag, newest first', () => {
        const posts = [
            post({ id: 'new', tags: ['Remix', 'おすすめ'] }),
            post({ id: 'other', tags: ['おすすめ記事'] }),
            post({ id: 'old', tags: ['おすすめ'] }),
        ];
        expect(picks(posts).map((pick) => pick.id)).toEqual(['new', 'old']);
    });

    test('with no post tagged, or no such tag at all, the post published last stands in, alone', () => {
        const posts = [
            post({ id: 'second', publishedAt: '2024-08-22T18:40:36.470Z' }),
            post({ id: 'newest', publishedAt: '2024-09-01T00:00:00.000Z', tags: [] }),
            post({ id: 'first', publishedAt: '2023-01-01T00:00:00.000Z', tags: ['おすすめ記事'] }),
        ];
        expect(picks(posts).map((pick) => pick.id)).toEqual(['newest']);
        // As the build gives them, newest first
        expect(picks([posts[1]!, posts[0]!, posts[2]!]).map((pick) => pick.id)).toEqual(['newest']);
        expect(picks([posts[2]!]).map((pick) => pick.id)).toEqual(['first']);
    });

    test('a tagged post goes before the newest one, however old it is', () => {
        const posts = [post({ id: 'newest', publishedAt: '2024-09-01T00:00:00.000Z' }), post({ id: 'old', publishedAt: '2020-01-01T00:00:00.000Z', tags: ['おすすめ'] })];
        expect(picks(posts).map((pick) => pick.id)).toEqual(['old']);
    });

    test('while the blog has no post, there is no pick', () => {
        expect(picks([])).toEqual([]);
        expect(renderPicks([])).toBe('');
    });

    test('links each pick to its article and escapes what comes from the CMS', async () => {
        await Bun.write(join(dist, 'index.html'), page);
        await writeEntrance(dist, [post({ title: '<b>A & B</b>', tags: ['おすすめ'] }), post({ id: 'x', tags: ['Remix'] })]);
        expect(await written()).toBe(
            '<body><div id="writing-picks" lang="ja">' +
                '<a class="writing-entry writing-pick" href="/blog/abc123"><span class="writing-pick-text">' +
                '<span class="writing-meta"><span class="writing-pick-cat">TECHNOLOGY</span><time datetime="2024-08-22T18:40:36.470Z">2024.08.23</time></span>' +
                '<span class="writing-title">&lt;b&gt;A &amp; B&lt;/b&gt;<span class="title-arrow" aria-hidden="true"></span></span>' +
                '</span></a>' +
                '</div><a href="/blog">All posts</a></body>',
        );
    });

    test('a pick shows its eyecatch as AVIF or WebP at the widths of its box, loaded when it is scrolled near', () => {
        const eyecatch = { url: 'https://images.microcms-assets.io/assets/a/b/eyecatch.png', width: 1200, height: 630 };
        const html = renderPicks([post({ eyecatch })]);
        const src = (format: string, width: number) => `https://images.microcms-assets.io/assets/a/b/eyecatch.png?fm=${format}&amp;w=${width}`;
        const sizes = '(max-width: 768px) calc(40vw - 18px), (max-width: 1000px) 98px, (min-width: 1441px) and (min-aspect-ratio: 15/8) 414px, (min-width: 1441px) 273px, 208px';
        const set = (format: string) => [208, 416, 624, 832].map((width) => `${src(format, width)} ${width}w`).join(', ');
        expect(html).toBe(
            '<a class="writing-entry writing-pick" href="/blog/abc123">' +
                '<span class="writing-pick-image"><picture>' +
                `<source type="image/avif" srcset="${set('avif')}" sizes="${sizes}">` +
                `<img src="${src('webp', 832)}" srcset="${set('webp')}" sizes="${sizes}" alt="" width="208" height="109" loading="lazy" decoding="async">` +
                '</picture></span>' +
                '<span class="writing-pick-text">' +
                '<span class="writing-meta"><span class="writing-pick-cat">TECHNOLOGY</span><time datetime="2024-08-22T18:40:36.470Z">2024.08.23</time></span>' +
                '<span class="writing-title">Another post<span class="title-arrow" aria-hidden="true"></span></span>' +
                '</span></a>',
        );
    });

    test('an eyecatch narrower than its box, or one the image API does not resize, is never blown up', () => {
        const small = renderPicks([post({ eyecatch: { url: 'https://images.microcms-assets.io/assets/a/b/small.png', width: 300, height: 158 } })]);
        expect(small.match(/ (\d+)w/g)).toEqual([' 208w', ' 300w', ' 208w', ' 300w']);
        // A GIF keeps its animation: as it is, in the same box
        const gif = renderPicks([post({ eyecatch: { url: 'https://images.microcms-assets.io/assets/a/b/moving.gif?a=1&b=2', width: 1200, height: 630 } })]);
        expect(gif).toContain('<span class="writing-pick-image"><img src="https://images.microcms-assets.io/assets/a/b/moving.gif?a=1&amp;b=2" alt="" width="208" height="109" loading="lazy" decoding="async"></span>');
        expect(gif).not.toContain('<picture>');
        // The size unknown: as it is too
        const unsized = renderPicks([post({ eyecatch: { url: 'https://images.microcms-assets.io/assets/a/b/unsized.png', width: 0, height: 0 } })]);
        expect(unsized).toContain('<img src="https://images.microcms-assets.io/assets/a/b/unsized.png" alt="" width="208" height="109"');
    });

    test('a post without an eyecatch, or without a category, has a card of the text it has', () => {
        const html = renderPicks([post({ category: null })]);
        expect(html).toBe(
            '<a class="writing-entry writing-pick" href="/blog/abc123"><span class="writing-pick-text">' +
                '<span class="writing-meta"><time datetime="2024-08-22T18:40:36.470Z">2024.08.23</time></span>' +
                '<span class="writing-title">Another post<span class="title-arrow" aria-hidden="true"></span></span>' +
                '</span></a>',
        );
        expect(html).not.toContain('<img');
    });

    test('with the newest post standing in, the top page shows it; with no post at all, only the link to /blog', async () => {
        await Bun.write(join(dist, 'index.html'), page);
        await writeEntrance(dist, [post({ id: 'x', tags: ['Remix'] }), post({ id: 'y', tags: [], publishedAt: '2020-01-01T00:00:00.000Z' })]);
        const shown = await written();
        expect(shown).toContain('href="/blog/x"');
        expect(shown).not.toContain('href="/blog/y"');

        await Bun.write(join(dist, 'index.html'), page);
        await writeEntrance(dist, []);
        expect(await written()).toBe('<body><div id="writing-picks" lang="ja"></div><a href="/blog">All posts</a></body>');
    });

    test('stops when the top page is not bundled yet, or has no place for the picks', async () => {
        await expect(writeEntrance(dist, [])).rejects.toThrow('index.html is missing');
        await Bun.write(join(dist, 'index.html'), '<body></body>');
        await expect(writeEntrance(dist, [])).rejects.toThrow('The top page has no #writing-picks');
    });

    test('the top page has the place in its WRITING panel, above the link to /blog and the posts on other sites', async () => {
        await Bun.write(join(dist, 'index.html'), Bun.file(join(import.meta.dir, '../index.html')));
        await writeEntrance(dist, [post({ tags: ['おすすめ'] })]);
        const html = await written();
        const panel = html.slice(html.indexOf('<div class="panel" id="writing">'), html.indexOf('<!-- LINKS Panel -->'));
        const [pick, all, elsewhere] = ['href="/blog/abc123"', 'href="/blog"', 'class="writing-elsewhere"'].map((part) => panel.indexOf(part));
        expect(0 < pick! && pick! < all! && all! < elsewhere!).toBe(true);
    });
});

const env = { MICROCMS_SERVICE_DOMAIN: 'hidden-domain', MICROCMS_API_KEY: 'hidden-key' };
const apiPost = { id: 'abc123', title: 'T', content: '<p>c</p>', publishedAt: '2024-08-22T15:00:00.000Z', category: { name: 'テクノロジー', slug: 'technology' }, tags: [{ name: 'Remix' }] };

describe('microCMS', () => {
    afterEach(() => mock.restore());

    test('says which variables are missing', async () => {
        const fetched = spyOn(globalThis, 'fetch');
        await expect(fetchPosts({})).rejects.toThrow('Missing MICROCMS_SERVICE_DOMAIN and MICROCMS_API_KEY.');
        await expect(fetchPosts({ ...env, MICROCMS_API_KEY: '' })).rejects.toThrow('Missing MICROCMS_API_KEY.');
        expect(fetched).not.toHaveBeenCalled();
    });

    test('only ever sends the key to microCMS', async () => {
        const fetched = spyOn(globalThis, 'fetch');
        await expect(fetchPosts({ ...env, MICROCMS_SERVICE_DOMAIN: 'example.com/#' })).rejects.toBeInstanceOf(BlogSourceError);
        expect(fetched).not.toHaveBeenCalled();
    });

    test('keeps the domain and the key out of its errors', async () => {
        const fetched = spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 401 }));
        const refused = await fetchPosts(env).catch((error) => error);
        fetched.mockRejectedValue(new Error('Unable to connect to https://hidden-domain.microcms.io'));
        const unreachable = await fetchPosts(env).catch((error) => error);

        for (const error of [refused, unreachable]) {
            expect(error).toBeInstanceOf(BlogSourceError);
            expect(error.message).not.toContain('hidden');
        }
        expect(refused.message).toContain('401');
    });

    test('quotes what microCMS says is wrong, as one line without the domain or the key', async () => {
        const message = "'fields' is invalid\n  for hidden-domain (hidden-key)";
        spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ message }, { status: 400 }));
        const error = await fetchPosts(env).catch((reason) => reason);
        expect(error).toBeInstanceOf(BlogSourceError);
        expect(error.message).toBe("microCMS answered 400 for /blogs. It said: 'fields' is invalid for *** (***).");
    });

    test('follows no redirect: it would take the key to another host', async () => {
        const fetched = spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ contents: [], totalCount: 0 }));
        await fetchPosts(env);
        expect((fetched.mock.calls[0] as unknown as [string, RequestInit])[1].redirect).toBe('error');
    });

    test.each(['eyecatch', 'ogImage'] as const)('reads the %s of a post as it is, or that it has none', async (field) => {
        const image = { url: `https://images.microcms-assets.io/assets/service/media/${field}-a.png`, width: 1200, height: 630 };
        const contents = [
            { ...apiPost, id: 'a', [field]: image },
            // Without the key, as microCMS answers for an empty image field
            { ...apiPost, id: 'none' },
            { ...apiPost, id: 'emptied', [field]: null },
        ];
        const fetched = spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ contents, totalCount: contents.length }));
        const posts = await fetchPosts(env);
        expect(posts.map((post) => post[field])).toEqual([image, null, null]);
        // The two fields stay apart
        const other = field === 'eyecatch' ? 'ogImage' : 'eyecatch';
        expect(posts.map((post) => post[other])).toEqual([null, null, null]);
        const [url] = fetched.mock.calls[0] as unknown as [string];
        expect(new URL(url).searchParams.get('fields')!.split(',')).toContain(field);
    });

    test('reads an eyecatch without its size as one of size 0: it is shown all the same', async () => {
        const url = 'https://images.microcms-assets.io/assets/service/media/eyecatch-a.png';
        spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ contents: [{ ...apiPost, eyecatch: { url } }], totalCount: 1 }));
        const [read] = await fetchPosts(env);
        expect(read!.eyecatch).toEqual({ url, width: 0, height: 0 });
    });

    test('takes no OGP image that a shared link could not show, so the eyecatch is shared instead', async () => {
        const eyecatch = { url: 'https://images.microcms-assets.io/assets/service/media/eyecatch-a.png', width: 1200, height: 630 };
        const ogImage = { url: 'https://images.microcms-assets.io/assets/service/media/ogp-a.png', width: 1200, height: 630 };
        const broken: Record<string, unknown>[] = [
            { ...ogImage, url: 42 },
            { ...ogImage, url: '   ' },
            { ...ogImage, url: '' },
            { ...ogImage, url: ` ${ogImage.url}` },
            { ...ogImage, url: '/assets/ogp-a.png' },
            { ...ogImage, url: 'data:image/png;base64,iVBORw0KGgo=' },
            { ...ogImage, width: '1200' },
            { ...ogImage, height: '630' },
            { url: ogImage.url },
            { url: ogImage.url, width: 1200 },
            { ...ogImage, width: 0 },
            { ...ogImage, height: -630 },
            { ...ogImage, width: 1200.5 },
            { ...ogImage, height: Number.NaN },
        ];
        const contents = broken.map((image, i) => ({ ...apiPost, id: `broken${i}`, eyecatch, ogImage: image }));
        contents.push({ ...apiPost, id: 'fine', eyecatch, ogImage: { ...ogImage, url: 'HTTP://images.example/ogp-a.png' } });
        spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ contents, totalCount: contents.length }));

        const posts = await fetchPosts(env);
        expect(posts.map((post) => post.ogImage)).toEqual([...broken.map(() => null), { ...ogImage, url: 'HTTP://images.example/ogp-a.png' }]);
        expect(posts.every((post) => post.eyecatch?.url === eyecatch.url)).toBe(true);
    });

    test('reads every page of the list', async () => {
        const fetched = spyOn(globalThis, 'fetch').mockImplementation((async (url: string) => {
            const offset = Number(new URL(url).searchParams.get('offset'));
            const contents = offset === 0 ? Array.from({ length: 100 }, (_, i) => ({ ...apiPost, id: `p${i}` })) : [apiPost];
            return Response.json({ contents, totalCount: 101 });
        }) as unknown as typeof fetch);

        const posts = await fetchPosts(env);
        expect(posts).toHaveLength(101);
        expect(posts.at(-1)).toEqual({
            id: 'abc123',
            title: 'T',
            description: '',
            content: '<p>c</p>',
            publishedAt: '2024-08-22T15:00:00.000Z',
            revisedAt: '2024-08-22T15:00:00.000Z',
            category: 'technology',
            tags: ['Remix'],
            eyecatch: null,
            ogImage: null,
        });
        expect(fetched).toHaveBeenCalledTimes(2);
        const [url, init] = fetched.mock.calls[0] as unknown as [string, RequestInit];
        expect(new URL(url).origin).toBe('https://hidden-domain.microcms.io');
        expect(init.headers).toEqual({ 'X-MICROCMS-API-KEY': 'hidden-key' });
    });
});

describe('build', () => {
    let dist: string;

    beforeEach(async () => {
        dist = await mkdtemp(join(tmpdir(), 'blog-build-'));
    });

    afterEach(async () => {
        mock.restore();
        await rm(dist, { recursive: true, force: true });
    });

    test('without the credentials, the build stops and names them, on GitHub Actions too', async () => {
        const fetched = spyOn(globalThis, 'fetch');
        for (const place of [{}, { GITHUB_ACTIONS: 'true' }]) {
            await expect(buildBlog(place, dist)).rejects.toThrow('Missing MICROCMS_SERVICE_DOMAIN and MICROCMS_API_KEY.');
            await expect(buildBlog({ ...env, MICROCMS_API_KEY: '', ...place }, dist)).rejects.toThrow('Missing MICROCMS_API_KEY.');
        }
        expect(fetched).not.toHaveBeenCalled();
        expect(await readdir(dist)).toEqual([]);
    });

    test('when the posts cannot be fetched, the build stops and leaves the earlier blog as it is', async () => {
        spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 503 }));
        await Bun.write(join(dist, 'blog/abc123.html'), 'left by an earlier build');

        await expect(buildBlog({ ...env, GITHUB_ACTIONS: 'true' }, dist)).rejects.toBeInstanceOf(BlogSourceError);
        expect((await readdir(dist, { recursive: true })).sort()).toEqual(['blog', 'blog/abc123.html']);
    });

    test('with the credentials, writes the list, the articles, the feed and the stylesheet, and the picks into the top page', async () => {
        const picked = { ...apiPost, id: 'pick1', tags: [{ name: 'おすすめ' }] };
        spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ contents: [picked, apiPost], totalCount: 2 }));
        spyOn(console, 'log').mockImplementation(() => {});
        await Bun.write(join(dist, 'blog/unpublished.html'), 'left by an earlier build');
        await Bun.write(join(dist, 'index.html'), '<body><div id="writing-picks"></div></body>');

        await buildBlog(env, dist);
        expect((await readdir(dist, { recursive: true })).sort()).toEqual([
            'blog',
            'blog.css',
            'blog.html',
            'blog/abc123.html',
            'blog/feed.xml',
            'blog/pick1.html',
            'index.html',
            'llms.txt',
            'robots.txt',
            'sitemap.xml',
        ]);
        expect(await Bun.file(join(dist, 'sitemap.xml')).text()).toContain('https://e-sp9.dev/blog/pick1');
        expect(await Bun.file(join(dist, 'llms.txt')).text()).toContain('https://e-sp9.dev/blog/abc123');
        expect(await Bun.file(join(dist, 'index.html')).text()).toContain('<a class="writing-entry writing-pick" href="/blog/pick1">');
    });

    test('shares the OGP image of an article, else its eyecatch, else nothing, and shows only the eyecatch', async () => {
        const media = 'https://images.microcms-assets.io/assets/service/media';
        const eyecatch = { url: `${media}/eyecatch-a.png`, width: 1200, height: 630 };
        const ogImage = { url: `${media}/ogp-a.png`, width: 1600, height: 840 };
        spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
            contents: [
                { ...apiPost, id: 'both', eyecatch, ogImage },
                // No ogImage in the answer, as for an empty field
                { ...apiPost, id: 'eyecatch', eyecatch },
                { ...apiPost, id: 'neither' },
                // An OGP image a shared link could not show counts as none
                { ...apiPost, id: 'broken', eyecatch, ogImage: { ...ogImage, url: 42 } },
                { ...apiPost, id: 'blank', ogImage: { ...ogImage, url: ' ' } },
            ],
            totalCount: 5,
        }));
        spyOn(console, 'log').mockImplementation(() => {});
        await Bun.write(join(dist, 'index.html'), '<body><div id="writing-picks"></div></body>');

        await buildBlog(env, dist);
        const page = (id: string) => Bun.file(join(dist, `blog/${id}.html`)).text();
        const shared = async (id: string) => [...(await page(id)).matchAll(/<meta (?:property|name)="((?:og|twitter):image(?::\w+)?)" content="([^"]*)">/g)]
            .map(([, name, value]) => `${name} ${value}`);
        expect(await shared('both')).toEqual([
            `og:image ${ogImage.url}`, 'og:image:width 1600', 'og:image:height 840', 'og:image:alt T', `twitter:image ${ogImage.url}`, 'twitter:image:alt T',
        ]);
        expect(await shared('eyecatch')).toEqual([
            `og:image ${eyecatch.url}`, 'og:image:width 1200', 'og:image:height 630', 'og:image:alt T', `twitter:image ${eyecatch.url}`, 'twitter:image:alt T',
        ]);
        expect(await shared('neither')).toEqual([]);
        expect(await shared('broken')).toEqual(await shared('eyecatch'));
        expect(await shared('blank')).toEqual([]);

        // On the page and in the list, the eyecatch only
        const both = await page('both');
        expect(both).toContain(`<div class="article-eyecatch"><picture><source type="image/avif" srcset="${eyecatch.url}?fm=avif&amp;w=400 400w, `);
        expect(both.match(/ogp-a\.png/g)).toHaveLength(2);
        expect(await Bun.file(join(dist, 'blog.html')).text()).not.toContain('ogp-a.png');
        for (const file of ['blog/feed.xml', 'sitemap.xml', 'llms.txt', 'index.html']) {
            expect(await Bun.file(join(dist, file)).text()).not.toContain('ogp-a.png');
        }
    });

    test('only reads from microCMS, even with a write key in the environment, and shows each eyecatch as it is set there', async () => {
        const image = { url: 'https://images.microcms-assets.io/assets/service/media/eyecatch-dressed.png', width: 1200, height: 630 };
        const fetched = spyOn(globalThis, 'fetch').mockResolvedValue(
            Response.json({ contents: [{ ...apiPost, id: 'dressed', eyecatch: image }, { ...apiPost, id: 'bare' }], totalCount: 2 }),
        );
        spyOn(console, 'log').mockImplementation(() => {});
        await Bun.write(join(dist, 'index.html'), '<body><div id="writing-picks"></div></body>');

        await buildBlog({ ...env, MICROCMS_WRITE_API_KEY: 'hidden-write-key' }, dist);
        const calls = fetched.mock.calls as unknown as [string, RequestInit][];
        expect(calls.map(([url, init]) => `${init.method ?? 'GET'} ${new URL(url).host}${new URL(url).pathname}`)).toEqual([
            'GET hidden-domain.microcms.io/api/v1/blogs',
        ]);
        expect(calls[0]![1].headers).toEqual({ 'X-MICROCMS-API-KEY': 'hidden-key' });

        const list = await Bun.file(join(dist, 'blog.html')).text();
        expect(list).toContain(`<div class="post-eyecatch"><picture><source type="image/avif" srcset="${image.url}?fm=avif&amp;w=400 400w, `);
        expect(list).toContain('<div class="post-eyecatch post-eyecatch-none" aria-hidden="true">NO SIGNAL</div>');
        const dressed = await Bun.file(join(dist, 'blog/dressed.html')).text();
        expect(dressed).toContain(`<meta property="og:image" content="${image.url}">`);
        expect(dressed).toContain(`<meta name="twitter:image" content="${image.url}">`);
        expect(dressed).toContain(`<div class="article-eyecatch"><picture><source type="image/avif" srcset="${image.url}?fm=avif&amp;w=400 400w, `);
        const bare = await Bun.file(join(dist, 'blog/bare.html')).text();
        expect(bare).not.toContain('og:image');
        expect(bare).not.toContain('eyecatch');
    });

    test('reads the pages of links standing alone in a post, once each, for their cards; one it cannot read stays a link', async () => {
        const content = '<p><a href="https://orca.dev/">https://orca.dev/</a></p><p><a href="https://down.example/">https://down.example/</a></p>';
        const other = { ...apiPost, id: 'other', content: '<p><a href="https://orca.dev/#bots">https://orca.dev/#bots</a></p>' };
        spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ contents: [{ ...apiPost, content }, other], totalCount: 2 }));
        // The pages linked to, on the open internet
        const connected: string[] = [];
        const connect = async (url: string) => {
            connected.push(url);
            if (url === 'https://orca.dev/') return new Response('<head><meta property="og:title" content="Orca &amp; Bots"></head>', { headers: { 'content-type': 'text/html' } });
            return new Response('', { status: 503 });
        };
        const log = spyOn(console, 'log').mockImplementation(() => {});
        await Bun.write(join(dist, 'index.html'), '<body><div id="writing-picks"></div></body>');

        await buildBlog(env, dist, { previews: { connect, resolve: async () => ['93.184.215.14'] } });
        const html = await Bun.file(join(dist, 'blog/abc123.html')).text();
        expect(html).toContain('<p class="link-card"><a href="https://orca.dev/" target="_blank" rel="noopener">');
        expect(html).toContain('<span class="link-card-title">Orca &amp; Bots</span>');
        expect(html).toContain('<p><a href="https://down.example/" target="_blank" rel="noopener">https://down.example/</a></p>');
        expect(await Bun.file(join(dist, 'blog/other.html')).text()).toContain('<p class="link-card"><a href="https://orca.dev/#bots" target="_blank" rel="noopener">');
        expect(connected.sort()).toEqual(['https://down.example/', 'https://orca.dev/']);
        expect(log.mock.calls.map(([line]) => String(line)).find((line) => line.startsWith('Link cards:'))).toMatch(
            /^Link cards: 1 of 2 pages read in \d+\.\ds\. Left as links: https:\/\/down\.example\/$/,
        );
    });

    test('makes the cards of links to the other posts from the posts it fetched, and reads none of them from the web', async () => {
        const eyecatch = { url: 'https://images.microcms-assets.io/assets/service/media/eyecatch-older.png', width: 1200, height: 630 };
        const content = [
            'https://e-sp9.dev/blog/older',
            '/blog/older#part',
            'https://www.kissa-katada.com/technology/older',
            // The old domain, as posts written before the move have it
            'https://esp-9.dev/blog/older',
            '/blog/unpublished',
            'https://e-sp9.dev/',
            'https://esp-9.dev/',
            'https://orca.dev/',
        ].map((url) => `<p><a href="${url}">${url}</a></p>`).join('');
        spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
            contents: [{ ...apiPost, id: 'newer', content }, { ...apiPost, id: 'older', title: 'Older & wiser', description: 'Before', eyecatch }],
            totalCount: 2,
        }));
        const connected: string[] = [];
        const connect = async (url: string) => {
            connected.push(url);
            return new Response('<head><title>Orca</title></head>', { headers: { 'content-type': 'text/html' } });
        };
        const log = spyOn(console, 'log').mockImplementation(() => {});
        await Bun.write(join(dist, 'index.html'), '<body><div id="writing-picks"></div></body>');

        await buildBlog(env, dist, { previews: { connect, resolve: async () => ['93.184.215.14'] } });
        const html = await Bun.file(join(dist, 'blog/newer.html')).text();
        const cards = [...html.matchAll(/<p class="link-card( link-card-post)?"><a href="([^"]*)"( target="_blank")?/g)].map(([, post, href, blank]) => `${post ? 'post' : 'site'} ${href}${blank ? ' new tab' : ''}`);
        expect(cards).toEqual([
            'post https://e-sp9.dev/blog/older',
            'post /blog/older#part',
            'post /blog/older',
            'post /blog/older',
            'site https://orca.dev/ new tab',
        ]);
        expect(html.match(/<span class="link-card-title">Older &amp; wiser<\/span>/g)).toHaveLength(4);
        expect(html).toContain('srcset="https://images.microcms-assets.io/assets/service/media/eyecatch-older.png?fm=webp&amp;w=176 176w, ');
        // Not among the posts, or not a post: links as before
        expect(html).toContain('<p><a href="/blog/unpublished">/blog/unpublished</a></p>');
        expect(html).toContain('<p><a href="https://e-sp9.dev/">https://e-sp9.dev/</a></p>');
        expect(html).toContain('<p><a href="https://esp-9.dev/">https://esp-9.dev/</a></p>');
        expect(connected).toEqual(['https://orca.dev/']);
        expect(log.mock.calls.map(([line]) => String(line)).find((line) => line.startsWith('Link cards:'))).toMatch(/^Link cards: 1 of 1 pages read in \d+\.\ds$/);
    });
});
