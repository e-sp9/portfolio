import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chromium, type Browser, type Page } from '@playwright/test';
import basePost from './blog/fixtures/theme-toggle/post.json';
import { startBuiltSite } from './built-site-test-server';
import { SEED } from './cms/seed';

// The arrow after a title (→, ↗) is a span at the end of the title (TITLE_ARROW in blog/html.ts):
// a no-break space glues it to the last word, nothing breaks inside it (nowrap), and the arrow is a box
// of its own that moves with transform. Until now the arrow was text, the link's ::after '\a0\2192'
// (main). Each title is set both ways, and has to wrap the same and draw its arrow in the same place.

/** Titles that end in a word too long for the line, which made the arrow take a line of its own (PR #154, round 1) */
const CAMEL = '日本語タイトルの最後に CustomAnimationFrameTimingDiagnostic';
const PERFORMANCE = '日本語タイトルの最後に PerformanceInstrumentationO';
const LONG = 'UIアニメーションの技法を読んで、サイト全体の動きを見直した記録';
const TITLES = [CAMEL, PERFORMANCE, LONG, 'Building a quiet portfolio with a CRT monitor look', 'ベンチャーキャピタル向けCRM', 'タイトルの最後が空白 '];

const posts = TITLES.map((title, index) => ({ ...basePost, id: `post-${index + 1}`, title, tags: ['おすすめ'] }));
const works = TITLES.map((title, index) => ({ ...SEED.works[0]!, slug: `case-${index + 1}`, title }));
const profile = {
    ...SEED.profile,
    writing: [...TITLES.map((title, index) => ({ title, url: `https://example.com/${index}`, date: '2026-01', site: 'Example' })), ...SEED.profile.writing],
};

interface Arrow {
    path: string;
    /** A card, its title, and the element whose ::after was the arrow (main) */
    card: string;
    title: string;
    host: string;
    glyph: '→' | '↗';
    /** The arrow was set at 0.8em */
    small: boolean;
    /** How far it moves on hover, in px */
    shift: number;
    /** The title breaks a word longer than the card anywhere (overflow-wrap), where the others let it run out and be clipped */
    anywhere?: boolean;
}

const ARROWS: Record<string, Arrow> = {
    'WORK on the top page': { path: '/', card: '#works .work-entry', title: '.work-name', host: '.work-name', glyph: '→', small: false, shift: 3 },
    'WRITING picks on the top page': { path: '/', card: '#writing-picks .writing-entry', title: '.writing-title', host: '.writing-title', glyph: '→', small: false, shift: 3, anywhere: true },
    'WRITING elsewhere on the top page': { path: '/', card: '#writing-elsewhere .writing-entry', title: '.writing-title', host: '.writing-title', glyph: '↗', small: false, shift: 3 },
    '/blog cards': { path: '/blog', card: '.post', title: '.post-title', host: '.post-link', glyph: '→', small: true, shift: 4 },
    '/work cards': { path: '/work', card: '.case', title: '.case-title', host: '.case-link', glyph: '→', small: true, shift: 4, anywhere: true },
};

const RED = 'rgb(255, 0, 0)';

/** The arrow as main set it: text after the title, the span taken out. Red, to be found in a screenshot. */
const asText = ({ host, glyph, small }: Arrow) =>
    `.title-arrow { display: none !important } ${host}::after { content: '\\a0${glyph}' !important; ${small ? 'font-size: 0.8em;' : ''} color: ${RED} !important }`;

/** The arrow as it is now, red */
const asBox = () => `.title-arrow::after { color: ${RED} !important }`;

let browser: Browser;
let site: Awaited<ReturnType<typeof startBuiltSite>>;

beforeAll(async () => {
    site = await startBuiltSite({ works, profile, posts });
    browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
    try {
        await browser?.close();
    } finally {
        await site?.stop(true);
    }
});

