import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chromium, type Browser, type Page } from '@playwright/test';
import basePost from './blog/fixtures/theme-toggle/post.json';
import { startBuiltSite } from './built-site-test-server';

// Motion on every page (docs/DESIGN.md, "Motion"): one curve, EaseOutQuint. Hover and press show their
// colours at once (40ms) and move in 120ms, and fade back when left (300ms); theme colours change over
// 300ms; panels come in over 350ms. With reduced motion nothing moves on hover and panels fade in
// without sliding. Measured in the stylesheets the build makes, as a browser computes them.

const QUINT = 'cubic-bezier(0.22, 1, 0.36, 1)';

const posts = Array.from({ length: 12 }, (_, index) => ({
    ...basePost,
    id: `post-${index + 1}`,
    title: index % 2 === 0 ? 'UIアニメーションの技法を読んで、サイト全体の動きを見直した記録' : 'A short post',
    tags: index < 2 ? ['おすすめ'] : ['Bun'],
}));

let browser: Browser;
let site: Awaited<ReturnType<typeof startBuiltSite>>;

beforeAll(async () => {
    site = await startBuiltSite({ posts });
    browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
    try {
        await browser?.close();
    } finally {
        await site?.stop(true);
    }
});

/** The stylesheets of the pages, as the build writes them */
async function stylesheets(): Promise<Record<string, string>> {
    const sheets: Record<string, string> = {};
    for (const path of ['/', '/things', '/hire', '/blog', '/work', '/404']) {
        const html = await (await fetch(new URL(path, site.url))).text();
        const links = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)].map(match => match[1]!);
        expect(links.length, `${path} links a stylesheet`).toBeGreaterThan(0);
        sheets[path] = (await Promise.all(links.map(async href => (await fetch(new URL(href, new URL(path, site.url)))).text()))).join('\n');
    }
    return sheets;
}

test('every page eases with EaseOutQuint, has no plain ease-out left, and moves nothing with left', async () => {
    for (const [path, css] of Object.entries(await stylesheets())) {
        expect(css, path).toMatch(/--ease-out-quint:\s*cubic-bezier\((?:0)?\.22,\s*1,\s*(?:0)?\.36,\s*1\)/);
        expect(css.match(/(?<![\w-])ease-out(?![\w-])/g), path).toBeNull();
        expect(css.match(/transition(?:-property)?\s*:[^;}]*(?<![\w-])left(?![\w-])/g), path).toBeNull();
    }
});

