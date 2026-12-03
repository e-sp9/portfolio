import { expect, test } from 'bun:test';
import { chromium } from '@playwright/test';
import { renderIndex, renderPost } from './pages';
import post from './fixtures/theme-toggle/post.json';

const viewport = { width: 900, height: 1000 };
const prose = 'The article body must be readable with background graphics off.';
const continued = 'The article continues with readable text on the second printed page.';

function poppler(command: 'pdftotext' | 'pdftoppm', args: string[], pdf: Uint8Array) {
    const tool = Bun.which(command);
    if (!tool) throw new Error(`The print regression test requires ${command} (Poppler).`);
    const result = Bun.spawnSync({ cmd: [tool, ...args], stdin: pdf });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout;
}

function expectDarkProse(pdf: Uint8Array, page: number, dpi: number, box: { x: number; y: number; width: number; height: number }) {
    const pixelsWithHeader = poppler('pdftoppm', [
        '-f', String(page), '-l', String(page), '-r', String(dpi), '-gray', '-singlefile',
        '-x', String(Math.ceil(box.x)), '-y', String(Math.ceil(box.y)),
        '-W', String(Math.floor(box.width) - 1), '-H', String(Math.floor(box.height) - 1), '-',
    ], pdf);
    const header = /^P5\n\d+ \d+\n255\n/.exec(pixelsWithHeader.subarray(0, 64).toString());
    expect(header).not.toBeNull();
    const pixels = pixelsWithHeader.subarray(header![0].length);
    expect(pixels.filter(pixel => pixel < 96).length).toBeGreaterThan(100);
    expect(pixels.filter(pixel => pixel === 255).length).toBeGreaterThan(pixels.length / 2);
}

test.each(['light', 'dark'])('printed blog prose is readable on the first and continued pages in %s mode', async (theme) => {
    const { outputs } = await Bun.build({ entrypoints: [`${import.meta.dir}/../blog.css`] });
    const css = await outputs[0]!.text();
    const lines = Array.from({ length: 85 }, () => continued).join('<br>');
    const html = await renderPost([{ ...post, content: `<p>${prose}</p><p>${lines}</p>` }], 0);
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
            const paragraph = page.locator('.article-body p').first();
            expect(await paragraph.textContent()).toBe(prose);
            const box = (await paragraph.boundingBox())!;
            const pdf = await page.pdf({ width: `${viewport.width}px`, height: `${viewport.height}px` });

            // At 96 DPI the marginless PDF matches the viewport, so crop to the prose, not the header or borders.
            expectDarkProse(pdf, 1, 96, box);

            const a4 = await page.pdf({
                format: 'A4',
                margin: { top: '0.4in', right: '0.4in', bottom: '0.4in', left: '0.4in' },
            });
            const pages = poppler('pdftotext', ['-bbox-layout', '-', '-'], a4).toString().split(/<page\b[^>]*>/).slice(1);
            expect(pages.length).toBeGreaterThanOrEqual(2);
            const firstBodyLine = [...pages[1]!.matchAll(/<line\b[^>]*>[\s\S]*?<\/line>/g)]
                .find(([line]) => line.includes('>continues</word>'));
            expect(firstBodyLine).toBeDefined();
            const bounds = /yMin="([\d.]+)"[^>]*yMax="([\d.]+)"/.exec(firstBodyLine![0]);
            expect(bounds).not.toBeNull();
            const scale = 144 / 72;
            const y = Number(bounds![1]) * scale;
            // Check the centre of the line, away from the header's own text at either edge.
            expectDarkProse(a4, 2, 144, { x: 180 * scale, y, width: 240 * scale, height: Number(bounds![2]) * scale - y });
            expect(pages.map(page => page.includes('>HOME</word>'))).toEqual([true, ...pages.slice(1).map(() => false)]);
        } finally {
            await browser.close();
        }
    } finally {
        server.stop(true);
    }
}, 30_000);

