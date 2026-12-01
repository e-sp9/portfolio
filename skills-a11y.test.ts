import { expect, test } from 'bun:test';
import { chromium } from '@playwright/test';
import { renderHome } from './cms/home';
import { SEED } from './cms/seed';

test('the built home exposes each visible skill as a named meter with its seed value', async () => {
    const { outputs } = await Bun.build({ entrypoints: ['./index.html'], minify: true, splitting: true });
    const html = await outputs.find(output => output.path === './index.html')!.text();
    const assets = new Map(outputs.map(output => [output.path.slice(1), output]));
    const server = Bun.serve({
        port: 0,
        fetch(request) {
            const path = new URL(request.url).pathname;
            if (path === '/') return new Response(renderHome(html, SEED), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
            const asset = assets.get(path);
            return asset ? new Response(asset) : new Response(null, { status: 404 });
        },
    });

    try {
        const browser = await chromium.launch({ args: ['--no-sandbox'] });
        try {
            for (const [width, height, skills] of [[390, 844, SEED.profile.skills.slice(0, 7)], [1440, 900, SEED.profile.skills]] as const) {
                const page = await browser.newPage({ viewport: { width, height }, javaScriptEnabled: false });
                await page.route('https://**/*', route => route.abort());
                await page.goto(server.url.href);

                const panel = page.locator('#skills');
                expect(await panel.getByRole('meter').count()).toBe(skills.length);
                for (const { name, level } of skills) {
                    const meter = panel.getByRole('meter', { name, exact: true });
                    expect(await meter.count()).toBe(1);
                    expect(await meter.getAttribute('aria-valuenow')).toBe(String(level));
                    expect(await meter.getAttribute('aria-valuemin')).toBe('0');
                    expect(await meter.getAttribute('aria-valuemax')).toBe('100');
                }

                await page.close();
            }
        } finally {
            await browser.close();
        }
    } finally {
        server.stop(true);
    }
}, 30_000);
