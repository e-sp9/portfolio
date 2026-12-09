import { expect, setDefaultTimeout, test } from 'bun:test';
import { chromium, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import { instrumentHomeScript, startHomeTestServer } from './home-test-server';
import { MARQUEE, marqueeCycle, marqueeOffset } from './marquee';
import { MODELS } from './models';
import { SPEC_GAP } from './view';

setDefaultTimeout(240_000);

/** The spec line as the page writes it, items between dots */
const line = (index: number) => MODELS[index]!.spec.join(' · ');

// The page's own helpers: where the line stands, and a record of every place it is
// drawn at, with the time, from the style the marquee writes each frame
const HELPERS = `(() => {
    const text = () => document.querySelector('.spec-text');
    window.__spec = () => {
        const root = document.getElementById('model-spec'), view = root.querySelector('.spec-window');
        const m = /translateX\\((-?[\\d.e+-]+)px\\)/.exec(text().style.transform);
        return {
            offset: m ? -Number(m[1]) : 0,
            overflow: text().getBoundingClientRect().width - view.clientWidth,
            text: text().textContent.replace(/\\u00a0/g, ' '),
            visible: getComputedStyle(root).visibility === 'visible' && getComputedStyle(root).display !== 'none',
            tabIndex: root.getAttribute('tabindex'),
            fades: [view.classList.contains('fade-start'), view.classList.contains('fade-end')],
        };
    };
    window.__record = () => {
        const samples = [];
        const offset = () => window.__spec().offset;
        new MutationObserver(() => samples.push([performance.now(), offset()]))
            .observe(text(), { attributes: true, attributeFilter: ['style'] });
        return samples;
    };
})();`;

interface Spec { offset: number; overflow: number; text: string; visible: boolean; tabIndex: string | null; fades: [boolean, boolean] }

const spec = (page: Page) => page.evaluate(() => (window as unknown as { __spec(): Spec }).__spec());

async function withBrowser(run: (browser: Browser, origin: string) => Promise<void>) {
    const server = startHomeTestServer();
    const browser = await chromium.launch({ args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
    try {
        await run(browser, server.url.origin);
    } finally {
        await browser.close();
        await server.stop(true);
    }
}

/**
 * The home page with the helpers, its 3D scene not drawn (the marquee runs on its own
 * frames; software WebGL would leave it few), the web fonts not loaded (hermetic).
 */
async function open(browser: Browser, origin: string, options: BrowserContextOptions = {}, { still = true } = {}) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, ...options });
    await page.route(url => url.origin !== origin, route => route.abort());
    // Counts the marquee's frames (window.__frames), and shows the scene's own reduced motion
    if (still) await instrumentHomeScript(page, origin, script => script
        .replace('createRenderLoop(animate)', 'createRenderLoop(() => {})')
        .replace('function animate(t, delta) {', 'window.__sceneReduced = () => reducedMotion; function animate(t, delta) {')
        .replace('const setRunning = createRenderLoop((_, delta) => {', '$& window.__frames = (window.__frames || 0) + 1;'));
    await page.addInitScript(HELPERS);
    await page.goto(origin);
    await page.locator('#model-label').filter({ hasText: MODELS[0]!.label }).waitFor({ timeout: 30_000 });
    return page;
}

/** Waits until the line has moved past `px` */
const movedPast = (page: Page, px: number) =>
    page.waitForFunction((px) => (window as unknown as { __spec(): Spec }).__spec().offset > px, px, { timeout: 10_000 });

/** Least squares slope of offset over time (px per unit of the times) */
function slope(samples: [number, number][]) {
    const n = samples.length;
    const mt = samples.reduce((a, [t]) => a + t, 0) / n;
    const mo = samples.reduce((a, [, o]) => a + o, 0) / n;
    const num = samples.reduce((a, [t, o]) => a + (t - mt) * (o - mo), 0);
    const den = samples.reduce((a, [t]) => a + (t - mt) ** 2, 0);
    return num / den;
}

