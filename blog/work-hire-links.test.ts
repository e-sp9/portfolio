import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chromium, type Browser, type Page } from '@playwright/test';
import { renderIndex, renderPost } from './pages';
import { serveBlogStyles } from './site';
import basePost from './fixtures/theme-toggle/post.json';

const posts = [
    { ...basePost, id: 'newest', title: '最新記事: ポートフォリオの設計と実装' },
    { ...basePost, id: 'middle', title: '中間記事: レスポンシブ設計のメモ', content: '<p>本文の<a href="https://example.com/">リンク</a>のあとに続く段落。</p>' },
    { ...basePost, id: 'oldest', title: '最古記事: サイト公開の記録' },
];

interface MoreLink {
    href: string | null;
    rel: string | null;
    target: string | null;
    text: string;
}

/** The links in nav.article-more, with their attributes and text */
async function moreLinks(html: string): Promise<MoreLink[]> {
    const links: MoreLink[] = [];
    await new HTMLRewriter()
        .on('nav.article-more a', {
            element(el) {
                links.push({ href: el.getAttribute('href'), rel: el.getAttribute('rel'), target: el.getAttribute('target'), text: '' });
            },
            text(chunk) {
                links.at(-1)!.text += chunk.text;
            },
        })
        .transform(new Response(html))
        .text();
    return links.map(link => ({ ...link, text: link.text.replace(/\s+/g, ' ').trim() }));
}

describe('the links to /work and /hire at the end of a post', () => {
    test.each([0, 1, 2])('every post links /work and /hire in the same tab, without rel (post %d of 3)', async (index) => {
        const html = await renderPost(posts, index);
        expect(await moreLinks(html)).toEqual([
            { href: '/work', rel: null, target: null, text: 'WORK &rarr; 仕事の事例' },
            { href: '/hire', rel: null, target: null, text: 'HIRE &rarr; 仕事の依頼窓口' },
        ]);
        expect(html).toContain('<nav class="article-more" aria-label="Work and hire">');
        // Below the older and newer posts, inside the screen
        const nav = html.indexOf('<nav class="article-nav"');
        const more = html.indexOf('<nav class="article-more"');
        expect(nav).toBeGreaterThan(html.indexOf('<main id="blog-screen"'));
        expect(more).toBeGreaterThan(nav);
        expect(html.indexOf('</main>')).toBeGreaterThan(more);
    });

    test('a post without neighbours has them too', async () => {
        expect((await moreLinks(await renderPost([posts[0]!], 0))).map(link => link.href)).toEqual(['/work', '/hire']);
    });

    test('the list of posts does not', () => {
        expect(renderIndex(posts)).not.toContain('article-more');
    });
});

type Theme = 'light' | 'dark';

const widths = [375, 768, 769, 1280];
const themes: Theme[] = ['light', 'dark'];
const states = ['rest', 'hover', 'focus'] as const;
const parts = ['.article-more-label', '.article-more-desc'] as const;
const height = 812;

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

/** Long enough that reaching the links scrolls the page */
const long = { ...posts[1]!, id: 'long', content: Array.from({ length: 40 }, (_, i) => `<p>長い記事の段落 ${i + 1}。</p>`).join('') };

