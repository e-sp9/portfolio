import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chromium, type Browser } from '@playwright/test';
import type { SiteContent } from './cms/content';
import { renderHome } from './cms/home';
import { SEED } from './cms/seed';
import { startDevServer, type DevServer } from './dev-server';

// A port no other test file uses (3196 is /things), so the files can run side by side
const PORT = 3195;

/** A long name with no space in it: it can only break between its characters */
const LONG_JAPANESE = 'ユーザーインターフェース設計';
const WITH_LONG_JAPANESE: SiteContent = {
    ...SEED,
    profile: {
        ...SEED.profile,
        skills: [{ ...SEED.profile.skills[0]!, name: LONG_JAPANESE }, ...SEED.profile.skills.slice(1)],
    },
};

let server: DevServer | undefined;
let browser: Browser | undefined;

beforeAll(async () => {
    server = await startDevServer(['bun', './index.ts'], PORT);
    browser = await chromium.launch({ args: ['--no-sandbox'] });
}, 30_000);

afterAll(async () => {
    await browser?.close();
    await server?.stop();
});

/**
 * Lays out the home page with `content` and checks every SKILLS row shown: the name is all
 * inside its row and the panel, it breaks only when it does not fit on one line, and never
 * inside a Latin word; the bar is below the name, as wide as the row, inside the panel.
 * Returns the problems found and the number of lines of each name.
 */
async function layOutSkills(width: number, height: number, content: SiteContent) {
    const page = await browser!.newPage({ viewport: { width, height }, javaScriptEnabled: false });
    try {
        await page.route('https://**/*', route => route.abort());
        await page.route(`${server!.url}/`, async route => {
            const response = await route.fetch();
            await route.fulfill({ response, body: renderHome(await response.text(), content) });
        });
        await page.goto(server!.url);

        const rows = page.locator('#skills .skill-row');
        expect(await rows.count()).toBe(content.profile.skills.length);
        const measured = await rows.evaluateAll(rows => {
            const panel = document.querySelector('#skills')!.getBoundingClientRect();
            // Rows the mobile layout hides (the 8th and on) are left out
            return rows.filter(row => row.getClientRects().length > 0).map(row => {
                const name = row.querySelector<HTMLElement>('.skill-name')!;
                const bar = row.querySelector<HTMLElement>('.skill-bar')!;
                const text = name.firstChild!;
                const label = text.textContent!;
                const rowRect = row.getBoundingClientRect();
                const nameRect = name.getBoundingClientRect();
                const barRect = bar.getBoundingClientRect();
                const range = document.createRange();
                range.selectNodeContents(text);
                const lineBoxes = Array.from(range.getClientRects());
                const lines = new Set(lineBoxes.map(box => Math.round(box.top))).size;
                const textRight = Math.max(...lineBoxes.map(box => box.right));
                name.style.whiteSpace = 'nowrap';
                const oneLineWidth = range.getBoundingClientRect().width;
                name.style.whiteSpace = '';
                const splitWords = [...label.matchAll(/[^\s\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}]+/gu)].filter(word => {
                    range.setStart(text, word.index!);
                    range.setEnd(text, word.index! + word[0].length);
                    return range.getClientRects().length > 1;
                });
                const failures = [
                    ...(name.scrollWidth > name.clientWidth || textRight > Math.min(rowRect.right, panel.right) + 0.5
                        ? [`${label}: name overflows by ${textRight - Math.min(rowRect.right, panel.right)}px`] : []),
                    ...(lines > 1 && oneLineWidth <= rowRect.width
                        ? [`${label}: breaks although its ${oneLineWidth}px fit the ${rowRect.width}px row`] : []),
                    ...splitWords.map(word => `${label}: ${word[0]} splits across lines`),
                    ...(barRect.width < 80 || barRect.width !== rowRect.width || barRect.top < nameRect.bottom
                        ? [`${label}: bar is ${barRect.width}px or not below its name`] : []),
                    ...(barRect.right > panel.right + 0.5 ? [`${label}: bar is cut off by ${barRect.right - panel.right}px`] : []),
                ];
                return { label, lines, failures };
            });
        });
        return {
            failures: measured.flatMap(row => row.failures),
            lines: Object.fromEntries(measured.map(row => [row.label, row.lines])),
        };
    } finally {
        await page.close();
    }
}

test.each([[844, 390], [820, 1180]])('skill names and bars fit the narrow sidebar at %d×%d', async (width, height) => {
    const { failures, lines } = await layOutSkills(width, height, SEED);
    expect(failures).toEqual([]);
    // The two-word names that do not fit the 120px sidebar break between their words
    expect(lines['React Native']).toBe(2);
    expect(lines['Autodesk Fusion']).toBe(2);
}, 30_000);

// A no-wrap name grew past the panel here: on a phone it was cut off at the right,
// and in the two columns of a wide, short screen it pushed the right column's bars out.
test.each([[375, 812], [1441, 768]])('a long Japanese skill name wraps inside the panel at %d×%d', async (width, height) => {
    const { failures, lines } = await layOutSkills(width, height, WITH_LONG_JAPANESE);
    expect(failures).toEqual([]);
    expect(lines[LONG_JAPANESE]).toBeGreaterThan(1);
    // The English names still fit on one line, as before
    expect(lines['React Native']).toBe(1);
}, 30_000);