test('a cut line waits about 1.1s, moves at 40px/s, rests about 1.3s at its end and starts over; a longer one moves no faster', async () => {
    await withBrowser(async (browser, origin) => {
        const page = await open(browser, origin);
        const first = await spec(page);
        expect(first.text).toBe(line(0));
        expect(first.overflow).toBeGreaterThan(40);
        // The next model loaded first: parsing a model holds up the page's frames for a moment
        await page.locator('#model-next').click();
        await page.locator('#model-label').filter({ hasText: MODELS[1]!.label }).waitFor({ timeout: 30_000 });
        await page.locator('#model-prev').click();
        await page.locator('#model-label').filter({ hasText: MODELS[0]!.label }).waitFor();
        // From a new line, with the time it came in
        const start = await page.evaluate(() => {
            (window as unknown as { __samples: [number, number][] }).__samples = (window as unknown as { __record(): [number, number][] }).__record();
            document.getElementById('model-next')!.click();
            return performance.now();
        });
        const { overflow } = await spec(page);
        const cycle = marqueeCycle(overflow);
        await page.waitForTimeout((cycle + MARQUEE.startDelay + 0.8) * 1000);
        const samples = (await page.evaluate(() => (window as unknown as { __samples: [number, number][] }).__samples))
            .map(([t, o]) => [(t - start) / 1000, o] as [number, number]);
        const moved = samples.find(([, o]) => o > 0)!;
        const end = samples.find(([, o]) => o >= overflow - 0.01)!;
        const back = samples.find(([t, o]) => t > end[0] && o === 0)!;
        const again = samples.find(([t, o]) => t > back[0] && o > 0)!;
        console.log(`overflow ${overflow.toFixed(1)}px, ${samples.length} frames: moved at ${moved[0].toFixed(3)}s, end at ${end[0].toFixed(3)}s, back at ${back[0].toFixed(3)}s, moved again at ${again[0].toFixed(3)}s`);
        // Every frame where the clock puts it: still for the wait, 40px each second, still at the
        // end for its rest, back at the start, and again. A frame's time is when it was drawn, so
        // give or take a frame, and none counted at the turns
        const off = samples.filter(([t]) => [MARQUEE.startDelay, MARQUEE.startDelay + overflow / MARQUEE.speed, cycle, cycle + MARQUEE.startDelay]
            .every((turn) => Math.abs(t - turn) > 0.05));
        expect(off.length).toBeGreaterThan(samples.length * 0.8);
        for (const [t, o] of off) expect([t.toFixed(3), Math.abs(o - marqueeOffset(t, overflow)) < 2]).toEqual([t.toFixed(3), true]);
        expect(moved[0]).toBeGreaterThan(MARQUEE.startDelay - 0.02);
        expect(back[0]).toBeGreaterThan(cycle - 0.02);
        expect(again[0]).toBeGreaterThan(cycle + MARQUEE.startDelay - 0.02);
        // A straight line at 40px/s
        const moving = samples.filter(([t, o]) => t < end[0] && o > 2 && o < overflow - 2);
        const speed = slope(moving);
        console.log(`speed ${speed.toFixed(2)}px/s over ${moving.length} frames`);
        expect(Math.abs(speed - MARQUEE.speed)).toBeLessThan(1);

        // Three times longer: measured again, it carries on at the same speed
        const longer = await page.evaluate(() => {
            (window as unknown as { __samples: [number, number][] }).__samples = (window as unknown as { __record(): [number, number][] }).__record();
            const text = document.querySelector('.spec-text')!;
            text.append(text.textContent!, text.textContent!);
            return performance.now();
        });
        await page.waitForTimeout(MARQUEE.startDelay * 1000 + 4000);
        const after = await spec(page);
        expect(after.overflow).toBeGreaterThan(overflow * 3);
        const run = (await page.evaluate(() => (window as unknown as { __samples: [number, number][] }).__samples))
            .filter(([t, o]) => t > longer + 300 && o > 2 && o < after.overflow - 2)
            .map(([t, o]) => [t / 1000, o] as [number, number]);
        console.log(`longer line: speed ${slope(run).toFixed(2)}px/s over ${run.length} frames`);
        expect(run.length).toBeGreaterThan(60);
        expect(Math.abs(slope(run) - MARQUEE.speed)).toBeLessThan(1);
    });
});

