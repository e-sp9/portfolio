import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chromium, type Browser, type Page } from 'playwright';

const DARK = 'rgb(10, 10, 10)';
const LIGHT = 'rgb(245, 245, 245)';

interface Frame {
    background: string;
    transitions: string[];
}

declare global {
    interface Window {
        __frames: Frame[];
    }
}

// The home page as `bun run build` writes it (the stylesheet moves to the end of <head>), on a
// port the OS picks. Its first frames can come before the script after <body> runs: the dark theme
// then painted light, then animated in. With the page in one piece, Chromium drew such a frame on
// 1 or 2 of 20 loads; the HTML here stops for a while after <body>, as on a slow network, so it
// draws them on every load.
const BODY_GAP = 200;
let server: ReturnType<typeof Bun.serve>;
let browser: Browser;
let cssDelay = 0;

beforeAll(async () => {
    const built = await Bun.build({ entrypoints: ['./index.html'], minify: true, splitting: true });
    if (!built.success) throw new AggregateError(built.logs, 'build failed');
    const files = new Map(built.outputs.map(output => [output.path.replace(/^\.\//, '/'), output]));
    const html = await files.get('/index.html')!.text();
    const bodyStart = html.indexOf('>', html.indexOf('<body')) + 1;
    server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(request) {
            const { pathname } = new URL(request.url);
            if (pathname === '/') {
                return new Response(new ReadableStream({
                    async start(controller) {
                        controller.enqueue(html.slice(0, bodyStart));
                        await Bun.sleep(BODY_GAP);
                        controller.enqueue(html.slice(bodyStart));
                        controller.close();
                    },
                }), { headers: { 'Content-Type': 'text/html;charset=utf-8' } });
            }
            const file = files.get(pathname);
            if (!file) return new Response(null, { status: 404 });
            // A slow stylesheet: <body> is parsed well before style.css arrives
            if (pathname.endsWith('.css')) await Bun.sleep(cssDelay);
            return new Response(file);
        },
    });
    browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
    await browser?.close();
    await server?.stop(true);
});

/** Opens the home page with `theme` saved, recording body's background and transitions in each of its first frames */
async function open(theme: 'dark' | 'light' | null, { holdBundle = false, blockStorage = false } = {}): Promise<Page> {
    const page = await browser.newPage();
    await page.route(url => url.origin !== server.url.origin, route => route.abort());
    // The bundle (main.ts) never arrives: what shows is what the HTML and CSS paint on their own
    if (holdBundle) await page.route(url => url.pathname.endsWith('.js'), () => {});
    if (blockStorage) {
        await page.addInitScript(() => Object.defineProperty(window, 'localStorage', {
            get() {
                throw new DOMException('The operation is insecure.', 'SecurityError');
            },
        }));
    }
    await page.addInitScript((theme) => {
        if (theme) localStorage.setItem('portfolio-theme', theme);
        const frames: Frame[] = [];
        window.__frames = frames;
        // No frame is drawn before style.css: the first callback runs in the first painted frame
        const sample = () => {
            if (document.body) {
                frames.push({
                    background: getComputedStyle(document.body).backgroundColor,
                    transitions: document.body.getAnimations()
                        .filter(animation => animation instanceof CSSTransition)
                        .map(animation => (animation as CSSTransition).transitionProperty),
                });
            }
            if (frames.length < 30) requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
    }, theme);
    await page.goto(server.url.href, { waitUntil: holdBundle ? 'commit' : 'load' });
    return page;
}

/** body's background and transitions in each of the first frames, from the first paint on */
async function firstFrames(page: Page): Promise<Frame[]> {
    await page.waitForFunction(() => window.__frames.length >= 30
        && performance.getEntriesByName('first-paint', 'paint').length > 0);
    return page.evaluate(() => window.__frames);
}

/** The frames whose background is not `background`, or moves */
function unsteady(frames: Frame[], background: string): Frame[] {
    return frames.filter(frame => frame.background !== background || frame.transitions.length > 0);
}

async function toggle(page: Page, background: string): Promise<void> {
    await page.locator('#theme-toggle').click();
    // A click still animates the background, as before
    expect(await page.evaluate(() => document.body.getAnimations()
        .filter(animation => animation instanceof CSSTransition)
        .map(animation => (animation as CSSTransition).transitionProperty))).toEqual(['background-color']);
    await page.evaluate(() => Promise.all(document.body.getAnimations().map(animation => animation.finished)));
    expect(await page.locator('body').evaluate(body => getComputedStyle(body).backgroundColor)).toBe(background);
}

test.each([
    { theme: 'dark', background: DARK, delay: 0 },
    { theme: 'dark', background: DARK, delay: 120 },
    { theme: 'light', background: LIGHT, delay: 0 },
    { theme: 'light', background: LIGHT, delay: 120 },
] as const)('home paints the saved $theme theme from the first frame, without a transition (style.css $delay ms late)', async ({ theme, background, delay }) => {
    cssDelay = delay;
    const page = await open(theme, { holdBundle: true });
    try {
        expect(unsteady(await firstFrames(page), background)).toEqual([]);
    } finally {
        await page.context().close();
    }
}, 30_000);

test('after the saved dark theme, the switch turns the home light and dark again', async () => {
    cssDelay = 120;
    const page = await open('dark');
    try {
        expect(unsteady(await firstFrames(page), DARK)).toEqual([]);
        // main.ts has taken over from the scripts in index.html, and dropped the mark on <html>
        expect(await page.locator('#theme-toggle').getAttribute('aria-checked')).toBe('true');
        expect(await page.evaluate(() => document.documentElement.className)).toBe('');

        await toggle(page, LIGHT);
        expect(await page.evaluate(() => localStorage.getItem('portfolio-theme'))).toBe('light');
        await toggle(page, DARK);
        expect(await page.evaluate(() => localStorage.getItem('portfolio-theme'))).toBe('dark');
    } finally {
        await page.context().close();
    }
}, 30_000);

test('without storage, the home starts light and the switch still works', async () => {
    cssDelay = 120;
    const page = await open(null, { blockStorage: true });
    try {
        expect(unsteady(await firstFrames(page), LIGHT)).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.className)).toBe('');

        await toggle(page, DARK);
        await toggle(page, LIGHT);
    } finally {
        await page.context().close();
    }
}, 30_000);
