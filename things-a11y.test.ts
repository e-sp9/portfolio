import { expect, test } from 'bun:test';
import { chromium } from '@playwright/test';
import { startHomeTestServer } from './home-test-server';
import { THINGS } from './things';

const PORT = 3196;
const ORIGIN = `http://localhost:${PORT}`;

async function waitForServer() {
    for (let i = 0; i < 100; i++) {
        try {
            if ((await fetch(ORIGIN)).ok) return;
        } catch {}
        await Bun.sleep(100);
    }
    throw new Error('dev server did not start');
}

test('/things exposes photo alt text and gives each card one link and one Tab stop', async () => {
    const server = Bun.spawn(['bun', './index.ts'], {
        cwd: import.meta.dir,
        env: { ...process.env, PORT: String(PORT) },
        stdout: 'ignore',
        stderr: 'ignore',
    });
    const browser = await chromium.launch({ args: ['--no-sandbox'] });
    try {
        await waitForServer();
        for (const [width, height] of [[390, 844], [1440, 900]] as const) {
            const context = await browser.newContext({ viewport: { width, height } });
            // Product sites are external: answer them locally so the photo click is checked offline.
            await context.route(url => url.origin !== ORIGIN, route =>
                route.fulfill({ contentType: 'text/html', body: '<title>stub</title>' }));
            const page = await context.newPage();
            await page.goto(`${ORIGIN}/things`);
            const cards = page.locator('#things-grid .thing');
            await cards.last().waitFor();
            expect(await cards.count()).toBe(THINGS.length);

            const headerLanguages = await page.locator('#exp-header .exp-label, #exp-header .exp-type, #exp-header .exp-btn, .things-head h1, .things-sub .dx, #things-count')
                .evaluateAll(labels => labels.map(label => label.closest('[lang]')?.getAttribute('lang')));
            expect(headerLanguages).toEqual(Array(8).fill('en'));

            const noteLanguages = await cards.locator('.thing-note')
                .evaluateAll(notes => notes.map(note => note.closest('[lang]')?.getAttribute('lang')));
            expect(noteLanguages).toEqual(THINGS.map(() => 'ja'));

            const imageLoading = await cards.locator('.thing-photo img').evaluateAll(images => images.map(img => ({
                loading: img.getAttribute('loading'),
                priority: img.getAttribute('fetchpriority'),
            })));
            expect(imageLoading).toEqual(THINGS.map((_, i) => ({
                loading: i < 6 ? null : 'lazy',
                priority: i === 0 ? 'high' : null,
            })));

            for (const [i, thing] of THINGS.entries()) {
                const card = cards.nth(i);
                expect(await card.getByRole('img', { name: thing.alt ?? thing.name, exact: true }).count()).toBe(1);
                expect(await card.locator('.thing-photo img').evaluate(img => img.closest('[lang]')?.getAttribute('lang'))).toBe('en');
                const links = card.getByRole('link');
                expect(await links.count()).toBe(1);
                expect(await links.getAttribute('href')).toBe(thing.link);
                expect(await links.innerText()).toBe(thing.name);
            }

            const tabStops: string[] = [];
            for (let i = 0; i < THINGS.length * 2 + 20; i++) {
                await page.keyboard.press('Tab');
                const stop = await page.evaluate(() => {
                    const el = document.activeElement;
                    return el?.closest('#things-grid') ? `${el.closest('.thing')!.querySelector('.thing-id')!.textContent} ${el.textContent!.trim()}` : null;
                });
                if (stop === tabStops[0]) break;
                if (stop) tabStops.push(stop);
            }
            expect(tabStops).toEqual(THINGS.map((thing, i) => `${String(i + 1).padStart(2, '0')}A ${thing.name}`));

            for (const i of [0, THINGS.length - 1]) {
                const photo = cards.nth(i).locator('.thing-photo');
                await photo.scrollIntoViewIfNeeded();
                // A real pointer click at the photo's centre, whatever element receives it.
                const box = (await photo.boundingBox())!;
                const [popup] = await Promise.all([
                    context.waitForEvent('page'),
                    page.mouse.click(box.x + box.width / 2, box.y + box.height / 2),
                ]);
                expect(popup.url()).toBe(THINGS[i]!.link);
                await popup.close();
            }
            await context.close();
        }
    } finally {
        await browser.close();
        server.kill();
    }
}, 60_000);

for (const [width, height] of [[390, 844], [1440, 900]] as const) {
    test(`/things exposes product link names without decorative arrows at ${width}px`, async () => {
        const server = startHomeTestServer();
        try {
            const browser = await chromium.launch();
            try {
                const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
                await page.route(url => url.origin !== server.url.origin, route => route.abort());
                await page.goto(new URL('/things', server.url).href);
                await page.locator('.thing-name').last().waitFor();

                const cdp = await page.context().newCDPSession(page);
                const { root } = await cdp.send('DOM.getDocument');
                const { nodeIds } = await cdp.send('DOM.querySelectorAll', {
                    nodeId: root.nodeId,
                    selector: '.thing-name',
                });
                const backendIds = await Promise.all(nodeIds.map(async nodeId =>
                    (await cdp.send('DOM.describeNode', { nodeId })).node.backendNodeId,
                ));

                const { nodes } = await cdp.send('Accessibility.getFullAXTree');
                const links = backendIds.map(backendId => nodes.find(node =>
                    !node.ignored && node.role?.value === 'link' && node.backendDOMNodeId === backendId,
                ));
                const names = THINGS.map(thing => thing.name);
                expect(links.map(link => link?.name?.value)).toEqual(names);

                const byId = new Map(nodes.map(node => [node.nodeId, node]));
                function exposedText(node: (typeof nodes)[number]): string[] {
                    if (!node.ignored && node.role?.value === 'StaticText') return [String(node.name?.value ?? '')];
                    return (node.childIds ?? []).flatMap(id => exposedText(byId.get(id)!));
                }
                expect(links.map(link => exposedText(link!))).toEqual(names.map(name => [name]));
            } finally {
                await browser.close();
            }
        } finally {
            await server.stop(true);
        }
    }, 30_000);
}
