import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chromium, type Browser } from '@playwright/test';
import { startBuiltSite } from './built-site-test-server';
import { SEED } from './cms/seed';

const writing = [
    {
        title: 'ChromiumHeadlessShellPerformance',
        site: 'ChromiumEngineeringBlog',
        url: 'https://example.com/chromium',
        date: '2026-12',
    },
    {
        title: '外部記事の長い日本語タイトルが画面の幅に合わせて折り返されることを確認する',
        site: 'ブラウザーの表示と印刷を検証する技術記事メディア',
        url: 'https://example.com/japanese',
        date: '2026-12',
    },
];

const viewports = [
    { width: 375, height: 844 },
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 769, height: 1024 },
    { width: 1280, height: 900 },
    { width: 1440, height: 900 },
];

let site: Awaited<ReturnType<typeof startBuiltSite>>;
let browser: Browser;

beforeAll(async () => {
    site = await startBuiltSite({ profile: { ...SEED.profile, writing }, posts: [] });
    browser = await chromium.launch();
});

afterAll(async () => {
    try {
        await browser?.close();
    } finally {
        await site?.stop(true);
    }
});

test.each(viewports)('external article titles and publication names fit at $width px', async (viewport) => {
    const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
    try {
        await page.route(url => url.origin !== site.url.origin || url.pathname.startsWith('/models/'), route => route.abort());
        await page.goto(site.url.href);
        await page.evaluate(() => document.fonts.ready);
        const panel = page.locator('#writing');
        await panel.scrollIntoViewIfNeeded();

        const layout = await panel.evaluate(panel => {
            const panelBox = panel.getBoundingClientRect();
            const entries = Array.from(panel.querySelectorAll('#writing-elsewhere .writing-entry'), entry => {
                const entryBox = entry.getBoundingClientRect();
                return ['.writing-title', '.writing-meta'].map(selector => {
                    const element = entry.querySelector(selector)!;
                    const range = document.createRange();
                    range.selectNodeContents(element);
                    const rects = Array.from(range.getClientRects());
                    return {
                        text: element.textContent,
                        fits: rects.length > 0 && rects.every(rect => rect.right <= Math.min(panelBox.right, entryBox.right)
                            && rect.bottom <= Math.min(panelBox.bottom, entryBox.bottom)),
                    };
                });
            });
            const containers = panel.querySelectorAll(
                '.pc, #writing-elsewhere, #writing-elsewhere :is(.writing-entry, .writing-title, .writing-meta)',
            );
            const overflow = [...Array.from(containers), panel]
                .filter(element => element.scrollWidth > element.clientWidth)
                .map(element => ({ className: element.className, overflow: element.scrollWidth - element.clientWidth }));
            return { entries, overflow };
        });

        expect(layout.overflow).toEqual([]);
        expect(layout.entries).toEqual(writing.map(({ title, site }) => [
            { text: title, fits: true },
            { text: `2026.12 · ${site}`, fits: true },
        ]));
    } finally {
        await page.close();
    }
});
