import { expect, test } from 'bun:test';
import { chromium } from '@playwright/test';
import type { LinkPreview } from './link-preview';
import { renderPost } from './pages';
import post from './fixtures/theme-toggle/post.json';

/** 1 × 1 PNG */
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));

test('link cards fit the column on a phone and on a desktop, with the picture only where there is room', async () => {
    const { outputs } = await Bun.build({ entrypoints: [`${import.meta.dir}/../blog.css`] });
    const css = await outputs[0]!.text();
    const asked: string[] = [];
    const server = Bun.serve({
        port: 0,
        fetch(req) {
            const { pathname } = new URL(req.url);
            asked.push(pathname);
            if (pathname === '/blog.css') return new Response(css, { headers: { 'content-type': 'text/css; charset=utf-8' } });
            if (pathname.startsWith('/missing')) return new Response('Not found', { status: 404 });
            if (pathname.endsWith('.png')) return new Response(PNG, { headers: { 'content-type': 'image/png' } });
            return new Response('', { headers: { 'content-type': 'text/javascript' } });
        },
    });
    const previews = new Map<string, LinkPreview>([
        ['https://orca.dev/', {
            title: 'Orca — The agent development environment for shipping with coding agents, in parallel across isolated worktrees',
            description: 'Run Claude Code, Codex, Gemini, Cursor CLI, and every other CLI agent in parallel across isolated worktrees. '.repeat(2),
            image: `${server.url.href}og.png`,
            icon: `${server.url.href}icon.png`,
        }],
        ['https://t3.codes/', { title: 'T3 Code', description: '', image: null, icon: null }],
        // Its picture and icon fail in the browser
        ['https://gone.example/', { title: 'Gone', description: 'Pictures that do not load', image: `${server.url.href}missing.png`, icon: `${server.url.href}missing-icon.png` }],
    ]);
    const bare = (url: string) => `<p><a href="${url}">${url}</a></p>`;
    const content = `<p>Orca ADE と OrcaBots が最高すぎる件について。</p>${bare('https://orca.dev/')}` +
        '<p>文の中の <a href="https://t3.codes/">https://t3.codes/</a> はリンクのまま。</p>' +
        bare('https://t3.codes/') + bare('https://gone.example/');
    const html = await renderPost([{ ...post, content }], 0, previews);

    const browser = await chromium.launch();
    try {
        for (const width of [375, 1280]) {
            asked.length = 0;
            const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
            await page.goto(server.url.href);
            await page.setContent(html, { waitUntil: 'load' });
            await page.evaluate(() => document.fonts.ready);
            await page.waitForTimeout(300);

            const layout = await page.evaluate(() => {
                const body = document.querySelector('.article-body')!.getBoundingClientRect();
                const lines = (el: Element) => {
                    const range = document.createRange();
                    range.selectNodeContents(el);
                    return new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size;
                };
                return {
                    pageWidth: document.documentElement.scrollWidth,
                    links: document.querySelectorAll('.article-body a').length,
                    cards: Array.from(document.querySelectorAll('.link-card a'), (card) => {
                        const box = card.getBoundingClientRect();
                        const text = card.querySelector('.link-card-text')!.getBoundingClientRect();
                        const image = card.querySelector('.link-card-image');
                        const desc = card.querySelector('.link-card-desc');
                        return {
                            inside: box.left >= body.left - 0.5 && box.right <= body.right + 0.5,
                            width: box.width,
                            height: box.height,
                            textHeight: text.height,
                            titleLines: Math.round(card.querySelector('.link-card-title')!.getBoundingClientRect().height / parseFloat(getComputedStyle(card.querySelector('.link-card-title')!).lineHeight)),
                            descLines: desc ? lines(desc) : 0,
                            descClipped: desc ? desc.scrollWidth > desc.clientWidth : false,
                            image: image ? { shown: getComputedStyle(image).display !== 'none', width: image.getBoundingClientRect().width, height: image.getBoundingClientRect().height } : null,
                            icon: card.querySelector('.link-card-icon')?.getBoundingClientRect().width ?? null,
                        };
                    }),
                };
            });
            expect(layout.pageWidth).toBe(width);
            // A card for each link on its own; the link in the sentence stays one
            expect(layout.cards).toHaveLength(3);
            expect(layout.links).toBe(4);
            const [orca, t3] = layout.cards;
            for (const card of layout.cards) {
                expect(card.inside).toBe(true);
                expect(card.titleLines).toBeLessThanOrEqual(2);
            }
            expect(orca!.descLines).toBe(1);
            expect(orca!.descClipped).toBe(true);
            expect(orca!.icon).toBe(14);
            expect(t3!.image).toBeNull();
            expect(t3!.icon).toBeNull();
            // The picture never makes the card taller than its text
            expect(orca!.height).toBeCloseTo(orca!.textHeight + 2, 0);
            if (width === 375) {
                expect(orca!.width).toBeGreaterThan(280);
                expect(orca!.image!.shown).toBe(false);
                // Hidden, the picture is not even downloaded
                expect(asked).not.toContain('/og.png');
            } else {
                expect(orca!.width).toBeGreaterThan(700);
                expect(orca!.image).toEqual({ shown: true, width: 176, height: orca!.height - 2 });
                expect(asked).toContain('/og.png');

                // A picture that fails leaves the plain box, as if it were not there
                const box = page.locator('.link-card-image').nth(1);
                const broken = await box.screenshot();
                await box.locator('img').evaluate((img: HTMLElement) => { img.style.visibility = 'hidden'; });
                expect(Buffer.compare(broken, await box.screenshot())).toBe(0);
            }
            expect(asked).toContain('/icon.png');
            await page.close();
        }
    } finally {
        await browser.close();
        server.stop(true);
    }
}, 30_000);

