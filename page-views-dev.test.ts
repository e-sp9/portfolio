import { afterAll, beforeAll, expect, test } from 'bun:test';
import { answerViewsWithoutD1 } from './page-views-api';
import worker from './worker';

// /api/views on the dev server (index.ts), which has no D1: it refuses and answers as the Worker
// does without its binding. Served here on a free port, so no other checkout's server answers.

let server: ReturnType<typeof Bun.serve>;

beforeAll(() => {
    server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        development: false,
        routes: { '/api/views': answerViewsWithoutD1 },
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

const dev = async (query: string, method = 'GET') => answer(await fetch(new URL(`/api/views${query}`, server.url), { method }));
// The Worker without VIEWS_DB, for the same request
const live = async (query: string, method = 'GET') => answer(await worker.fetch(new Request(`https://e-sp9.dev/api/views${query}`, { method }), {
    ASSETS: { fetch: async () => { throw new Error('/api/views is answered by the Worker'); } },
}, { waitUntil() { } }));

test('index.ts serves /api/views with the handler tested here', async () => {
    const source = await Bun.file(new URL('./index.ts', import.meta.url)).text();
    expect(source).toContain('import { answerViewsWithoutD1 } from "./page-views-api";');
    expect(source).toMatch(/"\/api\/views": answerViewsWithoutD1,/);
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

test('a method other than GET answers 405 with Allow: GET', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']) {
        const expected = { status: 405, allow: 'GET', cache: 'no-store', type: null, body: null };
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
        ['?paths=/blog/a,/blog/b', 'POST', { ...base, status: 405, allow: 'GET', type: null, body: null }],
    ] as const) {
        expect(await dev(query, method)).toEqual(expected);
        expect(await live(query, method)).toEqual(expected);
    }
});
