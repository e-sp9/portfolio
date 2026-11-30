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
