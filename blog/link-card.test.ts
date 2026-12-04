import { describe, expect, test } from 'bun:test';
import { type LinkedPost, renderArticle, standaloneLinks } from './article';
import { connectTo, fetchPreviews, isPublicAddress, type LinkPreview, pageKey, parsePreview, readPreview } from './link-preview';
import { SITE_URL } from './pages';

const titles = new Map([['abc123', 'Another post']]);

const orca: LinkPreview = {
    title: 'Orca — The agent development environment',
    description: 'Run every CLI agent in parallel.',
    image: 'https://orca.dev/og-image.png',
    icon: 'https://orca.dev/favicon.ico',
};

/** A paragraph the rich editor makes of a pasted URL */
const bare = (url: string) => `<p><a href="${url}">${url}</a></p>`;

const ORCA_CARD =
    '<p class="link-card"><a href="https://orca.dev/" target="_blank" rel="noopener">' +
    '<span class="link-card-text">' +
    '<span class="link-card-title">Orca — The agent development environment</span>' +
    '<span class="link-card-desc">Run every CLI agent in parallel.</span>' +
    '<span class="link-card-site">' +
    '<img class="link-card-icon" src="https://orca.dev/favicon.ico" alt="" width="16" height="16" loading="lazy" decoding="async" referrerpolicy="no-referrer">' +
    '<span class="link-card-domain">orca.dev</span>' +
    '</span></span>' +
    '<span class="link-card-image"><img class="link-card-picture" src="https://orca.dev/og-image.png" alt="" width="176" height="92" loading="lazy" decoding="async" referrerpolicy="no-referrer"></span>' +
    '</a></p>';

