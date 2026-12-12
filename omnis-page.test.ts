import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { chromium, type Browser, type Page, type Route } from '@playwright/test';
import omnis from './omnis.html';
import { MESSAGES } from './omnis-waitlist';
import { TOKEN_HEADER } from './waitlist-api';

// /omnis in Chromium: the model in its box, the release notice form against a mocked
// /api/waitlist (waitlist-api.test.ts has the Worker's side), and the page's tone.

setDefaultTimeout(60_000);

let server: ReturnType<typeof Bun.serve>;
let browser: Browser;

beforeAll(async () => {
    server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        development: false,
        routes: { '/omnis': omnis },
        async fetch(request) {
            const path = new URL(request.url).pathname;
            const file = Bun.file(`${import.meta.dir}/public${path}`);
            if (!path.includes('..') && await file.exists()) return new Response(file);
            return new Response(null, { status: 404 });
        },
    });
    browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
});

afterAll(async () => {
    await browser?.close();
    server?.stop(true);
});

interface Open {
    width?: number;
    height?: number;
    dark?: boolean;
    model?: boolean;
    sitekey?: string;
    hasTouch?: boolean;
    /** Routes and bindings set up before the page is opened */
    before?: (page: Page) => Promise<void>;
}

async function open({ width = 1280, height = 900, dark = false, model = true, sitekey, hasTouch = false, before }: Open = {}, using = browser) {
    const page = await using.newPage({ viewport: { width, height }, reducedMotion: 'reduce', hasTouch, isMobile: hasTouch });
    page.setDefaultTimeout(30_000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
        if (message.type() === 'error' && message.args().length) errors.push(message.text());
    });
    // Web fonts and Cloudflare stay out: the fallback fonts are the wider ones
    await page.route(url => url.origin !== server.url.origin, route => route.abort());
    if (!model) await page.route('**/models/**', route => route.abort());
    if (sitekey) {
        // As the Worker writes it on the page (waitlist-api.ts withSiteKey)
        await page.route(url => url.pathname === '/omnis', async route => {
            const response = await route.fetch();
            const html = (await response.text()).replace('<form id="waitlist-form"', `<form id="waitlist-form" data-sitekey="${sitekey}"`);
            await route.fulfill({ response, body: html });
        });
    }
    if (dark) await page.addInitScript(() => localStorage.setItem('portfolio-theme', 'dark'));
    await before?.(page);
    await page.goto(new URL('/omnis', server.url).href);
    return { page, errors };
}

const status = (page: Page) => page.locator('#omnis-status');

test('the model turns in its box: whole, inside it, and large', async () => {
    for (const [width, height] of [[1280, 900], [375, 812]] as const) {
        const { page, errors } = await open({ width, height });
        try {
            await status(page).filter({ hasText: /^OMNIS$/ }).waitFor();
            const canvas = page.locator('#omnis-canvas');
            expect(await canvas.evaluate(c => getComputedStyle(c).touchAction)).toBe('pan-y pinch-zoom');
            // The box with and without the canvas: where they differ is the model
            await page.evaluate(() => new Promise(requestAnimationFrame));
            const stage = page.locator('#omnis-stage');
            const box = (await stage.boundingBox())!;
            const shown = await stage.screenshot({ animations: 'disabled' });
            await canvas.evaluate(c => { (c as HTMLElement).style.visibility = 'hidden'; });
            const bare = await stage.screenshot({ animations: 'disabled' });
            const drawn = await page.evaluate(async ([a, b]) => {
                const read = async (png: string) => {
                    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), c => c.charCodeAt(0))], { type: 'image/png' }));
                    const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
                    context.drawImage(image, 0, 0);
                    return { data: context.getImageData(0, 0, image.width, image.height).data, width: image.width, height: image.height };
                };
                const [x, y] = await Promise.all([read(a!), read(b!)]);
                let left = x.width, right = -1, top = x.height, bottom = -1;
                for (let row = 0; row < x.height; row++) for (let col = 0; col < x.width; col++) {
                    const i = (row * x.width + col) * 4;
                    if (Math.abs(x.data[i]! - y.data[i]!) + Math.abs(x.data[i + 1]! - y.data[i + 1]!) + Math.abs(x.data[i + 2]! - y.data[i + 2]!) > 24) {
                        left = Math.min(left, col); right = Math.max(right, col); top = Math.min(top, row); bottom = Math.max(bottom, row);
                    }
                }
                return { left, right, top, bottom, width: x.width, height: x.height };
            }, [shown.toString('base64'), bare.toString('base64')]);
            const where = `${width}x${height}`;
            expect([where, drawn.right > drawn.left]).toEqual([where, true]);
            // Clear of the box's edges, and most of its width (view.ts fitToRoom: 84% at most)
            expect([where, drawn.left > 4, drawn.top > 4, drawn.width - drawn.right > 4, drawn.height - drawn.bottom > 4]).toEqual([where, true, true, true, true]);
            // Large in the photograph: most of the canvas's width or height (framed as on the top page)
            const photo = (await canvas.boundingBox())!;
            const large = Math.max((drawn.right - drawn.left) / photo.width, (drawn.bottom - drawn.top) / photo.height);
            expect([where, large > 0.55]).toEqual([where, true]);
            expect(errors).toEqual([]);
        } finally {
            await page.close();
        }
    }
});