test.each(['light', 'dark'])('wide blog tables retain the last columns on A4 portrait in %s mode', async (theme) => {
    const { outputs } = await Bun.build({ entrypoints: [`${import.meta.dir}/../blog.css`] });
    const css = await outputs[0]!.text();
    const content = await Bun.file(`${import.meta.dir}/fixtures/wide-print-table.html`).text()
        + await Bun.file(`${import.meta.dir}/fixtures/three-column-print-table.html`).text();
    const html = await renderPost([{ ...post, content }], 0);
    const origin = 'http://blog.test';
    const articleUrl = `${origin}/blog/${post.id}`;
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
        await page.route('**/*', route => {
            const url = route.request().url();
            if (url === articleUrl) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
            if (url === `${origin}/blog.css`) return route.fulfill({ contentType: 'text/css', body: css });
            return route.abort();
        });
        await page.addInitScript(theme => localStorage.setItem('portfolio-theme', theme), theme);
        await page.goto(articleUrl);
        expect(await page.locator('body').evaluate(el => el.classList.contains('dark-mode'))).toBe(theme === 'dark');

        const pdf = await page.pdf({
            format: 'A4',
            margin: { top: '0.4in', right: '0.4in', bottom: '0.4in', left: '0.4in' },
        });
        const words = poppler('pdftotext', ['-layout', '-', '-'], pdf).toString().split(/\s+/);
        const lastColumns = ['destination', 'status', 'Archive', 'Verified', 'list', 'Approved'];
        expect(lastColumns.filter(word => words.includes(word))).toEqual(lastColumns);
    } finally {
        await browser.close();
    }
}, 30_000);

test('printed tables keep natural column widths below four columns and share the A4 width from four', async () => {
    const { outputs } = await Bun.build({ entrypoints: [`${import.meta.dir}/../blog.css`] });
    const css = await outputs[0]!.text();
    const sentence = 'This cell holds a sentence too long for one line of the printed page.';
    const content = [
        '<table><tr><th>#</th><th>Name</th><th>Memo</th></tr><tr><td>1</td><td>GBC</td><td>The memo column is the widest of the three.</td></tr></table>',
        `<table><tr><th>Environment</th><th>Preparation</th><th>Requirements</th></tr><tr><td>${sentence}</td><td>${sentence}</td><td>${sentence}</td></tr></table>`,
        await Bun.file(`${import.meta.dir}/fixtures/three-column-print-table.html`).text(),
        '<table><tr><th>Browser environment</th><th>Content preparation</th><th>Compatibility requirements</th><th>Result status</th></tr>'
            + '<tr><td>Chromium desktop</td><td>Render the article from the local fixture.</td><td>Portrait paper with background graphics off</td><td>Verified</td></tr></table>',
        await Bun.file(`${import.meta.dir}/fixtures/wide-print-table.html`).text(),
    ].join('');
    const html = await renderPost([{ ...post, content }], 0);
    const origin = 'http://blog.test';
    const articleUrl = `${origin}/blog/${post.id}`;
    const browser = await chromium.launch();
    try {
        // A4 portrait is 794px wide: less margins of 0.4in, as Chrome's print dialog sets, and with none.
        for (const width of [717, 794]) {
            const page = await browser.newPage({ viewport: { width, height: 1000 } });
            await page.route('**/*', route => {
                const url = route.request().url();
                if (url === articleUrl) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
                if (url === `${origin}/blog.css`) return route.fulfill({ contentType: 'text/css', body: css });
                return route.abort();
            });
            await page.emulateMedia({ media: 'print' });
            await page.goto(articleUrl);
            const tables = await page.locator('.article-body table').evaluateAll((tables: HTMLTableElement[]) => tables.map(table => {
                const cells = Array.from(table.rows[0]!.cells);
                return {
                    layout: getComputedStyle(table).tableLayout,
                    widths: cells.map(cell => cell.getBoundingClientRect().width),
                    padding: cells.map(cell => getComputedStyle(cell).paddingLeft),
                    overflow: table.getBoundingClientRect().right - table.closest('.article-body')!.getBoundingClientRect().right,
                };
            }));
            expect(tables.map(table => table.layout)).toEqual(['auto', 'auto', 'auto', 'fixed', 'fixed']);

            const [numbered, prose, long, four, six] = tables;
            const [number, , memo] = numbered!.widths;
            expect(number! * 4).toBeLessThan(memo!);
            for (const table of [numbered!, prose!, long!]) expect(new Set(table.padding)).toEqual(new Set(['12px']));
            for (const table of [four!, six!]) {
                expect(Math.max(...table.widths) - Math.min(...table.widths)).toBeLessThan(1);
                expect(new Set(table.padding)).toEqual(new Set(['3px']));
            }
            for (const table of tables) expect(table.overflow).toBeLessThanOrEqual(0.5);
            await page.close();
        }
    } finally {
        await browser.close();
    }
}, 30_000);