test('hover, keyboard focus and a press stop the line at once; let go, it carries on from where it stood', async () => {
    await withBrowser(async (browser, origin) => {
        const page = await open(browser, origin, { hasTouch: true });
        expect((await spec(page)).tabIndex).toBe('0');
        const held = async (hold: () => Promise<void>, release: () => Promise<void>) => {
            await movedPast(page, 4);
            // Not at its end, where it rests anyway
            await page.waitForFunction(() => {
                const s = (window as unknown as { __spec(): Spec }).__spec();
                return s.offset > 4 && s.offset < s.overflow - 30;
            }, null, { timeout: 15_000 });
            await hold();
            const at = (await spec(page)).offset;
            await page.waitForTimeout(700);
            expect((await spec(page)).offset).toBe(at);
            await release();
            const resumed = await page.evaluate(() => (window as unknown as { __spec(): Spec }).__spec().offset);
            await page.waitForTimeout(400);
            const later = (await spec(page)).offset;
            // From where it stood (no jump for the time held), at its speed
            expect(resumed - at).toBeLessThan(MARQUEE.speed * 0.1);
            expect(later - at).toBeGreaterThan(MARQUEE.speed * 0.2);
            expect(later - at).toBeLessThan(MARQUEE.speed * 0.6);
        };
        // The mouse over it
        await held(() => page.hover('#model-spec'), () => page.mouse.move(640, 200));
        // The keyboard: Tab from the next button, then on
        await held(async () => {
            await page.focus('#model-next');
            await page.keyboard.press('Tab');
            expect(await page.evaluate(() => document.activeElement?.id)).toBe('model-spec');
            expect(await page.locator('#model-spec').evaluate((e) => e.matches(':focus-visible'))).toBe(true);
        }, () => page.keyboard.press('Tab'));
        // A finger pressed on it, without the mouse
        const cdp = await page.context().newCDPSession(page);
        const box = (await page.locator('#model-spec').boundingBox())!;
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        await held(
            () => cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] }).then(() => {}),
            () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }).then(() => {}),
        );
        // A click leaves it moving: the focus it takes is not from the keyboard
        await page.locator('#model-spec').click();
        await page.mouse.move(640, 200);
        const clicked = (await spec(page)).offset;
        await page.waitForTimeout(MARQUEE.startDelay * 1000 + MARQUEE.endDelay * 1000 + 400);
        expect((await spec(page)).offset).not.toBe(clicked);
    });
});

test('each pointer counts on its own: a finger tapped where the mouse rests, or one of two fingers let go, leaves the line stopped', async () => {
    await withBrowser(async (browser, origin) => {
        const page = await open(browser, origin, { hasTouch: true });
        // The pointer events the window sees, to tell the fingers apart
        await page.evaluate(() => {
            const log: string[] = (window as unknown as { __pointers: string[] }).__pointers = [];
            for (const type of ['pointerdown', 'pointerup', 'pointercancel']) {
                window.addEventListener(type, (event) => log.push(`${event.type} ${(event as PointerEvent).pointerType}`));
            }
        });
        const pointers = () => page.evaluate(() => (window as unknown as { __pointers: string[] }).__pointers.splice(0));
        const cdp = await page.context().newCDPSession(page);
        const box = (await page.locator('#model-spec').boundingBox())!;
        const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        /** Mid-way along the line, with room left before its end */
        const midway = () => page.waitForFunction(() => {
            const s = (window as unknown as { __spec(): Spec }).__spec();
            return s.offset > 4 && s.offset < s.overflow - 30;
        }, null, { timeout: 15_000 });
        const stillFor = async (ms: number) => {
            const at = (await spec(page)).offset;
            await page.waitForTimeout(ms);
            expect((await spec(page)).offset).toBe(at);
        };
        const resumes = async () => {
            const at = (await spec(page)).offset;
            await page.waitForFunction((at) => (window as unknown as { __spec(): Spec }).__spec().offset !== at, at, { timeout: 5_000 });
        };

        // The mouse over the window, and a finger tapped at the same place: still held by the mouse
        await midway();
        await page.mouse.move(middle.x, middle.y);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [middle] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        expect(await pointers()).toEqual(['pointerdown touch', 'pointerup touch']);
        await stillFor(700);
        await page.mouse.move(640, 200);
        await resumes();

        // A mouse button held down on it, and a finger tapped beside: still held by the mouse
        await midway();
        await page.mouse.move(box.x + 30, middle.y);
        await page.mouse.down();
        await page.mouse.move(640, 200);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [middle] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        expect(await pointers()).toEqual(['pointerdown mouse', 'pointerdown touch', 'pointerup touch']);
        await stillFor(700);
        await page.mouse.up();
        expect(await pointers()).toEqual(['pointerup mouse']);
        await resumes();

        // Two fingers on it, one let go: still held by the other. Two fingers on the page start the
        // browser's pinch, which cancels them both (pointercancel lets the line go, as it should);
        // here the window keeps them as pointers
        await page.addStyleTag({ content: '#model-spec { touch-action: none; }' });
        await midway();
        const [left, right] = [{ x: box.x + 40, y: middle.y, id: 1 }, { x: box.x + box.width - 40, y: middle.y, id: 2 }];
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [left, right] });
        await stillFor(300);
        // The finger listed is the one lifted
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [left] });
        expect(await pointers()).toEqual(['pointerdown touch', 'pointerdown touch', 'pointerup touch']);
        await stillFor(700);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        expect(await pointers()).toEqual(['pointerup touch']);
        await resumes();
    });
});

