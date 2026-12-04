import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import worker from './worker';

// What worker.ts counts and answers for the view count (Issue #137), against SQLite with the
// migration applied: D1 is SQLite, so the statements run as they would there.

const MIGRATION = await Bun.file(new URL('./migrations/0001_page_views.sql', import.meta.url)).text();
const HUMAN = {
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept-Language': 'ja,en-US;q=0.9',
};
const BOT = { 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'Accept-Language': 'en' };
const SUSPECT = { 'User-Agent': HUMAN['User-Agent'] };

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
    db.run(MIGRATION);
    queries = [];
});

afterEach(() => db.close());

const counts = () => Object.fromEntries(db.query('SELECT path, views FROM page_views ORDER BY path').all()
    .map(row => [(row as { path: string }).path, (row as { views: number }).views]));

async function visit(path: string, { headers = HUMAN as Record<string, string>, status = 200, contentType = 'text/html', method = 'GET', env = {} as Record<string, unknown> } = {}) {
    const pending: Promise<unknown>[] = [];
    const points: unknown[] = [];
    const response = await worker.fetch(new Request(new URL(path, 'https://e-sp9.dev'), { method, headers }), {
        ASSETS: { fetch: async () => new Response('page', { status, headers: { 'Content-Type': contentType } }) },
        EVENTS: { writeDataPoint: (point: unknown) => { points.push(point); } },
        VIEWS_DB: d1(db),
        ...env,
    }, { waitUntil: promise => { pending.push(promise); } });
    await Promise.all(pending);
    return { response, points };
}