/**
 * The lowest contrast of `selector`'s text against what is drawn behind it (its text hidden
 * for the capture). The pixels are read in `measure`, a page that runs scripts.
 */
async function textContrast(page: Page, selector: string, measure = page) {
    const box = (await page.locator(selector).boundingBox())!;
    const ink = await page.locator(selector).evaluate(element => getComputedStyle(element).color);
    // The pixels inside its box only: a pixel half outside would be what stands beside it
    const [left, top] = [Math.ceil(box.x), Math.ceil(box.y)];
    const clip = { x: left, y: top, width: Math.floor(box.x + box.width) - left, height: Math.floor(box.y + box.height) - top };
    const backdrop = await page.screenshot({
        clip, animations: 'disabled',
        style: `${selector} { color: transparent !important; } *, *::before, *::after { transition: none !important; }`,
    });
    return measure.evaluate(async ({ png, ink }) => {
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
}

test('a model that does not load says so; RETRY keeps the focus while it loads, and hands it to the name only if it still has it', async () => {
    for (const elsewhere of [false, true]) {
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
        try {
            await page.route(url => url.origin !== server.url.origin, route => route.abort());
            let release!: () => void;
            const held = new Promise<void>(resolve => { release = resolve; });
            let tries = 0;
            await page.route('**/models/meshopt/omnis.glb', async route => {
                if (++tries === 1) return route.abort();
                await held;
                await route.continue();
            });
            await page.goto(new URL('/omnis', server.url).href);
            await status(page).filter({ hasText: 'MODEL LOAD FAILED' }).waitFor();
            const retry = page.locator('#omnis-retry');
            expect(await retry.isVisible()).toBe(true);
            // No drag to speak of while there is no model
            expect(await page.locator('.omnis-stage-hint').isHidden()).toBe(true);
            await retry.focus();
            await page.keyboard.press('Enter');
            await status(page).filter({ hasText: 'LOADING...' }).waitFor();
            // Still there, with the focus, and not pressed twice
            expect([await retry.isVisible(), await retry.getAttribute('aria-disabled')]).toEqual([true, 'true']);
            expect(await page.evaluate(() => document.activeElement?.id)).toBe('omnis-retry');
            if (elsewhere) await page.locator('#waitlist-email').focus();
            release();
            await status(page).filter({ hasText: /^OMNIS$/ }).waitFor();
            expect(await retry.isHidden()).toBe(true);
            expect(await page.evaluate(() => document.activeElement?.id)).toBe(elsewhere ? 'waitlist-email' : 'omnis-status');
            expect(await page.locator('.omnis-stage-hint').isVisible()).toBe(true);
            expect(tries).toBe(2);
        } finally {
            await page.close();
        }
    }
});

test('without WebGL the box shows a render of the keyboard, says the 3D view is unavailable in AA contrast, and says nothing of dragging', async () => {
    const plain = await chromium.launch({ args: ['--disable-3d-apis'] });
    try {
        for (const [dark, width] of [[false, 1280], [true, 1280], [false, 375], [true, 375]] as const) {
            const { page } = await open({ dark, width, height: 812 }, plain);
            try {
                await status(page).filter({ hasText: '3D VIEW UNAVAILABLE' }).waitFor();
                expect(await page.locator('#omnis-canvas').isHidden()).toBe(true);
                const still = page.locator('#omnis-stage img.omnis-still');
                await still.evaluate(image => (image as HTMLImageElement).decode());
                expect(await still.evaluate(image => ({ alt: image.getAttribute('alt'), src: new URL((image as HTMLImageElement).src).pathname }))).toEqual({ alt: '', src: '/omnis/hero_yoru.jpg' });
                expect(await page.locator('.omnis-stage-hint').isHidden()).toBe(true);
                const where = `${dark ? 'dark' : 'light'} ${width}`;
                const contrast = await textContrast(page, '#omnis-status');
                expect([where, contrast >= 4.5]).toEqual([where, true]);
                // The form does not depend on the 3D view
                expect(await page.locator('.waitlist-fields').evaluate(f => (f as HTMLFieldSetElement).disabled)).toBe(false);
            } finally {
                await page.close();
            }
        }
    } finally {
        await plain.close();
    }
});

test('without scripts the box shows the render, its label on a plate, and no word of dragging', async () => {
    const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1280, height: 900 } });
    const measure = await browser.newPage();
    try {
        const page = await context.newPage();
        page.setDefaultTimeout(15_000);
        await page.route(url => url.origin !== server.url.origin, route => route.abort());
        await page.goto(new URL('/omnis', server.url).href, { waitUntil: 'load' });
        expect(await page.locator('.omnis-stage-hint').isHidden()).toBe(true);
        expect(await page.locator('#omnis-stage img.omnis-still').isVisible()).toBe(true);
        expect(await textContrast(page, '#omnis-status', measure)).toBeGreaterThanOrEqual(4.5);
    } finally {
        await measure.close();
        await context.close();
    }
});