describe('link cards in the article body', () => {
    const previews = new Map([['https://orca.dev/', orca]]);

    test('a paragraph that is nothing but a URL becomes a card of the page it leads to', async () => {
        const html = await renderArticle(`<p>Before</p>${bare('https://orca.dev/')}<p>After</p>`, titles, { previews });
        expect(html).toBe(`<p>Before</p>${ORCA_CARD}<p>After</p>`);
    });

    test('without a preview of its page, the link stays as it is', async () => {
        for (const options of [{}, { previews: new Map([['https://t3.codes/', orca]]) }]) {
            expect(await renderArticle(bare('https://orca.dev/'), titles, options)).toBe(
                '<p><a href="https://orca.dev/" target="_blank" rel="noopener">https://orca.dev/</a></p>',
            );
        }
    });

    test('links in a sentence, with text of their own, or beside anything else stay links', async () => {
        const url = 'https://orca.dev/';
        for (const body of [
            `<p>See <a href="${url}">${url}</a> for more.</p>`,
            `<p><a href="${url}">Orca</a></p>`,
            `<p><a href="${url}">${url}</a> <a href="${url}">${url}</a></p>`,
            `<p><a href="${url}">${url}</a><br></p>`,
            `<p><a href="${url}">${url}</a>。</p>`,
            `<p><strong><a href="${url}">${url}</a></strong></p>`,
            `<p><a href="${url}"><img src="https://orca.dev/a.png"></a></p>`,
            `<ul><li><a href="${url}">${url}</a></li></ul>`,
            `<ul><li><p><a href="${url}">${url}</a></p></li></ul>`,
            `<blockquote><p><a href="${url}">${url}</a></p></blockquote>`,
            `<table><tr><td><p><a href="${url}">${url}</a></p></td></tr></table>`,
            `<p><a>${url}</a></p>`,
        ]) {
            const html = await renderArticle(body, titles, { previews });
            expect(html).not.toContain('link-card');
            expect(await standaloneLinks(body, titles)).toEqual([]);
        }
    });

    test('a link that holds an image or a line break besides its URL stays as it is, image and break included', async () => {
        const url = 'https://orca.dev/';
        for (const body of [
            `<p><a href="${url}">${url}<img src="https://orca.dev/a.png" alt="Orca"></a></p>`,
            `<p><a href="${url}"><img src="https://orca.dev/a.png" alt="Orca">${url}</a></p>`,
            `<p><a href="${url}">${url}<br></a></p>`,
            `<p><a href="${url}">${url}<br>Orca</a></p>`,
            `<p><a href="${url}"><strong>${url}<br></strong></a></p>`,
        ]) {
            expect(await standaloneLinks(body, titles)).toEqual([]);
            const html = await renderArticle(body, titles, { previews });
            expect(html).toBe(await renderArticle(body, titles));
            expect(html).toMatch(/<img |<br>/);
        }
    });

    test('a URL in formatting inside the link still makes a card', async () => {
        const url = 'https://orca.dev/';
        for (const body of [
            `<p><a href="${url}"><strong>${url}</strong></a></p>`,
            `<p><a href="${url}"><span style="color: #3b82f6">${url}</span></a></p>`,
            `<p><a href="${url}"><em><code>${url}</code></em></a></p>`,
        ]) {
            expect(await renderArticle(body, titles, { previews })).toBe(ORCA_CARD);
        }
    });

    test('links within this site and to posts brought over from the old blog are never read from the web; without the posts, they stay links', async () => {
        const own = `${SITE_URL}/blog/abc123`;
        const old = 'https://www.kissa-katada.com/technology/abc123';
        const all = new Map([[own, orca], [old, orca], ['mailto:me@example.com', orca]]);
        const body = bare(own) + bare(old) + bare('mailto:me@example.com') + bare('/blog/abc123');
        expect(await standaloneLinks(body, titles)).toEqual([]);
        expect(await renderArticle(body, titles, { previews: all })).toBe(
            `<p><a href="${own}">${own}</a></p>` +
            '<p><a href="/blog/abc123">Another post</a></p>' +
            '<p><a href="mailto:me@example.com">mailto:me@example.com</a></p>' +
            '<p><a href="/blog/abc123">/blog/abc123</a></p>',
        );
    });

    test('the text may be the URL as a reader writes it: without the last slash, or not percent-encoded', async () => {
        const wiki = 'https://ja.wikipedia.org/wiki/%E7%8F%88%E7%90%B2';
        const html = await renderArticle(
            '<p><a href="https://orca.dev/">https://orca.dev</a></p>' +
            `<p> <a href="${wiki}">https://ja.wikipedia.org/wiki/珈琲</a>&nbsp;</p>`,
            titles,
            { previews: new Map([['https://orca.dev/', orca], [wiki, { ...orca, title: '珈琲' }]]) },
        );
        expect(html.match(/class="link-card"/g)).toHaveLength(2);
        expect(html).toContain('<span class="link-card-title">珈琲</span>');
        expect(html).toContain('<span class="link-card-domain">ja.wikipedia.org</span>');
    });

    test('a link to a part of a page shows that page, and still leads to the part', async () => {
        const html = await renderArticle(bare('https://orca.dev/#bots'), titles, { previews });
        expect(html).toContain('<a href="https://orca.dev/#bots" target="_blank" rel="noopener">');
        expect(html).toContain('Orca — The agent development environment');
        expect(await standaloneLinks(bare('https://orca.dev/#bots'), titles)).toEqual(['https://orca.dev/#bots']);
    });

    test('the card leads where the link did: its href is not decoded and written again', async () => {
        // &nbsp; in a URL is the no-break space, %C2%A0 to a browser, not a plain space (%20)
        const written = 'https://example.com/a&nbsp;b?q=1&amp;r=2';
        const body = `<p><a href="${written}">${written}</a></p>`;
        const [link] = await standaloneLinks(body, titles);
        expect(pageKey(link!)).toBe('https://example.com/a%C2%A0b?q=1&r=2');
        const html = await renderArticle(body, titles, { previews: new Map([[pageKey(link!), orca]]) });
        expect(html).toStartWith(`<p class="link-card"><a href="${written}" target="_blank" rel="noopener">`);
    });

    test('keeps the rel the editor gave the link, and shows the domain without www', async () => {
        const html = await renderArticle(
            '<p><a href="https://www.example.com/?a=1&amp;b=2" target="_blank" rel="noopener noreferrer nofollow">https://www.example.com/?a=1&amp;b=2</a></p>',
            titles,
            { previews: new Map([['https://www.example.com/?a=1&b=2', { ...orca, icon: null, image: null, description: '' }]]) },
        );
        expect(html).toBe(
            '<p class="link-card"><a href="https://www.example.com/?a=1&amp;b=2" target="_blank" rel="noopener noreferrer nofollow">' +
            '<span class="link-card-text"><span class="link-card-title">Orca — The agent development environment</span>' +
            '<span class="link-card-site"><span class="link-card-domain">example.com</span></span></span></a></p>',
        );
    });

    test('escapes everything that comes from the other page', async () => {
        const html = await renderArticle(bare('https://orca.dev/'), titles, {
            previews: new Map([['https://orca.dev/', {
                title: '<script>alert(1)</script> & "quoted"',
                description: "<img src=x onerror=alert(1)> it's",
                image: 'https://orca.dev/a.png?"><script>',
                icon: "https://orca.dev/i.png?'x",
            }]]),
        });
        expect(html).not.toContain('<script>');
        expect(html).not.toContain('<img src=x');
        expect(html).toContain('<span class="link-card-title">&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quoted&quot;</span>');
        expect(html).toContain('<span class="link-card-desc">&lt;img src=x onerror=alert(1)&gt; it&#39;s</span>');
        expect(html).toContain('src="https://orca.dev/a.png?&quot;&gt;&lt;script&gt;"');
        expect(html).toContain('src="https://orca.dev/i.png?&#39;x"');
    });

    test('the pictures of a card wait to be scrolled near, and the first image of the body still goes first', async () => {
        const html = await renderArticle(`${bare('https://orca.dev/')}<figure><img src="https://example.com/a.png"></figure>`, titles, {
            previews,
            eagerFirstImage: true,
        });
        expect(html).toContain('<img src="https://example.com/a.png" fetchpriority="high" decoding="async">');
        expect(html.match(/loading="lazy"/g)).toHaveLength(2);
    });

    test('lists the links that may become cards, in order', async () => {
        const body = `${bare('https://orca.dev/')}<p>Text <a href="https://a.example/">https://a.example/</a></p>${bare('https://t3.codes/')}${bare('https://orca.dev/')}`;
        expect(await standaloneLinks(body, titles)).toEqual(['https://orca.dev/', 'https://t3.codes/', 'https://orca.dev/']);
    });
});

