import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chromium, type Browser } from '@playwright/test';
import post from './blog/fixtures/theme-toggle/post.json';
import { blogFiles } from './blog/site';
import { SEED } from './cms/seed';
import hire from './hire.html';
import home from './index.html';
import omnis from './omnis.html';
import { serveNotFound, serveNotFoundStyles } from './not-found/page';
import things from './things.html';
import { workResponse } from './work/site';

const blog = blogFiles([post]);

async function serveBlog(request: Request) {
    const path = new URL(request.url).pathname.slice(1);
    const file = path.endsWith('.css') ? path : `${path}.html`;
    const body = await blog.get(file)?.();
    return new Response(body, {
        status: body ? 200 : 404,
        headers: { 'Content-Type': path.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8' },
    });
}

function serveWork(request: Request) {
    return workResponse(request, async () => SEED.works);
}

const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    development: false,
    routes: {
        '/': home,
        '/things': things,
        '/hire': hire,
        '/omnis': omnis,
        '/blog': serveBlog,
        [`/blog/${post.id}`]: serveBlog,
        '/blog.css': serveBlog,
        '/work': serveWork,
        '/work/staffing-db': serveWork,
        '/work.css': serveWork,
        '/404': serveNotFound,
        '/not-found.css': serveNotFoundStyles,
    },
    fetch: () => new Response(null, { status: 404 }),
});

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch(); });
afterAll(async () => {
    server.stop(true);
    await browser?.close();
});

const paths = ['/', '/things', '/hire', '/omnis', '/blog', `/blog/${post.id}`, '/work', '/work/staffing-db', '/404'];

test.each(paths)('%s tabs through the header links from left to right, then the theme switch', async path => {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    try {
        await page.route('https://**/*', route => route.abort());
        await page.goto(new URL(path, server.url).href);
        const links = await page.locator('#exp-header nav a').all();
        expect(links).toHaveLength(2);
        for (const width of [375, 1280]) {
            await page.setViewportSize({ width, height: 800 });
            await links[0]!.focus();
            let right = await links[0]!.evaluate(el => el.getBoundingClientRect().right);
            for (const control of [links[1]!, page.locator('#theme-toggle')]) {
                await page.keyboard.press('Tab');
                expect(await control.evaluate(el => el === document.activeElement)).toBe(true);
                const box = (await control.boundingBox())!;
                expect(box.x).toBeGreaterThan(right);
                right = box.x + box.width;
            }
        }
    } finally {
        await page.close();
    }
});

for (const path of paths) {
    test.each(['light', 'dark'] as const)(`${path} keeps its shell at 768px and 769px in %s mode`, async theme => {
        const page = await browser.newPage({ viewport: { width: 768, height: 900 }, reducedMotion: 'reduce' });
        try {
            await page.route('https://**/*', route => route.abort());
            await page.addInitScript(theme => localStorage.setItem('portfolio-theme', theme), theme);
            const response = await page.goto(new URL(path, server.url).href);
            expect(response?.status()).toBe(path === '/404' ? 404 : 200);
            const isHome = path === '/';

            for (const width of [768, 769]) {
                await page.setViewportSize({ width, height: 900 });
                const shell = await page.evaluate(() => {
                    const style = (selector: string, pseudo?: string) =>
                        getComputedStyle(document.querySelector(selector)!, pseudo);
                    const header = style('#exp-header');
                    const footer = style('#exp-footer');
                    const target = style('#theme-toggle', '::after');
                    const overlay = document.querySelector('#overlay');
                    return {
                        mobile: matchMedia('(max-width: 768px)').matches,
                        dark: document.body.classList.contains('dark-mode'),
                        header: {
                            position: header.position,
                            height: header.height,
                            top: header.top,
                            zIndex: header.zIndex,
                            solid: header.backgroundColor === getComputedStyle(document.body).backgroundColor,
                            gradient: header.backgroundImage.startsWith('linear-gradient('),
                        },
                        grain: {
                            position: style('.paper-grain').position,
                            tile: style('.paper-grain').backgroundImage,
                            opacity: style('.paper-grain').opacity,
                            pointerEvents: style('.paper-grain').pointerEvents,
                            photo: overlay && style('.photo-ground', '::before').mixBlendMode,
                        },
                        overlay: overlay && getComputedStyle(overlay).position,
                        footer: {
                            position: footer.position,
                            direction: footer.flexDirection,
                            justify: footer.justifyContent,
                            padding: footer.padding,
                            gap: footer.gap,
                        },
                        target: { height: target.height, width: parseFloat(target.width) },
                    };
                });

                const mobile = width === 768;
                expect(shell.mobile).toBe(mobile);
                expect(shell.dark).toBe(theme === 'dark');
                expect(shell.header).toEqual({
                    position: 'fixed',
                    height: mobile ? '64px' : '88px',
                    top: '0px',
                    zIndex: mobile ? '100' : '10',
                    solid: true,
                    gradient: false,
                });
                expect(shell.grain).toEqual({
                    position: 'fixed',
                    tile: expect.stringContaining('/silver.png'),
                    opacity: '0.043',
                    pointerEvents: 'none',
                    photo: isHome ? 'overlay' : null,
                });
                expect(shell.overlay).toBe(isHome ? (mobile ? 'relative' : 'fixed') : null);
                expect(shell.footer).toEqual({
                    position: isHome && !mobile ? 'fixed' : 'static',
                    direction: mobile ? 'column' : 'row',
                    justify: mobile ? 'center' : 'space-between',
                    padding: mobile ? '16px' : '0px',
                    gap: mobile ? '4px' : 'normal',
                });
                if (mobile) {
                    expect(shell.target.height).toBe('44px');
                    expect(shell.target.width).toBeGreaterThanOrEqual(44);
                } else {
                    expect(shell.target.height).toBe('auto');
                }
            }

            if (!isHome) {
                await page.emulateMedia({ media: 'print' });
                const print = await page.evaluate(() => {
                    const style = (selector: string) => getComputedStyle(document.querySelector(selector)!);
                    return {
                        header: style('#exp-header').position,
                        grain: style('.paper-grain').display,
                    };
                });
                expect(print).toEqual({ header: 'static', grain: 'none' });
            }
        } finally {
            await page.close();
        }
    }, 20_000);
}
