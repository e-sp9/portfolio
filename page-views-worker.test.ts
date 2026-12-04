import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import type { D1Database } from './analytics-api';
import worker from './worker';

// Exercise the Worker over SQLite with the same schema as D1.
const MIGRATIONS = await Promise.all(['0001_page_views.sql', '0002_daily_events.sql'].map(name =>
    Bun.file(new URL(`./migrations/${name}`, import.meta.url)).text()));

let db: Database;
let queries: string[];

/** The part of D1 worker.ts uses, over bun:sqlite */
function d1(database: Database, fail?: 'prepare' | 'run' | 'first' | 'all') {
    return {
        prepare(query: string) {
            queries.push(query);
            if (fail === 'prepare') throw new Error('D1 unavailable');
            let values: unknown[] = [];
            const statement = {
                bind(...args: unknown[]) { values = args; return statement; },
                async run() {
                    if (fail === 'run') throw new Error('D1 unavailable');
                    database.query(query).run(...(values as never[]));
                    return { success: true };
                },
                async first<T>() {
                    if (fail === 'first') throw new Error('D1 unavailable');
                    return (database.query(query).get(...(values as never[])) ?? null) as T | null;
                },
                async all<T>() {
                    if (fail === 'all') throw new Error('D1 unavailable');
                    return { results: database.query(query).all(...(values as never[])) as T[] };
                },
            };
            return statement;
        },
    };
}

beforeEach(() => {
    db = new Database(':memory:');
    for (const migration of MIGRATIONS) db.run(migration);
    queries = [];
});

afterEach(() => {
    setSystemTime();
    db.close();
});

const counts = () => Object.fromEntries(db.query('SELECT path, views FROM page_views ORDER BY path').all()
    .map(row => [(row as { path: string }).path, (row as { views: number }).views]));

test('the page_views migration can run again, and keeps the count an integer of 0 or more under a path', () => {
    db.run(MIGRATIONS[0]!);
    expect(db.query('SELECT name FROM sqlite_master WHERE type = \'table\' ORDER BY name').all()).toEqual([{ name: 'daily_events' }, { name: 'page_views' }, { name: 'view_backfills' }]);
    // Only the path, the count and two times: nothing about the visitor
    expect(db.query('SELECT name FROM pragma_table_info(\'page_views\')').all().map(row => (row as { name: string }).name)).toEqual(['path', 'views', 'updated_at', 'first_counted_at']);
    expect(db.query('SELECT name FROM pragma_table_info(\'view_backfills\')').all().map(row => (row as { name: string }).name)).toEqual(['id', 'cutoff_utc', 'applied_at']);
    const insert = (path: unknown, views: unknown, times = ['now', 'now']) => () =>
        db.query('INSERT INTO page_views (path, views, updated_at, first_counted_at) VALUES (?1, ?2, ?3, ?4)').run(path as never, views as never, times[0] as never, times[1] as never);
    // An INTEGER column of SQLite would keep 0.5 as it is, and /api/views would answer null
    for (const views of [-1, 0.5, 1.5, '0.5', 'abc', null]) expect(insert(`/${views}`, views)).toThrow(/CHECK|NOT NULL/);
    expect(insert(null, 1)).toThrow(/NOT NULL/);
    expect(insert('/x', 1, ['now', null as never])).toThrow(/NOT NULL/);
    expect(() => db.run('INSERT INTO page_views (path, views, first_counted_at) VALUES (\'/\', 1, \'now\')')).toThrow(/NOT NULL/);
    // A REAL or a text that is a whole number becomes an INTEGER on the way in
    insert('/one', 1.0)();
    insert('/two', '2')();
    db.run('INSERT INTO page_views (path, updated_at, first_counted_at) VALUES (\'/\', \'now\', \'now\')');
    expect(counts()).toEqual({ '/': 0, '/one': 1, '/two': 2 });
    expect(db.query('SELECT DISTINCT typeof(views) AS type FROM page_views').all()).toEqual([{ type: 'integer' }]);
    expect(() => db.run('UPDATE page_views SET views = views + 0.5 WHERE path = \'/one\'')).toThrow(/CHECK/);
});