/** Answers POST /api/waitlist with `reply`, and keeps each request's body and token */
async function mockApi(page: Page, reply: (route: Route) => Promise<void>) {
    const sent: { body: unknown; token: string | undefined; type: string | undefined }[] = [];
    await page.route(url => url.pathname === '/api/waitlist', route => {
        const request = route.request();
        sent.push({ body: request.postDataJSON(), token: request.headers()[TOKEN_HEADER.toLowerCase()], type: request.headers()['content-type'] });
        return reply(route);
    });
    return sent;
}

const json = (status: number, body: object) => (route: Route) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

test('the form sends the address and says it is registered, quietly, in place of the fields', async () => {
    for (const dark of [false, true]) {
        const { page, errors } = await open({ dark, model: false });
        try {
            const sent = await mockApi(page, json(200, { ok: true }));
            const input = page.locator('#waitlist-email');
            await input.fill('  Reader@Example.com ');
            await page.locator('.waitlist-submit').click();
            await page.locator('#waitlist-status').filter({ hasText: MESSAGES.done }).waitFor();
            expect(sent).toEqual([{ body: { email: 'Reader@Example.com', website: '' }, token: undefined, type: 'application/json' }]);
            expect(await page.locator('.waitlist-fields').isHidden()).toBe(true);
            expect(await page.locator('#waitlist-form').getAttribute('data-state')).toBe('done');
            // Nothing is busy once it is done
            expect(await page.locator('#waitlist-form').getAttribute('aria-busy')).toBeNull();
            expect(await page.locator('#waitlist-status').getAttribute('role')).toBe('status');
            // The model was kept out of this page, and it says so (omnis-view.ts)
            expect(errors.filter(error => !error.startsWith('Model load error:'))).toEqual([]);
        } finally {
            await page.close();
        }
    }
});