async function open(path: string, width: number, height: number, theme: 'light' | 'dark' = 'light'): Promise<Page> {
    // Reduced motion: hover moves land at once, and the cards' entrance only fades
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce', isMobile: width < 769, hasTouch: width < 769 });
    page.setDefaultTimeout(5_000);
    await page.addInitScript(theme => localStorage.setItem('portfolio-theme', theme), theme);
    // Other hosts and the 3D models stay out (a model drawn without a GPU takes some 160ms a frame)
    await page.route(url => url.origin !== site.url.origin || url.pathname.startsWith('/models/'), route => route.abort());
    await page.goto(new URL(path, site.url).href, { waitUntil: 'load' });
    await page.evaluate(async () => {
        await document.fonts.ready;
        for (const animation of document.getAnimations()) animation.finish();
    });
    return page;
}

interface Ink {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

interface Look {
    /** The title's height, and where each of its characters is in it */
    height: number;
    characters: string;
    /** The red pixels, the arrow, from the title's top left corner; null when none show (a card clips a word longer than itself) */
    ink: Ink | null;
}

/** Each title on the page set with `css`: its lines, and where its arrow is drawn */
async function look(page: Page, titles: string, css: string): Promise<Look[]> {
    await page.evaluate((css) => {
        let style = document.getElementById('arrow-probe');
        if (!style) {
            style = document.createElement('style');
            style.id = 'arrow-probe';
            document.head.append(style);
        }
        style.textContent = css;
    }, css);
    const looks: Look[] = [];
    const viewport = page.viewportSize()!;
    for (let index = 0; index < await page.locator(titles).count(); index++) {
        const found = await page.locator(titles).nth(index).evaluate((heading) => {
            heading.scrollIntoView({ block: 'center' });
            const box = heading.getBoundingClientRect();
            const origin = { x: Math.floor(box.left), y: Math.floor(box.top) };
            const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
            const characters: string[] = [];
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                for (let at = 0; at < node.textContent!.length; at++) {
                    const range = document.createRange();
                    range.setStart(node, at);
                    range.setEnd(node, at + 1);
                    const rect = range.getClientRects()[0];
                    characters.push(rect ? `${(rect.left - box.left).toFixed(1)},${(rect.top - box.top).toFixed(1)}` : '-');
                }
            }
            return { height: box.height, width: box.width, characters: characters.join(' '), origin };
        });
        // Past the right edge too, where a word too long for the line runs on
        const clip = { x: Math.max(0, found.origin.x - 2), y: Math.max(0, found.origin.y - 2), width: 0, height: Math.ceil(found.height) + 4 };
        clip.width = Math.min(Math.ceil(found.width) + 200, viewport.width - clip.x);
        const ink = await red(page, await page.screenshot({ clip }));
        looks.push({
            height: found.height,
            characters: found.characters,
            ink: ink && { left: ink.left + clip.x - found.origin.x, right: ink.right + clip.x - found.origin.x, top: ink.top + clip.y - found.origin.y, bottom: ink.bottom + clip.y - found.origin.y },
        });
    }
    return looks;
}

/** The box of the red pixels in a screenshot, null without any */
function red(page: Page, png: Buffer): Promise<Ink | null> {
    return page.evaluate(async (png) => {
        const image = new Image();
        image.src = `data:image/png;base64,${png}`;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d')!;
        context.drawImage(image, 0, 0);
        const { data } = context.getImageData(0, 0, image.width, image.height);
        let ink: { left: number; top: number; right: number; bottom: number } | null = null;
        for (let at = 0; at < data.length; at += 4) {
            const [r, g, b] = [data[at]!, data[at + 1]!, data[at + 2]!];
            if (r < 160 || r - g < 90 || r - b < 90) continue;
            const x = (at / 4) % image.width;
            const y = Math.floor(at / 4 / image.width);
            ink = ink
                ? { left: Math.min(ink.left, x), top: Math.min(ink.top, y), right: Math.max(ink.right, x), bottom: Math.max(ink.bottom, y) }
                : { left: x, top: y, right: x, bottom: y };
        }
        return ink;
    }, png.toString('base64'));
}

