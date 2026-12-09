import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chromium, type Browser, type Page } from '@playwright/test';
import type { Post } from './blog/microcms';
import { startBuiltSite } from './built-site-test-server';
import { calmField, darkPalette, paintCalm, PICTURE_SIZE } from './calm';
import type { CalmBackground } from './calm-background';
import { CALM_PALETTES, MODEL_CALM } from './calm-palettes';
import { MODELS } from './models';

declare global {
    interface Window {
        /** A wash of the test's own, on the page's #calm-bg (harness below) */
        __calm: CalmBackground;
        /** Pictures painted since the harness started */
        __painted: number;
    }
}

const post: Post = {
    id: 'calm-post',
    title: '色面の後ろで読める記事',
    description: '',
    content: '<p>本文</p>',
    publishedAt: '2026-12-01T03:00:00.000Z',
    revisedAt: '2026-12-01T03:00:00.000Z',
    category: 'technology',
    tags: [],
    eyecatch: null,
    ogImage: null,
};

const PATHS = MODELS.map((model) => model.path);
const paletteOf = (index: number) => MODEL_CALM[PATHS[index]!]!.palette;

let browser: Browser;
let site: Awaited<ReturnType<typeof startBuiltSite>>;
/** calm-background.ts as a module the page can import */
let moduleSource: string;

beforeAll(async () => {
    site = await startBuiltSite({ posts: [post] });
    const built = await Bun.build({ entrypoints: [`${import.meta.dir}/calm-background.ts`], format: 'esm' });
    moduleSource = await built.outputs[0]!.text();
    browser = await chromium.launch({ args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
});

afterAll(async () => {
    try {
        await browser?.close();
    } finally {
        await site?.stop(true);
    }
});

interface Options {
    width?: number;
    height?: number;
    dark?: boolean;
    reducedMotion?: 'reduce' | 'no-preference';
    mobile?: boolean;
}

async function open({ width = 1280, height = 800, dark = false, reducedMotion = 'no-preference', mobile = false }: Options = {}) {
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion, isMobile: mobile, hasTouch: mobile });
    if (dark) await context.addInitScript(() => localStorage.setItem('portfolio-theme', 'dark'));
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.route((url) => url.origin !== site.url.origin, (route) => route.abort());
    return { page, errors, close: () => context.close() };
}

/** The page with its 3D models, as a visitor gets it, once the first model and its wash are up */
async function openHome(options: Options = {}) {
    const opened = await open(options);
    await opened.page.goto(site.url.href);
    await opened.page.locator('#model-label').filter({ hasText: MODELS[0]!.label }).waitFor();
    await opened.page.locator(`#calm-bg[data-palette="${paletteOf(0)}"]`).waitFor({ state: 'attached' });
    return opened;
}

/**
 * The page without its models, which draws a frame in a few ms instead of 160, with a wash of
 * the test's own on its #calm-bg: the module as the page bundles it, under the page's styles.
 * The test then shows what it wants when it wants. The page's own wash is kept from starting
 * (its element goes by another id until the page's script has run), so every picture painted
 * here is one the test asked for.
 */
async function openHarness(options: Options = {}) {
    const opened = await open(options);
    const { page } = opened;
    // Below the time a test has, so a wait that fails is reported as itself
    page.setDefaultTimeout(20_000);
    await page.route('**/models/**', (route) => route.abort());
    await page.route('**/__calm.js', (route) => route.fulfill({ contentType: 'text/javascript', body: moduleSource }));
    // "interactive" comes when the page is parsed, before its module script runs
    await page.addInitScript(() => document.addEventListener('readystatechange', () => {
        if (document.readyState === 'interactive') document.getElementById('calm-bg')!.id = 'calm-bg-held';
    }));
    await page.goto(site.url.href);
    await page.locator('#model-label').filter({ hasText: 'MODEL LOAD FAILED' }).waitFor();
    await page.evaluate(async (order) => {
        document.getElementById('calm-bg-held')!.id = 'calm-bg';
        window.__painted = 0;
        const putImageData = CanvasRenderingContext2D.prototype.putImageData;
        CanvasRenderingContext2D.prototype.putImageData = function (this: CanvasRenderingContext2D, ...args: Parameters<typeof putImageData>) {
            window.__painted++;
            return putImageData.apply(this, args);
        } as typeof putImageData;
        const { initCalmBackground } = await import(new URL('/__calm.js', location.href).href);
        window.__calm = initCalmBackground(document.getElementById('calm-bg'), order);
        window.__calm.setTheme(document.body.classList.contains('dark-mode'));
    }, PATHS);
    return opened;
}