// ─── GET /api/views ─────────────────────────────────────────────────────────

async function views(query: string, { method = 'GET', env = {} as Record<string, unknown> } = {}) {
    const pending: Promise<unknown>[] = [];
    const response = await worker.fetch(new Request(`https://e-sp9.dev/api/views${query}`, { method }), {
        ASSETS: { fetch: async () => { throw new Error('/api/views is answered by the Worker'); } },
        VIEWS_DB: d1(db),
        ...env,
    }, { waitUntil: promise => { pending.push(promise); } });
    await Promise.all(pending);
    return response;
}

function seed(path: string, count: number) {
    const now = new Date().toISOString();
    db.query('INSERT INTO page_views (path, views, updated_at, first_counted_at) VALUES (?1, ?2, ?3, ?3)').run(path, count, now);
}

const headersOf = (response: Response) => ({
    status: response.status,
    type: response.headers.get('Content-Type'),
    cache: response.headers.get('Cache-Control'),
    nosniff: response.headers.get('X-Content-Type-Options'),
    cors: response.headers.get('Access-Control-Allow-Origin'),
});

test('/api/views answers the count of a blog post at its normalized path, 0 when it has none, and never adds to it', async () => {
    seed('/blog/abc', 1712);
    seed('/', 1);
    for (const [query, body] of [
        ['?path=/blog/abc', { path: '/blog/abc', views: 1712 }],
        ['?path=/blog/abc.html', { path: '/blog/abc', views: 1712 }],
        ['?path=%2Fblog%2Fabc%2F', { path: '/blog/abc', views: 1712 }],
        ['?path=/blog/abc&x=1', { path: '/blog/abc', views: 1712 }],
        ['?path=/blog/new-post_2', { path: '/blog/new-post_2', views: 0 }],
    ] as const) {
        const response = await views(query);
        expect([query, headersOf(response), await response.json()]).toEqual([query, {
            status: 200, type: 'application/json; charset=utf-8', cache: 'public, max-age=60, s-maxage=60', nosniff: 'nosniff', cors: null,
        }, body]);
    }
    expect(counts()).toEqual({ '/': 1, '/blog/abc': 1712 });
    expect(queries.every(query => query.startsWith('SELECT'))).toBe(true);
});

test('/api/views refuses with 400 every path but a blog post, recorded or not', async () => {
    // Some non-article rows can still exist from older writes.
    for (const path of ['/', '/blog', '/blog/page/2', '/work', '/work/staffing-db', '/things', '/hire']) seed(path, 5);
    for (const query of ['', '?path=', '?path=unknown', '?path=/foo.php', '?path=/blog/page/1', '?path=https://e-sp9.dev/blog',
        '?path=//evil.example/blog', '?path=blog', '?path=/blog%0A', '?path=/blog/abc%00', '?path=/blog/a%20b', '?path=/hire?x=1',
        '?path=/api/views', `?path=/blog/${'a'.repeat(251)}`, '?other=/blog', '?path=/', '?path=/index.html', '?path=/blog',
        '?path=/blog/', '?path=/blog.html', '?path=/blog/page/2', '?path=/blog/page/2/', '?path=/work', '?path=/work/staffing-db',
        '?path=/things', '?path=/hire', '?path=/hire.html', '?path=/blog/abc/extra']) {
        const response = await views(query);
        expect([query, headersOf(response), await response.json()]).toEqual([query, {
            status: 400, type: 'application/json; charset=utf-8', cache: 'no-store', nosniff: 'nosniff', cors: null,
        }, { error: 'invalid_path' }]);
    }
    // The longest path that is read
    expect((await views(`?path=/blog/${'a'.repeat(250)}`)).status).toBe(200);
    expect(queries).toEqual(['SELECT views FROM page_views WHERE path = ?1']);
});