test('a switch shows the new model\'s line at once, from its start and its wait; out of sight or on a hidden page, no frames', async () => {
    await withBrowser(async (browser, origin) => {
        const page = await open(browser, origin);
        await movedPast(page, 10);
        for (const [button, index] of [['next', 1], ['next', 2], ['prev', 1]] as const) {
            // In the same task as the click: the line and its place change with it
            const now = await page.evaluate((button) => {
                document.getElementById(`model-${button}`)!.click();
                return (window as unknown as { __spec(): Spec }).__spec();
            }, button);
            expect(now.text).toBe(line(index));
            expect(now.offset).toBe(0);
            expect(now.visible).toBe(true);
            expect(now.fades).toEqual([false, true]);
            await page.waitForTimeout(MARQUEE.startDelay * 1000 - 250);
            expect((await spec(page)).offset).toBe(0);
            await movedPast(page, 10);
        }
        // The marquee's frames, while the page is hidden and while the window is off screen
        const frames = () => page.evaluate(() => (window as unknown as { __frames: number }).__frames);
        expect(await frames()).toBeGreaterThan(60);
        const still = async () => {
            await page.waitForTimeout(100);
            const [offset, count] = [(await spec(page)).offset, await frames()];
            await page.waitForTimeout(600);
            expect((await spec(page)).offset).toBe(offset);
            expect(await frames()).toBe(count);
        };
        await page.evaluate(() => {
            Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
            document.dispatchEvent(new Event('visibilitychange'));
        });
        await still();
        await page.evaluate(() => {
            delete (document as { visibilityState?: unknown }).visibilityState;
            document.dispatchEvent(new Event('visibilitychange'));
        });
        await page.waitForFunction((count) => (window as unknown as { __frames: number }).__frames > count, await frames());
        // On a phone, scrolled past it (the panels are empty without the build: a page long enough to scroll)
        await page.setViewportSize({ width: 375, height: 667 });
        await page.evaluate(() => {
            document.getElementById('exp-footer')!.style.paddingBottom = '2000px';
            window.scrollTo(0, document.documentElement.scrollHeight);
        });
        await page.waitForFunction(() => document.getElementById('model-spec')!.getBoundingClientRect().bottom < 0);
        await still();
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.waitForFunction((count) => (window as unknown as { __frames: number }).__frames > count, await frames());
    });
});