/** The width of the no-break space before the arrow, in the arrow's type */
function spaceWidth(page: Page, title: string): Promise<number> {
    return page.locator(`${title} .title-arrow`).first().evaluate((arrow) => {
        const probe = document.createElement('span');
        probe.textContent = ' ';
        arrow.append(probe);
        const width = probe.getBoundingClientRect().width;
        probe.remove();
        return width;
    });
}

/**
 * Each title wraps as it did, into as many lines at the same places, and draws its arrow where it did.
 * One case drew it elsewhere before, and is let be: on /work and in the WRITING picks of the top page a word
 * longer than the card is broken anywhere (overflow-wrap), and the arrow as text broke between the no-break space
 * and the arrow, which went alone to the start of the last line. The arrow now keeps its space, so on that same
 * line it starts one space further right.
 */
function expectSame(now: Look[], before: Look[], arrow: Arrow, space: number, label: string): void {
    expect(now.length).toBe(before.length);
    for (const [index, title] of now.entries()) {
        const was = before[index]!;
        const name = `${label}, title ${index + 1}`;
        expect(title.height, `${name}: height`).toBe(was.height);
        expect(title.characters, `${name}: lines`).toBe(was.characters);
        // A card clips a word longer than itself, and the arrow after it, both ways
        expect(title.ink === null, `${name}: the arrow is drawn as it was`).toBe(was.ink === null);
        if (!title.ink || !was.ink) continue;
        // The box of the arrow is drawn at whole pixels where text is not: up to a pixel, and one more at the edge of its ink.
        // A line is some 19px, and the space before the arrow some 8px.
        const near = (a: number, b: number) => Math.abs(a - b) <= 2;
        const where = `${JSON.stringify(title.ink)} against ${JSON.stringify(was.ink)}`;
        const moved = (by: number) => near(title.ink!.left, was.ink!.left + by) && near(title.ink!.right, was.ink!.right + by);
        // Where it was; or, where the arrow as text stood alone at the start of its line, one space further right
        const alone = arrow.anywhere === true && was.ink.left < space;
        expect(moved(0) || (alone && moved(space)), `${name}: left and right ${where}`).toBe(true);
        expect(near(title.ink.top, was.ink.top), `${name}: top ${where}`).toBe(true);
        expect(near(title.ink.bottom, was.ink.bottom), `${name}: bottom ${where}`).toBe(true);
    }
}