describe('link cards of the posts of this blog', () => {
    const media = 'https://images.microcms-assets.io/assets/service/media';
    const another: LinkedPost = {
        id: 'abc123',
        title: 'Another post',
        description: 'About something',
        publishedAt: '2024-08-22T18:40:36.470Z',
        category: 'technology',
        eyecatch: { url: `${media}/eyecatch.png`, width: 1200, height: 630 },
    };
    const posts = new Map([['abc123', another]]);
    const own = `${SITE_URL}/blog/abc123`;

    const sized = (format: string, width: number) => `${media}/eyecatch.png?fm=${format}&amp;w=${width}`;
    const srcset = (format: string) => [176, 352, 528].map((width) => `${sized(format, width)} ${width}w`).join(', ');
    const SIZES = '(min-width: 1441px) 226px, 176px';
    /** The card of the post above, leading to `href` */
    const card = (href: string) =>
        `<p class="link-card link-card-post"><a href="${href}">` +
        '<span class="link-card-text">' +
        '<span class="link-card-title">Another post</span>' +
        '<span class="link-card-desc">About something</span>' +
        '<span class="link-card-site">' +
        '<span class="link-card-category">TECHNOLOGY</span>' +
        '<time class="link-card-date" datetime="2024-08-22T18:40:36.470Z">2024.08.23</time>' +
        '</span></span>' +
        '<span class="link-card-image"><picture>' +
        `<source type="image/avif" srcset="${srcset('avif')}" sizes="${SIZES}">` +
        `<img class="link-card-picture" src="${sized('webp', 528)}" srcset="${srcset('webp')}" sizes="${SIZES}" alt="" width="176" height="92" loading="lazy" decoding="async">` +
        '</picture></span>' +
        '</a></p>';

    test('a paragraph that is nothing but a link to a post becomes a card made from the post, which opens here and leads where the link did', async () => {
        for (const url of [own, '/blog/abc123', `${own}/`, `${own}#part`, '/blog/abc123#part', '/blog/abc123?from=top']) {
            const html = await renderArticle(`<p>Before</p>${bare(url)}<p>After</p>`, titles, { posts });
            expect(html).toBe(`<p>Before</p>${card(url)}<p>After</p>`);
            expect(html).not.toContain('target=');
            expect(html).not.toContain('rel=');
        }
    });

    test('nothing is read from the web for it: only links to other sites are listed to be read', async () => {
        const body = bare(own) + bare('https://orca.dev/') + bare('/blog/abc123') + bare('https://www.kissa-katada.com/technology/abc123') +
            bare('https://www.e-sp9.dev/blog/abc123') + bare('http://e-sp9.dev/') + bare('https://esp-9.dev/blog/abc123') +
            bare('https://esp-9.dev/hire') + bare('http://www.esp-9.dev/') + bare('https://t3.codes/');
        expect(await standaloneLinks(body, titles)).toEqual(['https://orca.dev/', 'https://t3.codes/']);
        // A preview of the post's page is never used for its card
        const html = await renderArticle(bare(own), titles, { previews: new Map([[own, orca]]), posts });
        expect(html).toBe(card(own));
    });

    test('the text may be the address of the post with or without the site', async () => {
        expect(await renderArticle(`<p><a href="/blog/abc123">${own}</a></p>`, titles, { posts })).toBe(card('/blog/abc123'));
        expect(await renderArticle(`<p><a href="${own}">/blog/abc123</a></p>`, titles, { posts })).toBe(card(own));
    });

    test('a link to a post brought over from the old blog, or to this site by its other addresses, becomes the card of the post here', async () => {
        for (const [url, href] of [
            ['https://www.kissa-katada.com/technology/abc123', '/blog/abc123'],
            ['https://kissa-katada.com/technology/abc123#part', '/blog/abc123#part'],
            ['https://www.e-sp9.dev/blog/abc123', '/blog/abc123'],
            ['http://e-sp9.dev/blog/abc123#part', '/blog/abc123#part'],
            // The old domain, which posts written before the move link to
            ['https://esp-9.dev/blog/abc123', '/blog/abc123'],
            ['https://www.esp-9.dev/blog/abc123/#part', '/blog/abc123#part'],
            ['http://esp-9.dev/blog/abc123?via=reader#part', '/blog/abc123?via=reader#part'],
        ] as const) {
            expect(await renderArticle(bare(url), titles, { posts })).toBe(card(href));
        }
    });

    test('by another address of this site, the query and the fragment both lead on; from the old blog, only the fragment does, as in the text', async () => {
        for (const [url, href] of [
            ['https://www.e-sp9.dev/blog/abc123?via=reader&amp;view=compact#part', '/blog/abc123?via=reader&amp;view=compact#part'],
            ['http://e-sp9.dev/blog/abc123?via=reader#part', '/blog/abc123?via=reader#part'],
            ['http://www.e-sp9.dev/blog/abc123/?via=reader', '/blog/abc123?via=reader'],
            // Escaped as an attribute: the URL encodes what would end it, and & is written as a reference
            ['https://www.e-sp9.dev/blog/abc123?q=a&quot;b&lt;c&amp;d=1#x&quot;y', '/blog/abc123?q=a%22b%3Cc&amp;d=1#x%22y'],
        ] as const) {
            expect(await renderArticle(bare(url), titles, { posts })).toBe(card(href));
        }
        const old = 'https://www.kissa-katada.com/technology/abc123?amp=1#part';
        expect(await renderArticle(bare(old), titles, { posts })).toBe(card('/blog/abc123#part'));
        // The same address as a link in the text
        expect(await renderArticle(`<p>See <a href="${old}">this</a>.</p>`, titles)).toBe('<p>See <a href="/blog/abc123#part">this</a>.</p>');
    });

    test('keeps the id of the paragraph and of the link, as written, so that what led to them leads to the card', async () => {
        const post = await renderArticle(`<p id="related"><a href="/blog/abc123">/blog/abc123</a></p>`, titles, { posts });
        expect(post).toBe(card('/blog/abc123').replace('<p class="link-card link-card-post">', '<p class="link-card link-card-post" id="related">'));
        const site = await renderArticle(`<p id='tool "one"'><a id="orca&amp;co" href="https://orca.dev/">https://orca.dev/</a></p>`, titles, {
            previews: new Map([['https://orca.dev/', orca]]),
        });
        expect(site).toBe(ORCA_CARD.replace('<p class="link-card"><a href="https://orca.dev/"', '<p class="link-card" id="tool &quot;one&quot;"><a href="https://orca.dev/" id="orca&amp;co"'));
        expect(await renderArticle(`<p><a href="${own}" id="ref">${own}</a></p>`, titles, { posts })).toBe(card(own).replace(`<a href="${own}">`, `<a href="${own}" id="ref">`));
        // An id on formatting in the link: no card, so as not to lose it
        for (const body of [`<p><a href="${own}"><span id="x">${own}</span></a></p>`, `<p><a href="${own}"><sup id="fnref:1">${own}</sup></a></p>`]) {
            expect(await renderArticle(body, titles, { posts })).toBe(await renderArticle(body, titles));
        }
    });

    test('leaves out what a post lacks, and makes no card of a post without a title', async () => {
        const lacking = (fields: Record<string, unknown>) => new Map([['abc123', { ...another, ...fields } as unknown as LinkedPost]]);
        const bareCard =
            `<p class="link-card link-card-post"><a href="${own}"><span class="link-card-text"><span class="link-card-title">Another post</span>` +
            '<span class="link-card-site"></span></span></a></p>';
        for (const publishedAt of [undefined, '', 'not a date', 0]) {
            const html = await renderArticle(bare(own), titles, { posts: lacking({ description: undefined, category: undefined, publishedAt, eyecatch: { url: undefined, width: 1200, height: 630 } }) });
            expect(html).toBe(bareCard);
        }
        for (const title of [undefined, '', '  ']) {
            expect(await renderArticle(bare(own), titles, { posts: lacking({ title }) })).toBe(bare(own));
        }
    });

    test('opens here even when the editor marked the link for a new tab', async () => {
        const html = await renderArticle('<p><a href="/blog/abc123" target="_blank" rel="noopener noreferrer nofollow">/blog/abc123</a></p>', titles, { posts });
        expect(html).toBe(card('/blog/abc123'));
    });

    test('a URL in formatting inside the link still makes a card', async () => {
        for (const body of [
            `<p><a href="${own}"><strong>${own}</strong></a></p>`,
            `<p><a href="${own}"><span style="color: #3b82f6">${own}</span></a></p>`,
            `<p><a href="${own}"><em><code>${own}</code></em></a></p>`,
        ]) {
            expect(await renderArticle(body, titles, { posts })).toBe(card(own));
        }
    });

    test('a link to no post of this blog stays the link it was: an unknown ID, the top page, the list, other pages of the site', async () => {
        for (const url of [
            '/blog/nope',
            `${SITE_URL}/blog/nope`,
            SITE_URL,
            `${SITE_URL}/`,
            '/',
            '/blog',
            '/blog/',
            '/blog/page/2',
            '/blog/feed.xml',
            `${own}/more`,
            '/work',
            'https://www.kissa-katada.com/technology/gone',
            // Read as paths of another host
            '//orca.dev/blog/abc123',
            '/\\orca.dev/blog/abc123',
        ]) {
            const body = bare(url);
            const html = await renderArticle(body, titles, { posts });
            expect(html).not.toContain('link-card');
            expect(html).toBe(await renderArticle(body, titles));
        }
        // Known by its title, but not among the posts the cards are made from
        expect(await renderArticle(bare(own), titles, { posts: new Map([['other', { ...another, id: 'other' }]]) })).toBe(bare(own));
    });

    test('links to posts in a sentence, with text of their own, beside anything else, or in lists, quotes and tables stay links', async () => {
        for (const url of [own, '/blog/abc123']) {
            for (const body of [
                `<p>See <a href="${url}">${url}</a> for more.</p>`,
                `<p><a href="${url}">前の記事</a></p>`,
                `<p><a href="${url}">${url}</a> <a href="${url}">${url}</a></p>`,
                `<p><a href="${url}">${url}</a><br></p>`,
                `<p><a href="${url}">${url}</a>。</p>`,
                `<p><strong><a href="${url}">${url}</a></strong></p>`,
                `<p><a href="${url}">${url}<img src="https://example.com/a.png" alt="A"></a></p>`,
                `<p><a href="${url}">${url}<br></a></p>`,
                `<ul><li><a href="${url}">${url}</a></li></ul>`,
                `<ul><li><p><a href="${url}">${url}</a></p></li></ul>`,
                `<blockquote><p><a href="${url}">${url}</a></p></blockquote>`,
                `<table><tr><td><p><a href="${url}">${url}</a></p></td></tr></table>`,
                `<p><a>${url}</a></p>`,
            ]) {
                const html = await renderArticle(body, titles, { posts });
                expect(html).not.toContain('link-card');
                expect(html).toBe(await renderArticle(body, titles));
            }
        }
    });

    test('escapes everything that comes from the post, and keeps the href as written', async () => {
        const html = await renderArticle(`<p><a href='/blog/abc123?q="x"'>/blog/abc123?q="x"</a></p>`, titles, {
            posts: new Map([['abc123', {
                ...another,
                title: '<script>alert(1)</script> & "quoted"',
                description: "<img src=x onerror=alert(1)> it's",
                category: '"><b>tech',
                eyecatch: { url: 'https://example.com/e.png?"><script>', width: 1200, height: 630 },
            }]]),
        });
        expect(html).not.toContain('<script>');
        expect(html).not.toContain('<img src=x');
        expect(html).not.toContain('<b>');
        expect(html).toStartWith('<p class="link-card link-card-post"><a href="/blog/abc123?q=&quot;x&quot;">');
        expect(html).toContain('<span class="link-card-title">&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quoted&quot;</span>');
        expect(html).toContain('<span class="link-card-desc">&lt;img src=x onerror=alert(1)&gt; it&#39;s</span>');
        expect(html).toContain('<span class="link-card-category">&quot;&gt;&lt;B&gt;TECH</span>');
        expect(html).toContain('src="https://example.com/e.png?&quot;&gt;&lt;script&gt;"');
    });

    test('the picture is the eyecatch, small and loaded lazily; never the OGP image, and none without an eyecatch', async () => {
        const render = (post: Partial<LinkedPost> & { ogImage?: unknown }) => renderArticle(bare(own), titles, { posts: new Map([['abc123', { ...another, ...post }]]) });

        const shared = await render({ ogImage: { url: `${media}/ogp.png`, width: 1200, height: 630 } });
        expect(shared).toBe(card(own));
        expect(shared).not.toContain('ogp.png');

        // Never asked for wider than it is
        const narrow = await render({ eyecatch: { url: `${media}/eyecatch.png`, width: 300, height: 158 } });
        expect(narrow).toContain(`srcset="${sized('webp', 176)} 176w, ${sized('webp', 300)} 300w"`);
        // Without its size, or from elsewhere, it is shown as it is
        expect(await render({ eyecatch: { url: `${media}/eyecatch.png`, width: 0, height: 0 } })).toContain(
            `<span class="link-card-image"><img class="link-card-picture" src="${media}/eyecatch.png" alt="" width="176" height="92" loading="lazy" decoding="async"></span>`,
        );
        expect(await render({ eyecatch: { url: 'https://example.com/e.gif', width: 1200, height: 630 } })).toContain(
            '<img class="link-card-picture" src="https://example.com/e.gif" alt="" width="176" height="92" loading="lazy" decoding="async">',
        );

        expect(await render({ eyecatch: null, description: '', category: null })).toBe(
            `<p class="link-card link-card-post"><a href="${own}">` +
            '<span class="link-card-text"><span class="link-card-title">Another post</span>' +
            '<span class="link-card-site"><time class="link-card-date" datetime="2024-08-22T18:40:36.470Z">2024.08.23</time></span>' +
            '</span></a></p>',
        );
    });

    test('the pictures of the cards wait to be scrolled near, and the first image of the body still goes first', async () => {
        const html = await renderArticle(`${bare(own)}${bare('https://orca.dev/')}<figure><img src="https://example.com/a.png"></figure>`, titles, {
            previews: new Map([['https://orca.dev/', orca]]),
            posts,
            eagerFirstImage: true,
        });
        expect(html).toContain('<img src="https://example.com/a.png" fetchpriority="high" decoding="async">');
        expect(html.match(/<img /g)).toHaveLength(4);
        expect(html.match(/loading="lazy"/g)).toHaveLength(3);
    });

    test('a card of a post and a card of another site side by side: only the other site opens in a new tab', async () => {
        const html = await renderArticle(bare(own) + bare('https://orca.dev/'), titles, { previews: new Map([['https://orca.dev/', orca]]), posts });
        expect(html).toBe(card(own) + ORCA_CARD);
    });
});