test('no spec while the first model loads, when it fails, when a switch fails (the shown one\'s comes back), or without 3D', async () => {
    await withBrowser(async (browser, origin) => {
        // Loading the first model, then failing
        const page = await browser.newPage();
        await page.route(url => url.origin !== origin, route => route.abort());
        await page.addInitScript(HELPERS);
        let fail!: () => void;
        const failing = new Promise<void>((resolve) => { fail = resolve; });
        await page.route('**' + MODELS[0]!.path, async (route) => {
            await failing;
            await route.abort();
        }, { times: 1 });
        await page.goto(origin);
        await page.locator('#model-label').filter({ hasText: 'LOADING...' }).waitFor();
        expect((await spec(page)).visible).toBe(false);
        expect(await page.getByText('SHARP SM83').isVisible()).toBe(false);
        fail();
        await page.locator('#model-label').filter({ hasText: 'MODEL LOAD FAILED' }).waitFor();
        expect((await spec(page)).visible).toBe(false);
        // Retried: shown
        await page.locator('#model-retry').click();
        await page.locator('#model-label').filter({ hasText: MODELS[0]!.label }).waitFor();
        expect(await spec(page)).toMatchObject({ visible: true, text: line(0) });
        // A switch that fails: the new model's line at once, then the shown one's again
        await page.route('**' + MODELS[1]!.path, route => route.abort(), { times: 1 });
        const failure = page.waitForEvent('requestfailed', request => request.url().endsWith(MODELS[1]!.path));
        await page.locator('#model-next').click();
        expect((await spec(page)).text).toBe(line(1));
        await failure;
        await page.waitForFunction(() => !document.getElementById('model-label')!.classList.contains('loading'));
        expect(await spec(page)).toMatchObject({ visible: true, text: line(0), offset: 0 });
        // The status alone is announced: the window is not a live region
        expect(await page.getByRole('status').count()).toBe(1);
        expect(await page.locator('#model-spec, #model-spec *').evaluateAll((all) => all.filter((e) => e.hasAttribute('aria-live') || e.getAttribute('role')).length)).toBe(0);
        // Read as "Spec", the items, no dots
        expect(await page.locator('#model-spec').ariaSnapshot()).toBe(`- text: Spec ${MODELS[0]!.spec.join(' ')}`);
        await page.close();

        // Without WebGL
        const flat = await browser.newPage();
        await flat.route(url => url.origin !== origin, route => route.abort());
        await flat.addInitScript(HELPERS);
        await flat.addInitScript(() => {
            const getContext = HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
                return /webgl/.test(type) ? null : (getContext as (...args: unknown[]) => RenderingContext | null).call(this, type, ...rest);
            } as typeof getContext;
        });
        await flat.goto(origin);
        await flat.locator('#model-label').filter({ hasText: '3D VIEW UNAVAILABLE' }).waitFor();
        expect((await spec(flat)).visible).toBe(false);
        await flat.close();

        // Without scripts, not there at all
        const plain = await browser.newPage({ javaScriptEnabled: false });
        await plain.route(url => url.origin !== origin, route => route.abort());
        await plain.goto(origin);
        expect(await plain.locator('#model-spec').evaluate((e) => getComputedStyle(e).display)).toBe('none');
        await plain.close();
    });
});