test('the stylesheets write no media range syntax, which the build rewrites', async () => {
    for (const name of ['style.css', 'home.css', 'blog.css', 'work.css', 'things.css', 'hire.css', 'not-found.css', 'scrolling-shell.css']) {
        const css = (await Bun.file(new URL(`./${name}`, import.meta.url)).text()).replace(/\/\*[\s\S]*?\*\//g, '');
        expect(css.match(/@media[^{]*\((?:width|height)\s*[<>]/g), name).toBeNull();
    }
});

interface Timing {
    property: string;
    /** Each property's duration and easing, in the order of `property`: a shorter list repeats, as in CSS */
    duration: string;
    easing: string[];
}

function timing(page: Page, selector: string, pseudo: string | null = null): Promise<Timing> {
    return page.locator(selector).first().evaluate((element, pseudo) => {
        const style = getComputedStyle(element, pseudo);
        // Split at the commas between values, not those inside cubic-bezier()
        const list = (value: string) => value.split(/,\s*(?![^(]*\))/);
        const properties = list(style.transitionProperty);
        const each = (value: string) => properties.map((_, index) => list(value)[index % list(value).length]!);
        return { property: properties.join(', '), duration: each(style.transitionDuration).join(', '), easing: each(style.transitionTimingFunction) };
    }, pseudo);
}

function quint(times: Timing): void {
    expect(times.easing.every(easing => easing === QUINT), `${times.property}: ${times.easing.join(' / ')}`).toBe(true);
}

/** Puts the pointer where nothing reacts to it */
const away = (page: Page) => page.mouse.move(1, 790);

interface Feedback {
    /** What the pointer goes to */
    hover: string;
    /** What changes, in `hover` (or `hover` itself) */
    target?: string;
    pseudo?: '::after';
    property: string;
    rest: string;
    hovered: string;
}

/** Durations at rest and under the pointer, in the order of `property`: colours in at once (0.04s), moves in 0.12s, both back in 0.3s */
const FEEDBACK: Record<string, Feedback[]> = {
    '/': [
        // The header buttons' background follows the theme; their frame and type answer the pointer
        { hover: '#blog-btn', property: 'background-color, color, border-color', rest: '0.3s, 0.3s, 0.3s', hovered: '0.3s, 0.04s, 0.04s' },
        // Without the models (offline below) the selector offers RETRY
        { hover: '#model-selector .model-btn:visible', property: 'color, border-color', rest: '0.3s, 0.3s', hovered: '0.04s, 0.04s' },
        { hover: '#sidebar-l .panel', property: 'transform, box-shadow, background-color, border-color', rest: '0.3s, 0.3s, 0.3s, 0.3s', hovered: '0.12s, 0.04s, 0.3s, 0.3s' },
        { hover: '#works .work-entry', target: '.work-name', property: 'color', rest: '0.3s', hovered: '0.04s' },
        { hover: '#works .work-entry', target: '.title-arrow', pseudo: '::after', property: 'transform', rest: '0.3s', hovered: '0.12s' },
        { hover: '#writing-picks .writing-entry', target: '.title-arrow', pseudo: '::after', property: 'transform', rest: '0.3s', hovered: '0.12s' },
        { hover: '#writing-elsewhere .writing-entry', target: '.writing-title', property: 'color', rest: '0.3s', hovered: '0.04s' },
        { hover: '.project-name', property: 'color', rest: '0.3s', hovered: '0.04s' },
        { hover: '.project-name', pseudo: '::after', property: 'transform', rest: '0.3s', hovered: '0.12s' },
        { hover: '.ph-link', property: 'color', rest: '0.3s', hovered: '0.04s' },
        { hover: '.link-row', property: 'color', rest: '0.3s', hovered: '0.04s' },
        { hover: '.link-row', target: '.link-arrow', property: 'opacity, transform', rest: '0.3s, 0.3s', hovered: '0.04s, 0.12s' },
    ],
    '/blog': [
        { hover: '.post', property: 'transform, box-shadow, background-color, border-color', rest: '0.3s, 0.3s, 0.3s, 0.3s', hovered: '0.12s, 0.04s, 0.3s, 0.3s' },
        { hover: '.post', target: '.post-link', property: 'color', rest: '0.3s', hovered: '0.04s' },
        { hover: '.post', target: '.title-arrow', pseudo: '::after', property: 'transform', rest: '0.3s', hovered: '0.12s' },
        { hover: '.blog-pagination a', property: 'color, border-color', rest: '0.3s, 0.3s', hovered: '0.04s, 0.04s' },
        { hover: '.blog-link', property: 'color', rest: '0.3s', hovered: '0.04s' },
    ],
    '/blog/post-1': [
        { hover: '.blog-head .blog-back', property: 'color', rest: '0.3s', hovered: '0.04s' },
        { hover: '.article-back .blog-back', property: 'color', rest: '0.3s', hovered: '0.04s' },
    ],
    '/work': [
        { hover: '.case', target: '.case-link', property: 'color', rest: '0.3s', hovered: '0.04s' },
        { hover: '.case', target: '.title-arrow', pseudo: '::after', property: 'transform', rest: '0.3s', hovered: '0.12s' },
    ],
    '/work/staffing-db': [
        { hover: '.work-link', property: 'color', rest: '0.3s', hovered: '0.04s' },
        { hover: '.case-nav-link', target: '.case-nav-title', property: 'color', rest: '0.3s', hovered: '0.04s' },
    ],
    '/things': [
        // A picture's zoom eases both ways: one that jumped would flash
        { hover: '.thing', target: '.thing-photo img', property: 'transform', rest: '0.35s', hovered: '0.35s' },
        { hover: '.thing-name', property: 'color', rest: '0.3s', hovered: '0.04s' },
        { hover: '.thing-name', target: '.thing-name-arrow', pseudo: '::after', property: 'transform', rest: '0.3s', hovered: '0.12s' },
        { hover: '.thing', target: '.thing-link', property: 'color', rest: '0.3s', hovered: '0.04s' },
        { hover: '.thing', target: '.thing-link .link-arrow', property: 'opacity, transform', rest: '0.3s, 0.3s', hovered: '0.04s, 0.12s' },
    ],
    '/hire': [
        { hover: '.hire-contact', property: 'color', rest: '0.3s', hovered: '0.04s' },
        { hover: '.hire-contact', target: '.hire-handle', property: 'color', rest: '0.3s', hovered: '0.04s' },
    ],
    '/404': [
        { hover: '.nf-links .link-row', property: 'color', rest: '0.3s', hovered: '0.04s' },
        { hover: '.nf-links .link-row', target: '.link-arrow', property: 'opacity, transform', rest: '0.3s, 0.3s', hovered: '0.04s, 0.12s' },
    ],
};

/** With reduced motion, what moves jumps (0s); colours keep their fade */
const REDUCED: Record<string, Feedback[]> = {
    '/': [
        { hover: '#sidebar-l .panel', property: 'transform, box-shadow, background-color, border-color', rest: '0s, 0.3s, 0.3s, 0.3s', hovered: '0s, 0.04s, 0.3s, 0.3s' },
        { hover: '#works .work-entry', target: '.title-arrow', pseudo: '::after', property: 'transform', rest: '0s', hovered: '0s' },
        { hover: '.link-row', target: '.link-arrow', property: 'opacity, transform', rest: '0.3s, 0s', hovered: '0.04s, 0s' },
        { hover: '#blog-btn', property: 'background-color, color, border-color', rest: '0.3s, 0.3s, 0.3s', hovered: '0.3s, 0.04s, 0.04s' },
    ],
    '/blog': [
        { hover: '.post', target: '.title-arrow', pseudo: '::after', property: 'transform', rest: '0s', hovered: '0s' },
    ],
    '/work': [
        { hover: '.case', target: '.title-arrow', pseudo: '::after', property: 'transform', rest: '0s', hovered: '0s' },
    ],
    '/things': [
        { hover: '.thing', target: '.thing-photo img', property: 'transform', rest: '0s', hovered: '0s' },
        { hover: '.thing-name', target: '.thing-name-arrow', pseudo: '::after', property: 'transform', rest: '0s', hovered: '0s' },
    ],
};

/** Pages that are not loaded: other hosts, and the 3D models (drawn without a GPU, a model takes some 160ms a frame) */
async function offline(page: Page): Promise<void> {
    await page.route(url => url.origin !== site.url.origin || url.pathname.startsWith('/models/'), route => route.abort());
}

async function open(path: string, reducedMotion: 'reduce' | 'no-preference'): Promise<Page> {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion });
    page.setDefaultTimeout(5_000);
    await offline(page);
    await page.goto(new URL(path, site.url).href, { waitUntil: 'load' });
    return page;
}

test('the home grain stays still even with motion enabled, while the blog keeps its dither', async () => {
    const page = await open('/', 'no-preference');
    try {
        const dither = page.locator('#dither');
        expect(await dither.evaluate(element => getComputedStyle(element).animationName)).toBe('none');
        await page.goto(new URL('/blog', site.url).href);
        expect(await dither.evaluate(element => getComputedStyle(element).animationName)).toBe('dither-drift');
    } finally {
        await page.close();
    }
});

describe.each([
    { motion: 'no-preference', table: FEEDBACK },
    { motion: 'reduce', table: REDUCED },
] as const)('feedback with $motion motion', ({ motion, table }) => {
    test.each(Object.keys(table))('%s shows hover quickly and fades it back', async (path) => {
        const page = await open(path, motion);
        try {
            for (const item of table[path]!) {
                const target = item.target ? `${item.hover} ${item.target}` : item.hover;
                const label = `${path} ${target}${item.pseudo ?? ''}`;
                await away(page);
                const rest = await timing(page, target, item.pseudo);
                expect(rest.property, label).toBe(item.property);
                expect(rest.duration, `${label} at rest`).toBe(item.rest);
                quint(rest);
                await page.locator(item.hover).first().hover();
                const hovered = await timing(page, target, item.pseudo);
                expect(hovered.duration, `${label} under the pointer`).toBe(item.hovered);
                quint(hovered);
            }
        } finally {
            await page.close();
        }
    }, 30_000);
});

test('a press shows at once: a header button held down with the keyboard, a model button pressed with the pointer', async () => {
    const page = await open('/', 'no-preference');
    try {
        await away(page);
        // Space on a button makes it :active without the pointer on it
        const toggle = page.locator('#theme-toggle');
        await toggle.focus();
        expect((await timing(page, '#theme-toggle')).duration).toBe('0.3s, 0.3s, 0.3s');
        await page.keyboard.down('Space');
        expect(await toggle.evaluate(element => element.matches(':active') && !element.matches(':hover'))).toBe(true);
        expect((await timing(page, '#theme-toggle')).duration).toBe('0.3s, 0.04s, 0.04s');
        await page.keyboard.up('Space');
        expect((await timing(page, '#theme-toggle')).duration).toBe('0.3s, 0.3s, 0.3s');

        const model = '#model-selector .model-btn:visible';
        await page.locator(model).hover();
        await page.mouse.down();
        expect(await page.locator(model).evaluate(element => element.matches(':active'))).toBe(true);
        expect((await timing(page, model)).duration).toBe('0.04s, 0.04s');
        await page.mouse.up();
    } finally {
        await page.close();
    }
}, 30_000);

type Watched = Window & { watched?: Record<string, string[]> };

/** Notes every transition that starts on `selector`'s element (not its children) from now on: property, duration in ms, easing */
async function watchTransitions(page: Page, selector: string): Promise<void> {
    await page.locator(selector).first().evaluate((element, selector) => {
        const watched = ((window as Watched).watched ??= {});
        const runs: string[] = (watched[selector] = []);
        element.addEventListener('transitionrun', (event) => {
            const { target, pseudoElement, propertyName } = event as TransitionEvent;
            if (target !== element || pseudoElement) return;
            const transition = element.getAnimations().find(animation =>
                animation instanceof CSSTransition && animation.transitionProperty === propertyName);
            const timing = transition?.effect?.getTiming();
            runs.push(`${propertyName} ${timing?.duration} ${timing?.easing}`);
        });
    }, selector);
}

/** Once a transition of `property` has started on `selector`'s element, the transitions that started there since the last call */
async function runs(page: Page, selector: string, property: string): Promise<string[]> {
    await page.waitForFunction(([selector, property]) =>
        (window as Watched).watched![selector]!.some(run => run.startsWith(`${property} `)), [selector, property] as const);
    return page.evaluate(selector => (window as Watched).watched![selector]!.splice(0), selector);
}

test('the colours of a button come in 40ms and go back in 300ms, both EaseOutQuint', async () => {
    const page = await open('/things', 'no-preference');
    try {
        await away(page);
        await watchTransitions(page, '#blog-btn');
        await page.locator('#blog-btn').hover();
        expect((await runs(page, '#blog-btn', 'color')).filter(run => run.startsWith('color '))).toEqual([`color 40 ${QUINT}`]);
        // Left once the colours are in: leaving half way would shorten the way back (a reversed transition)
        await page.locator('#blog-btn').evaluate(button => Promise.all(button.getAnimations().map(animation => animation.finished)));
        await away(page);
        expect((await runs(page, '#blog-btn', 'color')).filter(run => run.startsWith('color '))).toEqual([`color 300 ${QUINT}`]);
    } finally {
        await page.close();
    }
}, 30_000);

test('keyboard focus shows its ring at once, and a page link takes its hover colours as fast', async () => {
    const page = await open('/blog', 'no-preference');
    try {
        await page.keyboard.press('Tab');
        const link = page.locator('.blog-pagination a').first();
        await link.focus();
        expect(await link.evaluate(element => element.matches(':focus-visible'))).toBe(true);
        const ring = await link.evaluate(element => ({
            style: getComputedStyle(element).outlineStyle,
            moving: element.getAnimations().filter(animation =>
                animation instanceof CSSTransition && animation.transitionProperty.startsWith('outline')).length,
        }));
        expect(ring).toEqual({ style: 'solid', moving: 0 });
        const colours = await timing(page, '.blog-pagination a');
        expect(colours).toMatchObject({ property: 'color, border-color', duration: '0.04s, 0.04s' });
        quint(colours);
    } finally {
        await page.close();
    }
}, 30_000);

describe('panels and cards come in with fadeSlideIn', () => {
    const ENTERING: [string, string][] = [['/blog', '.post'], ['/work', '.case'], ['/things', '.thing'], ['/hire', '.hire-panel'], ['/404', '.nf-signal']];

    /** `selector`'s entrance, started again and held at its first frame and a third of the way */
    function entrance(page: Page, selector: string) {
        return page.locator(selector).first().evaluate((element) => {
            const html = element as HTMLElement;
            html.style.animationDelay = '0s';
            html.style.animationName = 'none';
            void html.offsetWidth;
            html.style.animationName = '';
            const animation = html.getAnimations().find(animation => animation instanceof CSSAnimation)!;
            animation.pause();
            const at = (time: number) => {
                animation.currentTime = time;
                const style = getComputedStyle(html);
                return `${style.transform} ${Number(style.opacity).toFixed(2)}`;
            };
            const style = getComputedStyle(html);
            return { name: style.animationName, duration: style.animationDuration, easing: style.animationTimingFunction, start: at(0), third: at(350 / 3) };
        });
    }

    test.each(ENTERING)('%s %s slides 8px down and fades in over 350ms, EaseOutQuint', async (path, selector) => {
        const page = await open(path, 'no-preference');
        try {
            const seen = await entrance(page, selector);
            expect(seen).toMatchObject({ name: 'fadeSlideIn', duration: '0.35s', easing: QUINT, start: 'matrix(1, 0, 0, 1, 0, -8) 0.00' });
            // A third of the time in, it is more than four fifths of the way: EaseOutQuint does most of it at the start
            // (plain ease-out would be about half way)
            const [, y, opacity] = seen.third.match(/^matrix\(1, 0, 0, 1, 0, ([^)]+)\) (.+)$/)!;
            expect(Number(y)).toBeGreaterThan(-8 * 0.2);
            expect(Number(opacity)).toBeGreaterThan(0.8);
        } finally {
            await page.close();
        }
    }, 30_000);

    test.each(ENTERING)('with reduced motion, %s %s fades in where it stands', async (path, selector) => {
        const page = await open(path, 'reduce');
        try {
            const seen = await entrance(page, selector);
            expect(seen).toMatchObject({ name: 'fadeSlideIn', duration: '0.35s', start: 'none 0.00' });
            expect(seen.third.startsWith('none ')).toBe(true);
        } finally {
            await page.close();
        }
    }, 30_000);
});

