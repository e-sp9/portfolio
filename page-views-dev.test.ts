import { afterAll, beforeAll, expect, test } from 'bun:test';
import { answerEvent, answerViews } from './analytics-api';
import worker from './worker';

// The analytics endpoints on the dev server (index.ts), which has no D1: it answers as the Worker
// does without its binding. Served here on a free port, so no other checkout's server answers.

let server: ReturnType<typeof Bun.serve>;

beforeAll(() => {
    server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        development: false,
        routes: {
            '/api/views': request => answerViews(request),
            '/api/event': request => answerEvent(request),
        },
        fetch: () => new Response(null, { status: 404 }),
    });
});

afterAll(() => server?.stop(true));

async function answer(response: Response) {
    const text = await response.text();
    return {
        status: response.status,
        allow: response.headers.get('Allow'),
        cache: response.headers.get('Cache-Control'),
        type: response.headers.get('Content-Type'),
        body: text ? JSON.parse(text) : null,
    };
}

const dev = async (query: string, method = 'GET') => devAnswer(`/api/views${query}`, { method });
const devAnswer = async (path: string, init: RequestInit) => answer(await fetch(new URL(path, server.url), init));
// The Worker without VIEWS_DB, for the same request
const live = async (query: string, method = 'GET') => workerAnswer(`/api/views${query}`, { method });
const workerAnswer = async (path: string, init: RequestInit) => answer(await worker.fetch(
    new Request(new URL(path, 'https://e-sp9.dev'), init),
    { ASSETS: { fetch: async () => { throw new Error('analytics endpoints are answered by the Worker'); } } },
    { waitUntil() { throw new Error('no D1 binding'); } },
));

test('index.ts uses both analytics handlers tested here', async () => {
    const source = await Bun.file(new URL('./index.ts', import.meta.url)).text();
    expect(source).toContain('import { answerEvent, answerViews } from "./analytics-api";');
    expect(source).toContain('"/api/views": (request) => answerViews(request),');
    expect(source).toContain('"/api/event": (request) => answerEvent(request),');
});

test('a blog post answers 200 with views: null, at its normalized path', async () => {
    for (const query of ['?path=/blog/abc', '?path=/blog/abc.html', '?path=/blog/abc/', '?path=%2Fblog%2Fabc', '?path=/blog/abc&x=1']) {
        const expected = { status: 200, allow: null, cache: 'no-store', type: 'application/json; charset=utf-8', body: { path: '/blog/abc', views: null } };
        expect([query, await dev(query)]).toEqual([query, expected]);
        expect([query, await live(query)]).toEqual([query, expected]);
    }
});

test('any other path answers 400 invalid_path', async () => {
    for (const query of ['', '?path=', '?other=/blog/abc', '?path=/', '?path=/index.html', '?path=/blog', '?path=/blog/', '?path=/blog/page/2',
        '?path=/work', '?path=/work/staffing-db', '?path=/things', '?path=/hire', '?path=/404', '?path=/foo.php', '?path=/blog%0A',
        '?path=/blog/abc%00', '?path=https://e-sp9.dev/blog/abc', '?path=//evil.example/blog/abc', `?path=/blog/${'a'.repeat(251)}`]) {
        const expected = { status: 400, allow: null, cache: 'no-store', type: 'application/json; charset=utf-8', body: { error: 'invalid_path' } };
        expect([query, await dev(query)]).toEqual([query, expected]);
        expect([query, await live(query)]).toEqual([query, expected]);
    }
});

test('a view request other than GET or POST answers 405', async () => {
    for (const method of ['PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']) {
        const expected = { status: 405, allow: 'GET, POST', cache: 'no-store', type: null, body: null };
        expect([method, await dev('?path=/blog/abc', method)]).toEqual([method, expected]);
        expect([method, await live('?path=/blog/abc', method)]).toEqual([method, expected]);
    }
});

test('the dev server and Worker give the same batch answers without D1', async () => {
    const base = { allow: null, cache: 'no-store', type: 'application/json; charset=utf-8' };
    for (const [query, method, expected] of [
        ['?paths=/blog/b.html,/blog/a/,/blog/a', 'GET', { ...base, status: 200, body: { views: { '/blog/a': null, '/blog/b': null } } }],
        ['?paths=/blog/a,', 'GET', { ...base, status: 400, body: { error: 'invalid_path' } }],
        ['?paths=/blog/a&path=/blog/b', 'GET', { ...base, status: 400, body: { error: 'invalid_path' } }],
    ] as const) {
        expect(await dev(query, method)).toEqual(expected);
        expect(await live(query, method)).toEqual(expected);
    }
});

test('the dev server and Worker acknowledge both kinds of beacon without D1', async () => {
    const expected = { status: 204, allow: null, cache: 'no-store', type: null, body: null };
    for (const [path, body] of [
        ['/api/views', { path: '/blog/a' }],
        ['/api/event', { event: 'contact_click_x', page: '/' }],
    ] as const) {
        const init = { method: 'POST', headers: { 'Sec-Fetch-Site': 'same-origin' }, body: JSON.stringify(body) };
        expect(await devAnswer(path, init)).toEqual(expected);
        expect(await workerAnswer(path, init)).toEqual(expected);
    }
    const rejected = { ...expected, status: 405, allow: 'POST' };
    expect(await devAnswer('/api/event', { method: 'GET' })).toEqual(rejected);
    expect(await workerAnswer('/api/event', { method: 'GET' })).toEqual(rejected);
});
