import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chromium, type Browser, type Page } from '@playwright/test';
import type { Post } from './microcms';
import { renderIndex, renderPost } from './pages';
import { serveBlogStyles } from './site';

const widths = [390, 768, 769, 1440];
const bodyAlt = '青いラインが入ったコーヒーカップ';
const cover = { url: '/cover.svg', width: 1200, height: 630 };
const social = { url: 'https://images.microcms-assets.io/fixtures/social.png', width: 800, height: 420 };
const posts: Post[] = [
    {
        id: 'coffee',
        title: 'コーヒーカップの記録',
        description: '毎日使う道具について。',
        content: `<p>朝の一杯に使うカップです。</p><figure><img src="/cover.svg" alt="${bodyAlt}" width="1200" height="630"></figure>`,
        publishedAt: '2026-11-21T00:00:00Z',
        revisedAt: '2026-11-21T00:00:00Z',
        category: 'coffee',
        tags: [],
        eyecatch: cover,
        ogImage: social,
    },
    {
        id: 'gadgets',
        title: 'ガジェット & 道具',
        description: '机の上に残ったもの。',
        content: '<p>長く使っている道具です。</p>',
        publishedAt: '2026-11-20T00:00:00Z',
        revisedAt: '2026-11-20T00:00:00Z',
        category: 'technology',
        tags: [],
        eyecatch: cover,
        ogImage: null,
    },
];
const coverSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630"><path fill="#182530" d="M0 0h1200v630H0z"/><path fill="#93c5df" d="M440 175h280v205a60 60 0 0 1-60 60H500a60 60 0 0 1-60-60z"/><path fill="none" stroke="#93c5df" stroke-width="18" d="M720 210h42a56 56 0 0 1 0 112h-42"/><path fill="#30729b" d="M440 295h280v32H440z"/></svg>';

let server: ReturnType<typeof Bun.serve>;
let browser: Browser;

beforeAll(async () => {
    const html = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        development: false,
        routes: {
            '/blog': html(renderIndex(posts)),
            '/blog/coffee': html(await renderPost(posts, 0)),
            '/blog.css': serveBlogStyles,
            '/cover.svg': new Response(coverSvg, { headers: { 'Content-Type': 'image/svg+xml' } }),
        },
        fetch: () => new Response(null, { status: 404 }),
    });
    browser = await chromium.launch();
}, 30_000);

afterAll(async () => {
    try {
        await browser?.close();
    } finally {
        server?.stop(true);
    }
});

async function visit(width: number, path: string, check: (page: Page) => Promise<void>): Promise<void> {
    const page = await browser.newPage({ viewport: { width, height: width === 1440 ? 900 : 844 }, reducedMotion: 'reduce' });
    try {
        await page.route('https://**/*', route => route.abort());
        await page.goto(new URL(path, server.url).href);
        await check(page);
    } finally {
        await page.close();
    }
}

async function exposedNodes(page: Page) {
    const cdp = await page.context().newCDPSession(page);
    try {
        const { nodes } = await cdp.send('Accessibility.getFullAXTree');
        return nodes.filter(node => !node.ignored);
    } finally {
        await cdp.detach();
    }
}

type AXNodes = Awaited<ReturnType<typeof exposedNodes>>;
const role = (node: AXNodes[number]) => node.role?.value;
const name = (node: AXNodes[number]) => node.name?.value;

function headlineNodes(nodes: AXNodes, title: string) {
    return nodes.filter(node => !['StaticText', 'InlineTextBox'].includes(role(node)) &&
        name(node)?.replace(/\s+→$/, '') === title);
}

test.each(widths)('post cards expose each headline only as its linked heading at %dpx', async width => {
    await visit(width, '/blog', async page => {
        const nodes = await exposedNodes(page);
        for (const { title } of posts) {
            // The card's heading and nested link share one headline, including its CSS arrow.
            const titled = headlineNodes(nodes, title);
            expect(titled.map(role)).toEqual(['heading', 'link']);
            expect(titled[1]!.parentId).toBe(titled[0]!.nodeId);
        }
        expect(nodes.filter(node => role(node) === 'image').map(name)).toEqual([]);
    });
}, 30_000);

test.each(widths)('an article exposes its headline once and preserves body alt and sharing metadata at %dpx', async width => {
    await visit(width, '/blog/coffee', async page => {
        const { title } = posts[0]!;
        expect(await page.locator('.article-body img').getAttribute('alt')).toBe(bodyAlt);
        const meta = (selector: string) => page.locator(`meta[${selector}]`).getAttribute('content');
        expect(await meta('property="og:image"')).toBe(social.url);
        expect(await meta('property="og:image:width"')).toBe(String(social.width));
        expect(await meta('property="og:image:height"')).toBe(String(social.height));
        expect(await meta('property="og:image:alt"')).toBe(title);
        expect(await meta('name="twitter:image"')).toBe(social.url);
        expect(await meta('name="twitter:image:alt"')).toBe(title);
        expect(await meta('name="twitter:card"')).toBe('summary_large_image');
        const structured = JSON.parse(await page.locator('script[type="application/ld+json"]').innerText());
        expect(structured).toMatchObject({ '@type': 'BlogPosting', headline: title });
        expect(structured).not.toHaveProperty('image');

        const nodes = await exposedNodes(page);
        const titled = headlineNodes(nodes, title);
        expect(titled.map(role)).toEqual(['heading']);
        expect(nodes.filter(node => role(node) === 'image').map(name)).toEqual([bodyAlt]);
    });
}, 30_000);