/** Shows the wash of a model on the harness, and waits until its picture is on */
async function show(page: Page, index: number) {
    await page.evaluate((path) => window.__calm.show(path), PATHS[index]!);
    await page.locator(`#calm-bg[data-palette="${paletteOf(index)}"]`).waitFor({ state: 'attached' });
}

/** Lets the fade of the upper layer run out */
const settle = (page: Page) => page.evaluate(() => Promise.all(document.querySelector('.calm-top')!.getAnimations().map((animation) => animation.finished)).then(() => {}));

/** The mean colour of each layer, the upper one's opacity, and what the two show together at a few points */
function look(page: Page) {
    return page.evaluate(() => {
        const [base, top] = ['.calm-base', '.calm-top'].map((name) => document.querySelector<HTMLCanvasElement>(name)!);
        const opacity = Number(getComputedStyle(top!).opacity);
        const read = (canvas: HTMLCanvasElement) => canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
        const [under, over] = [read(base!), read(top!)];
        const mean = (data: Uint8ClampedArray) => {
            const sum = [0, 0, 0, 0];
            for (let i = 0; i < data.length; i++) sum[i % 4]! += data[i]!;
            return sum.map((value) => value / (data.length / 4));
        };
        // Premultiplied colour and alpha of the two layers over nothing, at every 997th pixel
        const seen: number[] = [];
        for (let i = 0; i < under.length; i += 4 * 997) {
            const alphaUnder = under[i + 3]! / 255;
            const alphaOver = (over[i + 3]! / 255) * opacity;
            for (let c = 0; c < 3; c++) seen.push(over[i + c]! * alphaOver + under[i + c]! * alphaUnder * (1 - alphaOver));
            seen.push(255 * (alphaOver + alphaUnder * (1 - alphaOver)));
        }
        return { opacity, base: mean(under), top: mean(over), seen };
    });
}

/** The mean colour of a model's picture as calm.ts paints it here */
function expectedMean(index: number, dark: boolean) {
    const wash = MODEL_CALM[PATHS[index]!]!;
    const palette = dark ? darkPalette(CALM_PALETTES[wash.palette]) : CALM_PALETTES[wash.palette];
    const pixels = paintCalm(calmField(wash.seed), palette, wash.seed);
    const sum = [0, 0, 0, 0];
    for (let i = 0; i < pixels.length; i++) sum[i % 4]! += pixels[i]!;
    return sum.map((value) => value / (pixels.length / 4));
}

/** Two colours a level or so apart at most: the two engines round a few grains differently */
function expectColour(actual: number[], expected: number[], tolerance = 1.5) {
    for (const [channel, value] of expected.entries()) expect(Math.abs(actual[channel]! - value)).toBeLessThan(tolerance);
}

function luminance([red, green, blue]: number[]): number {
    const linear = (value: number) => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * linear(red!) + 0.7152 * linear(green!) + 0.0722 * linear(blue!);
}

