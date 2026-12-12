import { expect, test } from 'bun:test';
import { FORMER_ORIGIN, ORIGIN, renderLlms, renderRobots, renderSitemap, jsonLd } from './discovery';
import { renderIndex as renderBlogIndex, renderPost } from './blog/pages';
import type { Post } from './blog/microcms';
import { SEED } from './cms/seed';
import { renderIndex as renderWorkIndex } from './work/pages';

const post: Post = {
    id: 'fixture-post', title: 'A [post] </script>', description: '', content: '<p>Hello</p>',
    publishedAt: '2025-01-01T00:00:00Z', revisedAt: '2025-02-01T00:00:00Z',
    category: null, tags: [], eyecatch: null, ogImage: null,
};
const index = await Bun.file(new URL('./index.html', import.meta.url)).text();
const hire = await Bun.file(new URL('./hire.html', import.meta.url)).text();
const things = await Bun.file(new URL('./things.html', import.meta.url)).text();
const omnis = await Bun.file(new URL('./omnis.html', import.meta.url)).text();
const data = (html: string) => [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].map(match => JSON.parse(match[1]!));
const homeName = '片田 凌太（Ryota Katada）';
const homeDescription = '片田 凌太（かただ りょうた、カタダリョウタ、Ryota Katada）のポートフォリオ。プロダクトエンジニア。TypeScript、React、Rust、自作キーボード。';

