import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chromium, type Browser } from '@playwright/test';
import { SEED } from './cms/seed';
import hire from './hire.html';
import { workResponse } from './work/site';

const server = Bun.serve({
    port: 0,
    routes: {
        '/hire': hire,
        '/work': serveSeedWork,
        '/work/*': serveSeedWork,
        '/work.css': serveSeedWork,
    },
    fetch: () => new Response(null, { status: 404 }),
});

function serveSeedWork(request: Request) {
    return workResponse(request, async () => SEED.works);
}

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch(); });
afterAll(async () => {
    server.stop(true);
    await browser?.close();
});

function darkPixels(pdf: Uint8Array, page: number) {
    const tool = Bun.which('pdftoppm');
    if (!tool) throw new Error('The print regression test requires pdftoppm (Poppler).');
    const raster = Bun.spawnSync({
        cmd: [tool, '-f', String(page), '-l', String(page), '-r', '96', '-gray', '-singlefile', '-'],
        stdin: pdf,
    });
    if (raster.exitCode !== 0) throw new Error(raster.stderr.toString());
    const header = /^P5\n(\d+) (\d+)\n255\n/.exec(raster.stdout.subarray(0, 64).toString());
    if (!header) throw new Error(`No grayscale raster for PDF page ${page}`);
    const width = Number(header[1]);
    const pixels = raster.stdout.subarray(header[0].length);
    expect(pixels.length).toBe(width * Number(header[2]));
    // Ignore the header at the top of the first page; dark text in the body must print.
    return pixels.subarray(page === 1 ? 100 * width : 0).filter(pixel => pixel < 96).length;
}

for (const [path, pages] of [['/hire', [1]], ['/work', [1]], ['/work/staffing-db', [1, 2]]] as const) {
    test.each(['light', 'dark'] as const)(`${path} prints readable A4 pages in %s mode`, async (theme) => {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
        try {
            await page.route('https://**/*', route => route.abort());
            await page.addInitScript(theme => localStorage.setItem('portfolio-theme', theme), theme);
            const response = await page.goto(new URL(path, server.url).href);
            expect(response?.ok()).toBe(true);
            expect(await page.locator('body').evaluate(el => el.classList.contains('dark-mode'))).toBe(theme === 'dark');
            const pdf = await page.pdf({ format: 'A4' });
            for (const number of pages) {
                expect(darkPixels(pdf, number), `${path}: body ink on page ${number}`).toBeGreaterThan(500);
            }
        } finally {
            await page.close();
        }
    }, 15_000);
}
