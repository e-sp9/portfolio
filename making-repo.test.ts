import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chromium, type Browser, type Page } from '@playwright/test';
import type { MakingEntry, SiteContent } from './cms/content';
import { renderHome } from './cms/home';
import { SEED } from './cms/seed';
import index from './index.html';

// MAKING entries, every one with a REPO link. The tech lines are chosen so that, at some of the
// widths below, REPO no longer fits after the last line of its tech and moves below it (#135).
const repo = 'https://github.com/e-sp9/example';
const MAKING: MakingEntry[] = [
    // One line that just fits on its own, with no room left for REPO
    { name: 'OMNIS Keyboard', url: 'https://example.com/omnis', description: '左右分割のキーボード。', tech: 'RMK / Kicad / Autodesk Fusion', repoUrl: repo },
    // Short: REPO fits beside it
    { name: 'ビルドガイド横丁', url: 'https://example.com/yokocho', description: 'ビルドガイドを集めるポータル。', tech: 'Astro / TypeScript', repoUrl: repo },
    // Breaks into two lines, with room for REPO on the second
    { name: 'e-sp9.dev', url: 'https://example.com/e-sp9', description: 'CRTモニター風のサイト。', tech: 'Bun / Three.js / Cloudflare / microCMS', repoUrl: repo },
    // Japanese with no space: breaks between any two characters
    { name: '日本語の技術', url: 'https://example.com/ja', description: 'スペースのない技術スタック。', tech: '自作キーボード用ファームウェア開発環境構築支援', repoUrl: repo },
    // Long, over several lines; last, with no rule under it
    { name: 'Long Stack', url: 'https://example.com/long', description: '長い技術スタック。', tech: 'Rust / Embassy / nRF52840 / KiCad / Autodesk Fusion 360 / RMK / ZMK / QMK', repoUrl: repo },
];
const CONTENT: SiteContent = { ...SEED, profile: { ...SEED.profile, making: MAKING } };
const SHORT = MAKING[1]!.name;

const VIEWPORTS = [
    [375, 812], [390, 844], [500, 844], [768, 1024], [769, 1024], [900, 800],
    [1280, 800], [1440, 900], [1920, 1080], [2560, 1440], [2560, 1300],
] as const;

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
/** Entries with a rule under them whose REPO was found below the last line of its tech */
const movedBelow: string[] = [];

beforeAll(async () => {
    // This checkout's home page on a free port the OS picks, so the browser cannot reach
    // a server another checkout left on a fixed port
    server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        development: false,
        routes: { '/': index },
        fetch: () => new Response(null, { status: 404 }),
    });
    browser = await chromium.launch();
}, 30_000);

afterAll(async () => {
    try {
        await browser?.close();
    } finally {
        server?.stop(true);
    }
});

/** The home page with MAKING above, laid out without its scripts; `dark` sets the dark theme as the page's script would */
async function openHome(width: number, height: number, { dark = false } = {}): Promise<Page> {
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce', javaScriptEnabled: false });
    await context.route(url => url.origin !== server.url.origin, route => route.abort());
    await context.route(new URL('/', server.url).href, async route => {
        const response = await route.fetch();
        let body = renderHome(await response.text(), CONTENT);
        if (dark) body = body.replace('<body', '<body class="dark-mode"');
        await route.fulfill({ response, body });
    });
    const page = await context.newPage();
    await page.goto(new URL('/', server.url).href);
    return page;
}

interface RepoPlace {
    name: string;
    /** Below the last line of its tech instead of on it */
    movedBelow: boolean;
    /** It would fit, by more than a pixel, after the last line of its tech */
    fitsOnLastLine: boolean;
    hasRule: boolean;
    problems: string[];
}

/**
 * Where each REPO sits against its tech line, the rule under its entry, the next entry and MAKING.
 * `ring` grows REPO's box by its focus outline, for when it has focus.
 */
