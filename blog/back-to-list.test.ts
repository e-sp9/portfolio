import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chromium, type Browser, type Page } from '@playwright/test';
import { renderIndex, renderPost } from './pages';
import { serveBlogStyles } from './site';
import basePost from './fixtures/theme-toggle/post.json';

// ← ALL POSTS on an article (Issue #163): above the post, and again below the older and newer posts,
// where a reader who has finished it looks for the way on. Measured with the stylesheet the build makes.

const posts = [
    { ...basePost, id: 'newest', title: '最新記事: ポートフォリオの設計と実装' },
    { ...basePost, id: 'middle', title: '中間記事: レスポンシブ設計のメモ', content: '<p>本文の<a href="https://example.com/">リンク</a>のあとに続く段落。</p>' },
    { ...basePost, id: 'oldest', title: '最古記事: サイト公開の記録' },
];
/** Long enough that reaching the links scrolls the page */
const long = { ...posts[1]!, id: 'long', content: Array.from({ length: 40 }, (_, i) => `<p>長い記事の段落 ${i + 1}。</p>`).join('') };

const TOP = '.blog-head .blog-back';
const BOTTOM = '.article-back .blog-back';
const BACK = [TOP, BOTTOM] as const;

interface BackLink {
    href: string | null;
    rel: string | null;
    target: string | null;
    text: string;
    /** aria-hidden and text of each span inside */
    spans: { hidden: string | null; text: string }[];
}

/** The links back to the list, with their attributes and text */
async function backLinks(html: string): Promise<BackLink[]> {
    const links: BackLink[] = [];
    await new HTMLRewriter()
        .on('a.blog-back', {
            element(el) {
                links.push({ href: el.getAttribute('href'), rel: el.getAttribute('rel'), target: el.getAttribute('target'), text: '', spans: [] });
            },
            text(chunk) {
                links.at(-1)!.text += chunk.text;
            },
        })
        .on('a.blog-back span', {
            element(el) {
                links.at(-1)!.spans.push({ hidden: el.getAttribute('aria-hidden'), text: '' });
            },
            text(chunk) {
                links.at(-1)!.spans.at(-1)!.text += chunk.text;
            },
        })
        .transform(new Response(html))
        .text();
    return links.map(link => ({ ...link, text: link.text.replace(/\s+/g, ' ').trim() }));
}

describe('the way back to the list on a post', () => {
    test.each([0, 1, 2])('links /blog in the same tab above the post and below its neighbours (post %d of 3)', async (index) => {
        const html = await renderPost(posts, index);
        const back = { href: '/blog', rel: null, target: null, text: '&#x2190; ALL POSTS', spans: [{ hidden: 'true', text: '&#x2190; ' }] };
        expect(await backLinks(html)).toEqual([back, back]);
        // Above the post, beside its count; then below the older and newer posts, before work and hire, inside the screen
        const link = '<a class="blog-link blog-back" href="/blog">';
        const first = html.indexOf(link);
        const at = [
            html.indexOf('<main id="blog-screen"'),
            html.indexOf('<div class="blog-head">'),
            first,
            html.indexOf('<article class="article">'),
            html.indexOf('<nav class="article-nav"'),
            html.indexOf('<div class="article-back">'),
            html.indexOf(link, first + 1),
            html.indexOf('<nav class="article-more"'),
            html.indexOf('</main>'),
        ];
        expect(at.every(position => position >= 0)).toBe(true);
        expect(at.every((position, i) => i === 0 || position > at[i - 1]!)).toBe(true);
    });

    test('a post without neighbours has both', async () => {
        expect((await backLinks(await renderPost([posts[0]!], 0))).map(link => link.href)).toEqual(['/blog', '/blog']);
    });

    test('the list of posts does not', () => {
        const html = renderIndex(posts);
        expect(html).not.toContain('blog-back');
        expect(html).not.toContain('article-back');
    });
});

type Theme = 'light' | 'dark';

