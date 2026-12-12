import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chromium, type Browser } from '@playwright/test';
import hire from './hire.html';

const server = Bun.serve({
    port: 0,
    routes: { '/hire': hire },
    fetch: () => new Response(null, { status: 404 }),
});

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch(); });
afterAll(async () => {
    server.stop(true);
    await browser?.close();
});

type Rgb = readonly [red: number, green: number, blue: number];

function parseColor(value: string): { rgb: Rgb; alpha: number } {
    const [red, green, blue, alpha = 1, ...extra] = value.match(/[\d.]+/g)?.map(Number) ?? [];
    if (!value.startsWith('rgb') || red === undefined || green === undefined || blue === undefined || extra.length > 0) {
        throw new Error(`Expected a computed rgb() or rgba() color, got "${value}"`);
    }
    return { rgb: [red, green, blue], alpha };
}

function linearChannel(value: number) {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function luminance([red, green, blue]: Rgb) {
    return 0.2126 * linearChannel(red) + 0.7152 * linearChannel(green) + 0.0722 * linearChannel(blue);
}

function composite([topRed, topGreen, topBlue]: Rgb, alpha: number, [red, green, blue]: Rgb): Rgb {
    const mix = (top: number, bottom: number) => top * alpha + bottom * (1 - alpha);
    return [mix(topRed, red), mix(topGreen, green), mix(topBlue, blue)];
}

test.each([
    [390, 'resting'],
    [390, 'focused'],
    [1440, 'resting'],
    [1440, 'focused'],
] as const)('/hire light contact handle meets WCAG AA at %ipx (%s)', async (width, state) => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    try {
        await page.route('https://**/*', route => route.abort());
        const response = await page.goto(new URL('/hire', server.url).href);
        expect(response?.ok()).toBe(true);
        const contact = page.getByRole('link', { name: /@e___sp9/ });
        if (state === 'focused') {
            const hasKeyboardFocus = () => contact.evaluate(el => el.matches(':focus-visible'));
            for (let i = 0; i < 8 && !await hasKeyboardFocus(); i++) {
                await page.keyboard.press('Tab');
            }
            expect(await hasKeyboardFocus()).toBe(true);
        }
        const { ink, background, grain, panel } = await contact.locator('.hire-handle').evaluate(handle => ({
            ink: getComputedStyle(handle).color,
            background: getComputedStyle(document.body).backgroundColor,
            grain: Number(getComputedStyle(document.querySelector('.paper-grain')!).opacity),
            panel: getComputedStyle(handle.closest('.hire-panel')!).backgroundColor,
        }));
        const { rgb: panelRgb, alpha: panelAlpha } = parseColor(panel);
        const inkLuminance = luminance(parseColor(ink).rgb);

        // Check the darkest and the brightest possible grain behind the contact.
        for (const level of [0, 255]) {
            const paper = composite([level, level, level], grain, parseColor(background).rgb);
            const surfaceLuminance = luminance(composite(panelRgb, panelAlpha, paper));
            const contrast = (Math.max(inkLuminance, surfaceLuminance) + 0.05)
                / (Math.min(inkLuminance, surfaceLuminance) + 0.05);
            expect(contrast).toBeGreaterThanOrEqual(4.5);
        }
    } finally {
        await page.close();
    }
});