test('a wrong address, a refusal, the limit and an outage are each told as they are, never as registered', async () => {
    const { page } = await open({ model: false });
    try {
        let answer: (route: Route) => Promise<void> = json(400, { ok: false, error: 'invalid_email' });
        const sent = await mockApi(page, route => answer(route));
        const input = page.locator('#waitlist-email');
        const submit = page.locator('.waitlist-submit');
        const message = () => page.locator('#waitlist-status').textContent();

        // Checked here first: nothing is sent
        for (const email of ['', 'reader', 'reader@localhost']) {
            await input.fill(email);
            await submit.click();
            expect(await message()).toBe(MESSAGES.invalid);
            expect(await input.getAttribute('aria-invalid')).toBe('true');
            expect(await page.evaluate(() => document.activeElement?.id)).toBe('waitlist-email');
        }
        expect(sent).toEqual([]);
        await input.fill('reader@example.com');
        expect(await input.getAttribute('aria-invalid')).toBeNull();

        for (const [reply, expected] of [
            [json(400, { ok: false, error: 'invalid_email' }), MESSAGES.invalid],
            [json(429, { ok: false, error: 'rate_limited' }), MESSAGES.limited],
            [json(403, { ok: false, error: 'challenge_failed' }), MESSAGES.failed],
            [json(503, { ok: false, error: 'unavailable' }), MESSAGES.failed],
            [json(200, { ok: false }), MESSAGES.failed],
            [(route: Route) => route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' }), MESSAGES.failed],
            [(route: Route) => route.abort('failed'), MESSAGES.failed],
        ] as const) {
            answer = reply;
            await submit.click();
            await page.locator('#waitlist-form[data-state="error"]').waitFor();
            expect(await message()).toBe(expected);
            expect(await page.locator('.waitlist-fields').isVisible()).toBe(true);
            expect(await submit.isEnabled()).toBe(true);
            await page.evaluate(() => { document.getElementById('waitlist-form')!.dataset.state = ''; });
        }
        expect(sent).toHaveLength(7);
    } finally {
        await page.close();
    }
});

/**
 * A stand-in for Cloudflare's script, routed before the page opens (the page's own catch-all
 * would abort it): `auto` issues a token 50ms after each render or reset; otherwise the test
 * issues one (window.__issue) or makes the widget fail (window.__fail(name) calls that callback).
 */
async function standInTurnstile(page: Page, auto: boolean, failLoads = 0) {
    const scripts: string[] = [];
    const rendered: Record<string, unknown>[] = [];
    const resets: number[] = [];
    const removed: string[] = [];
    await page.exposeFunction('__rendered', (options: Record<string, unknown>) => rendered.push(options));
    await page.exposeFunction('__reset', () => resets.push(Date.now()));
    await page.exposeFunction('__removed', (id: string) => removed.push(id));
    await page.route(url => url.hostname === 'challenges.cloudflare.com', route => {
        scripts.push(route.request().url());
        // The first `failLoads` loads fail, as on a network that drops them
        if (scripts.length <= failLoads) return route.abort('failed');
        return route.fulfill({
            contentType: 'text/javascript',
            body: `(() => {
                let options, n = 0;
                window.__issue = () => options.callback('token-' + (++n));
                window.__fail = name => options[name]();
                const later = () => { if (${auto}) setTimeout(window.__issue, 50); };
                let w = 0;
                window.turnstile = {
                    render(el, o) { options = o; const { callback, ...rest } = o; window.__rendered(rest); later(); return 'w' + (++w); },
                    reset() { window.__reset(); later(); },
                    remove(id) { window.__removed(id); },
                };
            })();`,
        });
    });
    return { scripts, rendered, resets, removed };
}

test('with a site key, Turnstile loads once, shows only when asked to, and its token goes with the address in a header', async () => {
    let stand!: Awaited<ReturnType<typeof standInTurnstile>>;
    let sent: Awaited<ReturnType<typeof mockApi>> = [];
    const { page } = await open({
        model: false, sitekey: '1x00000000000000000000AA', before: async (page) => {
            stand = await standInTurnstile(page, true);
            sent = await mockApi(page, json(503, { ok: false, error: 'unavailable' }));
        },
    });
    try {
        // The form is on the first screen: loaded as it comes into view
        await page.waitForFunction(() => 'turnstile' in window);
        expect(stand.scripts).toEqual(['https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit']);
        expect(stand.rendered).toEqual([expect.objectContaining({ sitekey: '1x00000000000000000000AA', appearance: 'interaction-only', action: 'waitlist', theme: 'light', size: 'normal' })]);
        await page.locator('#waitlist-email').fill('reader@example.com');
        await page.locator('.waitlist-submit').click();
        await page.locator('#waitlist-form[data-state="error"]').waitFor();
        // A token is spent by each submission: the next one waits for a new one
        await page.locator('.waitlist-submit').click();
        await page.waitForFunction(() => document.getElementById('waitlist-form')!.dataset.state === 'error' && document.getElementById('waitlist-status')!.textContent !== '');
        for (let wait = 0; wait < 50 && sent.length < 2; wait++) await page.waitForTimeout(100);
        expect(sent.map(({ token, body }) => ({ token, body }))).toEqual([
            { token: 'token-1', body: { email: 'reader@example.com', website: '' } },
            { token: 'token-2', body: { email: 'reader@example.com', website: '' } },
        ]);
    } finally {
        await page.close();
    }
});

test('nothing is sent before Turnstile issues a token: the form waits, the address fixed, for as long as it takes', async () => {
    let stand!: Awaited<ReturnType<typeof standInTurnstile>>;
    let sent: Awaited<ReturnType<typeof mockApi>> = [];
    const { page } = await open({
        model: false, sitekey: '1x00000000000000000000AA', before: async (page) => {
            stand = await standInTurnstile(page, false);
            sent = await mockApi(page, json(200, { ok: true }));
        },
    });
    try {
        await page.waitForFunction(() => 'turnstile' in window);
        const input = page.locator('#waitlist-email');
        await input.fill('reader@example.com');
        await page.locator('.waitlist-submit').click();
        await page.locator('#waitlist-status').filter({ hasText: MESSAGES.checking }).waitFor();
        // Longer than the 15 seconds the form used to wait: still nothing sent, nothing reset
        await page.clock.install();
        await page.clock.runFor(20_000);
        expect(sent).toEqual([]);
        expect(stand.resets).toEqual([]);
        expect([await input.evaluate(i => (i as HTMLInputElement).readOnly), await page.locator('.waitlist-submit').isDisabled()]).toEqual([true, true]);
        await input.press('End');
        await page.keyboard.type('.evil');
        expect(await input.inputValue()).toBe('reader@example.com');
        // The token comes: sent at once, with it
        await page.evaluate(() => (window as unknown as { __issue(): void }).__issue());
        await page.locator('#waitlist-form[data-state="done"]').waitFor();
        expect(sent.map(({ token, body }) => ({ token, body }))).toEqual([{ token: 'token-1', body: { email: 'reader@example.com', website: '' } }]);
    } finally {
        await page.close();
    }
});

test('an error, an expired token or a timed out check frees the waiting form to try again, and nothing is sent until a token comes', async () => {
    for (const callback of ['error-callback', 'expired-callback', 'timeout-callback']) {
        let sent: Awaited<ReturnType<typeof mockApi>> = [];
        const { page } = await open({
            model: false, sitekey: '1x00000000000000000000AA', before: async (page) => {
                await standInTurnstile(page, false);
                sent = await mockApi(page, json(200, { ok: true }));
            },
        });
        try {
            await page.waitForFunction(() => 'turnstile' in window);
            const input = page.locator('#waitlist-email');
            await input.fill('reader@example.com');
            await page.locator('.waitlist-submit').click();
            await page.locator('#waitlist-status').filter({ hasText: MESSAGES.checking }).waitFor();
            await page.evaluate(name => (window as unknown as { __fail(name: string): void }).__fail(name), callback);
            await page.locator('#waitlist-status').filter({ hasText: MESSAGES.challenge }).waitFor();
            expect([callback, await input.evaluate(i => (i as HTMLInputElement).readOnly), await page.locator('.waitlist-submit').isEnabled(), sent.length])
                .toEqual([callback, false, true, 0]);
            // The address can be changed, and the next press waits again, then goes with the token
            await input.fill('other@example.com');
            await page.locator('.waitlist-submit').click();
            await page.locator('#waitlist-status').filter({ hasText: MESSAGES.checking }).waitFor();
            expect(sent).toEqual([]);
            await page.evaluate(() => (window as unknown as { __issue(): void }).__issue());
            await page.locator('#waitlist-form[data-state="done"]').waitFor();
            expect([callback, sent.map(({ token, body }) => ({ token, body }))]).toEqual([callback, [{ token: 'token-1', body: { email: 'other@example.com', website: '' } }]]);
        } finally {
            await page.close();
        }
    }
});

test('the address stays as it was sent until the answer comes, and can be changed again after a failure', async () => {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const { page } = await open({ model: false });
    try {
        await mockApi(page, async route => {
            await held;
            await json(503, { ok: false, error: 'unavailable' })(route);
        });
        const input = page.locator('#waitlist-email');
        await input.fill('reader@example.com');
        await page.locator('.waitlist-submit').click();
        await page.locator('#waitlist-status').filter({ hasText: MESSAGES.sending }).waitFor();
        expect(await input.evaluate(i => (i as HTMLInputElement).readOnly)).toBe(true);
        await input.press('End');
        await page.keyboard.type('.evil');
        expect(await input.inputValue()).toBe('reader@example.com');
        release();
        await page.locator('#waitlist-status').filter({ hasText: MESSAGES.failed }).waitFor();
        expect(await input.evaluate(i => (i as HTMLInputElement).readOnly)).toBe(false);
        await input.fill('other@example.com');
        expect(await input.inputValue()).toBe('other@example.com');
    } finally {
        await page.close();
    }
});

test('on a narrow screen Turnstile comes in its compact size, inside the panel', async () => {
    for (const [width, size] of [[320, 'compact'], [375, 'compact'], [1280, 'normal']] as const) {
        let stand!: Awaited<ReturnType<typeof standInTurnstile>>;
        const { page } = await open({
            width, height: 700, model: false, sitekey: '1x00000000000000000000AA', before: async (page) => {
                stand = await standInTurnstile(page, true);
            },
        });
        try {
            await page.waitForFunction(() => 'turnstile' in window);
            expect([width, stand.rendered[0]?.size]).toEqual([width, size]);
            // Turnstile's compact widget is 150px wide; the room for it in the panel
            const room = await page.locator('#waitlist-challenge').evaluate(el => el.clientWidth);
            expect([width, room >= (size === 'compact' ? 150 : 300)]).toEqual([width, true]);
        } finally {
            await page.close();
        }
    }
});

test('without its script the form cannot be sent, so no address leaves without a token', async () => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    try {
        const page = await context.newPage();
        await page.route(url => url.origin !== server.url.origin, route => route.abort());
        await page.goto(new URL('/omnis', server.url).href);
        expect(await page.locator('.waitlist-fields').evaluate(f => (f as HTMLFieldSetElement).disabled)).toBe(true);
        expect(await page.locator('#waitlist-form').getAttribute('method')).toBe('post');
        // The render in place of the model
        expect(await page.locator('#omnis-stage noscript').count()).toBe(1);
    } finally {
        await context.close();
    }
});

