import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { serveDiscovery } from '../blog/dev';
import { serveWork } from '../work/site';
import { SEED } from './seed';

const DOMAIN = 'dev-cms-fixture';
const publishedAt = '2026-11-01T00:00:00Z';
const works = (await Bun.file(`${import.meta.dir}/seed/works.json`).json())
    .map((work: object) => ({ ...work, publishedAt }));

// The requests to the server below go out unmocked; the mock answers only microCMS
const request = globalThis.fetch;
/** The microCMS APIs the server read, in order */
const read: string[] = [];
const env = { domain: process.env.MICROCMS_SERVICE_DOMAIN, key: process.env.MICROCMS_API_KEY };
let fetched: ReturnType<typeof spyOn>;
let server: ReturnType<typeof Bun.serve>;

beforeAll(() => {
    process.env.MICROCMS_SERVICE_DOMAIN = DOMAIN;
    process.env.MICROCMS_API_KEY = 'fixture-key';
    // The works and the blog answer; the profile API is down
    fetched = spyOn(globalThis, 'fetch').mockImplementation((async (input: string | URL | Request) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.origin !== `https://${DOMAIN}.microcms.io`) throw new Error(`Unexpected fetch: ${url.origin}`);
        const api = url.pathname.replace('/api/v1/', '');
        read.push(api);
        switch (api) {
            case 'works':
                return Response.json({ contents: works, totalCount: works.length });
            case 'blogs':
                return Response.json({ contents: [], totalCount: 0 });
            case 'profile':
                return new Response('Profile unavailable', { status: 503 });
            default:
                throw new Error(`Unexpected microCMS API: ${api}`);
        }
    }) as typeof fetch);
    // The dev server's routes (index.ts) on a free port the OS picks, so the requests cannot reach
    // a server another checkout left on a fixed port
    server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        routes: { '/work': serveWork, '/work/*': serveWork, '/sitemap.xml': serveDiscovery, '/llms.txt': serveDiscovery },
        fetch: () => new Response(null, { status: 404 }),
    });
});

afterAll(() => {
    server?.stop(true);
    fetched?.mockRestore();
    if (env.domain === undefined) delete process.env.MICROCMS_SERVICE_DOMAIN;
    else process.env.MICROCMS_SERVICE_DOMAIN = env.domain;
    if (env.key === undefined) delete process.env.MICROCMS_API_KEY;
    else process.env.MICROCMS_API_KEY = env.key;
});

const work = SEED.works[0]!;
const casePath = `/work/${work.slug}`;
test.each([
    ['/work', `href="${casePath}"`],
    [casePath, `<h1 class="sheet-title">${work.title}</h1>`],
    ['/sitemap.xml', `<loc>https://esp-9.dev${casePath}</loc>`],
    ['/llms.txt', `https://esp-9.dev${casePath}`],
])('serves %s with work content when the profile API is down', async (path, content) => {
    const response = await request(new URL(path, server.url));
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(body).toContain(content);
    // The routes share one read of the works, and none of them reads the profile
    expect(read.filter((api) => api === 'profile')).toHaveLength(0);
    expect(read.filter((api) => api === 'works')).toHaveLength(1);
});
