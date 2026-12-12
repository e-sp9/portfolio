import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { chromium, type Browser, type Page } from '@playwright/test';
import { LINEUP, instrumentHomeScript, startHomeTestServer } from './home-test-server';

// The quiet link from the top page's model selector to the model's own page (/omnis)

setDefaultTimeout(60_000);

let server: ReturnType<typeof startHomeTestServer>;
let browser: Browser;

beforeAll(async () => {
    server = startHomeTestServer();
    browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
});

afterAll(async () => {
    await browser?.close();
    await server?.stop(true);
});

async function open(options: { width?: number; dark?: boolean; lineup?: boolean } = {}) {
    const page = await browser.newPage({ viewport: { width: options.width ?? 1280, height: 900 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(30_000);
    await page.route(url => url.origin !== server.url.origin, route => route.abort());
    if (options.dark) await page.addInitScript(() => localStorage.setItem('portfolio-theme', 'dark'));
    // The scene not drawn: what is measured is the page around it
    await instrumentHomeScript(page, server.url.origin, script => script.replace('createRenderLoop(animate)', 'createRenderLoop(() => {})'), options.lineup ? LINEUP : undefined);
    await page.goto(server.url.href);
    return page;
}

const link = (page: Page) => page.locator('#model-page');

test('DETAILS shows beside the keyboard\'s name once it is loaded, names itself without the arrow, and leads to /omnis', async () => {
    for (const width of [1280, 375]) {
        const page = await open({ width });
        try {
            await page.locator('#model-label').filter({ hasText: /^OMNIS$/ }).waitFor();
            await link(page).waitFor();
            expect(await link(page).getAttribute('href')).toBe('/omnis');
            expect(await link(page).getAttribute('target')).toBeNull();
            const snapshot = await page.locator('.model-info').ariaSnapshot();
            expect(snapshot).toContain('- link "DETAILS"');
            expect(snapshot).not.toContain('→');
            // Under the name: after the kind on its line, or under the kind where the frame is narrow
            const [label, kind, details] = await Promise.all([page.locator('#model-label').boundingBox(), page.locator('#model-kind').boundingBox(), link(page).boundingBox()]);
            const sameLine = Math.abs((kind!.y + kind!.height / 2) - (details!.y + details!.height / 2)) < 4;
            expect([width, sameLine ? details!.x > kind!.x + kind!.width : details!.y >= kind!.y + kind!.height - 1]).toEqual([width, true]);
            expect(details!.y).toBeGreaterThan(label!.y + label!.height - 1);
            await link(page).click();
            await page.waitForURL(url => url.pathname === '/omnis');
            await page.locator('#omnis-status').waitFor({ state: 'attached' });
        } finally {
            await page.close();
        }
    }
});

test('DETAILS goes with a model that has no page, and while a model does not load', async () => {
    const page = await open({ lineup: true });
    try {
        await page.locator('#model-label').filter({ hasText: LINEUP[0]!.label }).waitFor();
        await link(page).waitFor();
        await page.locator('#model-next').dispatchEvent('click');
        await page.locator('#model-label').filter({ hasText: LINEUP[1]!.label }).waitFor();
        expect(await link(page).isHidden()).toBe(true);
        await page.locator('#model-prev').dispatchEvent('click');
        await page.locator('#model-label').filter({ hasText: LINEUP[0]!.label }).waitFor();
        expect(await link(page).isVisible()).toBe(true);
    } finally {
        await page.close();
    }
    const failing = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    try {
        await failing.route(url => url.origin !== server.url.origin || url.pathname.startsWith('/models/'), route => route.abort());
        await failing.goto(server.url.href);
        await failing.locator('#model-retry').waitFor();
        expect(await link(failing).isHidden()).toBe(true);
    } finally {
        await failing.close();
    }
});

test('DETAILS keeps AA contrast against what is behind it, in light and dark', async () => {
    for (const dark of [false, true]) {
        for (const width of [1280, 375]) {
            const page = await open({ width, dark });
            try {
                await link(page).waitFor();
                await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; }' });
                const box = (await link(page).boundingBox())!;
                const ink = await link(page).evaluate(a => getComputedStyle(a).color);
                const clip = { x: Math.floor(box.x), y: Math.floor(box.y), width: Math.ceil(box.width), height: Math.ceil(box.height) };
                const backdrop = await page.screenshot({ clip, style: '#model-page, #model-page * { color: transparent !important; text-decoration-color: transparent !important; }' });
                const contrast = await page.evaluate(async ({ png, ink }) => {
                    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), c => c.charCodeAt(0))], { type: 'image/png' }));
                    const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
                    context.drawImage(image, 0, 0);
                    const linear = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
                    const light = (r: number, g: number, b: number) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
                    const [r, g, b] = ink.match(/\d+/g)!.map(Number);
                    const inkLight = light(r!, g!, b!);
                    const pixels = context.getImageData(0, 0, image.width, image.height).data;
                    let min = Infinity;
                    for (let i = 0; i < pixels.length; i += 4) {
                        const surface = light(pixels[i]!, pixels[i + 1]!, pixels[i + 2]!);
                        min = Math.min(min, (Math.max(inkLight, surface) + 0.05) / (Math.min(inkLight, surface) + 0.05));
                    }
                    return min;
                }, { png: backdrop.toString('base64'), ink });
                expect([width, dark, contrast >= 4.5]).toEqual([width, dark, true]);
            } finally {
                await page.close();
            }
        }
    }
});