test('the page is on the contact sheet: its tokens and grain, the renders in their own colours, the header in one row at 320px', async () => {
    for (const dark of [false, true]) {
        for (const width of [320, 375, 1280]) {
            const { page } = await open({ width, height: 700, dark, model: false });
            try {
                const tone = await page.evaluate(() => {
                    const style = getComputedStyle(document.body);
                    const header = document.getElementById('exp-header')!;
                    const tops = Array.from(header.querySelectorAll<HTMLElement>('.exp-label, #theme-toggle, #home-btn, #blog-btn'), el => el.getBoundingClientRect())
                        .map(r => Math.round(r.top + r.height / 2));
                    return {
                        bg: style.getPropertyValue('--bg').trim(),
                        accent: style.getPropertyValue('--accent').trim(),
                        theme: document.querySelector('meta[name="theme-color"]')!.getAttribute('content'),
                        filters: Array.from(document.querySelectorAll('.omnis-figure img'), img => getComputedStyle(img).filter),
                        // The model and the still in the frame are in black and white
                        canvas: getComputedStyle(document.getElementById('omnis-canvas')!).filter,
                        oneRow: Math.max(...tops) - Math.min(...tops) <= 2,
                        overflow: document.documentElement.scrollWidth - innerWidth,
                        grain: (({ position, opacity, zIndex, backgroundImage }) => ({ position, opacity, zIndex, tile: backgroundImage.includes('/silver.png') }))(getComputedStyle(document.querySelector('.paper-grain')!)),
                        frame: getComputedStyle(document.querySelector('.omnis-plate')!).backgroundColor,
                    };
                });
                const where = `${width} ${dark ? 'dark' : 'light'}`;
                expect([where, tone]).toEqual([where, {
                    bg: dark ? '#0a0a0a' : '#f4f4f4',
                    accent: dark ? '#f5f5f5' : '#151515',
                    theme: '#f4f4f4',
                    filters: ['none', 'none', 'none', 'none'],
                    canvas: 'grayscale(1)',
                    oneRow: true,
                    overflow: 0,
                    grain: { position: 'fixed', opacity: '0.043', zIndex: '-1', tile: true },
                    // The frame of film is black in either theme, as on the top page
                    frame: 'rgb(6, 6, 6)',
                }]);
            } finally {
                await page.close();
            }
        }
    }
});