test('with reduced motion the line stands still and reads whole, also when the setting changes while it moves', async () => {
    await withBrowser(async (browser, origin) => {
        // Desktop: the window widens to the whole line
        const page = await open(browser, origin, { reducedMotion: 'reduce' });
        for (const index of [0, 1, 2, 3, 4, 5]) {
            if (index) await page.locator('#model-next').click();
            await page.waitForTimeout(MARQUEE.startDelay * 1000 + 400);
            const s = await spec(page);
            expect(s).toMatchObject({ text: line(index), offset: 0, tabIndex: null, fades: [false, false] });
            expect(s.overflow).toBeLessThanOrEqual(0.5);
        }
        // Switched on while it moves: back to its start at once, standing still
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await movedPast(page, 10);
        expect((await spec(page)).tabIndex).toBe('0');
        // The setting's change event comes with the next frame
        const settled = (reduce: boolean) => page.waitForFunction((reduce) =>
            matchMedia('(prefers-reduced-motion: reduce)').matches === reduce
            && (window as unknown as { __spec(): Spec }).__spec().offset === 0, reduce);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await settled(true);
        expect(await spec(page)).toMatchObject({ offset: 0, tabIndex: null });
        // The scene hears the change too: the marquee does not read the query it shares with main.ts
        // (Chromium would then not report the change)
        await page.waitForFunction(() => (window as unknown as { __sceneReduced(): boolean }).__sceneReduced(), null, { timeout: 5_000 });
        await page.waitForTimeout(MARQUEE.startDelay * 1000 + 600);
        expect((await spec(page)).offset).toBe(0);
        // And off again: from its start, after its wait
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await settled(false);
        await page.waitForFunction(() => !(window as unknown as { __sceneReduced(): boolean }).__sceneReduced(), null, { timeout: 5_000 });
        await page.waitForTimeout(MARQUEE.startDelay * 1000 - 300);
        expect((await spec(page)).offset).toBe(0);
        await movedPast(page, 4);
        await page.close();

        // On a phone it wraps, every line whole
        const phone = await open(browser, origin, { viewport: { width: 375, height: 667 }, reducedMotion: 'reduce' });
        for (const index of [0, 1, 2, 3, 4, 5]) {
            if (index) await phone.locator('#model-next').click();
            const whole = await phone.locator('#model-spec .spec-window').evaluate((view) => ({
                width: view.scrollWidth <= view.clientWidth, height: view.scrollHeight <= view.clientHeight, lines: Math.round(view.clientHeight / parseFloat(getComputedStyle(view).lineHeight)),
            }));
            expect(whole).toMatchObject({ width: true, height: true });
            expect(whole.lines).toBeGreaterThanOrEqual(1);
            expect(whole.lines).toBeLessThanOrEqual(2);
            expect((await spec(phone)).offset).toBe(0);
        }
        await phone.close();
    });
});

test('on touch screens a tap anywhere on the window never reaches the selector\'s buttons, at every width and with every line', async () => {
    // The stylesheet the build makes, as below
    const built = await Bun.build({ entrypoints: ['./index.html'], minify: true });
    const css = await built.outputs.find(output => output.path.endsWith('.css'))!.text();
    await withBrowser(async (browser, origin) => {
        // Up to --text-u 1.28 (2560×1440), where the window is tallest
        for (const [width, height] of [[375, 667], [768, 1024], [769, 800], [1000, 700], [1001, 700], [1280, 720], [1440, 900], [1920, 1080], [2560, 1440]] as const) {
            for (const reducedMotion of ['reduce', 'no-preference'] as const) {
                const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, reducedMotion });
                await page.route(url => url.origin !== origin, route => route.abort());
                await page.route('**/*.css', route => route.fulfill({ contentType: 'text/css', body: css }));
                // The scene not drawn: what is measured is the page around it
                await instrumentHomeScript(page, origin, script => script.replace('createRenderLoop(animate)', 'createRenderLoop(() => {})'));
                await page.goto(origin);
                expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
                // With reduced motion the window is as wide as each line: every model
                for (let index = 0; index < (reducedMotion === 'reduce' ? MODELS.length : 1); index++) {
                    if (index) await page.locator('#model-next').dispatchEvent('click');
                    await page.locator('#model-label').filter({ hasText: MODELS[index]!.label }).waitFor({ timeout: 30_000 });
                    await page.locator('#model-spec:not(.off)').waitFor();
                    const where = `${width}x${height} ${reducedMotion} ${MODELS[index]!.label}`;
                    // Every point of the window, its top edge in quarter px, is the window's
                    const stolen = await page.evaluate(() => {
                        const spec = document.getElementById('model-spec')!;
                        const r = spec.getBoundingClientRect();
                        const out: string[] = [];
                        for (let y = r.top + 0.125; y < r.bottom; y += y < r.top + 3 ? 0.25 : 1) {
                            for (let x = r.left + 0.5; x < r.right; x += 2) {
                                const hit = document.elementFromPoint(x, y);
                                if (!hit || !spec.contains(hit)) out.push(`${x.toFixed(2)},${y.toFixed(3)} ${hit?.id || hit?.className}`);
                            }
                        }
                        return out.slice(0, 5);
                    });
                    expect([where, stolen]).toEqual([where, []]);
                    // And real taps from a fingertip (12px across each way) down from its top edge, under
                    // each button and where the review found one: Chromium's touch adjustment would hand
                    // them to a button nearby that takes taps, where the window took none of its own
                    const r = (await page.locator('#model-spec').boundingBox())!;
                    const xs = [];
                    for (const id of ['model-prev', 'model-next']) {
                        const b = (await page.locator(`#${id}`).boundingBox())!;
                        xs.push(Math.min(r.x + r.width - 1, Math.max(r.x + 1, b.x + b.width / 2)));
                    }
                    if (width === 1920) xs.push(1101.375);
                    const cdp = await page.context().newCDPSession(page);
                    for (const x of xs.filter((x) => x > r.x && x < r.x + r.width)) {
                        for (const dy of [0.8, 3, 6, r.height / 2]) {
                            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: r.y + dy, radiusX: 12, radiusY: 12 }] });
                            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
                            await page.waitForTimeout(120);
                            const label = await page.locator('#model-label').textContent();
                            expect([where, x, dy, label]).toEqual([where, x, dy, MODELS[index]!.label]);
                        }
                    }
                    await cdp.detach();
                }
                await page.close();
            }
        }
    });
}, 900_000);