const widths = [375, 768, 769, 1280, 1440];
const themes: Theme[] = ['light', 'dark'];
const states = ['rest', 'hover', 'focus'] as const;
const height = 812;

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
    const [html, longHtml, css] = await Promise.all([
        renderPost(posts, 1),
        renderPost([posts[0]!, long, posts[2]!], 1),
        serveBlogStyles().then(response => response.text()),
    ]);
    const page = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        development: false,
        routes: {
            '/blog': page(renderIndex(posts)),
            '/blog/middle': page(html),
            '/blog/long': page(longHtml),
            '/blog.css': new Response(css, { headers: { 'Content-Type': 'text/css; charset=utf-8' } }),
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

async function open(width: number, theme: Theme, { touch = false, path = '/blog/middle' } = {}): Promise<Page> {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce', hasTouch: touch, isMobile: touch });
    await page.route('**/*', route => (new URL(route.request().url()).origin === server.url.origin ? route.continue() : route.abort()));
    await page.addInitScript(theme => localStorage.setItem('portfolio-theme', theme), theme);
    const response = await page.goto(new URL(path, server.url).href);
    expect(response?.ok()).toBe(true);
    expect(await page.locator('body').evaluate(el => el.classList.contains('dark-mode'))).toBe(theme === 'dark');
    return page;
}

/** Waits for colour transitions to end */
async function settle(page: Page, selector: string): Promise<void> {
    await page.locator(selector).evaluate(async el => {
        await Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished));
    });
}

/** Presses Tab (or Shift+Tab) until `selector` has the keyboard focus */
async function tabTo(page: Page, selector: string, key = 'Tab'): Promise<void> {
    const focused = () => page.evaluate(selector => document.activeElement?.matches(`${selector}:focus-visible`) ?? false, selector);
    for (let i = 0; i < 20 && !await focused(); i++) await page.keyboard.press(key);
    expect(await focused()).toBe(true);
}

type Rgb = readonly [red: number, green: number, blue: number];

function parseColor(value: string): Rgb {
    const parts = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(value);
    if (!parts) throw new Error(`Expected an opaque rgb() color, got "${value}"`);
    return [Number(parts[1]), Number(parts[2]), Number(parts[3])];
}

function luminance([red, green, blue]: Rgb): number {
    const linear = (value: number) => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

/** The lowest contrast of the text against every pixel behind it, the dot grid and the CRT overlays included */
async function minimumContrast(page: Page, selector: string): Promise<number> {
    const { color, clips } = await page.locator(selector).evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const clips = Array.from(range.getClientRects(), ({ left, top, right, bottom }) => {
            const x = Math.floor(left);
            const y = Math.floor(top);
            return { x, y, width: Math.ceil(right) - x, height: Math.ceil(bottom) - y };
        });
        return { color: getComputedStyle(el).color, clips };
    });
    expect(clips.length).toBeGreaterThan(0);
    const backdrops: string[] = [];
    for (const clip of clips) {
        // Hide the ink without reflow, so the screenshot holds what is behind it
        const backdrop = await page.screenshot({ clip, animations: 'disabled', style: `${selector} { opacity: 0 !important; }` });
        backdrops.push(backdrop.toString('base64'));
    }
    const colors = await page.evaluate(async backdrops => {
        const colors = new Map<number, [number, number, number]>();
        for (const png of backdrops) {
            const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), char => char.charCodeAt(0))], { type: 'image/png' }));
            const canvas = new OffscreenCanvas(image.width, image.height);
            const ctx = canvas.getContext('2d')!;
            ctx.drawImage(image, 0, 0);
            const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
            for (let i = 0; i < pixels.length; i += 4) {
                colors.set((pixels[i]! << 16) | (pixels[i + 1]! << 8) | pixels[i + 2]!, [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!]);
            }
        }
        return [...colors.values()];
    }, backdrops);
    expect(colors.length).toBeGreaterThan(0);
    const ink = luminance(parseColor(color));
    return Math.min(...colors.map(rgb => {
        const surface = luminance(rgb);
        return (Math.max(ink, surface) + 0.05) / (Math.min(ink, surface) + 0.05);
    }));
}

interface AxNode {
    nodeId: string;
    ignored: boolean;
    role?: { value: string };
    name?: { value: string };
    childIds?: string[];
    backendDOMNodeId?: number;
}