function placeRepos(page: Page, ring = false): Promise<RepoPlace[]> {
    return page.evaluate(ring => {
        const making = document.querySelector('#making')!.getBoundingClientRect();
        const entries = Array.from(document.querySelectorAll<HTMLElement>('#making .project-entry'));
        return entries.map((entry, i) => {
            const name = entry.querySelector('.project-name')!.textContent!;
            const tech = entry.querySelector<HTMLElement>('.project-tech')!;
            const link = tech.querySelector<HTMLElement>('.project-repo')!;
            const range = document.createRange();
            range.selectNodeContents(tech.firstChild!);
            const lines = Array.from(range.getClientRects());
            const lastLine = lines.reduce((last, line) => (line.bottom > last.bottom ? line : last));
            const t = tech.getBoundingClientRect();
            const e = entry.getBoundingClientRect();
            const style = getComputedStyle(link);
            const grow = ring ? parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth) : 0;
            const box = link.getBoundingClientRect();
            const r = { top: box.top - grow, bottom: box.bottom + grow, right: box.right + grow };
            const rule = parseFloat(getComputedStyle(entry).borderBottomWidth);
            const ruleTop = e.bottom - rule;
            const next = entries[i + 1]?.getBoundingClientRect();
            const room = making.right - lastLine.right;
            const needs = parseFloat(style.marginLeft) + box.width;
            const problems = [
                ...(!ring && r.bottom > t.bottom + 0.5 ? [`REPO's bottom is ${(r.bottom - t.bottom).toFixed(2)}px below its tech line`] : []),
                ...(rule > 0 && t.bottom > ruleTop + 0.5 ? [`the tech line's bottom is ${(t.bottom - ruleTop).toFixed(2)}px below the rule`] : []),
                ...(rule > 0 && r.bottom > ruleTop + 0.5 ? [`REPO reaches ${(r.bottom - ruleTop).toFixed(2)}px past the rule`] : []),
                ...(next && r.bottom > next.top + 0.5 ? [`REPO reaches ${(r.bottom - next.top).toFixed(2)}px into the next entry`] : []),
                ...(!ring && r.right > making.right + 0.5 ? [`REPO's right edge is ${(r.right - making.right).toFixed(2)}px past MAKING`] : []),
            ];
            return {
                name,
                movedBelow: box.top >= lastLine.bottom - 1,
                fitsOnLastLine: needs <= room - 1,
                hasRule: rule > 0,
                problems,
            };
        });
    }, ring);
}

test.each(VIEWPORTS)('at %ix%i, REPO stays inside its tech line, above the rule and the next entry', async (width, height) => {
    const page = await openHome(width, height);
    try {
        const places = await placeRepos(page);
        expect(places.map(place => place.name)).toEqual(MAKING.map(entry => entry.name));
        for (const place of places) {
            if (place.movedBelow && place.hasRule) movedBelow.push(`${place.name} at ${width}x${height}`);
            // A REPO that fits after the last line stays on it, as before the fix
            if (place.fitsOnLastLine) place.problems.push(...(place.movedBelow ? ['REPO moved below a last line it fits on'] : []));
        }
        expect(places.filter(place => place.problems.length > 0)).toEqual([]);
        if (width === 1280) {
            expect(places.find(place => place.name === SHORT)).toMatchObject({ fitsOnLastLine: true, movedBelow: false });
        }
    } finally {
        await page.context().close();
    }
});

test('the widths above include REPO moved below its tech line in an entry with a rule under it', () => {
    // Otherwise the test above would pass whether or not REPO is held in its tech line
    expect(movedBelow.length).toBeGreaterThan(0);
});

test.each([[375, 812], [900, 800], [1280, 800]] as const)('at %ix%i in the dark theme, REPO stays above the rule', async (width, height) => {
    const page = await openHome(width, height, { dark: true });
    try {
        expect(await page.evaluate(() => document.body.classList.contains('dark-mode'))).toBe(true);
        expect((await placeRepos(page)).filter(place => place.problems.length > 0)).toEqual([]);
    } finally {
        await page.context().close();
    }
});

test.each([[794, 1123], [1280, 800]] as const)('printed at %ix%i, REPO stays above the rule', async (width, height) => {
    const page = await openHome(width, height);
    try {
        await page.emulateMedia({ media: 'print' });
        expect((await placeRepos(page)).filter(place => place.problems.length > 0)).toEqual([]);
    } finally {
        await page.context().close();
    }
});

test.each([[375, 812], [900, 800]] as const)('at %ix%i, the focus ring of each REPO stays above the rule and the next entry', async (width, height) => {
    const page = await openHome(width, height);
    try {
        const focused: RepoPlace[] = [];
        for (let presses = 0; presses < 200 && focused.length < MAKING.length; presses++) {
            await page.keyboard.press('Tab');
            const index = await page.evaluate(() => {
                const active = document.activeElement;
                if (!active?.matches('#making .project-repo:focus-visible')) return -1;
                return Array.from(document.querySelectorAll('#making .project-repo')).indexOf(active);
            });
            if (index >= 0) focused.push((await placeRepos(page, true))[index]!);
        }
        expect(focused.map(place => place.name)).toEqual(MAKING.map(entry => entry.name));
        expect(focused.filter(place => place.problems.length > 0)).toEqual([]);
    } finally {
        await page.context().close();
    }
});