describe('reading a page for its card', () => {
    const page = (head: string) => `<!doctype html><html><head>${head}</head><body><p>Body</p></body></html>`;

    test('takes Open Graph first, then the Twitter card, then the title and the description', async () => {
        const og = await parsePreview(page(
            '<title>Plain</title><meta name="description" content="Plain description">' +
            '<meta name="twitter:title" content="Twitter"><meta property="og:title" content="Open Graph">' +
            '<meta property="og:description" content="OG description"><meta property="og:image" content="/og.png">',
        ), 'https://example.com/a/b');
        expect(og).toEqual({ title: 'Open Graph', description: 'OG description', image: 'https://example.com/og.png', icon: null });

        const twitter = await parsePreview(page('<title>Plain</title><meta name="twitter:title" content="Twitter"><meta name="twitter:image" content="https://cdn.example/t.jpg">'), 'https://example.com/');
        expect(twitter).toEqual({ title: 'Twitter', description: '', image: 'https://cdn.example/t.jpg', icon: null });

        const plain = await parsePreview(page('<meta property="og:title" content=" "><title>\n  Plain &amp; simple\n</title><meta name="description" content="A &lt;b&gt; tag">'), 'https://example.com/');
        expect(plain).toEqual({ title: 'Plain & simple', description: 'A <b> tag', image: null, icon: null });
    });

    test('reads the head only: an <svg> in the body has a <title> of its own', async () => {
        const body = '<body><svg><title>Logo</title></svg><meta property="og:title" content="In the body"><link rel="icon" href="/body.png"></body>';
        expect(await parsePreview(`<html><head><meta charset="utf-8"></head>${body}</html>`, 'https://example.com/')).toBeNull();
        expect(await parsePreview(`<html><head><title>Real</title></head>${body}</html>`, 'https://example.com/')).toEqual({ title: 'Real', description: '', image: null, icon: null });
        // Where </head> is left out, the head ends at <body>
        expect(await parsePreview(`<html><head><meta charset="utf-8">${body}</html>`, 'https://example.com/')).toBeNull();
    });

    test('where neither </head> nor <body> is written, the head ends at the first element of the body, as in a browser', async () => {
        const page = '<!doctype html><title>Page</title><meta name="description" content="Head"><p>Hello</p>' +
            '<meta property="og:title" content="Footer"><meta property="og:description" content="Body"><svg><title>Logo</title></svg>';
        expect(await parsePreview(page, 'https://example.com/')).toEqual({ title: 'Page', description: 'Head', image: null, icon: null });
        expect(await parsePreview('<!doctype html><meta charset="utf-8"><div><svg><title>Footer</title></svg></div>', 'https://example.com/')).toBeNull();
        // What a head may hold does not end it: a tracking pixel in <noscript>, a <template>
        const kept = '<!doctype html><html><head><noscript><img src="https://px.example/p.gif"></noscript>' +
            '<template><div><meta property="og:title" content="Template"></div></template><meta property="og:title" content="After the pixel"></head><body></body></html>';
        expect(await parsePreview(kept, 'https://example.com/')).toMatchObject({ title: 'After the pixel' });
    });

    test('decodes named character references', async () => {
        const preview = await parsePreview(page('<title>&copy; 2026 Example &mdash; Top&hellip; &check;&bigstar;</title><meta name="description" content="Caf&eacute; &amp; &lt;b&gt; &apos;x&apos; &nbsp;&#x2192;&#8594; &constructor; &nosuch;">'), 'https://example.com/');
        expect(preview).toMatchObject({ title: '© 2026 Example — Top… ✓★', description: "Café & <b> 'x' →→ &constructor; &nosuch;" });
    });

    test('a page without a title gives no card', async () => {
        expect(await parsePreview(page('<meta property="og:description" content="Only this">'), 'https://example.com/')).toBeNull();
        expect(await parsePreview('Not HTML at all', 'https://example.com/')).toBeNull();
    });

    test('keeps a title and a description to one line of reasonable length', async () => {
        const preview = await parsePreview(page(`<title>A\ttitle\r\non lines</title><meta name="description" content="${'長い説明。'.repeat(100)}">`), 'https://example.com/');
        expect(preview!.title).toBe('A title on lines');
        expect([...preview!.description]).toHaveLength(240);
        expect(preview!.description).toEndWith('…');

        // Bidirectional overrides would turn the card's text around
        const turned = await parsePreview(page('<title>Safe &#x202E;txt.exe&#x202C; title</title><meta name="description" content="a⁧b⁩c">'), 'https://example.com/');
        expect(turned).toMatchObject({ title: 'Safe txt.exe title', description: 'abc' });
    });

    test('takes pictures and icons over https only, resolved against the page or its <base>', async () => {
        const unsafe = await parsePreview(page(
            '<title>T</title><meta property="og:image" content="javascript:alert(1)"><meta property="og:image" content="http://example.com/a.png">' +
            '<link rel="icon" href="data:image/png;base64,AAAA">',
        ), 'https://example.com/');
        expect(unsafe).toEqual({ title: 'T', description: '', image: null, icon: null });

        const fallback = await parsePreview(page('<title>T</title><meta property="og:image" content="http://example.com/a.png"><meta name="twitter:image" content="/t.png">'), 'https://example.com/x/');
        expect(fallback!.image).toBe('https://example.com/t.png');

        const based = await parsePreview(page('<base href="https://cdn.example/assets/"><title>T</title><meta property="og:image" content="og.png"><link rel="icon" href="icon.svg">'), 'https://example.com/');
        expect(based).toMatchObject({ image: 'https://cdn.example/assets/og.png', icon: 'https://cdn.example/assets/icon.svg' });
    });

    test('of the icons a page names, picks the one that looks best small', async () => {
        const icon = async (links: string) => (await parsePreview(page(`<title>T</title>${links}`), 'https://example.com/'))!.icon;
        const sized = '<link rel="icon" href="/16.png" sizes="16x16"><link rel="icon" href="/64.png" sizes="64x64"><link rel="icon" href="/32.png" sizes="32x32">';
        expect(await icon('<link rel="apple-touch-icon" href="/apple.png">' + sized)).toBe('https://example.com/32.png');
        expect(await icon(sized + '<link rel="icon" href="/any.svg" sizes="any" type="image/svg+xml">')).toBe('https://example.com/any.svg');
        expect(await icon('<link rel="shortcut icon" href="/favicon.ico"><link rel="apple-touch-icon" href="/apple.png">')).toBe('https://example.com/favicon.ico');
        expect(await icon('<link rel="mask-icon" href="/mask.svg"><link rel="apple-touch-icon" href="/apple.png">')).toBe('https://example.com/apple.png');
        expect(await icon('<link rel="icon" href="/16.png" sizes="16x16"><link rel="icon" href="/8.png" sizes="8x8">')).toBe('https://example.com/16.png');
    });
});