test('the site is at https://e-sp9.dev, and every page names it as its address', () => {
    expect(ORIGIN).toBe('https://e-sp9.dev');
    for (const [html, path] of [[index, ''], [hire, '/hire'], [things, '/things'], [omnis, '/omnis']] as const) {
        expect(html).toContain(`<link rel="canonical" href="${ORIGIN}${path}">`);
        expect(html).toContain(`<meta property="og:url" content="${ORIGIN}${path}">`);
        const urls = JSON.stringify(data(html)).match(/https?:\/\/[^"]+/g) ?? [];
        expect(urls.filter(url => /^https?:\/\/(?:[\w-]+\.)*(?:esp-9|e-sp9)\.dev\b/i.test(url) && !url.startsWith(`${ORIGIN}/`))).toEqual([]);
        expect(html).not.toContain(new URL(FORMER_ORIGIN).hostname);
    }
    expect(JSON.stringify(data(index))).toContain(`"url":"${ORIGIN}/"`);
    expect(JSON.stringify(data(hire))).toContain(`"url":"${ORIGIN}/hire"`);
    const work = renderWorkIndex(SEED.works);
    expect(work).toContain(`<link rel="canonical" href="${ORIGIN}/work">`);
    expect(work).toContain(`<meta property="og:url" content="${ORIGIN}/work">`);
    expect(renderBlogIndex([post])).toContain(`<link rel="canonical" href="${ORIGIN}/blog">`);
});

test('sitemap lists the canonical main pages, fixture cases and all posts with known dates only', () => {
    const cases = [{ ...SEED.works[0]!, slug: 'fixture-case' }];
    const xml = renderSitemap([post], cases);
    for (const path of ['/', '/omnis', '/things', '/hire', '/work', '/blog', '/work/fixture-case', '/blog/fixture-post']) {
        expect(xml).toContain(`<loc>https://e-sp9.dev${path}</loc>`);
    }
    expect(xml.match(/<url>/g)).toHaveLength(8);
    expect(xml.match(/<lastmod>/g)).toHaveLength(1);
    expect(xml).toContain(`<lastmod>${post.revisedAt}</lastmod>`);
    expect(renderSitemap([{ ...post, revisedAt: '' }], [])).toContain(`<lastmod>${post.publishedAt}</lastmod>`);
    expect(renderSitemap([], [])).not.toContain('<lastmod>');
});

test('robots allows every crawler and advertises the sitemap', () => {
    expect(renderRobots()).toBe('User-agent: *\nAllow: /\n\nSitemap: https://e-sp9.dev/sitemap.xml\n');
});

test('llms uses existing copy and links in the llmstxt structure', () => {
    const llms = renderLlms(index, hire, [post], SEED.works);
    expect(llms).toStartWith(`# ${homeName}\n\n> ${homeDescription}\n\n`);
    for (const heading of ['## HIRE', '## LINKS', '## BLOG']) expect(llms).toContain(heading);
    for (const value of ['業務委託の開発', 'スポットの相談', '講師', 'https://x.com/e___sp9']) expect(llms).toContain(value);
    expect(llms).toContain('[A \\[post\\] \\</script\\>](https://e-sp9.dev/blog/fixture-post)');
    expect(llms).toContain('- [HOME](https://e-sp9.dev/)\n- [OMNIS](https://e-sp9.dev/omnis)\n- [THINGS](https://e-sp9.dev/things)');
    for (const item of SEED.works) expect(llms).toContain(`https://e-sp9.dev/work/${item.slug}`);
    expect(renderLlms(index, hire, [], [])).not.toContain('/blog/fixture-post');
});

test('llms escapes angle brackets so titles cannot become autolinks inside link labels', () => {
    const title = 'A <https://example.com>';
    const llms = renderLlms(index, hire, [{ ...post, id: 'autolink-post', title }], [{ ...SEED.works[0]!, slug: 'autolink-case', title }]);
    expect(llms).toContain('[A \\<https://example.com\\>](https://e-sp9.dev/blog/autolink-post)');
    expect(llms).toContain('[A \\<https://example.com\\>](https://e-sp9.dev/work/autolink-case)');
    expect(llms).not.toMatch(/(?<!\\)<https:\/\/example\.com/);
});

test('home metadata identifies the person by name and readings', () => {
    const title = `${homeName} / PORTFOLIO`;
    expect(index).toContain(`<title>${title}</title>`);
    expect(index).toContain(`<meta property="og:title" content="${title}">`);
    expect(index).toContain('<meta property="og:site_name" content="片田 凌太 | RYOTA KATADA">');
    expect(index).toMatch(new RegExp(`<meta name="description"\\s+content="${homeDescription}">`));
    expect(index).toMatch(new RegExp(`<meta property="og:description"\\s+content="${homeDescription}">`));
});

test('hire, things, work and blog descriptions identify the site owner', () => {
    const hireDescription = '受けられる仕事の形は、業務委託の開発、スポットの相談、講師の3つ。連絡先は X（@e___sp9）。片田 凌太（エンジニア）の仕事の依頼窓口。';
    expect(hire).toContain(`<meta property="og:description" content="${hireDescription}">`);
    for (const [html, description] of [
        [hire, hireDescription],
        [things, 'Things I like — gear and objects I actually use, picked by 片田 凌太（Ryota Katada）.'],
        [renderWorkIndex(SEED.works), '片田 凌太（Ryota Katada）の仕事の事例。'],
        [renderBlogIndex([post]), '技術とガジェットとコーヒーと、日々のこと。片田 凌太（Ryota Katada）のブログです。'],
    ]) expect(html).toContain(`<meta name="description" content="${description}">`);
});

test('static pages contain parseable Person and Services structured data', () => {
    const person = data(index)[0];
    expect(person['@type']).toBe('Person');
    expect(person.name).toBe('片田 凌太');
    expect(person.alternateName).toEqual(['かただ りょうた', 'カタダリョウタ', 'Ryota Katada', 'RYOTA KATADA']);
    expect(person.jobTitle).toBe('エンジニア');
    expect(person.sameAs).toEqual(['https://github.com/e-sp9', 'https://x.com/e___sp9']);
    for (const url of person.sameAs) expect(index).toContain(`href="${url}"`);
    const services = data(hire)[0]['@graph'];
    expect(services).toHaveLength(3);
    for (const service of services) {
        expect(service['@type']).toBe('Service');
        expect(hire).toContain(`<li>${service.name}</li>`);
    }
});

test('article JSON-LD matches displayed headline and dates and safely handles script end tags', async () => {
    const html = await renderPost([post], 0);
    const article = data(html)[0];
    expect(article['@type']).toBe('BlogPosting');
    expect(article.author).toEqual({ '@type': 'Person', name: '片田 凌太', url: 'https://e-sp9.dev/' });
    expect(article.headline).toBe(post.title);
    expect(article.datePublished).toBe(post.publishedAt);
    expect(article.dateModified).toBe(post.revisedAt);
    const sameDay = data(await renderPost([{ ...post, revisedAt: post.publishedAt }], 0))[0];
    expect(sameDay).not.toHaveProperty('dateModified');
    await expect(renderPost([], 0)).rejects.toThrow('No post at index 0');
    expect(jsonLd({ value: '</script>' })).not.toContain('></script></script>');
});

test('/omnis names its image for link previews, at its own address and with the license of the design', async () => {
    // Copied to dist/omnis/ by the build (package.json: cp -r ./public/*)
    expect(await Bun.file(new URL('./public/omnis/hero_yoru.jpg', import.meta.url)).exists()).toBe(true);
    for (const [name, value] of [
        ['og:image', 'https://e-sp9.dev/omnis/hero_yoru.jpg'], ['og:image:width', '1600'], ['og:image:height', '900'],
        ['og:title', 'RYOTA KATADA / OMNIS'], ['og:type', 'website'],
    ]) expect(omnis).toContain(`<meta property="${name}" content="${value}">`);
    expect(omnis).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(omnis).toContain('<title>RYOTA KATADA / OMNIS</title>');
    expect(data(omnis)).toEqual([expect.objectContaining({
        '@type': 'CreativeWork', name: 'Omnis', url: `${ORIGIN}/omnis`, license: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    })]);
});