function darkPixels(pdf: Uint8Array, page: number) {
    const raster = poppler('pdftoppm', ['-f', String(page), '-l', String(page), '-r', '96', '-gray', '-singlefile', '-'], pdf);
    const header = /^P5\n(\d+) (\d+)\n255\n/.exec(raster.subarray(0, 64).toString());
    if (!header) throw new Error(`No grayscale raster for PDF page ${page}`);
    const width = Number(header[1]);
    const pixels = raster.subarray(header[0].length);
    expect(pixels.length).toBe(width * Number(header[2]));
    return pixels.subarray(page === 1 ? 100 * width : 0).filter(pixel => pixel < 96).length;
}

test.each(['light', 'dark'])('printed blog index cards appear immediately on load in %s mode while keeping screen entrance', async (theme) => {
    const { outputs } = await Bun.build({ entrypoints: [`${import.meta.dir}/../blog.css`] });
    const css = await outputs[0]!.text();
    const posts = Array.from({ length: 10 }, (_, index) => ({
        ...post,
        id: `post-${index + 1}`,
        title: `Blog index card ${index + 1} for immediate print verification`,
        description: `Summary paragraph for card ${index + 1} so each printed card carries visible dark text.`,
    }));
    const html = renderIndex(posts);
    const origin = 'http://blog.test';
    const indexUrl = `${origin}/blog`;
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        await page.route('**/*', route => {
            const url = route.request().url();
            if (url === indexUrl) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
            if (url === `${origin}/blog.css`) return route.fulfill({ contentType: 'text/css', body: css });
            return route.abort();
        });
        await page.addInitScript(theme => localStorage.setItem('portfolio-theme', theme), theme);
        await page.goto(indexUrl);
        const pdf = await page.pdf({
            format: 'A4',
            margin: { top: '0.4in', right: '0.4in', bottom: '0.4in', left: '0.4in' },
        });

        expect(await page.locator('body').evaluate(el => el.classList.contains('dark-mode'))).toBe(theme === 'dark');
        const screenAnimations = await page.locator('.post').evaluateAll(els => els.map(el => getComputedStyle(el).animationName));
        expect(screenAnimations).toHaveLength(10);
        expect(new Set(screenAnimations)).toEqual(new Set(['fadeSlideIn']));

        expect(darkPixels(pdf, 1)).toBeGreaterThan(2000);
        expect(darkPixels(pdf, 2)).toBeGreaterThan(2000);

        await page.emulateMedia({ media: 'print' });
        const printStyles = await page.locator('.post').evaluateAll(els => els.map(el => ({
            animationName: getComputedStyle(el).animationName,
            opacity: getComputedStyle(el).opacity,
        })));
        expect(printStyles.every(style => style.animationName === 'none' && style.opacity === '1')).toBe(true);
    } finally {
        await browser.close();
    }
}, 30_000);