describe('the wash on the top page', () => {
    test('comes up with the first model inside the virtual screen, under the canvas, and changes with the model', async () => {
        const { page, errors, close } = await openHome();
        try {
            const layout = await page.evaluate(() => {
                const root = document.getElementById('calm-bg')!;
                const canvas = document.getElementById('three-canvas')!;
                const box = (element: Element) => {
                    const { left, top, width, height } = element.getBoundingClientRect();
                    return { left, top, width, height };
                };
                const style = getComputedStyle(root);
                const top = getComputedStyle(root.querySelector('.calm-top')!);
                return {
                    wash: box(root),
                    frame: box(document.getElementById('virtual-screen')!),
                    hidden: root.getAttribute('aria-hidden'),
                    layers: Array.from(root.children, (child) => `${child.tagName} ${child.className} ${(child as HTMLCanvasElement).width}x${(child as HTMLCanvasElement).height}`),
                    // Painted in order: the wash, then the canvas over it
                    before: Boolean(root.compareDocumentPosition(canvas) & Node.DOCUMENT_POSITION_FOLLOWING),
                    stack: [style.zIndex, getComputedStyle(canvas).zIndex],
                    pointer: style.pointerEvents,
                    strength: style.opacity,
                    masked: (style.maskImage || style.webkitMaskImage).startsWith('radial-gradient'),
                    fade: [top.transitionProperty, top.transitionDuration, top.transitionTimingFunction],
                    grain: getComputedStyle(root.querySelector('.calm-base')!).imageRendering,
                };
            });
            expect(layout.wash).toEqual(layout.frame);
            expect(layout).toMatchObject({
                hidden: 'true',
                layers: [`CANVAS calm-base ${PICTURE_SIZE.width}x${PICTURE_SIZE.height}`, `CANVAS calm-top ${PICTURE_SIZE.width}x${PICTURE_SIZE.height}`],
                before: true,
                stack: ['0', '0'],
                pointer: 'none',
                strength: '0.75',
                masked: true,
                // The site's curve, a little longer than the model's 350ms
                fade: ['opacity', '0.6s', 'cubic-bezier(0.22, 1, 0.36, 1)'],
                grain: 'pixelated',
            });
            await settle(page);
            const first = await look(page);
            expect(first.opacity).toBe(1);
            expectColour(first.top, expectedMean(0, false));

            // Forward to the second model, then back past the first to the last
            await page.locator('#model-next').click();
            await page.locator('#model-label').filter({ hasText: MODELS[1]!.label }).waitFor();
            await page.locator(`#calm-bg[data-palette="${paletteOf(1)}"][data-fade="model"]`).waitFor({ state: 'attached' });
            await settle(page);
            expectColour((await look(page)).top, expectedMean(1, false));

            await page.locator('#model-prev').click();
            await page.locator('#model-label').filter({ hasText: MODELS[0]!.label }).waitFor();
            await page.locator(`#calm-bg[data-palette="${paletteOf(0)}"]`).waitFor({ state: 'attached' });
            await page.locator('#model-prev').click();
            const last = MODELS.length - 1;
            await page.locator('#model-label').filter({ hasText: new RegExp(`^${MODELS[last]!.label}$`) }).waitFor();
            await page.locator(`#calm-bg[data-palette="${paletteOf(last)}"]`).waitFor({ state: 'attached' });
            await settle(page);
            expectColour((await look(page)).top, expectedMean(last, false));

            // The theme: the same model's picture painted low, changing as the page's ground does
            await page.locator('#theme-toggle').click();
            await page.locator('#calm-bg[data-fade="theme"]').waitFor({ state: 'attached' });
            expect(await page.locator('.calm-top').evaluate((top) => getComputedStyle(top).transitionDuration)).toBe('0.3s');
            await settle(page);
            const dark = await look(page);
            expectColour(dark.top, expectedMean(last, true));
            expect(luminance(dark.top)).toBeLessThan(0.03);
            expect(await page.locator('#calm-bg').evaluate((root) => getComputedStyle(root).opacity)).toBe('0.9');
            expect(errors).toEqual([]);
        } finally {
            await close();
        }
    }, 180_000);

    test.each([
        { dark: false, strength: '0.55' },
        { dark: true, strength: '0.9' },
    ])('on a phone lies behind the canvas at the top of the page, above the model selector (dark: $dark)', async ({ dark, strength }) => {
        const { page, errors, close } = await openHome({ width: 375, height: 812, dark, mobile: true });
        try {
            const layout = await page.evaluate(() => {
                const box = (element: Element) => {
                    const { left, top, width, height } = element.getBoundingClientRect();
                    return { left, top, width, height };
                };
                const root = document.getElementById('calm-bg')!;
                const style = getComputedStyle(root);
                return {
                    wash: box(root),
                    canvas: box(document.getElementById('three-canvas')!),
                    selectorTop: document.getElementById('model-selector')!.getBoundingClientRect().top,
                    firstPanelTop: document.querySelector('.panel')!.getBoundingClientRect().top,
                    strength: style.opacity,
                    mask: style.maskImage || style.webkitMaskImage,
                    scrolls: style.position,
                };
            });
            expect(layout.wash).toEqual(layout.canvas);
            // Nothing that is read lies over it: the selector and the panels come after
            expect(layout.selectorTop).toBeGreaterThanOrEqual(layout.wash.top + layout.wash.height);
            expect(layout.firstPanelTop).toBeGreaterThanOrEqual(layout.wash.top + layout.wash.height);
            expect(layout).toMatchObject({ strength, scrolls: 'absolute' });
            // Gone by the header above and the selector below
            expect(layout.mask).toStartWith('linear-gradient(rgba(0, 0, 0, 0)');
            expect(layout.mask).toEndWith('rgba(0, 0, 0, 0))');
            await settle(page);
            expectColour((await look(page)).top, expectedMean(0, dark));
            expect(errors).toEqual([]);
        } finally {
            await close();
        }
    }, 120_000);

    test('without a model on screen there is no wash', async () => {
        const { page, close } = await open();
        try {
            await page.route('**/models/**', (route) => route.abort());
            await page.goto(site.url.href);
            await page.locator('#model-label').filter({ hasText: 'MODEL LOAD FAILED' }).waitFor();
            // The first model's picture is made ahead all the same; give it time to show, were it to
            await page.waitForTimeout(500);
            const seen = await look(page);
            expect(seen.opacity).toBe(0);
            expect(seen.base[3]).toBe(0);
            expect(await page.locator('#calm-bg').getAttribute('data-palette')).toBeNull();
        } finally {
            await close();
        }
    }, 60_000);
});

