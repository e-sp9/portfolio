import { expect, test as base } from '@playwright/test';
import { startHomeTestServer } from './home-test-server';
import { MODELS } from './models';

const test = base.extend<{ home: string }>({
    home: async ({}, use) => {
        const server = startHomeTestServer();
        try {
            await use(server.url.origin);
        } finally {
            await server.stop(true);
        }
    },
    baseURL: async ({ home }, use) => use(home),
});

const initialModel = MODELS[0]!;
const initialModelPath = initialModel.path;

test('header navigation works while the first model is pending', async ({ page }) => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await page.route('**' + initialModelPath, async route => {
        await pending;
        await route.continue();
    });
    const request = page.waitForRequest('**' + initialModelPath);
    try {
        await page.goto('/', { waitUntil: 'domcontentloaded' });
        await request;
        await expect(page.locator('#loader')).toBeVisible();
        await expect(page.getByRole('status')).toHaveText('LOADING...');
        await Promise.all([
            page.waitForURL('/things', { waitUntil: 'commit' }),
            page.getByRole('link', { name: 'THINGS' }).click({ noWaitAfter: true }),
        ]);
    } finally {
        release();
    }
});

test('navigation works without JavaScript', async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    try {
        const page = await context.newPage();
        await page.goto('/');
        await expect(page.locator('#loader')).toBeHidden();
        await page.getByRole('link', { name: 'THINGS' }).click();
        await expect(page).toHaveURL('/things');
    } finally {
        await context.close();
    }
});

test('the first model can be retried without blocking the rest of the site', async ({ page }) => {
    await page.route('**' + initialModelPath, route => route.abort('failed'), { times: 1 });
    const firstFailure = page.waitForEvent('requestfailed', request => request.url().endsWith(initialModelPath));
    await page.goto('/');
    await firstFailure;

    await expect(page.locator('#loader')).toBeHidden();
    await expect(page.getByRole('status')).toHaveText('MODEL LOAD FAILED');
    const things = page.getByRole('link', { name: 'THINGS' });
    await things.click({ trial: true });
    await page.getByRole('switch', { name: 'Dark mode' }).click();
    await expect(page.getByRole('switch', { name: 'Dark mode' })).toBeChecked();

    const retry = page.getByRole('button', { name: 'Retry model load' });
    const retryResponse = page.waitForResponse(response => response.url().endsWith(initialModelPath));
    await retry.click();
    expect((await retryResponse).ok()).toBe(true);
    await expect(page.locator('#model-label')).toHaveText(initialModel.label);
    await expect(page.locator('#loader')).toBeHidden();
    await expect(retry).toBeHidden();
    await expect(page.getByRole('status')).toBeFocused();
    await things.click();
    await expect(page).toHaveURL('/things');
});

test('normal startup dismisses the loader after loading the default model', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#loader')).toBeHidden();
    await expect(page.locator('#model-label')).toHaveText(initialModel.label);
    await expect(page.getByRole('button', { name: 'Retry model load' })).toBeHidden();
    for (const id of ['model-prev', 'model-next', 'model-count']) {
        await expect(page.locator(`#${id}`)).toHaveJSProperty('hidden', true);
    }
});

for (const [deviceScaleFactor, pixelRatio] of [[1, 1], [2, 2], [3, 2]] as const) {
    test.describe(`DPR ${deviceScaleFactor}`, () => {
        test.use({ deviceScaleFactor, viewport: { width: 1000, height: 600 } });

        test('sizes the model drawing buffer at no more than 2x, including after resize', async ({ page }) => {
            await page.goto('/');
            const canvas = page.locator('#three-canvas');
            // Only the exposed photo is rendered in WebGL. Its CSS width can be fractional.
            async function expectBuffer() {
                const box = await canvas.boundingBox();
                expect(box!.width).toBeGreaterThan(0);
                expect(box!.width).toBeLessThan(page.viewportSize()!.width);
                expect(box!.height).toBeGreaterThan(0);
                expect(box!.height).toBeLessThan(page.viewportSize()!.height);
                await expect(canvas).toHaveJSProperty('width', Math.floor(box!.width * pixelRatio));
                await expect(canvas).toHaveJSProperty('height', Math.floor(box!.height * pixelRatio));
                return box!.width;
            }
            const before = await expectBuffer();
            await page.setViewportSize({ width: 1100, height: 700 });
            expect(await expectBuffer()).toBeGreaterThan(before);
        });
    });
}

test('unavailable WebGL does not block navigation', async ({ page }) => {
    await page.addInitScript(() => {
        const getContext = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...args: unknown[]) {
            if (type.startsWith('webgl')) return null;
            return Reflect.apply(getContext, this, [type, ...args]);
        };
    });
    await page.goto('/');
    await expect(page.locator('#loader')).toBeHidden();
    await expect(page.getByRole('status')).toHaveText('3D VIEW UNAVAILABLE');
    await page.getByRole('link', { name: 'THINGS' }).click();
    await expect(page).toHaveURL('/things');
});

test('the keyboard\'s own page opens from beside its kind and shows it turning', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: 'DETAILS' }).click();
    await expect(page).toHaveURL('/omnis');
    await expect(page.locator('#omnis-status')).toHaveText(initialModel.label);
    await expect(page.locator('#waitlist-email')).toBeEnabled();
});