describe.each(Object.entries(ARROWS))('the arrow of %s', (_, arrow) => {
    test('is a box of its own after a no-break space, moved by transform, and left out for assistive tech', async () => {
        const page = await open(arrow.path, 1280, 800);
        try {
            const card = page.locator(arrow.card).first();
            const read = () => card.locator('.title-arrow').evaluate((span) => {
                const before = getComputedStyle(span, '::before');
                const after = getComputedStyle(span, '::after');
                return {
                    span: { hidden: span.getAttribute('aria-hidden'), wrap: getComputedStyle(span).whiteSpace, inTitle: span.parentElement!.matches('.work-name, .writing-title, .post-link, .case-link') },
                    space: before.content,
                    arrow: { content: after.content, display: after.display, transform: after.transform, moves: after.transitionProperty, position: after.position, left: after.left },
                };
            });
            const atRest = await read();
            expect(atRest.span).toEqual({ hidden: 'true', wrap: 'nowrap', inTitle: true });
            expect(atRest.space).toBe('" "');
            expect(atRest.arrow).toEqual({ content: `"${arrow.glyph}"`, display: 'inline-block', transform: 'none', moves: 'transform', position: 'static', left: 'auto' });
            await card.hover();
            expect((await read()).arrow.transform).toBe(`matrix(1, 0, 0, 1, ${arrow.shift}, 0)`);
            // The names (the link's, the heading's) are the title alone
            const names = [...(await card.ariaSnapshot()).matchAll(/- (?:link|heading) "([^"]*)"/g)].map(match => match[1]!);
            expect(names.length).toBeGreaterThan(0);
            for (const name of names) expect(name.includes(arrow.glyph), name).toBe(false);
        } finally {
            await page.close();
        }
    }, 30_000);

    test.each([
        { width: 375, theme: 'light' },
        { width: 375, theme: 'dark' },
        { width: 1280, theme: 'light' },
        { width: 1280, theme: 'dark' },
    ] as const)('on the page at $width px ($theme), each title wraps and draws its arrow as with the arrow as text', async ({ width, theme }) => {
        const page = await open(arrow.path, width, 4000, theme);
        try {
            const titles = `${arrow.card} ${arrow.title}`;
            expect(await page.locator(titles).count()).toBeGreaterThanOrEqual(TITLES.length);
            const space = await spaceWidth(page, arrow.title);
            const before = await look(page, titles, asText(arrow));
            const now = await look(page, titles, asBox());
            expectSame(now, before, arrow, space, `${width}px ${theme}`);
            // The title that brought this test is set in two lines on the top page and /blog at 375px, as main set it
            if (width === 375 && arrow.path !== '/work') {
                const lines = new Set(now[TITLES.indexOf(CAMEL)]!.characters.split(' ').map(at => at.split(',')[1]));
                expect(lines.size).toBe(2);
            }
        } finally {
            await page.close();
        }
    }, 60_000);

    test('copies of each title at 30 widths from 100px wrap and draw their arrow as with the arrow as text', async () => {
        const page = await open(arrow.path, 1280, 5000);
        try {
            const widths = Array.from({ length: 30 }, (_, index) => 100 + index * 9);
            // Copies of the three cards with the longest titles, on a white sheet above the page
            const count = await page.evaluate(({ card, title, widths }) => {
                const sheet = document.createElement('div');
                sheet.id = 'arrow-sheet';
                sheet.style.cssText = 'position:fixed;inset:0 auto auto 0;z-index:10000;display:flex;flex-flow:column wrap;align-content:flex-start;align-items:flex-start;gap:8px;padding:8px;height:3000px;width:1280px;background:#fff';
                sheet.style.height = '5000px';
                const cards = Array.from(document.querySelectorAll(card))
                    .sort((a, b) => b.querySelector(title)!.textContent!.length - a.querySelector(title)!.textContent!.length)
                    .slice(0, 3);
                for (const original of cards) {
                    for (const width of widths) {
                        const copy = original.cloneNode(true) as HTMLElement;
                        const heading = copy.querySelector<HTMLElement>(title)!;
                        // Only the title: the rest of the card goes
                        for (const element of Array.from(copy.querySelectorAll('*'))) {
                            if (element !== heading && !element.contains(heading) && !heading.contains(element)) element.remove();
                        }
                        copy.style.animation = 'none';
                        copy.style.transform = 'none';
                        heading.style.width = `${width}px`;
                        heading.dataset.copy = '';
                        sheet.append(copy);
                    }
                }
                document.body.append(sheet);
                return sheet.querySelectorAll('[data-copy]').length;
            }, { card: arrow.card, title: arrow.title, widths });
            expect(count).toBe(widths.length * 3);
            const copies = '#arrow-sheet [data-copy]';
            const space = await spaceWidth(page, `#arrow-sheet ${arrow.title}`);
            const before = await look(page, copies, asText(arrow));
            const now = await look(page, copies, asBox());
            // Some titles do wrap
            expect(new Set(before.map(copy => copy.height)).size).toBeGreaterThan(1);
            expectSame(now, before, arrow, space, 'copy');

            // On hover the arrow moves right, on its line
            // The last copy whose arrow shows (a card clips a word longer than itself)
            const hovered = now.findLastIndex(copy => copy.ink !== null);
            await page.locator(copies).nth(hovered).hover();
            const moved = (await look(page, copies, asBox()))[hovered]!;
            expect(moved.height).toBe(now[hovered]!.height);
            expect(moved.ink && now[hovered]!.ink).not.toBeNull();
            expect(Math.abs(moved.ink!.left - now[hovered]!.ink!.left - arrow.shift)).toBeLessThanOrEqual(1);
            expect(moved.ink!.top).toBe(now[hovered]!.ink!.top);
        } finally {
            await page.close();
        }
    }, 60_000);
});