describe('changing the wash', () => {
    test('paints each model once: a second round of the rotation makes no picture', async () => {
        const { page, errors, close } = await openHarness({ reducedMotion: 'reduce' });
        try {
            for (let index = 0; index < MODELS.length; index++) await show(page, index);
            expect(await page.evaluate(() => window.__painted)).toBe(MODELS.length);
            for (const index of [0, 3, 1, 5, 2, 4, 0]) {
                await show(page, index);
                expectColour((await look(page)).top, expectedMean(index, false));
            }
            expect(await page.evaluate(() => window.__painted)).toBe(MODELS.length);
            expect(errors).toEqual([]);
        } finally {
            await close();
        }
    }, 60_000);

    test('makes the neighbours in the rotation ahead while the page is idle', async () => {
        const { page, close } = await openHarness({ reducedMotion: 'reduce' });
        try {
            await show(page, 0);
            // The one shown, then the next and the one before it
            await page.waitForFunction(() => window.__painted >= 3);
            expect(await page.evaluate(() => window.__painted)).toBe(3);
            // Both are there when asked for: showing one paints nothing but its own next neighbour,
            // the third model after the second, then the fifth after the last
            await show(page, 1);
            expect(await page.evaluate(() => window.__painted)).toBe(3);
            await page.waitForFunction(() => window.__painted >= 4);
            await show(page, MODELS.length - 1);
            await page.waitForFunction(() => window.__painted >= 5);
            await page.waitForTimeout(300);
            expect(await page.evaluate(() => window.__painted)).toBe(5);
        } finally {
            await close();
        }
    }, 60_000);

    test('a picture that arrives in the middle of a fade takes over from what is on screen', async () => {
        const { page, errors, close } = await openHarness();
        try {
            // All three are made, so each change below happens at once
            for (const index of [2, 1, 0]) await show(page, index);
            await settle(page);

            /** Holds the fade of the upper layer at `ms` */
            const hold = (ms: number) => page.locator('.calm-top').evaluate((top, at) => {
                const [fade] = top.getAnimations();
                fade!.pause();
                fade!.currentTime = at;
            }, ms);

            await show(page, 1);
            await hold(90);
            const midway = await look(page);
            expect(midway.opacity).toBeGreaterThan(0.2);
            expect(midway.opacity).toBeLessThan(0.95);

            // A third picture while the second is partway in, and a fourth press right after
            await show(page, 2);
            await hold(0);
            const taken = await look(page);
            expect(taken.opacity).toBe(0);
            for (const [i, value] of midway.seen.entries()) expect(Math.abs(taken.seen[i]! - value)).toBeLessThan(2.5);

            await hold(200);
            const again = await look(page);
            await show(page, 0);
            await hold(0);
            const takenAgain = await look(page);
            for (const [i, value] of again.seen.entries()) expect(Math.abs(takenAgain.seen[i]! - value)).toBeLessThan(2.5);

            // Left alone, it ends on the last one asked for, whole
            await page.locator('.calm-top').evaluate((top) => top.getAnimations()[0]!.finish());
            const end = await look(page);
            expect(end.opacity).toBe(1);
            expectColour(end.top, expectedMean(0, false));
            expect(errors).toEqual([]);
        } finally {
            await close();
        }
    }, 60_000);

    test('quick presses end on the last model asked for', async () => {
        const { page, errors, close } = await openHarness();
        try {
            await show(page, 0);
            await page.waitForFunction(() => window.__painted >= 3);

            // On to a model whose picture is still to be made, and back at once to the one that is there
            await page.evaluate(([away, back]) => {
                window.__calm.show(away!);
                window.__calm.show(back!);
            }, [PATHS[3]!, PATHS[0]!]);
            // The other picture is made all the same, and arrives after: it is not shown
            await page.waitForFunction(() => window.__painted >= 4);
            await page.waitForTimeout(300);
            expect(await page.locator('#calm-bg').getAttribute('data-palette')).toBe(paletteOf(0));
            expectColour((await look(page)).top, expectedMean(0, false));

            // A run of presses through models made and not made: the answers come back in any order
            await page.evaluate((paths) => {
                for (const path of paths) window.__calm.show(path);
            }, [1, 2, 3, 4, 3, 2, 4].map((index) => PATHS[index]!));
            await page.locator(`#calm-bg[data-palette="${paletteOf(4)}"]`).waitFor({ state: 'attached' });
            await settle(page);
            // Nothing that came back late replaced it
            await page.waitForTimeout(300);
            const end = await look(page);
            expect(end.opacity).toBe(1);
            expectColour(end.top, expectedMean(4, false));
            expect(await page.locator('#calm-bg').getAttribute('data-palette')).toBe(paletteOf(4));
            expect(errors).toEqual([]);
        } finally {
            await close();
        }
    }, 60_000);

    test('with reduced motion the next picture is there at once', async () => {
        const { page, close } = await openHarness({ reducedMotion: 'reduce' });
        try {
            await show(page, 0);
            await page.evaluate((path) => window.__calm.show(path), PATHS[1]!);
            await page.locator(`#calm-bg[data-palette="${paletteOf(1)}"]`).waitFor({ state: 'attached' });
            const state = await page.locator('.calm-top').evaluate((top) => ({
                fades: top.getAnimations().length,
                duration: getComputedStyle(top).transitionDuration,
                opacity: getComputedStyle(top).opacity,
                root: getComputedStyle(top.parentElement!).transitionDuration,
            }));
            expect(state).toEqual({ fades: 0, duration: '0s', opacity: '1', root: '0s' });
            expectColour((await look(page)).top, expectedMean(1, false));
        } finally {
            await close();
        }
    }, 60_000);

    test('a model without a wash of its own shows none, and the wash comes back with the next model', async () => {
        const { page, close } = await openHarness({ reducedMotion: 'reduce' });
        try {
            await show(page, 0);
            const strength = () => page.locator('#calm-bg').evaluate((root) => getComputedStyle(root).opacity);
            expect(await strength()).toBe('0.75');
            await page.evaluate(() => window.__calm.show('/models/meshopt/not-yet.glb'));
            expect(await strength()).toBe('0');
            await page.evaluate((path) => window.__calm.show(path), PATHS[0]!);
            expect(await strength()).toBe('0.75');
        } finally {
            await close();
        }
    }, 60_000);
});