test('the text of the page keeps WCAG AA contrast against what is drawn behind it, in light and dark', async () => {
    for (const dark of [false, true]) {
        for (const [width, height] of [[1280, 900], [375, 812]] as const) {
            const { page } = await open({ width, height, dark, model: false });
            try {
                await page.locator('#omnis-status').filter({ hasText: 'MODEL LOAD FAILED' }).waitFor();
                // Each colour as it settles: the capture hides the text, which would fade back in after it
                await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; }' });
                await page.evaluate(() => Promise.all(Array.from(document.images, image => { image.loading = 'eager'; return image.decode().catch(() => { }); })));
                // Screen by screen, as the page is read: the light and the grain stay put behind it
                const lowest = new Map<string, { contrast: number; large: boolean }>();
                const scrollHeight = await page.evaluate(() => document.documentElement.scrollHeight);
                for (let y = 0; ; y += height - 160) {
                    const top = Math.min(y, scrollHeight - height);
                    await page.evaluate(top => window.scrollTo(0, top), top);
                    const runs = await page.evaluate(() => {
                        const out: { key: string; ink: string; large: boolean; boxes: { x: number; y: number; right: number; bottom: number }[] }[] = [];
                        // Under the fixed header nothing else shows
                        const header = document.getElementById('exp-header')!.getBoundingClientRect().bottom;
                        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
                        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                            const element = node.parentElement!;
                            if (!node.textContent!.trim() || element.closest('script, style, noscript, .waitlist-trap, [hidden]')) continue;
                            const inHeader = Boolean(element.closest('#exp-header'));
                            const range = document.createRange();
                            range.selectNodeContents(node);
                            const boxes = Array.from(range.getClientRects(), ({ left, top, right, bottom }) => ({ x: Math.ceil(left), y: Math.ceil(top), right: Math.floor(right), bottom: Math.floor(bottom) }))
                                .filter(box => box.right > box.x && box.bottom > box.y && box.y >= (inHeader ? 0 : header) && box.bottom <= innerHeight);
                            if (!boxes.length) continue;
                            const { color, fontSize, fontWeight } = getComputedStyle(element);
                            const size = parseFloat(fontSize);
                            out.push({ key: `${element.id || element.className || element.tagName.toLowerCase()} "${node.textContent!.trim().slice(0, 16)}"`, ink: color, large: size >= 24 || (size >= 18.66 && Number(fontWeight) >= 700), boxes });
                        }
                        return out;
                    });
                    const backdrop = await page.screenshot({ animations: 'disabled', style: '* { color: transparent !important; text-decoration-color: transparent !important; }' });
                    const measured = await page.evaluate(async ({ png, runs }) => {
                        const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), c => c.charCodeAt(0))], { type: 'image/png' }));
                        const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
                        context.drawImage(image, 0, 0);
                        const linear = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
                        const light = (r: number, g: number, b: number) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
                        return runs.map(({ key, ink, boxes, large }) => {
                            const parts = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(ink);
                            if (!parts) throw new Error(`Expected an opaque rgb() colour for ${key}, got "${ink}"`);
                            const inkLight = light(Number(parts[1]), Number(parts[2]), Number(parts[3]));
                            let min = Infinity;
                            for (const box of boxes) {
                                const pixels = context.getImageData(box.x, box.y, box.right - box.x, box.bottom - box.y).data;
                                for (let i = 0; i < pixels.length; i += 4) {
                                    const surface = light(pixels[i]!, pixels[i + 1]!, pixels[i + 2]!);
                                    min = Math.min(min, (Math.max(inkLight, surface) + 0.05) / (Math.min(inkLight, surface) + 0.05));
                                }
                            }
                            return { key, contrast: Math.round(min * 100) / 100, large };
                        });
                    }, { png: backdrop.toString('base64'), runs });
                    for (const run of measured) {
                        if (run.contrast < (lowest.get(run.key)?.contrast ?? Infinity)) lowest.set(run.key, run);
                    }
                    if (top >= scrollHeight - height) break;
                }
                expect(lowest.size).toBeGreaterThan(40);
                const where = `${width} ${dark ? 'dark' : 'light'}`;
                const low = [...lowest].filter(([, { contrast, large }]) => contrast < (large ? 3 : 4.5));
                expect([where, low]).toEqual([where, []]);
            } finally {
                await page.close();
            }
        }
    }
});