/** Every host is on the open internet, at one address */
const PUBLIC = '93.184.215.14';
const publicDns = async () => [PUBLIC];

describe('fetching previews', () => {
    const html = (title: string) => `<html><head><meta property="og:title" content="${title}"></head></html>`;
    const ok = (body: BodyInit, type = 'text/html; charset=utf-8') => new Response(body, { headers: { 'content-type': type } });

    test('reads each page once, however many links lead to it, and leaves out those it could not read', async () => {
        const asked: string[] = [];
        const connect = async (url: string) => {
            asked.push(url);
            if (url.includes('broken')) throw new Error('connection refused');
            if (url.includes('gone')) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/html' } });
            if (url.includes('image')) return ok('GIF89a', 'image/gif');
            return ok(html(new URL(url).pathname));
        };
        const previews = await fetchPreviews(
            ['https://a.example/one', 'https://a.example/one#part', 'https://a.example/two', 'https://a.example/one', 'https://a.example/broken', 'https://a.example/gone', 'https://a.example/image'],
            { connect, resolve: publicDns },
        );
        expect(asked.sort()).toEqual(['https://a.example/broken', 'https://a.example/gone', 'https://a.example/image', 'https://a.example/one', 'https://a.example/two']);
        expect([...previews.keys()]).toEqual(['https://a.example/one', 'https://a.example/two']);
        expect(previews.get('https://a.example/two')!.title).toBe('/two');
    });

    test('asks plainly, without saying whose site it is', async () => {
        let init: (RequestInit & { address: string }) | undefined;
        await readPreview('https://a.example/', { connect: async (_, given) => ((init = given), ok(html('T'))), resolve: publicDns });
        const headers = init!.headers as Record<string, string>;
        expect(headers['User-Agent']).toBe('Mozilla/5.0 (compatible; link-preview)');
        expect(headers['Accept-Language']).toBe('ja,en;q=0.8');
        expect(JSON.stringify(headers)).not.toMatch(/e-sp9|esp-9/);
        expect(init!.signal).toBeInstanceOf(AbortSignal);
        expect(init!.redirect).toBe('manual');
    });

    test('a cache kept between calls reads a page only the first time, a failed read included', async () => {
        let calls = 0;
        const connect = async (url: string) => (calls++, url.includes('down') ? new Response('', { status: 503 }) : ok(html('T')));
        const cache = new Map();
        for (let i = 0; i < 3; i++) await fetchPreviews(['https://a.example/', 'https://a.example/down'], { connect, resolve: publicDns, cache });
        expect(calls).toBe(2);
    });

    test('reads a page in the encoding it is written in', async () => {
        const sjis = new Uint8Array([...new TextEncoder().encode('<html><head><meta charset="Shift_JIS"><title>'), 0x83, 0x52, 0x81, 0x5b, 0x83, 0x71, 0x81, 0x5b, ...new TextEncoder().encode('</title></head></html>')]);
        const fromMeta = await readPreview('https://a.example/', { connect: async () => ok(sjis, 'text/html'), resolve: publicDns });
        expect(fromMeta!.title).toBe('コーヒー');
        const fromHeader = await readPreview('https://a.example/', { connect: async () => ok(sjis.slice(), 'text/html; charset=shift_jis'), resolve: publicDns });
        expect(fromHeader!.title).toBe('コーヒー');
        expect(await readPreview('https://a.example/', { connect: async () => ok(html('T'), 'text/html; charset=no-such-encoding'), resolve: publicDns })).toBeNull();
    });

    test('gives up on a page that does not answer in time, or keeps sending', async () => {
        // Answers only when it is given up on
        const silent = (_: string, init: RequestInit) =>
            new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
        let started = performance.now();
        expect(await readPreview('https://a.example/', { connect: silent, resolve: publicDns, timeout: 100 })).toBeNull();
        expect(performance.now() - started).toBeLessThan(1_000);

        // A host name that is never looked up
        started = performance.now();
        expect(await readPreview('https://a.example/', { connect: async () => ok(html('T')), resolve: () => new Promise(() => {}), timeout: 100 })).toBeNull();
        expect(performance.now() - started).toBeLessThan(1_000);

        // Sends its head, then nothing more and never closes
        const stalled = async () => ok(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('<html><head><title>Slow')) }));
        started = performance.now();
        expect(await readPreview('https://a.example/', { connect: stalled, resolve: publicDns, timeout: 100 })).toBeNull();
        expect(performance.now() - started).toBeLessThan(1_000);

        // An endless page is read up to its first megabyte
        const chunk = new TextEncoder().encode(' '.repeat(64 * 1024));
        let sent = 0;
        const endless = async () => ok(new ReadableStream({
            start: (c) => c.enqueue(new TextEncoder().encode(html('Endless'))),
            pull: (c) => ((sent += chunk.byteLength), c.enqueue(chunk)),
        }));
        expect(await readPreview('https://a.example/', { connect: endless, resolve: publicDns })).toMatchObject({ title: 'Endless' });
        expect(sent).toBeLessThan(2_000_000);
    });

    test('keeps a picture or an icon only when it would show here, and checks each once', async () => {
        const asked: string[] = [];
        const image = (headers: Record<string, string>, status = 200) => new Response('bytes', { status, headers: { 'content-type': 'image/png', ...headers } });
        const connect = async (url: string) => {
            asked.push(url);
            const { hostname, pathname } = new URL(url);
            if (hostname === 'page.example') {
                return ok(`<head><title>${pathname}</title><meta property="og:image" content="https://img.example${pathname}.png"><link rel="icon" href="https://img.example/shared-icon.svg"></head>`);
            }
            switch (pathname) {
                case '/open.png': return image({});
                case '/cross.png': return image({ 'Cross-Origin-Resource-Policy': 'cross-origin' });
                // Browsers refuse these on another site, as claude.ai does with its picture
                case '/own.png': return image({ 'Cross-Origin-Resource-Policy': 'same-origin' });
                case '/site.png': return image({ 'Cross-Origin-Resource-Policy': 'same-site' });
                case '/gone.png': return image({}, 404);
                case '/page.png': return ok('<html></html>');
                case '/slow.png': return new Promise<Response>(() => {});
                case '/shared-icon.svg': return image({ 'content-type': 'image/svg+xml' });
            }
            throw new Error(`unexpected ${url}`);
        };
        const names = ['open', 'cross', 'own', 'site', 'gone', 'page', 'slow'];
        const previews = await fetchPreviews(names.map((name) => `https://page.example/${name}`), { connect, resolve: publicDns, timeout: 100 });
        expect(names.map((name) => previews.get(`https://page.example/${name}`)!.image)).toEqual([
            'https://img.example/open.png', 'https://img.example/cross.png', null, null, null, null, null,
        ]);
        // A picture that does not answer in time costs only the picture
        expect(previews.get('https://page.example/slow')!.title).toBe('/slow');
        for (const preview of previews.values()) expect(preview.icon).toBe('https://img.example/shared-icon.svg');
        expect(asked.filter((url) => url.endsWith('shared-icon.svg'))).toHaveLength(1);
    });

    test('gives up on a real server that stalls, within the time', async () => {
        const server = Bun.serve({
            port: 0,
            fetch: () => new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('<html><head>')) }), { headers: { 'content-type': 'text/html' } }),
        });
        try {
            const started = performance.now();
            // Bun's own fetch, sent to the local server in place of the public address
            const preview = await readPreview('https://stall.example/', { connect: (_, init) => fetch(server.url, init), resolve: publicDns, timeout: 200 });
            expect(preview).toBeNull();
            expect(performance.now() - started).toBeLessThan(1_500);
        } finally {
            server.stop(true);
        }
    });

    test('stops when the budget for all the cards runs out, and leaves what is left as links', async () => {
        const aborted: string[] = [];
        const connect = (url: string, init: RequestInit) =>
            url.includes('slow')
                ? new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => (aborted.push(url), reject(new DOMException('aborted', 'AbortError')))))
                : Promise.resolve(ok(html('Fast')));
        const links = ['https://a.example/fast', ...Array.from({ length: 20 }, (_, i) => `https://a.example/slow${i}`)];
        const cache = new Map();
        const started = performance.now();
        const previews = await fetchPreviews(links, { connect, resolve: publicDns, timeout: 5_000, budget: 150, cache });
        expect(performance.now() - started).toBeLessThan(1_000);
        expect([...previews.keys()]).toEqual(['https://a.example/fast']);
        // What was being read is stopped, and not started past the budget
        expect(aborted.length).toBeGreaterThan(0);
        expect(aborted.length).toBeLessThanOrEqual(6);
        // Cut short, a page is read again when the dev server asks again
        await Bun.sleep(10);
        expect([...cache.keys()]).toEqual(['https://a.example/fast']);
    });
});

