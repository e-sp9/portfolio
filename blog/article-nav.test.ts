import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chromium, type Browser } from '@playwright/test';
import { renderPost } from './pages';
import { serveBlogStyles } from './site';
import basePost from './fixtures/theme-toggle/post.json';

const mobileViewports = [
    [390, 844],
    [768, 844],
] as const;

const desktopViewports = [
    [769, 844],
    [1440, 900],
] as const;

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
    const posts = [
        { ...basePost, id: 'newest', title: '最新記事: ポートフォリオの設計と実装' },
        { ...basePost, id: 'middle', title: '中間記事: レスポンシブ設計のメモ' },
        { ...basePost, id: 'oldest', title: '最古記事: サイト公開の記録' },
    ];
    const [newestHtml, middleHtml, oldestHtml] = await Promise.all([
        renderPost(posts, 0),
        renderPost(posts, 1),
        renderPost(posts, 2),
    ]);
    const htmlResponse = (html: string) => new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    browser = await chromium.launch();
    server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        development: false,
        routes: {
            '/blog/newest': htmlResponse(newestHtml),
            '/blog/middle': htmlResponse(middleHtml),
            '/blog/oldest': htmlResponse(oldestHtml),
            '/blog.css': serveBlogStyles,
        },
        fetch: () => new Response(null, { status: 404 }),
    });
}, 30_000);

afterAll(async () => {
    await browser?.close();
    server?.stop(true);
});

test.each(mobileViewports)('oldest and newest articles have no empty row in .article-nav at %dpx', async (width, height) => {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
    try {
        await page.route('**/*', (route) => {
            const url = new URL(route.request().url());
            return url.origin === server.url.origin ? route.continue() : route.abort();
        });

        await page.goto(new URL('/blog/oldest', server.url).href);
        const oldest = await page.evaluate(() => {
            const article = document.querySelector('.article')!.getBoundingClientRect();
            const nav = document.querySelector('.article-nav')!.getBoundingClientRect();
            const link = document.querySelector('.article-nav-link[rel="next"]')!.getBoundingClientRect();
            const emptySpan = document.querySelector('.article-nav > span:empty')!;
            return {
                navTopGap: Math.round(nav.top - article.bottom),
                linkTopOffset: Math.round(link.top - nav.top),
                navExtraHeight: Math.round(nav.height - link.height),
                emptyDisplay: getComputedStyle(emptySpan).display,
            };
        });
        expect(oldest.emptyDisplay).toBe('none');
        expect(oldest.linkTopOffset).toBe(0);
        expect(oldest.navExtraHeight).toBe(0);
        expect(oldest.navTopGap).toBe(14);

        await page.goto(new URL('/blog/newest', server.url).href);
        const newest = await page.evaluate(() => {
            const article = document.querySelector('.article')!.getBoundingClientRect();
            const nav = document.querySelector('.article-nav')!.getBoundingClientRect();
            const link = document.querySelector('.article-nav-link[rel="prev"]')!.getBoundingClientRect();
            const emptySpan = document.querySelector('.article-nav > span:empty')!;
            return {
                navTopGap: Math.round(nav.top - article.bottom),
                linkBottomOffset: Math.round(nav.bottom - link.bottom),
                navExtraHeight: Math.round(nav.height - link.height),
                emptyDisplay: getComputedStyle(emptySpan).display,
            };
        });
        expect(newest.emptyDisplay).toBe('none');
        expect(newest.linkBottomOffset).toBe(0);
        expect(newest.navExtraHeight).toBe(0);
        expect(newest.navTopGap).toBe(14);

        await page.goto(new URL('/blog/middle', server.url).href);
        const middle = await page.evaluate(() => {
            const nav = document.querySelector('.article-nav')!.getBoundingClientRect();
            const prev = document.querySelector('.article-nav-link[rel="prev"]')!.getBoundingClientRect();
            const next = document.querySelector('.article-nav-link[rel="next"]')!.getBoundingClientRect();
            return {
                prevTopOffset: Math.round(prev.top - nav.top),
                gapBetween: Math.round(next.top - prev.bottom),
                nextBottomOffset: Math.round(nav.bottom - next.bottom),
            };
        });
        expect(middle.prevTopOffset).toBe(0);
        expect(middle.gapBetween).toBe(14);
        expect(middle.nextBottomOffset).toBe(0);
    } finally {
        await page.close();
    }
}, 30_000);

test.each(desktopViewports)('oldest and newest articles keep their two-column slot in .article-nav at %dpx', async (width, height) => {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
    try {
        await page.route('**/*', (route) => {
            const url = new URL(route.request().url());
            return url.origin === server.url.origin ? route.continue() : route.abort();
        });

        await page.goto(new URL('/blog/oldest', server.url).href);
        const oldest = await page.evaluate(() => {
            const nav = document.querySelector('.article-nav')!.getBoundingClientRect();
            const link = document.querySelector('.article-nav-link[rel="next"]')!.getBoundingClientRect();
            return {
                startsInRightHalf: link.left > nav.left + nav.width / 2,
                rightAlignedToNav: Math.abs(link.right - nav.right) <= 1,
                topAlignedToNav: Math.abs(link.top - nav.top) <= 1,
            };
        });
        expect(oldest.startsInRightHalf).toBe(true);
        expect(oldest.rightAlignedToNav).toBe(true);
        expect(oldest.topAlignedToNav).toBe(true);

        await page.goto(new URL('/blog/newest', server.url).href);
        const newest = await page.evaluate(() => {
            const nav = document.querySelector('.article-nav')!.getBoundingClientRect();
            const link = document.querySelector('.article-nav-link[rel="prev"]')!.getBoundingClientRect();
            return {
                endsInLeftHalf: link.right < nav.left + nav.width / 2,
                leftAlignedToNav: Math.abs(link.left - nav.left) <= 1,
                topAlignedToNav: Math.abs(link.top - nav.top) <= 1,
            };
        });
        expect(newest.endsInLeftHalf).toBe(true);
        expect(newest.leftAlignedToNav).toBe(true);
        expect(newest.topAlignedToNav).toBe(true);

        await page.goto(new URL('/blog/middle', server.url).href);
        const middle = await page.evaluate(() => {
            const prev = document.querySelector('.article-nav-link[rel="prev"]')!.getBoundingClientRect();
            const next = document.querySelector('.article-nav-link[rel="next"]')!.getBoundingClientRect();
            return {
                sameRow: Math.abs(prev.top - next.top) <= 1,
                prevLeftOfNext: prev.right < next.left,
            };
        });
        expect(middle.sameRow).toBe(true);
        expect(middle.prevLeftOfNext).toBe(true);
    } finally {
        await page.close();
    }
}, 30_000);
