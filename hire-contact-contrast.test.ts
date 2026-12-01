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

function luminance(rgb: number[]) {
    return rgb.slice(0, 3).reduce((sum, value, i) => {
        const channel = value / 255;
        const linear = channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        return sum + linear * [0.2126, 0.7152, 0.0722][i];
    }, 0);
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
        const { ink, background, gridDot, panel } = await contact.locator('.hire-handle').evaluate(handle => ({
            ink: getComputedStyle(handle).color,
            background: getComputedStyle(document.body).backgroundColor,
            gridDot: getComputedStyle(document.body).backgroundImage.match(/rgba?\([^)]+\)/)![0],
            panel: getComputedStyle(handle.closest('.hire-panel')!).backgroundColor,
        }));
        const channels = (value: string) => value.match(/[\d.]+/g)!.map(Number);
        const [red, green, blue, alpha = 1] = channels(panel);
        const inkLuminance = luminance(channels(ink));

        // The blurred grid behind the translucent panel lies between these two colors.
        for (const backdrop of [background, gridDot]) {
            const surface = channels(backdrop).slice(0, 3)
                .map((value, i) => value * (1 - alpha) + [red, green, blue][i] * alpha);
            const surfaceLuminance = luminance(surface);
            const contrast = (Math.max(inkLuminance, surfaceLuminance) + 0.05)
                / (Math.min(inkLuminance, surfaceLuminance) + 0.05);
            expect(contrast).toBeGreaterThanOrEqual(4.5);
        }
    } finally {
        await page.close();
    }
});