describe('read by assistive tech', () => {
    test.each([375, 1280])('both links are named ALL POSTS, without the arrow, at %dpx', async (width) => {
        const page = await open(width, 'light');
        try {
            const cdp = await page.context().newCDPSession(page);
            await cdp.send('DOM.getDocument', { depth: -1 });
            const { nodes } = await cdp.send('Accessibility.getFullAXTree') as unknown as { nodes: AxNode[] };
            const byId = new Map(nodes.map(node => [node.nodeId, node]));
            /** The text of a node's subtree that assistive tech is given */
            const spoken = (node: AxNode): string[] => (node.childIds ?? []).flatMap(id => {
                const child = byId.get(id);
                if (!child || child.ignored) return [];
                return child.role?.value === 'StaticText' ? [child.name?.value ?? ''] : spoken(child);
            });
            const back = [];
            for (const node of nodes.filter(node => !node.ignored && node.role?.value === 'link' && node.name?.value.includes('ALL POSTS'))) {
                const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: node.backendDOMNodeId! });
                const { result } = await cdp.send('Runtime.callFunctionOn', {
                    objectId: object.objectId!,
                    functionDeclaration: 'function () { return [this.getAttribute("href"), this.matches(".blog-back")]; }',
                    returnByValue: true,
                });
                back.push({ name: node.name!.value, text: spoken(node).join('').trim(), element: result.value });
            }
            const link = { name: 'ALL POSTS', text: 'ALL POSTS', element: ['/blog', true] };
            expect(back).toEqual([link, link]);
        } finally {
            await page.close();
        }
    }, 30_000);
});