test('/api/views allows GET and POST and returns 405 for other methods', async () => {
    for (const method of ['PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
        const response = await views('?path=/blog/abc', { method });
        expect([method, response.status, response.headers.get('Allow'), response.headers.get('Cache-Control')]).toEqual([method, 405, 'GET, POST', 'no-store']);
    }
    expect([queries, counts()]).toEqual([[], {}]);
});

test('/api/views answers views: null, not stored, without the binding or when D1 fails', async () => {
    seed('/blog/abc', 3);
    for (const env of [{ VIEWS_DB: undefined }, { VIEWS_DB: d1(db, 'prepare') }, { VIEWS_DB: d1(db, 'first') }]) {
        const response = await views('?path=/blog/abc.html', { env });
        expect([headersOf(response), await response.json()]).toEqual([
            { status: 200, type: 'application/json; charset=utf-8', cache: 'no-store', nosniff: 'nosniff', cors: null },
            { path: '/blog/abc', views: null },
        ]);
    }
});

// ─── The edge cache ─────────────────────────────────────────────────────────

const realCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
afterEach(() => {
    if (realCaches) Object.defineProperty(globalThis, 'caches', realCaches);
    else delete (globalThis as { caches?: unknown }).caches;
});

function fakeCaches(fail?: 'match' | 'put') {
    const stored = new Map<string, Response>();
    const cache = {
        async match(key: string) {
            if (fail === 'match') throw new Error('cache unavailable');
            return stored.get(key)?.clone();
        },
        async put(key: string, response: Response) {
            if (fail === 'put') throw new Error('cache unavailable');
            stored.set(key, response);
        },
    };
    Object.defineProperty(globalThis, 'caches', { value: { default: cache }, configurable: true, writable: true });
    return stored;
}

test('/api/views keeps a count in the edge cache under its normalized path, and reads D1 once for it', async () => {
    const stored = fakeCaches();
    seed('/blog/abc', 41);
    expect(await (await views('?path=/blog/abc.html')).json()).toEqual({ path: '/blog/abc', views: 41 });
    expect([...stored.keys()]).toEqual(['https://e-sp9.dev/api/views?path=%2Fblog%2Fabc']);
    seed('/blog/xyz', 1);
    db.run('UPDATE page_views SET views = 42 WHERE path = \'/blog/abc\'');
    for (const query of ['?path=/blog/abc', '?path=/blog/abc/&x=1']) {
        const response = await views(query);
        expect([headersOf(response).cache, await response.json()]).toEqual(['public, max-age=60, s-maxage=60', { path: '/blog/abc', views: 41 }]);
    }
    expect(queries).toHaveLength(1);
});

test('/api/views keeps neither refusals nor a missing count in the edge cache', async () => {
    const stored = fakeCaches();
    seed('/hire', 4);
    await views('?path=/foo.php');
    await views('?path=/hire');
    await views('?path=/blog/abc', { env: { VIEWS_DB: undefined } });
    await views('?path=/blog/abc', { env: { VIEWS_DB: d1(db, 'first') } });
    expect(stored.size).toBe(0);
    seed('/blog/abc', 2);
    expect(await (await views('?path=/blog/abc')).json()).toEqual({ path: '/blog/abc', views: 2 });
});

test.each(['match', 'put'] as const)('/api/views reads D1 when the edge cache fails at %s', async fail => {
    fakeCaches(fail);
    seed('/blog/xyz', 7);
    const response = await views('?path=/blog/xyz');
    expect([response.status, await response.json()]).toEqual([200, { path: '/blog/xyz', views: 7 }]);
});

test('/api/views works where there is no caches global', async () => {
    delete (globalThis as { caches?: unknown }).caches;
    seed('/blog/xyz', 7);
    expect(await (await views('?path=/blog/xyz')).json()).toEqual({ path: '/blog/xyz', views: 7 });
});

test('batch views are read once, sorted and deduplicated by normalized path, then cached', async () => {
    const stored = fakeCaches();
    seed('/blog/a', 1926);
    const result = { views: { '/blog/a': 1926, '/blog/b': 0 } };
    for (const query of ['?paths=/blog/b.html,/blog/a/,/blog/a.html/', '?paths=/blog/a,/blog/b', '?paths=/blog/b,/blog/a']) {
        const response = await views(query);
        expect([headersOf(response), await response.json()]).toEqual([{
            status: 200, type: 'application/json; charset=utf-8', cache: 'public, max-age=60, s-maxage=60', nosniff: 'nosniff', cors: null,
        }, result]);
    }
    expect(queries).toEqual(['SELECT path, views FROM page_views WHERE path IN (?, ?)']);
    expect([...stored.keys()]).toEqual(['https://e-sp9.dev/api/views?paths=%2Fblog%2Fa%2C%2Fblog%2Fb']);
    expect(counts()).toEqual({ '/blog/a': 1926 });
    expect(await (await views('?path=/blog/a')).json()).toEqual({ path: '/blog/a', views: 1926 });
    expect(await (await views('?paths=/blog/a')).json()).toEqual({ views: { '/blog/a': 1926 } });
});

test('batch views reject invalid queries before reading D1 or the cache', async () => {
    const stored = fakeCaches();
    const twenty = Array.from({ length: 20 }, (_, i) => `/blog/${String(i).padStart(2, '0')}${'a'.repeat(248)}`);
    const invalid = ['', '?path=/blog/a&paths=/blog/b', '?paths=/blog/a&paths=/blog/b', '?path=/blog/a&path=/blog/b',
        '?paths=', '?paths=,/blog/a', '?paths=/blog/a,', '?paths=/blog/a,,/blog/b',
        ...['/', '/blog', '/blog/page/2', '/work', '/work/slug', '/things', '/hire', '/blog/b%00', '/blog/b%0A', '/blog/b%7F',
            `/blog/${'b'.repeat(251)}`].map(path => `?paths=/blog/a,${path}`),
        `?paths=${Array(21).fill('/blog/a').join(',')}`, `?paths=${twenty.join(',')}b`];
    for (const query of invalid) {
        const response = await views(query);
        expect([query, response.status, headersOf(response).cache, await response.json()]).toEqual([
            query, 400, 'no-store', { error: 'invalid_path' },
        ]);
    }
    expect([stored.size, queries]).toEqual([0, []]);
    const response = await views(`?paths=${twenty.join(',')}`);
    expect([response.status, await response.json()]).toEqual([200, { views: Object.fromEntries(twenty.map(path => [path, 0])) }]);
    expect(queries).toEqual([`SELECT path, views FROM page_views WHERE path IN (${Array(20).fill('?').join(', ')})`]);
});

test('batch views keep good rows and replace unsafe counts with null without caching', async () => {
    const stored = fakeCaches();
    const rows = [1, 1.5, -1, NaN, 2 ** 53, null, '12'].map((views, i) => ({ path: `/blog/a${i}`, views }));
    const statement = { bind: () => statement, all: async () => ({ results: rows }) };
    const response = await views(`?paths=${[...rows.map(row => row.path), '/blog/missing'].join(',')}`, {
        env: { VIEWS_DB: { prepare: () => statement } },
    });
    expect([response.status, headersOf(response).cache, await response.json(), stored.size]).toEqual([200, 'no-store', {
        views: { '/blog/a0': 1, '/blog/a1': null, '/blog/a2': null, '/blog/a3': null, '/blog/a4': null, '/blog/a5': null,
            '/blog/a6': null, '/blog/missing': 0 },
    }, 0]);
});

test('batch views answer with all nulls and no cache entry without D1 or when it fails', async () => {
    const stored = fakeCaches();
    for (const VIEWS_DB of [undefined, d1(db, 'prepare'), d1(db, 'all')]) {
        const response = await views('?paths=/blog/b/,/blog/a', { env: { VIEWS_DB } });
        expect([response.status, headersOf(response).cache, await response.json()]).toEqual([
            200, 'no-store', { views: { '/blog/a': null, '/blog/b': null } },
        ]);
    }
    expect([stored.size, counts()]).toEqual([0, {}]);
});

test.each(['match', 'put'] as const)('batch views still work when the cache fails at %s', async fail => {
    fakeCaches(fail);
    seed('/blog/a', 7);
    const response = await views('?paths=/blog/a,/blog/b');
    expect([response.status, await response.json()]).toEqual([200, { views: { '/blog/a': 7, '/blog/b': 0 } }]);
});

// ─── wrangler.jsonc and the backfill in docs/ANALYTICS.md ───────────────────

test('wrangler.jsonc binds the D1 database portfolio as VIEWS_DB, and keeps the Worker-first redirects', async () => {
    const config = Bun.JSONC.parse(await Bun.file(new URL('./wrangler.jsonc', import.meta.url)).text()) as Record<string, unknown>;
    expect(config.d1_databases).toEqual([{
        binding: 'VIEWS_DB',
        database_name: 'portfolio',
        database_id: '4ed10bc2-d02a-49af-a60b-9159d4d751e6',
        migrations_dir: 'migrations',
    }]);
    expect(config.analytics_engine_datasets).toBeUndefined();
    expect(config.assets).toEqual({ directory: './dist', binding: 'ASSETS', run_worker_first: true, not_found_handling: '404-page' });
});

const articleBody = JSON.stringify({ path: '/blog/abc.html/' });
const contactBody = JSON.stringify({ event: 'contact_click_x', page: '/hire.html' });

async function beacon(path: string, body: BodyInit | null, options: {
    headers?: HeadersInit;
    origin?: string;
    database?: D1Database | null;
    method?: string;
    assetFetch?: (request: Request) => Promise<Response>;
} = {}) {
    const {
        origin = 'https://e-sp9.dev', headers = { Origin: origin }, database = d1(db), method = 'POST',
        assetFetch = async () => new Response(null, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
    } = options;
    const pending: Promise<unknown>[] = [];
    const response = await worker.fetch(new Request(origin + path, { method, headers, body }), {
        ASSETS: { fetch: assetFetch },
        VIEWS_DB: database ?? undefined,
    }, { waitUntil: promise => { pending.push(promise); } });
    return { response, pending };
}

async function expectNoContent(response: Response) {
    expect([response.status, response.headers.get('Cache-Control'), await response.text()]).toEqual([204, 'no-store', '']);
}

test.each([
    ['/api/views', articleBody],
    ['/api/event', contactBody],
])('%s validates the full origin and any fetch metadata before queuing a write', async (path, body) => {
    const origin = 'https://e-sp9.dev:8443';
    const valid: HeadersInit[] = [{ Origin: origin }, { 'Sec-Fetch-Site': 'same-origin' }, { Origin: origin, 'Sec-Fetch-Site': 'same-origin' }];
    for (const headers of valid) {
        const { response, pending } = await beacon(path, body, { origin, headers });
        await expectNoContent(response);
        expect(pending).toHaveLength(1);
        await Promise.all(pending);
    }
    const invalid: HeadersInit[] = [{}, { Origin: '', 'Sec-Fetch-Site': 'same-origin' }, { Origin: 'https://e-sp9.dev' },
        { Origin: 'http://e-sp9.dev:8443' }, { Origin: 'https://www.e-sp9.dev:8443' },
        { Origin: origin, 'Sec-Fetch-Site': '' }, { Origin: origin, 'Sec-Fetch-Site': 'same-site' },
        { Origin: origin, 'Sec-Fetch-Site': 'cross-site' }, { Origin: origin, 'Sec-Fetch-Site': 'none' },
        { 'Sec-Fetch-Site': 'same-site' }];
    for (const headers of invalid) {
        const { response, pending } = await beacon(path, body, { origin, headers });
        await expectNoContent(response);
        expect(pending).toHaveLength(0);
    }
    expect(queries).toHaveLength(3);
});

test.each([
    ['/api/views', articleBody],
    ['/api/event', contactBody],
])('%s enforces the byte limit on the stream even without an accurate Content-Length', async (path, body) => {
    const encoder = new TextEncoder();
    const prefix = body.slice(0, -1) + ',"padding":"';
    const padding = 2048 - encoder.encode(prefix + '"}').byteLength;
    const exact = encoder.encode(prefix + 'é'.repeat(Math.floor(padding / 2)) + 'a'.repeat(padding % 2) + '"}');
    expect(exact.byteLength).toBe(2048);
    for (const { size, length, writes } of [
        { size: 2048, length: undefined, writes: 1 },
        { size: 2049, length: undefined, writes: 0 },
        { size: 2049, length: '100', writes: 0 },
        { size: 2048, length: '2049', writes: 0 },
    ]) {
        let cancelled = false;
        const stream = new ReadableStream({
            start(controller) {
                // Split the UTF-8 body in the middle of a character.
                controller.enqueue(exact.subarray(0, encoder.encode(prefix).byteLength + 1));
                controller.enqueue(exact.subarray(encoder.encode(prefix).byteLength + 1));
                if (size === 2049) controller.enqueue(encoder.encode(' '));
                else controller.close();
            },
            cancel() { cancelled = true; },
        });
        const headers = new Headers({ Origin: 'https://e-sp9.dev' });
        if (length) headers.set('Content-Length', length);
        const { response, pending } = await beacon(path, stream, { headers });
        await expectNoContent(response);
        expect(pending).toHaveLength(writes);
        if (size > 2048) expect(cancelled).toBe(true);
        await Promise.all(pending);
    }
    expect(queries).toHaveLength(1);
});

test.each([
    ['/api/views', [null, '{', '[]', 'null', '{"path":5}', '{"path":"/blog"}', '{"path":"/blog/page/2"}', '{"path":"/hire"}',
        '{"path":"/blog/a?secret=1"}', '{"path":"https://e-sp9.dev/blog/a"}']],
    ['/api/event', [null, '{', '[]', 'null', '{"event":"pageview","page":"/"}',
        '{"event":"contact_click_x","page":"/blog/a"}', '{"event":"contact_click_x","page":"/?secret=1"}']],
] as const)('%s ignores missing, malformed and disallowed bodies', async (path, bodies) => {
    for (const body of bodies) {
        const { response, pending } = await beacon(path, body);
        await expectNoContent(response);
        expect(pending).toHaveLength(0);
    }
    expect(queries).toEqual([]);
});

test.each([
    ['/api/views', articleBody],
    ['/api/event', contactBody],
])('%s acknowledges even with no D1 binding or when D1 throws', async (path, body) => {
    for (const [database, writes] of [[null, 0], [d1(db, 'prepare'), 1], [d1(db, 'run'), 1]] as const) {
        const { response, pending } = await beacon(path, body, { database });
        await expectNoContent(response);
        expect(pending).toHaveLength(writes);
        await Promise.all(pending);
    }
    expect(counts()).toEqual({});
    expect(db.query('SELECT * FROM daily_events').all()).toEqual([]);
});

test.each([
    ['/api/views', articleBody],
    ['/api/event', contactBody],
])('%s returns 204 while its D1 write is still pending', async (path, body) => {
    const { promise, resolve } = Promise.withResolvers<{ success: boolean }>();
    const statement = {
        bind: () => statement,
        run: () => promise,
        first: async () => null,
        all: async () => ({ results: [] }),
    };
    try {
        const { response, pending } = await beacon(path, body, { database: { prepare: () => statement } });
        await expectNoContent(response);
        expect(pending).toHaveLength(1);
    } finally {
        resolve({ success: true });
    }
});

test('HTML responses do not schedule a count', async () => {
    for (const status of [200, 404]) {
        const response = await worker.fetch(new Request('https://e-sp9.dev/blog/abc'), {
            ASSETS: { fetch: async () => new Response('page', { status, headers: { 'Content-Type': 'text/html' } }) },
            VIEWS_DB: d1(db),
        }, { waitUntil() { throw new Error('HTML must not schedule a write'); } });
        expect([response.status, await response.text()]).toEqual([status, 'page']);
    }
    expect(queries).toEqual([]);
});

test('view beacons reject paths over 256 characters or with control characters before looking up an asset', async () => {
    const lookedUp: string[] = [];
    const assetFetch = async (request: Request) => {
        lookedUp.push(new URL(request.url).pathname);
        return new Response(null, { headers: { 'Content-Type': 'text/html' } });
    };
    for (const path of [`/blog/${'a'.repeat(251)}`, `/blog/${'a'.repeat(2000)}`, '/blog/a\0b', '/blog/a\n', '/blog/a\x7f', '/blog/a\x85']) {
        const { response, pending } = await beacon('/api/views', JSON.stringify({ path }), { assetFetch });
        await expectNoContent(response);
        expect(pending).toHaveLength(0);
    }
    expect([lookedUp, queries]).toEqual([[], []]);

    const path = `/blog/${'a'.repeat(250)}`;
    const { response, pending } = await beacon('/api/views', JSON.stringify({ path }), { assetFetch });
    await expectNoContent(response);
    await Promise.all(pending);
    expect([lookedUp, counts()]).toEqual([[path], { [path]: 1 }]);
});

test('view beacons return 204 before the asset lookup completes and count only after a 200 HTML response', async () => {
    const { promise, resolve } = Promise.withResolvers<Response>();
    const requested: string[][] = [];
    const assetFetch = (request: Request) => {
        requested.push([request.method, request.url, request.redirect]);
        return promise;
    };
    const { response, pending } = await beacon('/api/views', articleBody, { assetFetch });
    await expectNoContent(response);
    expect(requested).toEqual([['HEAD', 'https://e-sp9.dev/blog/abc', 'manual']]);
    expect(pending).toHaveLength(1);
    expect(queries).toEqual([]);
    resolve(new Response(null, { headers: { 'Content-Type': 'Text/HTML; charset=utf-8' } }));
    await Promise.all(pending);
    expect(counts()).toEqual({ '/blog/abc': 1 });
});

test.each([
    ['missing article', async () => new Response(null, { status: 404, headers: { 'Content-Type': 'text/html' } })],
    ['non-HTML asset', async () => new Response(null, { headers: { 'Content-Type': 'application/json' } })],
    ['redirect', async () => Response.redirect('https://e-sp9.dev/blog/other')],
    ['failed lookup', async () => { throw new Error('asset lookup failed'); }],
] as const)('view beacons acknowledge a %s without adding a count', async (_, assetFetch) => {
    const { response, pending } = await beacon('/api/views', articleBody, { assetFetch });
    await expectNoContent(response);
    expect(pending).toHaveLength(1);
    await Promise.all(pending);
    expect([queries, counts()]).toEqual([[], {}]);
});

test('view beacons add under the normalized path and preserve the first UTC timestamp', async () => {
    const first = '2026-12-04T14:59:59.999Z';
    const last = '2026-12-04T15:00:00.000Z';
    setSystemTime(new Date(first));
    await Promise.all((await beacon('/api/views', articleBody)).pending);
    setSystemTime(new Date(last));
    const requests = await Promise.all(Array.from({ length: 5 }, () => beacon('/api/views', '{"path":"/blog/abc"}')));
    await Promise.all(requests.flatMap(({ pending }) => pending));
    expect(db.query('SELECT * FROM page_views').all()).toEqual([
        { path: '/blog/abc', views: 6, first_counted_at: first, updated_at: last },
    ]);
});

test('contact clicks group by page and JST day, with ISO timestamps in UTC', async () => {
    for (const [time, body] of [
        ['2026-12-31T14:59:58.000Z', contactBody],
        ['2026-12-31T14:59:59.999Z', contactBody],
        ['2026-12-31T15:00:00.000Z', contactBody],
        ['2026-12-31T15:00:00.000Z', '{"event":"contact_click_x","page":"/index.html"}'],
    ] as const) {
        setSystemTime(new Date(time));
        const { pending } = await beacon('/api/event', body);
        expect(pending).toHaveLength(1);
        await Promise.all(pending);
    }
    expect(db.query('SELECT * FROM daily_events ORDER BY date_jst, page').all()).toEqual([
        { event: 'contact_click_x', page: '/hire', date_jst: '2026-12-31', count: 2, updated_at: '2026-12-31T14:59:59.999Z' },
        { event: 'contact_click_x', page: '/', date_jst: '2027-01-01', count: 1, updated_at: '2026-12-31T15:00:00.000Z' },
        { event: 'contact_click_x', page: '/hire', date_jst: '2027-01-01', count: 1, updated_at: '2026-12-31T15:00:00.000Z' },
    ]);
});

test('/api/event accepts only POST', async () => {
    for (const method of ['GET', 'HEAD', 'PUT', 'OPTIONS']) {
        const { response, pending } = await beacon('/api/event', null, { method });
        expect([response.status, response.headers.get('Allow'), response.headers.get('Cache-Control')]).toEqual([405, 'POST', 'no-store']);
        expect(pending).toHaveLength(0);
    }
});

test('daily_events rejects invalid dates and counts', () => {
    db.run(MIGRATIONS[1]!);
    const insert = db.query('INSERT INTO daily_events VALUES (?, ?, ?, ?, ?)');
    for (const date of ['2026-11-31', '2026-02-29', '2026-2-01', '2026-12-05T00:00:00Z', 'invalid']) {
        expect(() => insert.run('contact_click_x', '/', date, 1, 'now')).toThrow(/CHECK/);
    }
    for (const count of [-1, 0.5, 'invalid']) {
        expect(() => insert.run('contact_click_x', '/', '2028-02-29', count, 'now')).toThrow(/CHECK|cannot store/);
    }
    insert.run('contact_click_x', '/', '2028-02-29', 0, 'now');
    expect(db.query('SELECT count FROM daily_events').all()).toEqual([{ count: 0 }]);
});

test('the documented backfill can be retried without double-counting or overwriting later clicks', async () => {
    const docs = await Bun.file(new URL('./docs/ANALYTICS.md', import.meta.url)).text();
    const sql = [...docs.matchAll(/```sql\n([\s\S]*?)```/g)].find(([, block]) => block?.includes('INSERT INTO daily_events'))?.[1];
    expect(sql).toBeDefined();
    db.run(sql!);
    db.run(sql!);
    db.run("UPDATE daily_events SET count = 2, updated_at = '2026-12-06T00:00:00.000Z' WHERE date_jst = '2026-12-05'");
    db.run(sql!);
    expect(db.query('SELECT event, page, date_jst, count FROM daily_events ORDER BY date_jst').all()).toEqual([
        { event: 'contact_click_x', page: '/hire', date_jst: '2026-11-25', count: 1 },
        { event: 'contact_click_x', page: '/', date_jst: '2026-12-04', count: 1 },
        { event: 'contact_click_x', page: '/', date_jst: '2026-12-05', count: 2 },
    ]);
    expect(db.query("SELECT updated_at FROM daily_events WHERE date_jst = '2026-12-05'").get())
        .toEqual({ updated_at: '2026-12-06T00:00:00.000Z' });
});
