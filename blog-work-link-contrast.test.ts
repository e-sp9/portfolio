import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chromium, type Browser, type Locator, type Page } from '@playwright/test';
import post from './blog/fixtures/theme-toggle/post.json';
import { renderIndex, renderPost } from './blog/pages';
import { serveBlogStyles } from './blog/site';
import { SEED } from './cms/seed';
import { workResponse } from './work/site';

const article = {
    ...post,
    title: '記事のリンクについて',
    content: '<p>詳しくは<a href="https://example.com/">デザインガイド</a>を参照してください。</p>',
};
const postPath = `/blog/${article.id}`;
const workPath = '/work/staffing-db';
const links = [
    [postPath, '.article-body a'],
    ['/blog', '.blog-link'],
    [postPath, '.blog-head .blog-back'],
    [postPath, '.article-back .blog-back'],
    [workPath, '.work-link'],
] as const;
/** ← ALL POSTS keeps its colour on hover in the dark theme too, and underlines (blog.css .blog-back) */
const holdsColour = (selector: string) => selector.endsWith('.blog-back');
const states = ['rest', 'hover', 'focus'] as const;
const html = (content: string) => new Response(content, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const serveWork = (request: Request) => workResponse(request, async () => SEED.works);

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
    const [postHtml, blogCss] = await Promise.all([renderPost([article], 0), serveBlogStyles()]);
    server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        development: false,
        routes: {
            '/blog': html(renderIndex([article])),
            [postPath]: html(postHtml),
            '/blog.css': blogCss,
            [workPath]: serveWork,
            '/work.css': serveWork,
        },
        fetch: () => new Response(null, { status: 404 }),
    });
    browser = await chromium.launch();
});

afterAll(async () => {
    try {
        await browser?.close();
    } finally {
        server?.stop(true);
    }
});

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

async function minimumContrast(page: Page, link: Locator, selector: string): Promise<number> {
    const { color, clips } = await link.evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const clips = Array.from(range.getClientRects(), ({ left, top, right, bottom }) => {
            const x = Math.floor(left);
            const y = Math.floor(top);
            return { x, y, width: Math.ceil(right) - x, height: Math.ceil(bottom) - y };
        });
        return { color: getComputedStyle(el).color, clips };
    });
    // Hide the ink without reflow so the screenshot includes the actual sheet/grid and CRT overlays.
    const backdrops = [];
    for (const clip of clips) {
        const backdrop = await page.screenshot({ clip, animations: 'disabled', style: `${selector} { opacity: 0 !important; }` });
        backdrops.push(backdrop.toString('base64'));
    }
    const colors = await page.evaluate(async backdrops => {
        const colors = new Map<number, Rgb>();
        for (const png of backdrops) {
            const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), char => char.charCodeAt(0))], { type: 'image/png' }));
            const canvas = new OffscreenCanvas(image.width, image.height);
            const ctx = canvas.getContext('2d')!;
            ctx.drawImage(image, 0, 0);
            const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
            for (let i = 0; i < pixels.length; i += 4) {
                const rgb: Rgb = [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!];
                colors.set((rgb[0] << 16) | (rgb[1] << 8) | rgb[2], rgb);
            }
        }
        return [...colors.values()];
    }, backdrops);
    expect(colors.length).toBeGreaterThan(0);
    const ink = luminance(parseColor(color));
    return Math.min(...colors.map(color => {
        const surface = luminance(color);
        return (Math.max(ink, surface) + 0.05) / (Math.min(ink, surface) + 0.05);
    }));
}

for (const [path, selector] of links) {
    for (const theme of ['light', 'dark'] as const) {
        for (const state of states) {
            test.each([390, 768, 769, 1440])(`${path} ${selector} preserves contrast in ${theme} (${state}) at %dpx`, async width => {
                const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
                try {
                    await page.route('https://**/*', route => route.abort());
                    await page.addInitScript(theme => localStorage.setItem('portfolio-theme', theme), theme);
                    const response = await page.goto(new URL(path, server.url).href);
                    expect(response?.ok()).toBe(true);
                    expect(await page.locator('body').evaluate(el => el.classList.contains('dark-mode'))).toBe(theme === 'dark');
                    const link = page.locator(selector);
                    if (state === 'hover') {
                        await link.hover();
                        expect(await link.evaluate(el => el.matches(':hover'))).toBe(true);
                    } else if (state === 'focus') {
                        const focused = () => link.evaluate(el => el.matches(':focus-visible'));
                        for (let i = 0; i < 10 && !await focused(); i++) await page.keyboard.press('Tab');
                        expect(await focused()).toBe(true);
                        expect(await link.evaluate(el => getComputedStyle(el).outlineStyle)).not.toBe('none');
                    }
                    await link.evaluate(async el => {
                        await Promise.all(el.getAnimations().map(animation => animation.finished));
                    });
                    const contrast = await minimumContrast(page, link, selector);
                    if (theme === 'light' || state !== 'hover' || selector === '.article-body a' || holdsColour(selector)) {
                        expect(contrast).toBeGreaterThanOrEqual(4.5);
                    }
                    if ((theme === 'light' || holdsColour(selector)) && state === 'hover') {
                        expect(await link.evaluate(el => getComputedStyle(el).textDecorationLine)).toBe('underline');
                    }
                    if (theme === 'dark') {
                        const expected = state === 'hover' && !holdsColour(selector) ? 'rgb(59, 130, 246)' : 'rgb(96, 165, 250)';
                        expect(await link.evaluate(el => getComputedStyle(el).color)).toBe(expected);
                    }
                } finally {
                    await page.close();
                }
            }, 15_000);
        }
    }
}