describe.each(themes)('%s theme', (theme) => {
    test.each(widths)('stays on one line inside the page, under the head and below the older and newer posts, at %dpx', async (width) => {
        const page = await open(width, theme);
        try {
            await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
            const layout = await page.evaluate(selectors => {
                const box = (el: Element) => el.getBoundingClientRect().toJSON() as DOMRect;
                const fits = (el: Element) => el.scrollWidth <= el.clientWidth;
                const lines = (el: Element) => {
                    const range = document.createRange();
                    range.selectNodeContents(el);
                    return Array.from(range.getClientRects(), rect => rect.toJSON() as DOMRect);
                };
                const screen = document.querySelector('#blog-screen')!;
                return {
                    viewport: document.documentElement.clientWidth,
                    pageFits: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
                    screen: box(screen),
                    screenFits: fits(screen),
                    article: box(document.querySelector('.article')!),
                    nav: box(document.querySelector('.article-nav')!),
                    more: box(document.querySelector('.article-more')!),
                    links: selectors.map(selector => {
                        const link = document.querySelector(selector)!;
                        return { box: box(link), parent: box(link.parentElement!), fits: fits(link), parentFits: fits(link.parentElement!), lines: lines(link) };
                    }),
                };
            }, BACK);
            expect(layout.pageFits).toBe(true);
            expect(layout.screenFits).toBe(true);
            for (const link of layout.links) {
                expect(link.fits).toBe(true);
                expect(link.parentFits).toBe(true);
                expect(link.lines.length).toBeGreaterThan(0);
                for (const line of link.lines) {
                    // One line: every piece of text on the first one's row
                    expect(Math.abs(line.top - link.lines[0]!.top)).toBeLessThan(1);
                    expect(line.left).toBeGreaterThanOrEqual(link.parent.left - 0.5);
                    expect(line.right).toBeLessThanOrEqual(link.parent.right + 0.5);
                    expect(line.left).toBeGreaterThanOrEqual(layout.screen.left);
                    expect(line.right).toBeLessThanOrEqual(layout.screen.right);
                    expect(line.right).toBeLessThanOrEqual(layout.viewport);
                }
            }
            const [top, bottom] = layout.links;
            // Above: in the head over the post. Below: 20px under the older and newer posts, its text on the left
            // edge of their column, and 28px above work and hire.
            expect(top!.parent.bottom).toBeLessThanOrEqual(layout.article.top);
            expect(Math.round(bottom!.parent.top - layout.nav.bottom)).toBe(20);
            expect(Math.round(layout.more.top - bottom!.parent.bottom)).toBe(28);
            expect(bottom!.lines[0]!.left).toBeCloseTo(layout.nav.left, 0);
            expect(bottom!.parent.left).toBeCloseTo(layout.nav.left, 1);
            expect(bottom!.parent.right).toBeCloseTo(layout.nav.right, 1);
        } finally {
            await page.close();
        }
    }, 30_000);

    test.each(widths)('keeps 4.5:1 or more at rest, on hover and on focus, and underlines on hover, at %dpx', async (width) => {
        const page = await open(width, theme);
        try {
            // In the order of the page, so Tab reaches each from the one before
            for (const selector of BACK) {
                const link = page.locator(selector);
                for (const state of states) {
                    if (state === 'hover') {
                        await link.hover();
                        expect(await link.evaluate(el => el.matches(':hover'))).toBe(true);
                    } else if (state === 'focus') {
                        await page.mouse.move(0, 0);
                        await tabTo(page, selector);
                    }
                    await settle(page, selector);
                    expect(await minimumContrast(page, selector)).toBeGreaterThanOrEqual(4.5);
                    const style = await link.evaluate(el => {
                        const style = getComputedStyle(el);
                        return { color: style.color, decoration: style.textDecorationLine, outline: style.outlineStyle };
                    });
                    // The colours of the top link before; hovering underlines instead of changing the colour
                    expect(style.color).toBe(theme === 'light' ? 'rgb(29, 78, 216)' : 'rgb(96, 165, 250)');
                    expect(style.decoration).toBe(state === 'hover' ? 'underline' : 'none');
                    expect(style.outline).toBe(state === 'focus' ? 'solid' : 'none');
                }
            }
        } finally {
            await page.close();
        }
    }, 60_000);

    test.each(widths)('shows the focus ring below the fixed header, with Tab and with Shift+Tab, at %dpx', async (width) => {
        const page = await open(width, theme, { path: '/blog/long' });
        try {
            const expectClear = async (selector: string) => {
                const ring = await page.locator(selector).evaluate(el => {
                    const style = getComputedStyle(el);
                    const rect = el.getBoundingClientRect();
                    const outside = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
                    const middle = (rect.top + rect.bottom) / 2;
                    return {
                        focused: el === document.activeElement && el.matches(':focus-visible'),
                        style: style.outlineStyle,
                        top: rect.top - outside,
                        bottom: rect.bottom + outside,
                        shown: el.contains(document.elementFromPoint((rect.left + rect.right) / 2, middle)),
                        headerBottom: document.querySelector('#exp-header')!.getBoundingClientRect().bottom,
                        viewport: window.innerHeight,
                        scrolled: window.scrollY,
                    };
                });
                expect(ring.focused).toBe(true);
                expect(ring.style).toBe('solid');
                expect(ring.top).toBeGreaterThanOrEqual(ring.headerBottom);
                expect(ring.bottom).toBeLessThanOrEqual(ring.viewport);
                expect(ring.shown).toBe(true);
                return ring;
            };

            // From the top of the page: the link above the post, then the one below, which Tab scrolls into view
            expect(await page.evaluate(() => window.scrollY)).toBe(0);
            await tabTo(page, TOP);
            await expectClear(TOP);
            await tabTo(page, BOTTOM);
            expect((await expectClear(BOTTOM)).scrolled).toBeGreaterThan(0);

            // Back from the footer, past work and hire, then up past the older and newer posts to the top
            await page.locator('#exp-footer').evaluate(footer => {
                footer.setAttribute('tabindex', '-1');
                footer.focus();
                window.scrollTo(0, document.documentElement.scrollHeight);
            });
            await tabTo(page, BOTTOM, 'Shift+Tab');
            await expectClear(BOTTOM);
            await tabTo(page, TOP, 'Shift+Tab');
            await expectClear(TOP);
        } finally {
            await page.close();
        }
    }, 30_000);

    test('leaves the link below the post off paper, as work and hire, and keeps the one above', async () => {
        // A4 less the 0.4in margins of Chrome's print dialog is about 718px wide
        const page = await open(718, theme);
        try {
            await page.emulateMedia({ media: 'print' });
            const printed = await page.evaluate(() => {
                const shown = (selector: string) => {
                    const el = document.querySelector(selector)!;
                    return { display: getComputedStyle(el).display, height: el.getBoundingClientRect().height };
                };
                return { top: shown('.blog-head .blog-back'), nav: shown('.article-nav'), back: shown('.article-back'), more: shown('.article-more') };
            });
            expect(printed.top.display).not.toBe('none');
            expect(printed.top.height).toBeGreaterThan(0);
            expect(printed.nav.display).not.toBe('none');
            expect(printed.back).toEqual({ display: 'none', height: 0 });
            expect(printed.more).toEqual({ display: 'none', height: 0 });

            // Back on the screen it shows again
            await page.emulateMedia({ media: 'screen' });
            expect(await page.locator('.article-back').evaluate(el => getComputedStyle(el).display)).toBe('flex');
        } finally {
            await page.close();
        }
    }, 30_000);
});