/**
 * The lowest contrast of each run of text in the sidebars against what is behind it: the panel,
 * and through it the wash. By the kind of text (its class) and its colour. The ink is hidden
 * without moving anything, the page is captured, and every pixel under the text is compared.
 */
async function sidebarContrasts(page: Page, style = ''): Promise<Map<string, number>> {
    const marks = await page.evaluate(() => {
        const marks: { kind: string; ink: string; boxes: { x: number; y: number; right: number; bottom: number }[] }[] = [];
        for (const id of ['sidebar-l', 'sidebar-r']) {
            const sidebar = document.getElementById(id)!;
            const frame = sidebar.getBoundingClientRect();
            const texts = document.createTreeWalker(sidebar, NodeFilter.SHOW_TEXT);
            for (let node = texts.nextNode(); node; node = texts.nextNode()) {
                if (!node.textContent!.trim()) continue;
                const element = node.parentElement!;
                const range = document.createRange();
                range.selectNodeContents(node);
                // What shows of it: the sidebar scrolls
                const boxes = Array.from(range.getClientRects(), ({ left, top, right, bottom }) => ({ x: Math.ceil(left), y: Math.ceil(top), right: Math.floor(right), bottom: Math.floor(bottom) }))
                    .filter((box) => box.right > box.x && box.bottom > box.y && box.y >= frame.top && box.bottom <= Math.min(frame.bottom, innerHeight));
                if (boxes.length > 0) marks.push({ kind: `${id} ${element.className || element.tagName.toLowerCase()}`, ink: getComputedStyle(element).color, boxes });
            }
        }
        return marks;
    });
    const backdrop = await page.screenshot({ animations: 'disabled', style: `#sidebar-l *, #sidebar-r * { color: transparent !important; } ${style}` });
    const lowest = await page.evaluate(async ({ png, marks }) => {
        const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (char) => char.charCodeAt(0))], { type: 'image/png' }));
        const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
        context.drawImage(image, 0, 0);
        const linear = (value: number) => {
            const channel = value / 255;
            return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        };
        const light = (red: number, green: number, blue: number) => 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
        const lowest: Record<string, number> = {};
        for (const { kind, ink, boxes } of marks) {
            const parts = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(ink);
            if (!parts) throw new Error(`Expected an opaque rgb() colour for ${kind}, got "${ink}"`);
            const inkLight = light(Number(parts[1]), Number(parts[2]), Number(parts[3]));
            const key = `${kind} ${ink}`;
            for (const box of boxes) {
                const pixels = context.getImageData(box.x, box.y, box.right - box.x, box.bottom - box.y).data;
                for (let i = 0; i < pixels.length; i += 4) {
                    const surface = light(pixels[i]!, pixels[i + 1]!, pixels[i + 2]!);
                    const contrast = (Math.max(inkLight, surface) + 0.05) / (Math.min(inkLight, surface) + 0.05);
                    lowest[key] = Math.min(lowest[key] ?? Infinity, contrast);
                }
            }
        }
        return lowest;
    }, { png: backdrop.toString('base64'), marks });
    return new Map(Object.entries(lowest));
}

