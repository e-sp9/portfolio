import { expect, test } from 'bun:test';
import { chromium } from '@playwright/test';
import { instrumentHomeScript, startHomeTestServer } from './home-test-server';

const probe = `window.contactShadow = () => {
    const base = shown?.root.getObjectByName('base_r');
    const shadow = base?.children.find(child => child.material?.isShaderMaterial);
    if (!shadow) return null;
    const { polygonOffset, polygonOffsetFactor, polygonOffsetUnits } = shadow.material;
    return { polygonOffset, polygonOffsetFactor, polygonOffsetUnits };
};
function handleResize() {`;

test('the OMNIS contact shadow is depth-biased behind the coplanar bases', async () => {
    const server = startHomeTestServer();
    try {
        const browser = await chromium.launch({
            args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
        });
        try {
            const page = await browser.newPage({ reducedMotion: 'reduce' });
            await page.route(url => url.origin !== server.url.origin, route => route.abort());
            await instrumentHomeScript(page, server.url.origin, script =>
                script.replace('function handleResize() {', probe));
            await page.goto(server.url.href);
            await page.locator('#loader.hidden').waitFor({ state: 'attached' });
            const material = await page.evaluate(() =>
                (window as unknown as { contactShadow: () => unknown }).contactShadow());
            expect(material).toEqual({ polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
        } finally {
            await browser.close();
        }
    } finally {
        await server.stop(true);
    }
}, 30_000);