test('cards of posts fit the column beside the cards of other sites, in light and dark, readable, with → and the eyecatch only where there is room', async () => {
    const { outputs } = await Bun.build({ entrypoints: [`${import.meta.dir}/../blog.css`] });
    const css = await outputs[0]!.text();
    const asked: string[] = [];
    const server = Bun.serve({
        port: 0,
        fetch(req) {
            const { pathname } = new URL(req.url);
            asked.push(pathname);
            if (pathname === '/blog.css') return new Response(css, { headers: { 'content-type': 'text/css; charset=utf-8' } });
            if (pathname.endsWith('.png')) return new Response(PNG, { headers: { 'content-type': 'image/png' } });
            return new Response('', { headers: { 'content-type': 'text/javascript' } });
        },
    });
    const bare = (url: string) => `<p><a href="${url}">${url}</a></p>`;
    const content = '<p>同じブログの記事も、ほかのサイトの記事と同じようにカードで出す。</p>' +
        bare('https://e-sp9.dev/blog/eyecatch') + bare('/blog/plain#part') + bare('https://orca.dev/') +
        '<p>文の中の <a href="/blog/eyecatch">/blog/eyecatch</a> はリンクのまま。</p>' + bare('/blog/nope');
    const posts = [
        { ...post, id: 'current', content },
        {
            ...post,
            id: 'eyecatch',
            title: 'ゲームボーイカラーの3Dモデルを、説明書の寸法から一つずつ組み立てて質感まで仕上げた記録とその途中で考えたこと',
            description: 'ボタンの位置、ねじの穴、液晶の映り込みまで。説明書の図と実機の写真を見比べながら、少しずつ形を詰めていった。'.repeat(2),
            category: 'technology-and-gadgets-and-everything-else',
            eyecatch: { url: `${server.url.href}eyecatch.png`, width: 1200, height: 630 },
        },
        { ...post, id: 'plain', title: 'Plain', description: '', category: null, eyecatch: null },
    ];
    const previews = new Map<string, LinkPreview>([
        ['https://orca.dev/', { title: 'Orca — The agent development environment', description: 'Run every CLI agent in parallel.', image: `${server.url.href}og.png`, icon: `${server.url.href}icon.png` }],
    ]);
    const html = await renderPost(posts, 0, previews);
    const contrast = ([r1, g1, b1]: number[], [r2, g2, b2]: number[]) => {
        const luminance = (r: number, g: number, b: number) => {
            const [R, G, B] = [r, g, b].map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number];
            return 0.2126 * R + 0.7152 * G + 0.0722 * B;
        };
        const [a, b] = [luminance(r1!, g1!, b1!), luminance(r2!, g2!, b2!)].sort((x, y) => y - x) as [number, number];
        return (a + 0.05) / (b + 0.05);
    };

    const browser = await chromium.launch();
    try {
        for (const theme of ['light', 'dark'] as const) {
            for (const width of [375, 1280]) {
                asked.length = 0;
                const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
                await page.goto(server.url.href);
                await page.evaluate((dark) => localStorage.setItem('portfolio-theme', dark ? 'dark' : 'light'), theme === 'dark');
                await page.setContent(html, { waitUntil: 'load' });
                await page.evaluate(() => document.fonts.ready);
                await page.waitForTimeout(300);

                const layout = await page.evaluate(() => {
                    const body = document.querySelector('.article-body')!.getBoundingClientRect();
                    const rgb = (color: string) => color.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number);
                    const lines = (el: Element) => {
                        const range = document.createRange();
                        range.selectNodeContents(el);
                        return new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size;
                    };
                    return {
                        dark: document.body.classList.contains('dark-mode'),
                        pageWidth: document.documentElement.scrollWidth,
                        links: document.querySelectorAll('.article-body a').length,
                        cards: Array.from(document.querySelectorAll('.link-card'), (paragraph) => {
                            const card = paragraph.querySelector('a')!;
                            const box = card.getBoundingClientRect();
                            const style = getComputedStyle(card);
                            const title = card.querySelector('.link-card-title')!;
                            const desc = card.querySelector('.link-card-desc');
                            const site = card.querySelector('.link-card-site')!;
                            const date = card.querySelector('.link-card-date');
                            const category = card.querySelector('.link-card-category');
                            const image = card.querySelector('.link-card-image');
                            return {
                                post: paragraph.classList.contains('link-card-post'),
                                target: card.getAttribute('target'),
                                inside: box.left >= body.left - 0.5 && box.right <= body.right + 0.5,
                                width: box.width,
                                height: box.height,
                                textHeight: card.querySelector('.link-card-text')!.getBoundingClientRect().height,
                                background: rgb(style.backgroundColor),
                                border: style.borderTopColor,
                                titleSize: getComputedStyle(title).fontSize,
                                titleColor: rgb(getComputedStyle(title).color),
                                titleLines: Math.round(title.getBoundingClientRect().height / parseFloat(getComputedStyle(title).lineHeight)),
                                descColor: desc ? rgb(getComputedStyle(desc).color) : null,
                                descLines: desc ? lines(desc) : 0,
                                descClipped: desc ? desc.scrollWidth > desc.clientWidth : false,
                                siteFont: getComputedStyle(site).fontFamily,
                                siteSize: getComputedStyle(site).fontSize,
                                siteColor: rgb(getComputedStyle(site).color),
                                // The domain, the category and the date, each as drawn
                                meta: Array.from(site.querySelectorAll('.link-card-domain, .link-card-category, .link-card-date'), (el) => rgb(getComputedStyle(el).color)),
                                arrow: getComputedStyle(site, '::after').content,
                                // The date is never cut: a long category gives way to it
                                dateWhole: date ? date.scrollWidth <= date.clientWidth && date.getBoundingClientRect().right <= site.getBoundingClientRect().right + 0.5 : null,
                                categoryClipped: category ? category.scrollWidth > category.clientWidth : null,
                                siteLines: Math.round(site.getBoundingClientRect().height / parseFloat(getComputedStyle(site).lineHeight)),
                                image: image ? { shown: getComputedStyle(image).display !== 'none', width: image.getBoundingClientRect().width, height: image.getBoundingClientRect().height } : null,
                            };
                        }),
                    };
                });
                // The title's colour while the pointer is on the card, once it has changed
                const hovered: number[][] = [];
                const cardLinks = page.locator('.link-card a');
                for (let i = 0; i < (await cardLinks.count()); i++) {
                    await cardLinks.nth(i).hover();
                    hovered.push(await cardLinks.nth(i).evaluate(async (card) => {
                        const title = card.querySelector('.link-card-title')!;
                        await Promise.all(title.getAnimations().map((animation) => animation.finished));
                        return getComputedStyle(title).color.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number);
                    }));
                }
                await page.mouse.move(0, 0);

                expect(layout.dark).toBe(theme === 'dark');
                expect(layout.pageWidth).toBe(width);
                // Two cards of posts and one of another site; the link in the sentence and the one to no post stay links
                expect(layout.cards.map((card) => card.post)).toEqual([true, true, false]);
                expect(layout.links).toBe(5);
                const [long, plain, orca] = layout.cards as [typeof layout.cards[0], typeof layout.cards[0], typeof layout.cards[0]];
                for (const card of layout.cards) {
                    expect(card.inside).toBe(true);
                    expect(card.titleLines).toBeLessThanOrEqual(2);
                    expect(card.siteLines).toBe(1);
                    expect(card.height).toBeCloseTo(card.textHeight + 2, 0);
                    // The same well, type and colours as the card of another site
                    for (const key of ['background', 'border', 'titleSize', 'titleColor', 'siteFont', 'siteSize', 'siteColor'] as const) expect(card[key]).toEqual(orca[key]);
                    // Every line of text at 4.5:1 on the well (WCAG 1.4.3), the small type of the domain, category and date included
                    expect(contrast(card.titleColor, card.background)).toBeGreaterThanOrEqual(4.5);
                    if (card.descColor) expect(contrast(card.descColor, card.background)).toBeGreaterThanOrEqual(4.5);
                    expect(card.meta.length).toBeGreaterThan(0);
                    for (const color of card.meta) expect(contrast(color, card.background)).toBeGreaterThanOrEqual(4.5);
                }
                // And the title on hover, which turns blue
                expect(hovered).toHaveLength(3);
                for (const [i, color] of hovered.entries()) {
                    expect(color).not.toEqual(layout.cards[i]!.titleColor);
                    expect(contrast(color, layout.cards[i]!.background)).toBeGreaterThanOrEqual(4.5);
                }
                expect(orca.background).toEqual(theme === 'dark' ? [10, 10, 10] : [245, 245, 245]);
                // Posts open here, with →; the other site in a new tab, with ↗
                expect([long.target, plain.target, orca.target]).toEqual([null, null, '_blank']);
                expect(long.arrow).toBe('"→" / ""');
                expect(plain.arrow).toBe('"→" / ""');
                expect(orca.arrow).toBe('"↗" / ""');
                expect(long.titleLines).toBe(2);
                expect(long.descLines).toBe(1);
                expect(long.descClipped).toBe(true);
                expect(long.dateWhole).toBe(true);
                expect(plain.dateWhole).toBe(true);
                expect(plain.descLines).toBe(0);
                expect(plain.categoryClipped).toBeNull();
                expect(plain.image).toBeNull();
                if (width === 375) {
                    expect(long.width).toBeGreaterThan(280);
                    // A category too long for the line gives way to the date
                    expect(long.categoryClipped).toBe(true);
                    expect(long.image!.shown).toBe(false);
                    // Hidden, the eyecatch is not even downloaded
                    expect(asked).not.toContain('/eyecatch.png');
                } else {
                    expect(long.width).toBeGreaterThan(700);
                    expect(long.image).toEqual({ shown: true, width: 176, height: long.height - 2 });
                    expect(asked).toContain('/eyecatch.png');
                }
                await page.close();
            }
        }
    } finally {
        await browser.close();
        server.stop(true);
    }
}, 60_000);
