import { expect, test } from 'bun:test';
import { pageviewPath, validateBeaconBody } from './analytics';
import worker from './worker';

test('beacon validator accepts only allowlisted events and paths', () => {
    expect(validateBeaconBody({ event: 'contact_click_x', page: '/hire' })).toEqual({ event: 'contact_click_x', page: '/hire' });
    for (const [page, normalized] of [['/', '/'], ['/index.html', '/'], ['/hire.html', '/hire']] as const) {
        expect(validateBeaconBody({ event: 'contact_click_x', page })).toEqual({ event: 'contact_click_x', page: normalized });
    }
    for (const body of [null, {}, { event: 'evil', page: '/' }, ...['https://evil.test', '//evil.test', '/?secret=x', '/#secret', '/\\evil'].map(page => ({ event: 'contact_click_x', page }))]) {
        expect(validateBeaconBody(body)).toBeNull();
    }
});

test('blog article paths normalize aliases and reject other paths', () => {
    const path = '/blog/aZ_09-id';
    for (const alias of [path, `${path}/`, `${path}.html`, `${path}.html/`]) {
        expect(pageviewPath(alias)).toBe(path);
    }
    for (const invalid of ['', '/', '/index.html', '/hire', '/work/staffing-db', '/blog', '/blog/page/2',
        '/blog/alice@example', '/blog/a.b', '/blog/a%20b', '/blog/id/extra', '/blog/a?x=1', '/blog/a\n']) {
        expect(pageviewPath(invalid)).toBeNull();
    }
});

test.each([
    ['esp-9.dev', 'e-sp9.dev'],
    ['ESP-9.DEV', 'e-sp9.dev'],
    ['www.esp-9.dev', 'e-sp9.dev'],
    ['www.e-sp9.dev', 'e-sp9.dev'],
    ['WWW.E-SP9.DEV', 'e-sp9.dev'],
    ['other.example', 'e-sp9.dev'],
])('%s redirects to %s with path and query before serving assets', async (host, destination) => {
    const pathAndQuery = '/blog/a%20b?x=1&y=%2F';
    const response = await worker.fetch(new Request(`https://${host}${pathAndQuery}`), {
        ASSETS: { fetch: async () => { throw new Error('must not fetch'); } },
        }, { waitUntil() { throw new Error('must not schedule'); } });
    expect(response.status).toBe(301);
    expect(response.headers.get('Location')).toBe(`https://${destination}${pathAndQuery}`);
});

const neverServed = {
    ASSETS: { fetch: async () => { throw new Error('must not fetch'); } },
};
const neverScheduled = { waitUntil() { throw new Error('must not schedule'); } };

test('the old domain redirects every path to e-sp9.dev with a 301 in one hop, over https and without a port', async () => {
    for (const [from, to] of [
        ['https://esp-9.dev/', 'https://e-sp9.dev/'],
        ['https://esp-9.dev/blog/abc123?via=x&utm_source=chatgpt', 'https://e-sp9.dev/blog/abc123?via=x&utm_source=chatgpt'],
        ['https://www.esp-9.dev/work/case-1', 'https://e-sp9.dev/work/case-1'],
        ['http://esp-9.dev/hire', 'https://e-sp9.dev/hire'],
        ['http://www.e-sp9.dev/things?a=1', 'https://e-sp9.dev/things?a=1'],
        ['https://esp-9.dev:8443/robots.txt', 'https://e-sp9.dev/robots.txt'],
        ['https://esp-9.dev/no/such/page', 'https://e-sp9.dev/no/such/page'],
        // An empty query is left out
        ['https://esp-9.dev/hire?', 'https://e-sp9.dev/hire'],
    ]) {
        const response = await worker.fetch(new Request(from!), neverServed, neverScheduled);
        expect([from, response.status, response.headers.get('Location')]).toEqual([from, 301, to]);
    }
    // Beacon endpoints use the canonical host too.
    const beacon = await worker.fetch(new Request('https://esp-9.dev/api/event', {
        method: 'POST', headers: { Origin: 'https://esp-9.dev' }, body: JSON.stringify({ event: 'contact_click_x', page: '/' }),
    }), neverServed, neverScheduled);
    expect([beacon.status, beacon.headers.get('Location')]).toEqual([301, 'https://e-sp9.dev/api/event']);
});

test('e-sp9.dev itself is served whatever its scheme and port: only the other hosts are brought to https', async () => {
    for (const url of ['https://e-sp9.dev/hire', 'http://e-sp9.dev/hire', 'https://e-sp9.dev:8443/hire?']) {
        const asked: string[] = [];
        const response = await worker.fetch(new Request(url), {
            ASSETS: { fetch: async (request: Request) => { asked.push(request.url); return new Response('page', { headers: { 'Content-Type': 'text/plain' } }); } },
        }, { waitUntil() {} });
        expect([response.status, await response.text(), asked]).toEqual([200, 'page', [url]]);
    }
});

test('Wrangler registers all four custom domains: e-sp9.dev is served, every other host redirects to it', async () => {
    const config = Bun.JSONC.parse(await Bun.file(new URL('./wrangler.jsonc', import.meta.url)).text()) as {
        routes: { pattern: string; custom_domain: boolean }[];
        assets: { run_worker_first?: boolean };
    };
    expect(config.routes.toSorted((a, b) => a.pattern.localeCompare(b.pattern))).toEqual([
        { pattern: 'e-sp9.dev', custom_domain: true },
        { pattern: 'esp-9.dev', custom_domain: true },
        { pattern: 'www.e-sp9.dev', custom_domain: true },
        { pattern: 'www.esp-9.dev', custom_domain: true },
    ]);
    // Without it, assets would be served on the other hosts without the redirect
    expect(config.assets.run_worker_first).toBe(true);
    for (const { pattern } of config.routes) {
        const response = await worker.fetch(new Request(`https://${pattern}/hire?x=1`), {
            ASSETS: { fetch: async () => new Response('page', { headers: { 'Content-Type': 'text/html' } }) },
        }, { waitUntil() {} });
        if (pattern === 'e-sp9.dev') expect(await response.text()).toBe('page');
        else expect([pattern, response.status, response.headers.get('Location')]).toEqual([pattern, 301, 'https://e-sp9.dev/hire?x=1']);
    }
});
