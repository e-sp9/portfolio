import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chromium, type Browser, type Page } from '@playwright/test';
import type { Post } from './blog/microcms';
import { startBuiltSite } from './built-site-test-server';
import { MODELS } from './models';

const post: Post = {
    id: 'contrast-post',
    title: 'ポートフォリオのデザイン',
    description: '',
    content: '<p>本文</p>',
    publishedAt: '2026-12-01T03:00:00.000Z',
    revisedAt: '2026-12-01T03:00:00.000Z',
    category: 'technology',
    tags: [],
    eyecatch: null,
    ogImage: null,
};

let browser: Browser;
let site: Awaited<ReturnType<typeof startBuiltSite>>;

beforeAll(async () => {
    site = await startBuiltSite({ posts: [post] });
    browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
});

afterAll(async () => {
    try {
        await browser?.close();
    } finally {
        await site?.stop(true);
    }
});

interface Measured {
    /** The lowest contrast of the run against any pixel behind it */
    contrast: number;
    ink: string;
    /** Large text (WCAG): 24px, or 18.66px and bold. It needs 3:1, the rest 4.5:1 */
    large: boolean;
}

/**
 * The lowest contrast of each run of text in the sidebars, or in `within` alone (in them, or the
 * spec window under the model), against the rendered background.
 * By the kind of text (its class), its colour and its size. The ink is hidden without moving
 * anything, the page is captured, and every pixel under the text is compared. Only what shows is
 * measured: the sidebars scroll.
 */
async function textContrasts(page: Page, within?: string): Promise<Map<string, Measured>> {
    const { runs, clip } = await page.evaluate((within) => {
        const runs: { key: string; ink: string; large: boolean; boxes: { x: number; y: number; right: number; bottom: number }[] }[] = [];
        const roots = within ? [document.querySelector(within)!] : ['sidebar-l', 'sidebar-r'].map((id) => document.getElementById(id)!);
        for (const root of roots) {
            // What the text shows through: its sidebar, which scrolls, or the element itself
            const sidebar = root.closest('#sidebar-l, #sidebar-r') ?? root;
            const frame = sidebar.getBoundingClientRect();
            const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            for (let node = texts.nextNode(); node; node = texts.nextNode()) {
                if (!node.textContent!.trim()) continue;
                const element = node.parentElement!;
                const range = document.createRange();
                range.selectNodeContents(node);
                const boxes = Array.from(range.getClientRects(), ({ left, top, right, bottom }) => ({ x: Math.ceil(left), y: Math.ceil(top), right: Math.floor(right), bottom: Math.floor(bottom) }))
                    .filter((box) => box.right > box.x && box.bottom > box.y && box.y >= frame.top && box.bottom <= Math.min(frame.bottom, innerHeight));
                if (boxes.length === 0) continue;
                const { color, fontSize, fontWeight } = getComputedStyle(element);
                const size = parseFloat(fontSize);
                const large = size >= 24 || (size >= 18.66 && Number(fontWeight) >= 700);
                runs.push({ key: `${sidebar.id} ${element.className || element.tagName.toLowerCase()} ${color}${large ? ' large' : ''}`, ink: color, large, boxes });
            }
        }
        const boxes = runs.flatMap((run) => run.boxes);
        const clip = within && boxes.length > 0
            ? (({ x, y }) => ({ x, y, width: Math.max(...boxes.map((box) => box.right)) - x, height: Math.max(...boxes.map((box) => box.bottom)) - y }))({ x: Math.min(...boxes.map((box) => box.x)), y: Math.min(...boxes.map((box) => box.y)) })
            : null;
        return { runs, clip };
    }, within);
    if (runs.length === 0) throw new Error(`No text shows ${within ? `in ${within}` : 'in the sidebars'}`);
    const backdrop = await page.screenshot({ animations: 'disabled', clip: clip ?? undefined, style: `#sidebar-l *, #sidebar-r *, #model-spec * { color: transparent !important; }` });
    const lowest = await page.evaluate(async ({ png, runs, origin }) => {
        const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (char) => char.charCodeAt(0))], { type: 'image/png' }));
        const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
        context.drawImage(image, 0, 0);
        const linear = (value: number) => {
            const channel = value / 255;
            return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        };
        const light = (red: number, green: number, blue: number) => 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
        const lowest: Record<string, number> = {};
        for (const { key, ink, boxes } of runs) {
            const parts = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(ink);
            if (!parts) throw new Error(`Expected an opaque rgb() colour for ${key}, got "${ink}"`);
            const inkLight = light(Number(parts[1]), Number(parts[2]), Number(parts[3]));
            for (const box of boxes) {
                const pixels = context.getImageData(box.x - origin.x, box.y - origin.y, box.right - box.x, box.bottom - box.y).data;
                for (let i = 0; i < pixels.length; i += 4) {
                    const surface = light(pixels[i]!, pixels[i + 1]!, pixels[i + 2]!);
                    const contrast = (Math.max(inkLight, surface) + 0.05) / (Math.min(inkLight, surface) + 0.05);
                    lowest[key] = Math.min(lowest[key] ?? Infinity, contrast);
                }
            }
        }
        return lowest;
    }, { png: backdrop.toString('base64'), runs, origin: clip ?? { x: 0, y: 0 } });
    return new Map(runs.map(({ key, ink, large }) => [key, { contrast: lowest[key]!, ink, large }]));
}