describe('with a coarse pointer, or at most 768px wide', () => {
    test.each([
        { width: 375, touch: false },
        { width: 768, touch: false },
        { width: 769, touch: true },
        { width: 1280, touch: true },
        { width: 1440, touch: true },
    ])('each link takes a tap of 44 × 44px or more, clear of the header and other links, at $width px (touch: $touch)', async ({ width, touch }) => {
        const page = await open(width, 'light', { touch });
        try {
            expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(touch);
            for (const selector of BACK) {
                await page.locator(selector).scrollIntoViewIfNeeded();
                const target = await page.locator(selector).evaluate(link => {
                    const rect = link.getBoundingClientRect();
                    const after = getComputedStyle(link, '::after');
                    // The tap area: the link, and the box of ::after centred on it
                    const width = Math.max(rect.width, parseFloat(after.width) || 0);
                    const height = Math.max(rect.height, parseFloat(after.height) || 0);
                    const middle = { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
                    const area = { left: middle.x - width / 2, right: middle.x + width / 2, top: middle.y - height / 2, bottom: middle.y + height / 2 };
                    // Just inside each corner, the point lands on the link
                    const corners = [
                        [area.left + 1, area.top + 1],
                        [area.right - 1, area.top + 1],
                        [area.left + 1, area.bottom - 1],
                        [area.right - 1, area.bottom - 1],
                    ].map(([x, y]) => document.elementFromPoint(x!, y!)?.closest('a') === link);
                    // No other link or button under it
                    const others = Array.from(document.querySelectorAll('a, button'))
                        .filter(el => el !== link)
                        .map(el => el.getBoundingClientRect())
                        .filter(box => box.width > 0 && box.height > 0)
                        .filter(box => box.left < area.right && box.right > area.left && box.top < area.bottom && box.bottom > area.top);
                    return {
                        width,
                        height,
                        corners,
                        overlaps: others.length,
                        headerBottom: document.querySelector('#exp-header')!.getBoundingClientRect().bottom,
                        area,
                    };
                });
                expect(target.width).toBeGreaterThanOrEqual(44);
                expect(target.height).toBeGreaterThanOrEqual(44);
                expect(target.corners).toEqual([true, true, true, true]);
                expect(target.overlaps).toBe(0);
                expect(target.area.top).toBeGreaterThanOrEqual(target.headerBottom);
            }
        } finally {
            await page.close();
        }
    }, 30_000);

    test('a mouse at 769px keeps the line as it is, without the larger tap area', async () => {
        const page = await open(769, 'light');
        try {
            expect(await page.locator(TOP).evaluate(link => getComputedStyle(link, '::after').content)).toBe('none');
            expect(await page.locator(BOTTOM).evaluate(link => getComputedStyle(link, '::after').content)).toBe('none');
        } finally {
            await page.close();
        }
    }, 30_000);
});

describe('following the links', () => {
    test.each([...BACK])('%s opens /blog in the same tab, with a tap and with Enter', async (selector) => {
        const page = await open(375, 'light', { touch: true });
        try {
            await Promise.all([page.waitForURL(new URL('/blog', server.url).href), page.locator(selector).tap()]);
            expect(page.context().pages()).toHaveLength(1);
            expect(await page.locator('.posts-grid').count()).toBe(1);

            await page.goto(new URL('/blog/middle', server.url).href);
            await tabTo(page, selector);
            await Promise.all([page.waitForURL(new URL('/blog', server.url).href), page.keyboard.press('Enter')]);
            expect(page.context().pages()).toHaveLength(1);
        } finally {
            await page.close();
        }
    }, 30_000);
});