describe('only the open internet', () => {
    const ok = (body: string) => new Response(body, { headers: { 'content-type': 'text/html' } });
    const page = (title: string, head = '') => ok(`<html><head><title>${title}</title>${head}</head></html>`);

    test('tells public addresses from internal ones', () => {
        for (const address of ['93.184.215.14', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) expect(isPublicAddress(address)).toBe(true);
        for (const address of [
            '127.0.0.1', '10.0.0.5', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.100.100.200', '0.0.0.0', '224.0.0.1',
            '255.255.255.255', '192.0.2.1', '::', '::1', 'fe80::1', 'fd00:ec2::254', 'fc00::1', 'ff02::1', '::ffff:127.0.0.1',
            '::ffff:169.254.169.254', '64:ff9b::a00:5', '2001:db8::1', 'localhost', '', 'not an address',
            // Azure's host, which GitHub's runners can reach
            '168.63.129.16', '::ffff:168.63.129.16',
        ]) expect(isPublicAddress(address)).toBe(false);
    });

    test('never connects to a host with an internal address, written in the link or looked up', async () => {
        const dns: Record<string, string[]> = {
            'public.example': [PUBLIC],
            'loopback.example': ['127.0.0.1'],
            'private.example': ['10.0.0.5'],
            'metadata.example': ['169.254.169.254'],
            'mixed.example': [PUBLIC, '192.168.1.1'],
            'ula.example': ['fd00:ec2::254'],
            'mapped.example': ['::ffff:127.0.0.1'],
            'azure.example': ['168.63.129.16'],
            'nowhere.example': [],
        };
        const connected: string[] = [];
        const previews = await fetchPreviews([
            'https://public.example/', 'https://loopback.example/', 'https://private.example/', 'https://metadata.example/',
            'https://mixed.example/', 'https://ula.example/', 'https://mapped.example/', 'https://nowhere.example/',
            'https://azure.example/', 'http://168.63.129.16/machine?comp=goalstate',
            'http://127.0.0.1:8080/', 'http://[::1]/', 'http://169.254.169.254/latest/meta-data/', 'http://user:pass@public.example/x',
            // 127.0.0.1, spelled otherwise
            'http://2130706433/', 'http://0x7f.0.0.1/', 'http://127.1/',
        ], {
            connect: async (url) => (connected.push(url), page(url)),
            resolve: async (host) => dns[host] ?? [],
        });
        expect(connected).toEqual(['https://public.example/']);
        expect([...previews.keys()]).toEqual(['https://public.example/']);
    });

    test('connects to the very address it checked, IPv4 first', async () => {
        const addresses: string[] = [];
        await readPreview('https://both.example/', {
            connect: async (_, init) => (addresses.push(init.address), page('T')),
            resolve: async () => ['2606:4700:4700::1111', '1.1.1.1'],
        });
        expect(addresses).toEqual(['1.1.1.1']);
    });

    test('checks where every redirect leads before following it', async () => {
        const dns: Record<string, string[]> = { 'public.example': [PUBLIC], 'cdn.example': [PUBLIC], 'private.example': ['10.0.0.5'] };
        const connected: string[] = [];
        const redirect = (location: string, status = 302) => new Response(null, { status, headers: { location } });
        const connect = async (url: string) => {
            connected.push(url);
            const { hostname, pathname } = new URL(url);
            if (hostname === 'cdn.example') return pathname === '/final/picture.png' ? new Response('png', { headers: { 'content-type': 'image/png' } }) : page('Moved here', '<meta property="og:image" content="picture.png">');
            switch (pathname) {
                case '/moved': return redirect('https://cdn.example/final/', 301);
                case '/to-metadata': return redirect('http://169.254.169.254/latest/meta-data/');
                case '/to-private': return redirect('https://private.example/admin');
                case '/to-loopback': return redirect('http://[::1]:3000/');
                case '/relative': return redirect('/moved', 307);
                case '/loop': return redirect('/loop');
                case '/picture-elsewhere': return page('Picture elsewhere', '<meta property="og:image" content="https://public.example/picture-to-private.png">');
                case '/picture-to-private.png': return redirect('https://private.example/picture.png');
            }
            throw new Error(`unexpected ${url}`);
        };
        const resolve = async (host: string) => dns[host] ?? [];
        const previews = await fetchPreviews(
            ['/moved', '/to-metadata', '/to-private', '/to-loopback', '/relative', '/loop', '/picture-elsewhere'].map((path) => `https://public.example${path}`),
            { connect, resolve },
        );
        // Followed, and its picture taken from where it ended up
        expect(previews.get('https://public.example/moved')).toEqual({ title: 'Moved here', description: '', image: 'https://cdn.example/final/picture.png', icon: null });
        expect(previews.get('https://public.example/relative')!.title).toBe('Moved here');
        for (const path of ['/to-metadata', '/to-private', '/to-loopback', '/loop']) expect(previews.has(`https://public.example${path}`)).toBe(false);
        // A picture that is moved inside is left out
        expect(previews.get('https://public.example/picture-elsewhere')!.image).toBeNull();
        expect(connected.filter((url) => !/^https:\/\/(public|cdn)\.example\//.test(url))).toEqual([]);
        // Gives up on a loop after 5 redirects
        expect(connected.filter((url) => url.endsWith('/loop'))).toHaveLength(6);
    });

    test('the real connection goes to the address, and names the host', async () => {
        let seen: { host: string | null; path: string } | undefined;
        const server = Bun.serve({
            port: 0,
            fetch: (req) => ((seen = { host: req.headers.get('host'), path: new URL(req.url).pathname }), new Response('ok')),
        });
        try {
            const response = await connectTo(`http://pinned.example:${server.port}/page?a=1`, { address: '127.0.0.1', redirect: 'manual' });
            expect(await response.text()).toBe('ok');
            expect(seen).toEqual({ host: `pinned.example:${server.port}`, path: '/page' });
        } finally {
            server.stop(true);
        }
    });
});