/** The colours of the arrows and other marks the sidebars draw as text of their own (::before, ::after) */
function markInks(page: Page): Promise<string[]> {
    return page.evaluate(() => {
        const inks = new Set<string>();
        for (const element of Array.from(document.querySelectorAll('#sidebar-l *, #sidebar-r *'))) {
            if (element.getClientRects().length === 0) continue;
            for (const pseudo of ['::before', '::after']) {
                const { content, color } = getComputedStyle(element, pseudo);
                // A glyph, not a space or nothing
                if (/^".*[^\s ].*"$/.test(content)) inks.add(color);
            }
        }
        return [...inks];
    });
}

/** Scrolls both sidebars to the top (0) or as far down as they go (1) */
const scrollSidebars = (page: Page, to: 0 | 1) => page.evaluate((to) => {
    for (const id of ['sidebar-l', 'sidebar-r']) {
        const sidebar = document.getElementById(id)!;
        sidebar.scrollTop = to * sidebar.scrollHeight;
    }
}, to);

/** What leads somewhere in the sidebars, each to be measured under the pointer */
const HOVERED = ['.work-entry', '#sidebar-r .ph-link', '.project-name', '.project-repo', '#writing-elsewhere .writing-entry', '#sidebar-r .panel:last-child .link-row'];
const PICK = '#writing-picks .writing-pick';