test('the migration can run again, and keeps the count an integer of 0 or more under a path', () => {
    db.run(MIGRATION);
    expect(db.query('SELECT name FROM sqlite_master WHERE type = \'table\' ORDER BY name').all()).toEqual([{ name: 'page_views' }, { name: 'view_backfills' }]);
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

test('a human HTML 200 of a pageview path adds 1 under its normalized path, beside the Analytics Engine point', async () => {
    const { response, points } = await visit('/blog/abc?utm_source=x');
    expect([response.status, await response.text()]).toEqual([200, 'page']);
    expect(points).toEqual([{ blobs: ['pageview', '/blog/abc', 'other', 'human'], indexes: ['pageview'], doubles: [1] }]);
    await visit('/blog/abc.html');
    await visit('/blog/abc/');
    await visit('/index.html');
    await visit('/');
    await visit('/blog/page/2');
    expect(counts()).toEqual({ '/': 2, '/blog/abc': 3, '/blog/page/2': 1 });
    const row = db.query('SELECT updated_at FROM page_views WHERE path = \'/\'').get() as { updated_at: string };
    expect(new Date(row.updated_at).toISOString()).toBe(row.updated_at);
});

test('the first view of a path sets first_counted_at, and later views leave it as it is', async () => {
    try {
        setSystemTime(new Date('2026-12-06T01:02:03.004Z'));
        await visit('/hire');
        setSystemTime(new Date('2026-12-07T05:06:07.008Z'));
        await visit('/hire');
        await visit('/things');
    } finally {
        setSystemTime();
    }
    expect(db.query('SELECT path, views, updated_at, first_counted_at FROM page_views ORDER BY path').all()).toEqual([
        { path: '/hire', views: 2, updated_at: '2026-12-07T05:06:07.008Z', first_counted_at: '2026-12-06T01:02:03.004Z' },
        { path: '/things', views: 1, updated_at: '2026-12-07T05:06:07.008Z', first_counted_at: '2026-12-07T05:06:07.008Z' },
    ]);
    // The earliest view D1 has counted: the backfill counts the views before it
    expect(db.query('SELECT MIN(first_counted_at) AS first FROM page_views').get()).toEqual({ first: '2026-12-06T01:02:03.004Z' });
});

test('the page is sent without waiting for D1: the write is left to ctx.waitUntil', async () => {
    let finish!: () => void;
    const slow = new Promise<void>(resolve => { finish = resolve; });
    const written: string[] = [];
    const waited: Promise<unknown>[] = [];
    const VIEWS_DB = {
        prepare: (query: string) => {
            let values: unknown[] = [];
            const statement = {
                bind(...args: unknown[]) { values = args; return statement; },
                run: async () => { await slow; written.push(`${query} ${values[0]}`); },
                first: async <T>() => null as T | null,
                all: async <T>() => ({ results: [] as T[] }),
            };
            return statement;
        },
    };
    const response = await Promise.race([
        worker.fetch(new Request('https://e-sp9.dev/hire', { headers: HUMAN }), {
            ASSETS: { fetch: async () => new Response('page', { headers: { 'Content-Type': 'text/html' } }) },
            VIEWS_DB,
        }, { waitUntil: promise => { waited.push(promise); } }),
        Bun.sleep(1000).then(() => { throw new Error('the page waited for D1'); }),
    ]);
    expect([response.status, await response.text(), waited.length]).toEqual([200, 'page', 1]);
    const state = await Promise.race([waited[0]!.then(() => 'settled'), Bun.sleep(50).then(() => 'pending')]);
    expect([state, written]).toEqual(['pending', []]);
    finish();
    await waited[0];
    expect(written).toEqual([expect.stringMatching(/^INSERT INTO page_views .* \/hire$/)]);
});

test('D1 keeps counting every page, though only blog posts show theirs', async () => {
    for (const path of ['/', '/index.html', '/blog', '/blog/page/2', '/blog/abc', '/work', '/work/staffing-db', '/things', '/hire', '/hire.html']) await visit(path);
    expect(counts()).toEqual({
        '/': 2, '/blog': 1, '/blog/abc': 1, '/blog/page/2': 1, '/hire': 2, '/things': 1, '/work': 1, '/work/staffing-db': 1,
    });
});

test('views that come at the same time are all added', async () => {
    await Promise.all(Array.from({ length: 25 }, () => visit('/hire')));
    expect(counts()).toEqual({ '/hire': 25 });
});

test('bots, suspects, 404s, unknown paths, non-HTML, non-GET and the API are not counted', async () => {
    await visit('/hire', { headers: BOT });
    await visit('/hire', { headers: SUSPECT });
    await visit('/hire', { headers: {} });
    await visit('/missing', { status: 404 });
    await visit('/blog/missing', { status: 404 });
    await visit('/foo.php');
    await visit('/blog/page/1');
    await visit('/hire', { status: 500 });
    await visit('/models/gbc.glb', { contentType: 'model/gltf-binary' });
    await visit('/hire', { method: 'POST' });
    await visit('/hire', { method: 'HEAD' });
    await visit('/api/example');
    await visit('/api/views?path=/hire');
    expect(counts()).toEqual({});
    expect(queries.filter(query => query.startsWith('INSERT'))).toEqual([]);
});

test('the old domain still redirects before anything is counted', async () => {
    const pending: Promise<unknown>[] = [];
    for (const url of ['https://esp-9.dev/hire', 'https://www.e-sp9.dev/hire', 'https://esp-9.dev/api/views?path=/hire']) {
        const response = await worker.fetch(new Request(url, { headers: HUMAN }), {
            ASSETS: { fetch: async () => { throw new Error('not served'); } },
            VIEWS_DB: d1(db),
        }, { waitUntil: promise => { pending.push(promise); } });
        expect(response.status).toBe(301);
    }
    expect([pending.length, counts()]).toEqual([0, {}]);
});

test.each(['prepare', 'run'] as const)('the page is served when D1 fails at %s, or is not bound', async fail => {
    for (const env of [{ VIEWS_DB: d1(db, fail) }, { VIEWS_DB: undefined }]) {
        const { response, points } = await visit('/hire', { env });
        expect([response.status, await response.text(), points.length]).toEqual([200, 'page', 1]);
    }
    expect(counts()).toEqual({});
});

// ─── GET /api/views ─────────────────────────────────────────────────────────

async function views(query: string, { method = 'GET', env = {} as Record<string, unknown> } = {}) {
    const pending: Promise<unknown>[] = [];
    const response = await worker.fetch(new Request(`https://e-sp9.dev/api/views${query}`, { method, headers: HUMAN }), {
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
    // D1 keeps the counts of these pages too (below), but the API does not tell them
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

test('/api/views answers only GET, with 405, Allow: GET and no-store', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
        const response = await views('?path=/blog/abc', { method });
        expect([method, response.status, response.headers.get('Allow'), response.headers.get('Cache-Control')]).toEqual([method, 405, 'GET', 'no-store']);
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

test('batch views allow GET only', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
        const response = await views('?paths=/blog/a,/blog/b', { method });
        expect([response.status, response.headers.get('Allow'), headersOf(response).cache]).toEqual([405, 'GET', 'no-store']);
    }
    expect(queries).toEqual([]);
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

test('wrangler.jsonc binds the D1 database portfolio as VIEWS_DB, beside the Analytics Engine dataset', async () => {
    const config = Bun.JSONC.parse(await Bun.file(new URL('./wrangler.jsonc', import.meta.url)).text()) as Record<string, unknown>;
    expect(config.d1_databases).toEqual([{
        binding: 'VIEWS_DB',
        database_name: 'portfolio',
        database_id: '4ed10bc2-d02a-49af-a60b-9159d4d751e6',
        migrations_dir: 'migrations',
    }]);
    expect(config.analytics_engine_datasets).toEqual([{ binding: 'EVENTS', dataset: 'portfolio_events' }]);
    expect(config.assets).toEqual({ directory: './dist', binding: 'ASSETS', run_worker_first: true, not_found_handling: '404-page' });
});

function backfillStatements(docs: string, rows: string) {
    const backfill = [...docs.matchAll(/```sql\n([\s\S]*?)```/g)].map(match => match[1]!).find(sql => sql.includes('INSERT INTO view_backfills'));
    expect(backfill).toBeDefined();
    // The values the doc says to fill in from the Analytics Engine query
    return backfill!
        .replaceAll('<CUTOFF>', '2026-12-05 01:00:00')
        .replace('(\'<PATH>\', <VIEWS>)', rows)
        .split(/;\s*\n/).map(statement => statement.trim()).filter(statement => statement.replace(/^--.*$/gm, '').trim());
}

test('the backfill in docs/ANALYTICS.md records itself first, rolls back when its second statement fails, and adds the counts once', async () => {
    const docs = await Bun.file(new URL('./docs/ANALYTICS.md', import.meta.url)).text();
    const statements = backfillStatements(docs, '(\'/\', 120), (\'/blog/abc\', 5), (\'/hire\', 0)');
    expect(statements).toHaveLength(2);
    expect(statements[0]).toStartWith('-- backfill.sql');
    expect(statements[0]).toContain('INSERT INTO view_backfills');
    seed('/', 3);
    // As D1 runs a batch or an imported file: in one transaction, in order, stopping at the first error
    const asD1 = db.transaction(() => { for (const statement of statements) db.run(statement); });
    // The second statement fails on the first run (here a trigger stands in for any failure)
    db.run('CREATE TRIGGER fail_insert BEFORE INSERT ON page_views BEGIN SELECT RAISE(ABORT, \'interrupted\'); END');
    db.run('CREATE TRIGGER fail_update BEFORE UPDATE ON page_views BEGIN SELECT RAISE(ABORT, \'interrupted\'); END');
    expect(() => asD1()).toThrow(/interrupted/);
    expect([counts(), db.query('SELECT COUNT(*) AS n FROM view_backfills').get()]).toEqual([{ '/': 3 }, { n: 0 }]);
    db.run('DROP TRIGGER fail_insert');
    db.run('DROP TRIGGER fail_update');
    // Run again, it adds the counts; once more, it stops at its first statement
    asD1();
    expect(counts()).toEqual({ '/': 123, '/blog/abc': 5 });
    expect(() => asD1()).toThrow(/UNIQUE/);
    // Statement by statement, stopping at the first error, as a client that sends one request at a time would
    expect(() => { for (const statement of statements) db.run(statement); }).toThrow(/UNIQUE/);
    expect(counts()).toEqual({ '/': 123, '/blog/abc': 5 });
    expect(db.query('SELECT id, cutoff_utc FROM view_backfills').all()).toEqual([{ id: 'portfolio_events-human-2026-11-30T09:36Z', cutoff_utc: '2026-12-05 01:00:00' }]);
    // A row the backfill makes gets its own first_counted_at; the row the Worker made keeps its own
    const first = db.query('SELECT path, first_counted_at FROM page_views ORDER BY path').all() as { path: string; first_counted_at: string }[];
    expect(first.map(row => row.path)).toEqual(['/', '/blog/abc']);
    expect(first.every(row => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(row.first_counted_at))).toBe(true);
});

test('a backfill with a count that is not a whole number fails whole and adds nothing', async () => {
    const docs = await Bun.file(new URL('./docs/ANALYTICS.md', import.meta.url)).text();
    seed('/', 3);
    for (const rows of ['(\'/\', 120.5)', '(\'/\', 7), (\'/new\', 0.5)']) {
        const statements = backfillStatements(docs, rows);
        expect(() => db.transaction(() => { for (const statement of statements) db.run(statement); })()).toThrow(/CHECK/);
        expect([counts(), db.query('SELECT COUNT(*) AS n FROM view_backfills').get()]).toEqual([{ '/': 3 }, { n: 0 }]);
    }
});
