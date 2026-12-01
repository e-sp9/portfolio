import { afterAll, beforeAll, expect, test } from 'bun:test';
import { startDevServer, type DevServer } from '../dev-server';
import { SEED } from './seed';

let server: DevServer;
beforeAll(async () => {
    server = await startDevServer(['bun', '--preload', './cms/mock-dev-cms.ts', './index.ts'], 3202);
}, 20_000);
afterAll(async () => {
    await server?.stop();
});

const work = SEED.works[0]!;
const casePath = `/work/${work.slug}`;
test.each([
    ['/work', `href="${casePath}"`],
    [casePath, `<h1 class="sheet-title">${work.title}</h1>`],
    ['/sitemap.xml', `<loc>https://esp-9.dev${casePath}</loc>`],
    ['/llms.txt', `https://esp-9.dev${casePath}`],
])('serves %s with work content when the profile API is down', async (path, content) => {
    const response = await fetch(server.url + path);
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(body).toContain(content);
});