describe('theme', () => {
    /** Opens the top page with the dark theme saved, counting the transitions running in each of the first frames */
    async function openDark(holdBundle: boolean): Promise<Page> {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        await offline(page);
        // The bundle (main.ts) never arrives: only the HTML and the CSS paint
        if (holdBundle) await page.route(url => url.pathname.endsWith('.js'), () => {});
        await page.addInitScript(() => {
            localStorage.setItem('portfolio-theme', 'dark');
            const frames: { background: string; transitions: string[] }[] = [];
            (window as unknown as { frames_: typeof frames }).frames_ = frames;
            const sample = () => {
                if (document.body) {
                    frames.push({
                        background: getComputedStyle(document.body).backgroundColor,
                        // The colours of the theme (the loader's fade is not one)
                        transitions: document.getAnimations()
                            .filter(animation => animation instanceof CSSTransition && /color|shadow/.test(animation.transitionProperty))
                            .map(animation => `${((animation.effect as KeyframeEffect).target as Element).tagName} ${(animation as CSSTransition).transitionProperty}`),
                    });
                }
                if (frames.length < 30) requestAnimationFrame(sample);
            };
            requestAnimationFrame(sample);
        });
        await page.goto(site.url.href, { waitUntil: holdBundle ? 'commit' : 'load' });
        await page.waitForFunction(() => (window as unknown as { frames_: unknown[] }).frames_.length >= 30);
        return page;
    }

    test.each([true, false])('a saved dark theme paints from the first frame with nothing in transition (bundle held: %p)', async (holdBundle) => {
        const page = await openDark(holdBundle);
        try {
            const frames = await page.evaluate(() => (window as unknown as { frames_: { background: string; transitions: string[] }[] }).frames_);
            expect(frames.filter(frame => frame.background !== 'rgb(10, 10, 10)' || frame.transitions.length > 0)).toEqual([]);
        } finally {
            await page.close();
        }
    }, 30_000);

    test('a press on the switch turns the page and the panels over 300ms, EaseOutQuint', async () => {
        const page = await open('/', 'no-preference');
        try {
            await watchTransitions(page, 'body');
            await watchTransitions(page, '#sidebar-l .panel');
            await page.locator('#theme-toggle').click();
            expect(await runs(page, 'body', 'background-color')).toEqual([`background-color 300 ${QUINT}`]);
            const panel = await runs(page, '#sidebar-l .panel', 'background-color');
            expect(panel).toContain(`background-color 300 ${QUINT}`);
            expect(panel.filter(run => run.startsWith('border-'))).not.toHaveLength(0);
            expect(panel.filter(run => run.startsWith('border-')).every(run => run.endsWith(`300 ${QUINT}`))).toBe(true);
        } finally {
            await page.close();
        }
    }, 30_000);
});
