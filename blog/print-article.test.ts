import { expect, test } from 'bun:test';
import { chromium } from '@playwright/test';
import { renderPost } from './pages';
import post from './fixtures/theme-toggle/post.json';

const viewport = { width: 900, height: 1000 };
const prose = 'The article body must be readable with background graphics off.';

test.each(['light', 'dark'])('printed blog prose has dark ink on white in %s mode', async (theme) => {
    const { outputs } = await Bun.build({ entrypoints: [`${import.meta.dir}/../blog.css`] });
    const css = await outputs[0]!.text();
    const html = await renderPost([{ ...post, content: `<p>${prose}</p>` }], 0);
    const server = Bun.serve({
        port: 0,
        routes: {
            '/blog.css': new Response(css, { headers: { 'content-type': 'text/css' } }),
            [`/blog/${post.id}`]: new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } }),
        },
        fetch: () => new Response(null, { status: 404 }),
    });
    try {
        const browser = await chromium.launch();
        try {
            const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
            await page.route('https://**/*', route => route.abort());
            await page.addInitScript(theme => localStorage.setItem('portfolio-theme', theme), theme);
            await page.goto(new URL(`/blog/${post.id}`, server.url).href);
            expect(await page.locator('body').evaluate(el => el.classList.contains('dark-mode'))).toBe(theme === 'dark');
            await page.emulateMedia({ media: 'print' });
            const paragraph = page.locator('.article-body p');
            expect(await paragraph.textContent()).toBe(prose);
            const box = (await paragraph.boundingBox())!;
            const pdf = await page.pdf({ width: `${viewport.width}px`, height: `${viewport.height}px` });

            // At 96 DPI the marginless PDF matches the viewport, so crop to the prose, not the header or borders.
            const ppm = Bun.which('pdftoppm');
            if (!ppm) throw new Error('The print regression test requires pdftoppm (Poppler).');
            const result = Bun.spawnSync({
                cmd: [
                    ppm, '-f', '1', '-l', '1', '-r', '96', '-gray', '-singlefile',
                    '-x', String(Math.ceil(box.x)), '-y', String(Math.ceil(box.y)),
                    '-W', String(Math.floor(box.width) - 1), '-H', String(Math.floor(box.height) - 1), '-',
                ],
                stdin: pdf,
            });
            if (result.exitCode !== 0) throw new Error(result.stderr.toString());
            const header = /^P5\n\d+ \d+\n255\n/.exec(result.stdout.subarray(0, 64).toString());
            expect(header).not.toBeNull();
            const pixels = result.stdout.subarray(header![0].length);
            expect(pixels.filter(pixel => pixel < 96).length).toBeGreaterThan(100);
            expect(pixels.filter(pixel => pixel === 255).length).toBeGreaterThan(pixels.length / 2);
        } finally {
            await browser.close();
        }
    } finally {
        server.stop(true);
    }
}, 30_000);