describe('text over the wash', () => {
    test.each([
        { width: 1280, height: 800, dark: false },
        { width: 1280, height: 800, dark: true },
        { width: 1920, height: 1080, dark: false },
        { width: 1920, height: 1080, dark: true },
    ])('the panels stay readable over every wash at $width × $height (dark: $dark)', async ({ width, height, dark }) => {
        const { page, close } = await openHarness({ width, height, dark, reducedMotion: 'reduce' });
        try {
            // Colours that are on their way back from a hover or from the capture would be read halfway
            await page.addStyleTag({ content: '#sidebar-l *, #sidebar-r * { transition: none !important; }' });
            const without = await sidebarContrasts(page, '#calm-bg { visibility: hidden !important; }');
            // The supporting text (--txt) and the strongest (--val) of both sidebars are among what is measured
            const body = dark ? ['rgb(163, 163, 163)', 'rgb(250, 250, 250)'] : ['rgb(102, 102, 102)', 'rgb(10, 10, 10)'];
            for (const ink of body) expect([...without.keys()].some((key) => key.endsWith(ink))).toBe(true);
            for (const kind of ['sidebar-l skill-name', 'sidebar-l career-company', 'sidebar-r work-desc']) {
                expect([...without.keys()].some((key) => key.startsWith(kind))).toBe(true);
            }

            for (let index = 0; index < MODELS.length; index++) {
                await show(page, index);
                const over = await sidebarContrasts(page);
                expect([...over.keys()].sort()).toEqual([...without.keys()].sort());
                for (const [key, contrast] of over) {
                    const base = without.get(key)!;
                    const where = `${paletteOf(index)}: ${key}`;
                    // Text that met 4.5:1 on the plain page still does. (The blue titles and the dimmest
                    // labels of the light theme never did; the wash is not what this page fixes them with.)
                    if (base >= 4.5) expect({ where, readable: contrast >= 4.5, contrast }).toEqual({ where, readable: true, contrast });
                    // And nothing loses more than a tenth of what it had
                    expect({ where, kept: contrast >= base * 0.9, contrast, base }).toEqual({ where, kept: true, contrast, base });
                }
            }
        } finally {
            await close();
        }
    }, 120_000);
});

