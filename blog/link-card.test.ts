import { describe, expect, test } from 'bun:test';
import { renderArticle, standaloneLinks } from './article';
import { fetchPreviews, type LinkPreview, parsePreview, readPreview } from './link-preview';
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

    test('links within this site, to posts brought over from the old blog, and not on the web stay links', async () => {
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

describe('fetching previews', () => {
    const html = (title: string) => `<html><head><meta property="og:title" content="${title}"></head></html>`;
    const ok = (body: BodyInit, type = 'text/html; charset=utf-8') => new Response(body, { headers: { 'content-type': type } });

    test('reads each page once, however many links lead to it, and leaves out those it could not read', async () => {
        const asked: string[] = [];
        const fetch = async (url: string) => {
            asked.push(url);
            if (url.includes('broken')) throw new Error('connection refused');
            if (url.includes('gone')) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/html' } });
            if (url.includes('image')) return ok('GIF89a', 'image/gif');
            return ok(html(new URL(url).pathname));
        };
        const previews = await fetchPreviews(
            ['https://a.example/one', 'https://a.example/one#part', 'https://a.example/two', 'https://a.example/one', 'https://a.example/broken', 'https://a.example/gone', 'https://a.example/image'],
            { fetch },
        );
        expect(asked.sort()).toEqual(['https://a.example/broken', 'https://a.example/gone', 'https://a.example/image', 'https://a.example/one', 'https://a.example/two']);
        expect([...previews.keys()]).toEqual(['https://a.example/one', 'https://a.example/two']);
        expect(previews.get('https://a.example/two')!.title).toBe('/two');
    });

    test('asks plainly, without saying whose site it is', async () => {
        let init: RequestInit | undefined;
        await readPreview('https://a.example/', { fetch: async (_, given) => ((init = given), ok(html('T'))) });
        const headers = init!.headers as Record<string, string>;
        expect(headers['User-Agent']).toBe('Mozilla/5.0 (compatible; link-preview)');
        expect(headers['Accept-Language']).toBe('ja,en;q=0.8');
        expect(JSON.stringify(headers)).not.toContain('esp-9');
        expect(init!.signal).toBeInstanceOf(AbortSignal);
    });

    test('a cache kept between calls reads a page only the first time, a failed read included', async () => {
        let calls = 0;
        const fetch = async (url: string) => (calls++, url.includes('down') ? new Response('', { status: 503 }) : ok(html('T')));
        const cache = new Map();
        for (let i = 0; i < 3; i++) await fetchPreviews(['https://a.example/', 'https://a.example/down'], { fetch, cache });
        expect(calls).toBe(2);
    });

    test('reads a page in the encoding it is written in', async () => {
        const sjis = new Uint8Array([...new TextEncoder().encode('<html><head><meta charset="Shift_JIS"><title>'), 0x83, 0x52, 0x81, 0x5b, 0x83, 0x71, 0x81, 0x5b, ...new TextEncoder().encode('</title></head></html>')]);
        const fromMeta = await readPreview('https://a.example/', { fetch: async () => ok(sjis, 'text/html') });
        expect(fromMeta!.title).toBe('コーヒー');
        const fromHeader = await readPreview('https://a.example/', { fetch: async () => ok(sjis.slice(), 'text/html; charset=shift_jis') });
        expect(fromHeader!.title).toBe('コーヒー');
        expect(await readPreview('https://a.example/', { fetch: async () => ok(html('T'), 'text/html; charset=no-such-encoding') })).toBeNull();
    });

    test('gives up on a page that does not answer in time, or keeps sending', async () => {
        // Answers only when it is given up on
        const silent = (_: string, init: RequestInit) =>
            new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
        let started = performance.now();
        expect(await readPreview('https://a.example/', { fetch: silent, timeout: 100 })).toBeNull();
        expect(performance.now() - started).toBeLessThan(1_000);

        // Sends its head, then nothing more and never closes
        const stalled = async () => ok(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('<html><head><title>Slow')) }));
        started = performance.now();
        expect(await readPreview('https://a.example/', { fetch: stalled, timeout: 100 })).toBeNull();
        expect(performance.now() - started).toBeLessThan(1_000);

        // An endless page is read up to its first megabyte
        const chunk = new TextEncoder().encode(' '.repeat(64 * 1024));
        let sent = 0;
        const endless = async () => ok(new ReadableStream({
            start: (c) => c.enqueue(new TextEncoder().encode(html('Endless'))),
            pull: (c) => ((sent += chunk.byteLength), c.enqueue(chunk)),
        }));
        expect(await readPreview('https://a.example/', { fetch: endless })).toMatchObject({ title: 'Endless' });
        expect(sent).toBeLessThan(2_000_000);
    });

    test('keeps a picture or an icon only when it would show here, and checks each once', async () => {
        const asked: string[] = [];
        const image = (headers: Record<string, string>, status = 200) => new Response('bytes', { status, headers: { 'content-type': 'image/png', ...headers } });
        const fetch = async (url: string) => {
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
        const previews = await fetchPreviews(names.map((name) => `https://page.example/${name}`), { fetch, timeout: 100 });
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
            expect(await readPreview(server.url.href, { timeout: 200 })).toBeNull();
            expect(performance.now() - started).toBeLessThan(1_500);
        } finally {
            server.stop(true);
        }
    });
});