beforeAll(async () => {
    const [html, longHtml, css] = await Promise.all([
        renderPost(posts, 1),
        renderPost([posts[0]!, long, posts[2]!], 1),
        serveBlogStyles().then(response => response.text()),
    ]);
    server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        development: false,
        routes: {
            '/blog/middle': new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
            '/blog/long': new Response(longHtml, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
            '/work': new Response('<!DOCTYPE html><title>WORK</title>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
            '/hire': new Response('<!DOCTYPE html><title>HIRE</title>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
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

async function open(width: number, theme: Theme, touch = false, path = '/blog/middle'): Promise<Page> {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce', hasTouch: touch, isMobile: touch });
    await page.route('**/*', route => (new URL(route.request().url()).origin === server.url.origin ? route.continue() : route.abort()));
    await page.addInitScript(theme => localStorage.setItem('portfolio-theme', theme), theme);
    const response = await page.goto(new URL(path, server.url).href);
    expect(response?.ok()).toBe(true);
    expect(await page.locator('body').evaluate(el => el.classList.contains('dark-mode'))).toBe(theme === 'dark');
    return page;
}

/** Waits for hover lifts and colour transitions to end */
async function settle(page: Page): Promise<void> {
    await page.locator('.article-more').evaluate(async nav => {
        await Promise.all(nav.getAnimations({ subtree: true }).map(animation => animation.finished));
    });
}

async function focusByKeyboard(page: Page, href: string): Promise<void> {
    const focused = () => page.evaluate(href => document.activeElement?.matches(`.article-more-link[href="${href}"]:focus-visible`) ?? false, href);
    for (let i = 0; i < 20 && !await focused(); i++) await page.keyboard.press('Tab');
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

/** The lowest contrast of the text against every pixel behind it, the panel, the dot grid and the CRT overlays included */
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

describe.each(themes)('%s theme', (theme) => {
    test.each(widths)('stays within the page below the older and newer posts at %dpx', async (width) => {
        const page = await open(width, theme);
        try {
            await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
            const layout = await page.evaluate(() => {
                const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
                const links = Array.from(document.querySelectorAll<HTMLElement>('.article-more-link'));
                return {
                    scrollWidth: document.documentElement.scrollWidth,
                    clientWidth: document.documentElement.clientWidth,
                    nav: box('.article-nav').toJSON() as DOMRect,
                    back: box('.article-back').toJSON() as DOMRect,
                    more: box('.article-more').toJSON() as DOMRect,
                    footer: box('#exp-footer').toJSON() as DOMRect,
                    links: links.map(link => ({
                        text: link.textContent!.replace(/\s+/g, ' ').trim(),
                        rect: link.getBoundingClientRect().toJSON() as DOMRect,
                        overflows: link.scrollWidth > link.clientWidth,
                        parts: Array.from(link.children, child => child.getBoundingClientRect().toJSON() as DOMRect),
                    })),
                };
            });
            expect(layout.scrollWidth).toBe(layout.clientWidth);
            // As wide as the older and newer posts, 28px below them and the way back to the list (← ALL POSTS), and above the footer
            expect(layout.more.left).toBeCloseTo(layout.nav.left, 1);
            expect(layout.more.right).toBeCloseTo(layout.nav.right, 1);
            expect(layout.back.top).toBeGreaterThan(layout.nav.bottom);
            expect(Math.round(layout.more.top - layout.back.bottom)).toBe(28);
            expect(layout.footer.top).toBeGreaterThan(layout.more.bottom);
            const [work, hire] = layout.links;
            expect(layout.links.map(link => link.text)).toEqual(['WORK → 仕事の事例', 'HIRE → 仕事の依頼窓口']);
            for (const link of layout.links) {
                expect(link.overflows).toBe(false);
                expect(link.rect.left).toBeGreaterThanOrEqual(0);
                expect(link.rect.right).toBeLessThanOrEqual(layout.clientWidth);
                for (const part of link.parts) {
                    expect(part.left).toBeGreaterThanOrEqual(link.rect.left);
                    expect(part.right).toBeLessThanOrEqual(link.rect.right);
                }
            }
            if (width <= 768) {
                // One above the other, as the older and newer posts
                expect(work!.rect.left).toBe(hire!.rect.left);
                expect(hire!.rect.top).toBeGreaterThan(work!.rect.bottom);
            } else {
                expect(work!.rect.top).toBe(hire!.rect.top);
                expect(hire!.rect.left).toBeGreaterThan(work!.rect.right);
            }
        } finally {
            await page.close();
        }
    }, 30_000);

    test.each(widths)('keeps both lines of each link at 4.5:1 or more, at rest, on hover and on focus, at %dpx', async (width) => {
        const page = await open(width, theme);
        try {
            for (const href of ['/work', '/hire']) {
                const link = page.locator(`.article-more-link[href="${href}"]`);
                for (const state of states) {
                    if (state === 'hover') {
                        await link.hover();
                        expect(await link.evaluate(el => el.matches(':hover'))).toBe(true);
                    } else if (state === 'focus') {
                        await page.mouse.move(0, 0);
                        await focusByKeyboard(page, href);
                    }
                    await settle(page);
                    for (const part of parts) {
                        const contrast = await minimumContrast(page, `.article-more-link[href="${href}"] ${part}`);
                        expect(contrast).toBeGreaterThanOrEqual(4.5);
                    }
                    const label = await link.locator('.article-more-label').evaluate(el => ({
                        color: getComputedStyle(el).color,
                        decoration: getComputedStyle(el).textDecorationLine,
                    }));
                    // The colours of ← ALL POSTS; hovering underlines the label instead of changing its colour
                    expect(label.color).toBe(theme === 'light' ? 'rgb(29, 78, 216)' : 'rgb(96, 165, 250)');
                    expect(label.decoration).toBe(state === 'hover' ? 'underline' : 'none');
                }
            }
        } finally {
            await page.close();
        }
    }, 30_000);

    test.each(widths)('shows the focus ring below the fixed header, with Tab and with Shift+Tab, at %dpx', async (width) => {
        const page = await open(width, theme, false, '/blog/long');
        try {
            const ring = (href: string) => page.locator(`.article-more-link[href="${href}"]`).evaluate(el => {
                const style = getComputedStyle(el);
                const rect = el.getBoundingClientRect();
                const outside = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
                const middle = (rect.top + rect.bottom) / 2;
                return {
                    focused: el === document.activeElement && el.matches(':focus-visible'),
                    style: style.outlineStyle,
                    top: rect.top - outside,
                    middle,
                    shown: el.contains(document.elementFromPoint((rect.left + rect.right) / 2, middle)),
                    headerBottom: document.querySelector('#exp-header')!.getBoundingClientRect().bottom,
                    viewport: window.innerHeight,
                    scrolled: window.scrollY,
                };
            });
            const expectClear = async (href: string) => {
                const position = await ring(href);
                expect(position.focused).toBe(true);
                expect(position.style).toBe('solid');
                expect(position.top).toBeGreaterThanOrEqual(position.headerBottom);
                expect(position.middle).toBeLessThan(position.viewport);
                expect(position.shown).toBe(true);
                return position;
            };

            // From the top of the page, Tab scrolls the links into view
            expect(await page.evaluate(() => window.scrollY)).toBe(0);
            await focusByKeyboard(page, '/work');
            expect((await expectClear('/work')).scrolled).toBeGreaterThan(0);
            await expectClear('/work');
            await page.keyboard.press('Tab');
            await expectClear('/hire');

            await page.locator('#exp-footer').evaluate(footer => {
                footer.setAttribute('tabindex', '-1');
                footer.focus();
                window.scrollTo(0, document.documentElement.scrollHeight);
            });
            await page.keyboard.press('Shift+Tab');
            await expectClear('/hire');
            await page.keyboard.press('Shift+Tab');
            await expectClear('/work');
        } finally {
            await page.close();
        }
    }, 30_000);

    test('leaves the links off paper, and keeps the older and newer posts', async () => {
        // A4 less the 0.4in margins of Chrome's print dialog is about 718px wide
        const page = await open(718, theme);
        try {
            await page.emulateMedia({ media: 'print' });
            const printed = await page.evaluate(() => {
                const shown = (selector: string) => {
                    const el = document.querySelector(selector)!;
                    return { display: getComputedStyle(el).display, height: el.getBoundingClientRect().height };
                };
                return { nav: shown('.article-nav'), more: shown('.article-more') };
            });
            expect(printed.nav.display).not.toBe('none');
            expect(printed.nav.height).toBeGreaterThan(0);
            expect(printed.more).toEqual({ display: 'none', height: 0 });

            // Back on the screen they show again
            await page.emulateMedia({ media: 'screen' });
            expect(await page.locator('.article-more').evaluate(el => getComputedStyle(el).display)).toBe('grid');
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
    ])('each link takes a tap of 44 × 44px or more at $width px (touch: $touch)', async ({ width, touch }) => {
        const page = await open(width, 'light', touch);
        try {
            expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(touch);
            await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
            const targets = await page.locator('.article-more-link').evaluateAll(links => links.map(link => {
                const rect = link.getBoundingClientRect();
                // Just inside each corner, the point lands on the link
                const corners = [
                    [rect.left + 1, rect.top + 1],
                    [rect.right - 1, rect.top + 1],
                    [rect.left + 1, rect.bottom - 1],
                    [rect.right - 1, rect.bottom - 1],
                ].map(([x, y]) => link.contains(document.elementFromPoint(x!, y!)));
                return { width: rect.width, height: rect.height, corners };
            }));
            expect(targets).toHaveLength(2);
            for (const target of targets) {
                expect(target.width).toBeGreaterThanOrEqual(44);
                expect(target.height).toBeGreaterThanOrEqual(44);
                expect(target.corners).toEqual([true, true, true, true]);
            }
        } finally {
            await page.close();
        }
    }, 30_000);
});

describe('on hover and with longer words', () => {
    test.each(widths)('a click on the bottom edge of a hovered link follows it at %dpx', async (width) => {
        const page = await open(width, 'light');
        try {
            for (const href of ['/work', '/hire']) {
                await page.goto(new URL('/blog/middle', server.url).href);
                await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
                const link = page.locator(`.article-more-link[href="${href}"]`);
                const box = (await link.boundingBox())!;
                // 1px inside the bottom edge, where the link was before .panel:hover lifted it 2px
                const x = box.x + box.width / 2;
                const y = box.y + box.height - 1;
                await page.mouse.move(x, y);
                await settle(page);
                expect(await link.evaluate(el => el.matches(':hover'))).toBe(true);
                expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('a')?.getAttribute('href'), [x, y])).toBe(href);
                await Promise.all([page.waitForURL(new URL(href, server.url).href), page.mouse.click(x, y)]);
            }
        } finally {
            await page.close();
        }
    }, 30_000);

    test.each(widths)('wraps a description longer than its panel inside it at %dpx', async (width) => {
        const page = await open(width, 'light');
        try {
            const fits = await page.locator('.article-more-link').evaluateAll(links => links.map(link => {
                link.querySelector('.article-more-desc')!.textContent = 'A'.repeat(120);
                const style = getComputedStyle(link);
                const outer = link.getBoundingClientRect().right;
                const inner = outer - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
                // The panel keeps its column (a 1fr column would otherwise widen to the word), and its text stays inside it
                return [
                    outer <= document.querySelector('.article-more')!.getBoundingClientRect().right + 0.5,
                    ...Array.from(link.children, child => child.getBoundingClientRect().right <= inner + 0.5),
                ];
            }));
            expect(fits).toEqual([[true, true, true], [true, true, true]]);
            expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
        } finally {
            await page.close();
        }
    }, 30_000);
});