test.each([
    { width: 900, height: 700, dark: false },
    { width: 900, height: 700, dark: true },
    { width: 1280, height: 800, dark: false },
    { width: 1280, height: 800, dark: true },
    { width: 1920, height: 1080, dark: false },
    { width: 1920, height: 1080, dark: true },
])('the sidebars keep their accents and readable text on the dot grid at $width × $height (dark: $dark)', async ({ width, height, dark }) => {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
    try {
        if (dark) await page.addInitScript(() => localStorage.setItem('portfolio-theme', 'dark'));
        await page.route(url => url.origin !== site.url.origin || url.pathname.startsWith('/models/'), route => route.abort());
        await page.goto(site.url.href);
        await page.locator('#loader').waitFor({ state: 'hidden' });
        await page.evaluate(() => document.fonts.ready);
        await page.addStyleTag({ content: '#sidebar-l *, #sidebar-r * { transition: none !important; }' });

        expect(await page.locator('#calm-bg').count()).toBe(0);
        const background = await page.locator('body').evaluate((body) => {
            const style = getComputedStyle(body);
            return { color: style.backgroundColor, image: style.backgroundImage, size: style.backgroundSize };
        });
        expect(background.color).toBe(dark ? 'rgb(10, 10, 10)' : 'rgb(245, 245, 245)');
        expect(background.image).toMatch(/^radial-gradient\(circle,/);
        expect(background.size.split(',')[0]).toBe('24px 24px');

        const accent = dark ? 'rgb(221, 221, 221)' : 'rgb(52, 52, 52)';
        const accentHover = dark ? 'rgb(255, 255, 255)' : 'rgb(17, 17, 17)';
        const accentSecondary = dark ? 'rgb(188, 188, 188)' : 'rgb(89, 89, 89)';
        const headingDots = [
            ['SKILLS', 'g', accentSecondary],
            ['CAREER', 'a', accentHover],
            ['WORK', 'a', accentHover],
            ['MAKING', 'b', accent],
            ['WRITING', 'a', accentHover],
            ['LINKS', 'p', accentSecondary],
        ] as const;
        for (const [name, dotClass, color] of headingDots) {
            const heading = page.getByRole('heading', { name, exact: true });
            const dot = heading.locator(`.dot.${dotClass}`);
            expect(await dot.evaluate(element => getComputedStyle(element).backgroundColor)).toBe(color);
        }
        const fills = await page.locator('.skill-fill').evaluateAll(elements => elements.map(element => getComputedStyle(element).backgroundColor));
        const rules = await page.locator('.career-entry').evaluateAll(elements => elements.map(element => getComputedStyle(element).borderLeft));
        expect([...new Set(fills)]).toEqual([accentSecondary]);
        expect([...new Set(rules)]).toEqual([`2px solid ${accent}`]);

        const proven = new Set<string>();
        const marks = new Set<string>();
        const expectReadable = (measured: Map<string, Measured>, where: string) => {
            for (const [key, { contrast, ink, large }] of measured) {
                const at = `${where}: ${key}`;
                const needed = large ? 3 : 4.5;
                expect({ at, contrast, readable: contrast >= needed }).toEqual({ at, contrast, readable: true });
                if (!large) proven.add(ink);
            }
        };

        const keys = new Set<string>();
        for (const to of [0, 1] as const) {
            await scrollSidebars(page, to);
            const measured = await textContrasts(page);
            for (const key of measured.keys()) keys.add(key);
            expectReadable(measured, 'at rest');
            for (const ink of await markInks(page)) marks.add(ink);
        }
        const body = dark ? ['rgb(163, 163, 163)', 'rgb(250, 250, 250)'] : ['rgb(102, 102, 102)', 'rgb(10, 10, 10)'];
        for (const ink of body) expect([...keys].some((key) => key.endsWith(ink))).toBe(true);
        for (const kind of ['sidebar-l skill-name', 'sidebar-l career-year', 'sidebar-l career-company', 'sidebar-r work-name', 'sidebar-r work-desc', 'sidebar-r project-name']) {
            expect([...keys].some((key) => key.startsWith(`${kind} `))).toBe(true);
        }

        const card = page.locator(PICK);
        await card.evaluate((element) => element.scrollIntoView({ block: 'center' }));
        expectReadable(await textContrasts(page, PICK), 'WRITING card at rest');
        await card.hover();
        const hovered = await textContrasts(page, PICK);
        expect([...hovered.keys()].some((key) => key.includes(' writing-title '))).toBe(true);
        expectReadable(hovered, 'WRITING card under the pointer');
        for (const ink of await markInks(page)) marks.add(ink);
        await page.mouse.move(0, 0);

        // Move back to the card from the next link so the browser gives it keyboard focus.
        await page.locator('#writing .pc > .link-row').focus();
        await page.keyboard.press('Shift+Tab');
        expect(await card.evaluate((element) => element.matches(':focus-visible'))).toBe(true);
        const ring = () => page.evaluate(() => {
            const { outlineWidth, outlineStyle, outlineColor } = getComputedStyle(document.activeElement!);
            return [outlineWidth, outlineStyle, outlineColor];
        });
        expect(await ring()).toEqual(['2px', 'solid', accent]);
        expect(await card.locator('.writing-title').evaluate(element => getComputedStyle(element).textDecorationLine)).toBe('underline');
        expectReadable(await textContrasts(page, PICK), 'WRITING card with keyboard focus');
        // Chromium also tabs to a scrollable region with no links of its own.
        const sidebar = page.locator('#sidebar-l');
        if (await sidebar.evaluate(e => e.scrollHeight > e.clientHeight)) {
            await page.locator('#sidebar-r .ph-link').focus();
            await page.keyboard.press('Shift+Tab');
            expect(await sidebar.evaluate(e => e.matches(':focus-visible'))).toBe(true);
            expect(await ring()).toEqual(['2px', 'solid', accent]);
        }
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

        for (const target of HOVERED) {
            const link = page.locator(target).first();
            await link.evaluate((element) => element.scrollIntoView({ block: 'center' }));
            await link.hover();
            expectReadable(await textContrasts(page, target), `${target} under the pointer`);
            for (const ink of await markInks(page)) marks.add(ink);
            await page.mouse.move(0, 0);
        }
        expect([...marks].filter((ink) => !proven.has(ink))).toEqual([]);
    } finally {
        await page.close();
    }
}, 120_000);

test.each([
    { width: 900, height: 700 },
    { width: 1280, height: 800 },
])('the keyboard’s LCD text stays readable in both themes at $width × $height', async (viewport) => {
    const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
    try {
        await page.route(url => url.origin !== site.url.origin, route => route.abort());
        await page.goto(site.url.href);
        await page.locator('#loader').waitFor({ state: 'hidden' });
        for (const dark of [false, true]) {
            if (dark) await page.locator('#theme-toggle').click();
            const label = MODELS[0]!.label;
            await page.getByText(label, { exact: true }).waitFor();
            await page.locator('#model-spec:not(.off)').waitFor();
            const measured = await textContrasts(page, '#model-spec');
            const kinds = [...measured.keys()].join(' | ');
            expect(kinds).toContain('spec-tag');
            expect(kinds).toContain('spec-item');
            for (const [key, { contrast }] of measured) {
                const at = `${dark ? 'dark' : 'light'} ${label}: ${key}`;
                expect({ at, contrast, readable: contrast >= 4.5 }).toEqual({ at, contrast, readable: true });
            }
        }
    } finally {
        await page.close();
    }
}, 120_000);