test('with models to switch between, the arrows, the name, DETAILS and the count keep clear of each other on narrow screens', async () => {
    for (const width of [320, 375, 768, 1280]) {
        const page = await open({ width, lineup: true });
        try {
            await page.locator('#model-label').filter({ hasText: LINEUP[0]!.label }).waitFor();
            await link(page).waitFor();
            await page.locator('#model-count').waitFor();
            const parts = await page.evaluate(() => ['model-prev', 'model-label', 'model-kind', 'model-page', 'model-count', 'model-next'].map(id => {
                const r = document.getElementById(id)!.getBoundingClientRect();
                return { id, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
            }));
            const clientWidth = await page.evaluate(() => document.documentElement.clientWidth);
            for (const part of parts) expect([width, part.id, part.left >= 0 && part.right <= clientWidth]).toEqual([width, part.id, true]);
            for (const [i, a] of parts.entries()) {
                for (const b of parts.slice(i + 1)) {
                    const overlap = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
                    expect([width, a.id, b.id, overlap]).toEqual([width, a.id, b.id, false]);
                }
            }
            // The spec window stays clear of all of them
            const spec = await page.locator('#model-spec').boundingBox();
            for (const part of parts) {
                const overlap = part.left < spec!.x + spec!.width && spec!.x < part.right && part.top < spec!.y + spec!.height && spec!.y < part.bottom;
                expect([width, part.id, 'spec', overlap]).toEqual([width, part.id, 'spec', false]);
            }
        } finally {
            await page.close();
        }
    }
});

test('with DETAILS, every pixel of the top page stays without colour (R = G = B), in light and dark', async () => {
    for (const dark of [false, true]) {
        for (const [width, height] of [[1280, 900], [375, 812]] as const) {
            const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
            try {
                page.setDefaultTimeout(30_000);
                await page.route(url => url.origin !== server.url.origin, route => route.abort());
                if (dark) await page.addInitScript(() => localStorage.setItem('portfolio-theme', 'dark'));
                // The page as it runs, the model drawn
                await page.goto(server.url.href);
                await link(page).waitFor();
                await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
                const shot = await page.screenshot({ animations: 'disabled' });
                const coloured = await page.evaluate(async png => {
                    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), c => c.charCodeAt(0))], { type: 'image/png' }));
                    const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
                    context.drawImage(image, 0, 0);
                    const data = context.getImageData(0, 0, image.width, image.height).data;
                    let count = 0;
                    for (let i = 0; i < data.length; i += 4) if (data[i] !== data[i + 1] || data[i + 1] !== data[i + 2]) count++;
                    return count;
                }, shot.toString('base64'));
                expect([width, dark ? 'dark' : 'light', coloured]).toEqual([width, dark ? 'dark' : 'light', 0]);
            } finally {
                await page.close();
            }
        }
    }
});