/** Relative luminance of an rgb() color */
function luminance(css: string) {
    const [r, g, b] = css.match(/[\d.]+/g)!.slice(0, 3).map((v) => {
        const c = Number(v) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi! + 0.05) / (lo! + 0.05);
};

// Draws a frame of the model and reads back where any pixel of it is, in the viewport
const DRAWN = `function handleResize() { window.__drawn = () => {
    const c = renderer.domElement, box = c.getBoundingClientRect();
    renderer.render(scene, camera);
    const o = document.createElement('canvas'); o.width = c.width; o.height = c.height;
    const g = o.getContext('2d'); g.drawImage(c, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) if (d[(y * c.width + x) * 4 + 3] > 0) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const sx = box.width / c.width, sy = box.height / c.height;
    return x1 < 0 ? null : { left: box.left + x0 * sx, right: box.left + (x1 + 1) * sx, top: box.top + y0 * sy, bottom: box.top + (y1 + 1) * sy };
};`;

interface Box { left: number; right: number; top: number; bottom: number }
const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

// Around the breakpoints: on mobile under the selector, from 769 to 1000px above the 40px
// band in the frame, from 1001px in the 72px band under the selector's row
const SCREENS = [[375, 667], [480, 800], [768, 1024], [769, 800], [1000, 700], [1001, 700], [1280, 720], [1440, 900], [1920, 1080]] as const;

test('at every width, in both themes and both motion settings, the window keeps clear of the models, the selector, the sidebars, the footer and the frame, inside the screen, and its text is 4.5:1 or more', async () => {
    // The stylesheet the build makes: it rewrites some media queries (model-switch.test.ts)
    const built = await Bun.build({ entrypoints: ['./index.html'], minify: true });
    const css = await built.outputs.find(output => output.path.endsWith('.css'))!.text();
    await withBrowser(async (browser, origin) => {
        for (const [width, height] of SCREENS) {
            const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
            await page.route(url => url.origin !== origin, route => route.abort());
            await page.route('**/*.css', route => route.fulfill({ contentType: 'text/css', body: css }));
            await instrumentHomeScript(page, origin, script => script.replace('function handleResize() {', DRAWN));
            await page.goto(origin);
            await page.locator('#loader.hidden').waitFor({ state: 'attached' });
            const at = `${width}x${height}`;
            const check = async (state: string, models: boolean) => {
                for (let index = 0; index < (models ? MODELS.length : 1); index++) {
                    if (models && index) await page.locator('#model-next').click();
                    if (models) await page.locator('#model-label').filter({ hasText: MODELS[index]!.label }).waitFor({ timeout: 30_000 });
                    await page.waitForFunction(() => !document.getElementById('model-label')!.classList.contains('loading'));
                    const where = `${at} ${state} ${models ? MODELS[index]!.label : ''}`;
                    const m = await page.evaluate(() => {
                        const rect = (e: Element | null) => {
                            if (!e) return null;
                            const r = e.getBoundingClientRect();
                            return r.width && r.height ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null;
                        };
                        const one = (s: string) => rect(document.querySelector(s));
                        const view = document.querySelector('#model-spec .spec-window')!;
                        return {
                            spec: one('#model-spec')!,
                            others: Object.fromEntries(['#model-prev', '#model-next', '.model-info', '.ef-credit', '.ef-copy', '#sidebar-l', '#sidebar-r', '#exp-header', '.mobile-content']
                                .map((s) => [s, one(s)])),
                            canvas: one('#three-canvas')!,
                            frame: getComputedStyle(document.getElementById('virtual-screen')!).display === 'none' ? null : one('#virtual-screen'),
                            drawn: (window as unknown as { __drawn(): Box | null }).__drawn(),
                            clientWidth: document.documentElement.clientWidth,
                            scrollWidth: document.documentElement.scrollWidth,
                            visible: getComputedStyle(document.getElementById('model-spec')!).visibility,
                            whole: view.scrollWidth <= view.clientWidth + 0.5,
                            colors: [
                                [getComputedStyle(document.querySelector('.spec-text')!).color, getComputedStyle(document.getElementById('model-spec')!).backgroundColor],
                                [getComputedStyle(document.querySelector('.spec-tag')!).color, getComputedStyle(document.querySelector('.spec-tag')!).backgroundColor],
                            ],
                        };
                    });
                    expect([where, m.visible]).toEqual([where, 'visible']);
                    // Inside the screen, with nothing past its sides
                    expect([where, m.spec.left >= 0 && m.spec.right <= m.clientWidth]).toEqual([where, true]);
                    if (state.includes('reduce')) expect([where, m.scrollWidth]).toEqual([where, m.clientWidth]);
                    // Clear of the selector's buttons and name, the footer, the sidebars and the header
                    for (const [name, other] of Object.entries(m.others)) {
                        if (other) expect([where, name, overlaps(m.spec, other)]).toEqual([where, name, false]);
                    }
                    if (width <= 768) {
                        // In the page under the canvas and the selector, above the panels
                        expect([where, m.spec.top >= m.canvas.bottom]).toEqual([where, true]);
                    } else if (width <= 1000) {
                        // Inside the frame, as far above the band as it stands below the models
                        // (the frame's line is the last px of its box)
                        expect([where, m.spec.bottom <= m.frame!.bottom - 1]).toEqual([where, true]);
                        expect([where, Math.round(m.frame!.bottom - m.spec.bottom)]).toEqual([where, SPEC_GAP]);
                        if (m.drawn) expect([where, m.drawn.bottom <= m.spec.top - SPEC_GAP + 0.5]).toEqual([where, true]);
                    } else {
                        // In the band below the frame
                        expect([where, m.spec.top >= m.frame!.bottom]).toEqual([where, true]);
                    }
                    if (m.drawn) expect([where, 'model', overlaps(m.spec, m.drawn)]).toEqual([where, 'model', false]);
                    if (state.includes('reduce')) expect([where, 'whole line', m.whole]).toEqual([where, 'whole line', true]);
                    for (const [fg, bg] of m.colors) expect([where, fg, bg, contrast(fg!, bg!).toFixed(2), contrast(fg!, bg!) >= 4.5]).toEqual([where, fg, bg, contrast(fg!, bg!).toFixed(2), true]);
                }
            };
            // Light, reduced motion, every model (the window as wide as each line); then with motion;
            // then the same in the dark
            await check('light reduce', true);
            await page.emulateMedia({ reducedMotion: 'no-preference' });
            await check('light motion', false);
            await page.locator('#theme-toggle').click();
            // At once, text and ground together: no moment of light text on the light ground
            expect(await page.locator('#model-spec').evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgb(26, 26, 26)');
            await check('dark motion', false);
            await page.emulateMedia({ reducedMotion: 'reduce' });
            await check('dark reduce', false);
            await page.close();
        }
    });
});