test('a Turnstile script that did not load is loaded again by the next press, and the address goes with its token', async () => {
    let stand!: Awaited<ReturnType<typeof standInTurnstile>>;
    let sent: Awaited<ReturnType<typeof mockApi>> = [];
    const { page } = await open({
        model: false, sitekey: '1x00000000000000000000AA', before: async (page) => {
            stand = await standInTurnstile(page, true, 1);
            sent = await mockApi(page, json(200, { ok: true }));
        },
    });
    try {
        // The first load fails as the form comes into view
        for (let wait = 0; wait < 50 && stand.scripts.length < 1; wait++) await page.waitForTimeout(100);
        await page.waitForTimeout(200);
        expect(await page.evaluate(() => 'turnstile' in window)).toBe(false);
        await page.locator('#waitlist-email').fill('reader@example.com');
        await page.locator('.waitlist-submit').click();
        await page.locator('#waitlist-form[data-state="done"]').waitFor();
        expect(stand.scripts).toHaveLength(2);
        expect(sent.map(({ token, body }) => ({ token, body }))).toEqual([{ token: 'token-1', body: { email: 'reader@example.com', website: '' } }]);
    } finally {
        await page.close();
    }
});

test('crossing 380px wide, Turnstile is drawn again in the size that fits, while nothing waits for it', async () => {
    let stand!: Awaited<ReturnType<typeof standInTurnstile>>;
    const { page } = await open({
        width: 1280, model: false, sitekey: '1x00000000000000000000AA', before: async (page) => {
            stand = await standInTurnstile(page, true);
        },
    });
    try {
        await page.waitForFunction(() => 'turnstile' in window);
        expect(stand.rendered.map(options => options.size)).toEqual(['normal']);
        await page.setViewportSize({ width: 360, height: 900 });
        for (let wait = 0; wait < 50 && stand.rendered.length < 2; wait++) await page.waitForTimeout(100);
        expect(stand.rendered.map(options => options.size)).toEqual(['normal', 'compact']);
        expect(stand.removed).toEqual(['w1']);
        // The panel has room for the compact widget
        expect(await page.locator('#waitlist-challenge').evaluate(el => el.clientWidth)).toBeGreaterThanOrEqual(150);
        await page.setViewportSize({ width: 1280, height: 900 });
        for (let wait = 0; wait < 50 && stand.rendered.length < 3; wait++) await page.waitForTimeout(100);
        expect(stand.rendered.map(options => options.size)).toEqual(['normal', 'compact', 'normal']);
        // The same width again draws nothing more
        await page.setViewportSize({ width: 1200, height: 900 });
        await page.waitForTimeout(300);
        expect(stand.rendered).toHaveLength(3);
    } finally {
        await page.close();
    }
});
