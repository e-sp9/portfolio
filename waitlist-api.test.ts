import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { D1Database } from './analytics-api';
import { MAX_BODY, RATE_LIMIT, TEST_KEYS, TOKEN_HEADER, answerWaitlist, isLocalRequest, isTurnstileTestKey, serveOmnisPage, siteKeyFor, type SiteverifyResult, type WaitlistConfig } from './waitlist-api';
import worker from './worker';

// POST /api/waitlist over SQLite with the schema of D1 (migrations/0003_omnis_waitlist.sql)
const MIGRATION = await Bun.file(new URL('./migrations/0003_omnis_waitlist.sql', import.meta.url)).text();
const SITE = 'https://e-sp9.dev';
const VISITOR = '203.0.113.7';
const SITE_KEY = '0x4AAAAAAAproductionsite';
const SECRET = '0x4AAAAAAAproductionsecret';
const SALT = 'production-salt';
/** The keys the site runs with */
const KEYS = { turnstileSiteKey: SITE_KEY, turnstileSecret: SECRET, ipSalt: SALT };
/** Cloudflare's test keys: the site keys and secrets that pass, fail, or ask for an interaction */
const TEST_SITE_KEYS = ['1x00000000000000000000AA', '2x00000000000000000000AB', '1x00000000000000000000BB', '3x00000000000000000000FF'];
const TEST_SECRETS = ['1x0000000000000000000000000000000AA', '2x0000000000000000000000000000000AA', '3x0000000000000000000000000000000AA'];

let db: Database;
let failing: 'prepare' | 'first' | 'run' | null;
let verified: { secret: string; token: string; ip: string | null }[];
let verdict: SiteverifyResult | Error;
let clock: number;

/** The part of D1 the handler uses, over bun:sqlite */
function d1(database: Database): D1Database {
    return {
        prepare(query: string) {
            if (failing === 'prepare') throw new Error('D1 unavailable');
            let values: unknown[] = [];
            const statement = {
                bind(...args: unknown[]) { values = args; return statement; },
                async run() {
                    if (failing === 'run') throw new Error('D1 unavailable');
                    database.query(query).run(...(values as never[]));
                    return { success: true };
                },
                async first<T>() {
                    if (failing === 'first') throw new Error('D1 unavailable');
                    return (database.query(query).get(...(values as never[])) ?? null) as T | null;
                },
                async all<T>() {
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
    failing = null;
    verified = [];
    verdict = { success: true, hostname: 'e-sp9.dev', action: 'waitlist' };
    clock = Date.parse('2026-12-12T12:00:00Z');
});

afterEach(() => db.close());

interface Send {
    body?: unknown;
    raw?: string;
    origin?: string | null;
    site?: string | null;
    type?: string;
    token?: string | null;
    ip?: string | null;
    url?: string;
    method?: string;
    config?: Partial<WaitlistConfig>;
}

async function send({ body, raw, origin = SITE, site = 'same-origin', type = 'application/json', token = 'token', ip = VISITOR, url = `${SITE}/api/waitlist`, method = 'POST', config }: Send = {}) {
    const headers = new Headers({ 'Content-Type': type });
    if (origin !== null) headers.set('Origin', origin);
    if (site !== null) headers.set('Sec-Fetch-Site', site);
    if (token !== null) headers.set(TOKEN_HEADER, token);
    if (ip !== null) headers.set('CF-Connecting-IP', ip);
    const request = new Request(url, { method, headers, body: method === 'GET' || method === 'HEAD' ? undefined : raw ?? JSON.stringify(body ?? { email: 'reader@example.com', website: '' }) });
    const pending: Promise<unknown>[] = [];
    const response = await answerWaitlist(request, { db: d1(db), ...KEYS, ...config }, { waitUntil: promise => { pending.push(promise); } }, {
        verify: async (secret, token, ip) => {
            verified.push({ secret, token, ip });
            if (verdict instanceof Error) throw verdict;
            return verdict;
        },
        now: () => clock,
    });
    await Promise.all(pending);
    return { status: response.status, headers: response.headers, body: await response.json() as { ok: boolean; error?: string } };
}

const rows = () => db.query('SELECT email_norm, email_raw, status, created_at, updated_at FROM omnis_waitlist ORDER BY email_norm').all();
const limits = () => db.query('SELECT ip_hash, window_start, count FROM waitlist_rate_limits').all() as { ip_hash: string; window_start: number; count: number }[];

test('the migration keeps an address, its state and two times, and nothing about the visitor', () => {
    db.run(MIGRATION);
    const columns = (table: string) => db.query(`SELECT name FROM pragma_table_info('${table}')`).all().map(row => (row as { name: string }).name);
    expect(columns('omnis_waitlist')).toEqual(['email_norm', 'email_raw', 'status', 'created_at', 'updated_at']);
    expect(columns('waitlist_rate_limits')).toEqual(['ip_hash', 'window_start', 'count']);
    const insert = (status: string) => () => db.query("INSERT INTO omnis_waitlist VALUES ('a@b.co', 'a@b.co', ?1, 'now', 'now')").run(status);
    expect(insert('pending')).toThrow(/CHECK/);
    insert('unsubscribed')();
    // STRICT: a count that is not an integer is refused
    expect(() => db.run("INSERT INTO waitlist_rate_limits VALUES ('x', 'later', 1)")).toThrow();
});

test('a new address is kept trimmed and in lower case, with its own spelling, and answered 200 { ok: true }', async () => {
    const response = await send({ body: { email: '  Reader.Name+omnis@Example.COM ', website: '' } });
    expect(response).toMatchObject({ status: 200, body: { ok: true } });
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
    expect(rows()).toEqual([{
        email_norm: 'reader.name+omnis@example.com', email_raw: 'Reader.Name+omnis@Example.COM', status: 'active',
        created_at: '2026-12-12T12:00:00.000Z', updated_at: '2026-12-12T12:00:00.000Z',
    }]);
    expect(verified).toEqual([{ secret: SECRET, token: 'token', ip: VISITOR }]);
});

test('an address already there gets the same answer, in any case, and keeps its one row as it was', async () => {
    await send({ body: { email: 'reader@example.com' } });
    clock += 60_000;
    for (const email of ['reader@example.com', 'READER@Example.com', ' Reader@EXAMPLE.com']) {
        expect(await send({ body: { email }, ip: `198.51.100.${email.length}` })).toMatchObject({ status: 200, body: { ok: true } });
    }
    expect(rows()).toEqual([expect.objectContaining({ email_norm: 'reader@example.com', email_raw: 'reader@example.com', created_at: '2026-12-12T12:00:00.000Z' })]);
});

test('an address taken off the list by hand stays off when it is sent again', async () => {
    db.run("INSERT INTO omnis_waitlist VALUES ('reader@example.com', 'reader@example.com', 'unsubscribed', 'then', 'then')");
    expect(await send({ body: { email: 'Reader@example.com' } })).toMatchObject({ status: 200, body: { ok: true } });
    expect(rows()).toEqual([expect.objectContaining({ status: 'unsubscribed' })]);
});

test('anything but an address is refused with 400 and nothing kept', async () => {
    for (const email of ['', 'reader', 'reader@', '@example.com', 'reader@localhost', 'reader@example', 'a b@example.com', 'reader@exa_mple.com',
        `${'a'.repeat(65)}@example.com`, `reader@${'a'.repeat(250)}.com`, 'reader@example.com\nBcc: x@example.com', 42, null]) {
        expect([email, await send({ body: { email } })]).toMatchObject([email, { status: 400, body: { ok: false, error: 'invalid_email' } }]);
    }
    for (const raw of ['{', '[]', 'null', '"reader@example.com"']) {
        expect([raw, (await send({ raw })).status]).toEqual([raw, 400]);
    }
    expect(rows()).toEqual([]);
    expect(verified).toEqual([]);
});

test('the hidden field filled: told it is registered, without Turnstile, and nothing is kept', async () => {
    const response = await send({ body: { email: 'bot@example.com', website: 'https://spam.example' }, token: null });
    expect(response).toMatchObject({ status: 200, body: { ok: true } });
    expect(rows()).toEqual([]);
    expect(limits()).toEqual([]);
    expect(verified).toEqual([]);
});

test('only a page of the site may send: another origin, no origin, or a cross-site fetch is refused with 403', async () => {
    for (const [origin, site] of [
        ['https://evil.example', 'cross-site'], ['https://evil.example', null], [null, 'same-origin'], ['null', 'same-origin'],
        ['https://e-sp9.dev', 'cross-site'], ['https://e-sp9.dev', 'same-site'], ['http://e-sp9.dev', 'same-origin'], ['https://www.e-sp9.dev', 'same-origin'],
    ] as const) {
        expect([origin, site, await send({ origin, site })]).toMatchObject([origin, site, { status: 403, body: { ok: false, error: 'forbidden' } }]);
    }
    // Browsers that do not send Sec-Fetch-Site still send Origin
    expect((await send({ site: null })).status).toBe(200);
    expect(rows()).toHaveLength(1);
});

test('POST only: any other method is answered 405 with Allow', async () => {
    for (const method of ['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS']) {
        const response = await answerWaitlist(new Request(`${SITE}/api/waitlist`, { method }), { db: d1(db), ...KEYS });
        expect([method, response.status, response.headers.get('Allow'), response.headers.get('Cache-Control')]).toEqual([method, 405, 'POST', 'no-store']);
    }
});

test('a body over 2 KB is refused unread, with or without its length, and a body that is not JSON with 415', async () => {
    const big = JSON.stringify({ email: 'reader@example.com', website: 'x'.repeat(MAX_BODY) });
    expect(await send({ raw: big })).toMatchObject({ status: 413, body: { error: 'too_large' } });
    // Streamed, with no Content-Length
    const stream = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(big)); controller.close(); } });
    const request = new Request(`${SITE}/api/waitlist`, {
        method: 'POST', body: stream, duplex: 'half',
        headers: { 'Content-Type': 'application/json', Origin: SITE, 'Sec-Fetch-Site': 'same-origin', 'CF-Connecting-IP': VISITOR },
    } as RequestInit);
    expect(request.headers.get('Content-Length')).toBeNull();
    expect((await answerWaitlist(request, { db: d1(db), ...KEYS })).status).toBe(413);
    // Just under the limit is read
    const fits = JSON.stringify({ email: 'reader@example.com', website: '' }).padEnd(MAX_BODY, ' ');
    expect((await send({ raw: fits })).status).toBe(200);
    for (const type of ['application/x-www-form-urlencoded', 'text/plain', 'multipart/form-data; boundary=x']) {
        expect([type, (await send({ type })).status]).toEqual([type, 415]);
    }
    expect((await send({ type: 'application/json; charset=UTF-8', body: { email: 'other@example.com' } })).status).toBe(200);
    expect(rows()).toHaveLength(2);
});

test('six sends from one address within ten minutes: the sixth is answered 429 with Retry-After, and a new window starts after', async () => {
    for (let i = 0; i < RATE_LIMIT.max; i++) {
        expect((await send({ body: { email: `reader${i}@example.com` } })).status).toBe(200);
        clock += 1000;
    }
    const limited = await send({ body: { email: 'reader9@example.com' } });
    expect(limited).toMatchObject({ status: 429, body: { ok: false, error: 'rate_limited' } });
    expect(limited.headers.get('Retry-After')).toBe(String(RATE_LIMIT.windowSeconds - 5));
    expect(rows()).toHaveLength(RATE_LIMIT.max);
    // Turnstile is not asked for a sender over the limit
    expect(verified).toHaveLength(RATE_LIMIT.max);
    // Another sender is counted on its own
    expect((await send({ body: { email: 'other@example.com' }, ip: '198.51.100.20' })).status).toBe(200);
    // The window over, the sender may send again
    clock += RATE_LIMIT.windowSeconds * 1000;
    expect((await send({ body: { email: 'reader9@example.com' } })).status).toBe(200);
    expect(rows()).toHaveLength(RATE_LIMIT.max + 2);
});

test('the rate limit keeps a keyed hash of the IP address, never the address, and forgets ended windows', async () => {
    await send({ ip: VISITOR });
    clock += (RATE_LIMIT.windowSeconds + 1) * 1000;
    await send({ ip: '2001:db8::1', body: { email: 'other@example.com' } });
    const kept = limits();
    // The first sender's window had ended: deleted as the second came in
    expect(kept).toHaveLength(1);
    expect(kept[0]!.ip_hash).toMatch(/^[0-9a-f]{64}$/);
    const dump = JSON.stringify(db.query('SELECT * FROM waitlist_rate_limits').all()) + JSON.stringify(rows());
    for (const ip of [VISITOR, '2001:db8::1']) expect(dump).not.toContain(ip);
    // The salt is the hash's key: the same address under another salt is another row
    clock += 1000;
    await send({ ip: '2001:db8::1', body: { email: 'third@example.com' }, config: { ipSalt: 'another-salt' } });
    expect(limits()).toHaveLength(2);
});

test('Turnstile: no token, a failed check, or a token of another site or form is refused with 403; its outage with 503', async () => {
    expect(await send({ token: null })).toMatchObject({ status: 403, body: { error: 'challenge_failed' } });
    expect(await send({ token: 'x'.repeat(2049) })).toMatchObject({ status: 403, body: { error: 'challenge_failed' } });
    for (const result of [{ success: false }, { success: true, hostname: 'evil.example', action: 'waitlist' }, { success: true, hostname: 'e-sp9.dev', action: 'login' }, { success: true }]) {
        verdict = result;
        expect([result, (await send({ ip: `198.51.100.${verified.length}` })).status]).toEqual([result, 403]);
    }
    verdict = new Error('network');
    expect(await send({ ip: '198.51.100.99' })).toMatchObject({ status: 503, body: { error: 'unavailable' } });
    expect(rows()).toEqual([]);
});

test('on e-sp9.dev, without D1, a key or the salt, with a test key, or from a loopback address, nothing is taken (503) and nothing is asked', async () => {
    const cases: [string, Partial<WaitlistConfig> & { db?: D1Database }, string?][] = [
        ['no D1', { db: undefined }],
        ['① no site key', { turnstileSiteKey: undefined }],
        ['① empty site key', { turnstileSiteKey: '' }],
        ['② no secret', { turnstileSecret: undefined }],
        ['② empty secret', { turnstileSecret: '' }],
        ['③ no salt', { ipSalt: undefined }],
        ...TEST_SITE_KEYS.map(key => [`④ test site key ${key}`, { turnstileSiteKey: key }] as [string, Partial<WaitlistConfig>]),
        ...TEST_SECRETS.map(key => [`⑤ test secret ${key}`, { turnstileSecret: key }] as [string, Partial<WaitlistConfig>]),
        // ⑥ wrangler dev passes on the CF-Connecting-IP a client sends: it makes nothing local
        ['⑥ loopback sender, no keys', { turnstileSiteKey: undefined, turnstileSecret: undefined, ipSalt: undefined }, '127.0.0.1'],
        ['⑥ loopback sender (IPv6), no keys', { turnstileSiteKey: undefined, turnstileSecret: undefined, ipSalt: undefined }, '::1'],
        ['⑥ loopback sender, test keys', { turnstileSiteKey: TEST_KEYS.site, turnstileSecret: TEST_KEYS.secret }, '127.0.0.1'],
    ];
    for (const [what, config, ip] of cases) {
        // Even a body that would be refused otherwise: the keys are checked first
        for (const body of [{ email: 'reader@example.com', website: '' }, { email: 'not an address' }, { email: 'bot@example.com', website: 'x' }]) {
            const response = await send({ body, config, ip: ip ?? VISITOR });
            expect([what, body.email, response.status, response.body, response.headers.get('Cache-Control')])
                .toEqual([what, body.email, 503, { ok: false, error: 'unavailable' }, 'no-store']);
        }
    }
    // Neither D1 nor Turnstile was asked anything
    expect(verified).toEqual([]);
    expect(limits()).toEqual([]);
    expect(rows()).toEqual([]);
    for (const key of [...TEST_SITE_KEYS, ...TEST_SECRETS]) expect([key, isTurnstileTestKey(key)]).toEqual([key, true]);
    for (const key of [SITE_KEY, SECRET, '0x4AAAAAAABkMYinukE8nzY', '0x4AAAAAAABkMYinukE8nzYS_3TrM8eMnn']) expect([key, isTurnstileTestKey(key)]).toEqual([key, false]);
});

test('on e-sp9.dev a token counts only if Turnstile issued it on e-sp9.dev for this form, whatever the sender', async () => {
    for (const [result, ip] of [
        [{ success: true, hostname: 'example.com', action: '' }, VISITOR],
        [{ success: true, hostname: 'example.com', action: '' }, '127.0.0.1'],
        [{ success: true, hostname: 'localhost', action: 'waitlist' }, '127.0.0.1'],
        [{ success: true, hostname: 'e-sp9.dev' }, VISITOR],
    ] as const) {
        verdict = result;
        expect([result, ip, (await send({ ip, body: { email: `x${verified.length}@example.com` } })).status]).toEqual([result, ip, 403]);
    }
    expect(rows()).toEqual([]);
    verdict = { success: true, hostname: 'e-sp9.dev', action: 'waitlist' };
    expect((await send({ ip: '127.0.0.1' })).status).toBe(200);
    expect(rows()).toHaveLength(1);
});

test('at localhost only, Cloudflare\'s test keys stand in for missing ones', async () => {
    const none = { turnstileSiteKey: undefined, turnstileSecret: undefined, ipSalt: undefined };
    verdict = { success: true, hostname: 'example.com', action: '' };
    // The dev server, and wrangler dev with --local-upstream 127.0.0.1: the host of the URL
    for (const [origin, email] of [['http://localhost:3000', 'one@example.com'], ['http://127.0.0.1', 'two@example.com'], ['http://[::1]:8787', 'three@example.com']] as const) {
        const response = await send({ url: `${origin}/api/waitlist`, origin, ip: null, body: { email }, config: none });
        expect([origin, response.status]).toEqual([origin, 200]);
    }
    expect(verified.map(({ secret }) => secret)).toEqual([TEST_KEYS.secret, TEST_KEYS.secret, TEST_KEYS.secret]);
    expect(rows()).toHaveLength(3);
    // A test key set on purpose works there too, and the sender's address does not matter
    expect((await send({ url: 'http://127.0.0.1/api/waitlist', origin: 'http://127.0.0.1', ip: VISITOR, body: { email: 'four@example.com' }, config: { ...none, turnstileSecret: TEST_SECRETS[0] } })).status).toBe(200);
    // A real secret used locally still needs the token to be for this form
    verified = [];
    verdict = { success: true, hostname: 'localhost', action: 'other' };
    expect((await send({ url: 'http://localhost:3000/api/waitlist', origin: 'http://localhost:3000', ip: null, body: { email: 'five@example.com' } })).status).toBe(403);
    expect(verified[0]!.secret).toBe(SECRET);

    const at = (url: string, ip?: string) => new Request(url, { headers: ip ? { 'CF-Connecting-IP': ip } : {} });
    expect(isLocalRequest(at('http://localhost:3000/omnis'))).toBe(true);
    expect(isLocalRequest(at('http://127.0.0.1/omnis', VISITOR))).toBe(true);
    expect(isLocalRequest(at('http://[::1]:8787/omnis'))).toBe(true);
    for (const [url, ip] of [[`${SITE}/omnis`, '127.0.0.1'], [`${SITE}/omnis`, '::1'], [`${SITE}/omnis`, undefined], ['http://e-sp9.dev/omnis', '127.0.0.1'],
        ['https://www.e-sp9.dev/omnis', '127.0.0.1'], ['https://localhost.example/omnis', '127.0.0.1'], ['https://127.0.0.1.nip.io/omnis', undefined]] as const) {
        expect([url, ip, isLocalRequest(at(url, ip))]).toEqual([url, ip, false]);
    }
});

/** The assets as Cloudflare serves /omnis: an ETag, and 304 for a request that names it */
function omnisAssets(html: string, asked: Headers[] = []) {
    const etag = '"omnis-abc123"';
    return {
        etag,
        asked,
        async fetch(request: Request) {
            asked.push(request.headers);
            const path = new URL(request.url).pathname;
            if (path !== '/omnis') return new Response(null, { status: 307, headers: { Location: '/omnis' } });
            const headers = { 'Content-Type': 'text/html; charset=utf-8', ETag: etag, 'Cache-Control': 'public, max-age=0, must-revalidate' };
            if (request.headers.get('If-None-Match') === etag) return new Response(null, { status: 304, headers });
            return new Response(html, { headers });
        },
    };
}

const PAGE = '<!doctype html><form id="waitlist-form" method="post"><fieldset disabled></fieldset></form><form id="other"></form>';

test('/omnis gets the site key on its form: the configured one, the test key at localhost only, never a test key on e-sp9.dev', async () => {
    const run = async (url: string, ip: string, key?: string) => {
        const assets = omnisAssets(PAGE);
        const response = await worker.fetch(new Request(url, { headers: { 'CF-Connecting-IP': ip } }), { ASSETS: assets, TURNSTILE_SITE_KEY: key }, { waitUntil() { } });
        return response.text();
    };
    expect(await run(`${SITE}/omnis`, VISITOR, SITE_KEY)).toContain(`<form id="waitlist-form" method="post" data-sitekey="${SITE_KEY}">`);
    expect((await run(`${SITE}/omnis`, VISITOR, SITE_KEY)).match(/data-sitekey/g)).toHaveLength(1);
    expect(await run('http://127.0.0.1/omnis', '127.0.0.1')).toContain(`data-sitekey="${TEST_KEYS.site}"`);
    expect(await run('http://localhost:3000/omnis', VISITOR, SITE_KEY)).toContain(`data-sitekey="${SITE_KEY}"`);
    // On the site: none without a key, none for a loopback sender, and never a test key
    expect(await run(`${SITE}/omnis`, VISITOR)).toBe(PAGE);
    expect(await run(`${SITE}/omnis`, '127.0.0.1')).toBe(PAGE);
    for (const key of TEST_SITE_KEYS) {
        expect([key, await run(`${SITE}/omnis`, VISITOR, key)]).toEqual([key, PAGE]);
        expect([key, await run(`${SITE}/omnis`, '127.0.0.1', key)]).toEqual([key, PAGE]);
    }
    expect(siteKeyFor(new Request(`${SITE}/omnis`, { headers: { 'CF-Connecting-IP': '127.0.0.1' } }))).toBe('');
    // The paths that redirect to the page are passed on as the assets answer them
    for (const path of ['/omnis/', '/omnis.html']) {
        const response = await worker.fetch(new Request(`${SITE}${path}`), { ASSETS: omnisAssets(PAGE), TURNSTILE_SITE_KEY: SITE_KEY }, { waitUntil() { } });
        expect([path, response.status, response.headers.get('Location')]).toEqual([path, 307, '/omnis']);
    }
    // Only an HTML page of 200 is rewritten
    const missing = await serveOmnisPage(new Request(`${SITE}/omnis`), { fetch: async () => new Response('gone', { status: 404, headers: { 'Content-Type': 'text/html' } }) }, SITE_KEY);
    expect([missing.status, await missing.text()]).toEqual([404, 'gone']);
});

test('/omnis is never answered 304 from the file\'s ETag: a key set after a visit reaches the form at once', async () => {
    const asked: Headers[] = [];
    const assets = omnisAssets(PAGE, asked);
    const open = (key: string | undefined, headers: Record<string, string> = {}) =>
        worker.fetch(new Request(`${SITE}/omnis`, { headers: { 'CF-Connecting-IP': VISITOR, ...headers } }), { ASSETS: assets, TURNSTILE_SITE_KEY: key }, { waitUntil() { } });

    // Before the key is set: the page without it, and nothing to revalidate against
    const first = await open(undefined);
    expect([first.status, await first.text()]).toEqual([200, PAGE]);
    expect([first.headers.get('ETag'), first.headers.get('Last-Modified'), first.headers.get('Cache-Control')]).toEqual([null, null, 'no-cache']);

    // The key set without a build: a browser that still holds the file's ETag (or a date) asks again
    const again = await open(SITE_KEY, { 'If-None-Match': assets.etag, 'If-Modified-Since': 'Sat, 12 Dec 2026 00:00:00 GMT' });
    expect(again.status).toBe(200);
    expect(await again.text()).toContain(`data-sitekey="${SITE_KEY}"`);
    expect([again.headers.get('ETag'), again.headers.get('Cache-Control')]).toEqual([null, 'no-cache']);
    // The assets were never asked with the browser's conditions
    expect(asked.map(headers => [headers.get('If-None-Match'), headers.get('If-Modified-Since')])).toEqual([[null, null], [null, null]]);
    // Other files keep their own caching
    const other = await worker.fetch(new Request(`${SITE}/things`, { headers: { 'If-None-Match': assets.etag } }), {
        ASSETS: { fetch: async (request: Request) => new Response(null, { status: request.headers.get('If-None-Match') ? 304 : 200 }) },
    }, { waitUntil() { } });
    expect(other.status).toBe(304);
});

test('localhost is served, not sent to e-sp9.dev: wrangler dev with --local-upstream; every other host still is', async () => {
    const env = { ASSETS: { fetch: async (request: Request) => new Response(`asset ${new URL(request.url).pathname}`) } };
    for (const origin of ['http://localhost:8787', 'http://127.0.0.1', 'http://[::1]:8787']) {
        const response = await worker.fetch(new Request(`${origin}/things?a=1`), env, { waitUntil() { } });
        expect([origin, response.status, await response.text()]).toEqual([origin, 200, 'asset /things']);
    }
    for (const origin of ['https://www.e-sp9.dev', 'http://esp-9.dev', 'https://localhost.example', 'https://evil.example']) {
        const response = await worker.fetch(new Request(`${origin}/things?a=1`, { headers: { 'CF-Connecting-IP': '127.0.0.1' } }), env, { waitUntil() { } });
        expect([origin, response.status, response.headers.get('Location')]).toEqual([origin, 301, 'https://e-sp9.dev/things?a=1']);
    }
});

test('the Worker answers /api/waitlist with its D1 and all its keys', async () => {
    const env = {
        ASSETS: { fetch: async () => { throw new Error('/api/waitlist is answered by the Worker'); } },
        VIEWS_DB: d1(db),
        TURNSTILE_SITE_KEY: SITE_KEY,
        TURNSTILE_SECRET_KEY: SECRET,
        WAITLIST_IP_SALT: SALT,
    };
    const post = () => new Request(`${SITE}/api/waitlist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: SITE, 'Sec-Fetch-Site': 'same-origin', 'CF-Connecting-IP': VISITOR, [TOKEN_HEADER]: 'a-real-token' },
        body: JSON.stringify({ email: 'reader@example.com', website: '' }),
    });
    // The Worker's own siteverify, without the network: Turnstile's answer for a token issued on the site
    const original = globalThis.fetch;
    const calls: { url: string; secret: unknown; response: unknown; remoteip: unknown }[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const form = init?.body as FormData;
        calls.push({ url: String(input), secret: form.get('secret'), response: form.get('response'), remoteip: form.get('remoteip') });
        return Response.json({ success: true, hostname: 'e-sp9.dev', action: 'waitlist' });
    }) as typeof fetch;
    try {
        const response = await worker.fetch(post(), env, { waitUntil() { } });
        expect([response.status, await response.json()]).toEqual([200, { ok: true }]);
        // Without the site key the Worker takes nothing, and asks Turnstile nothing
        const keyless = await worker.fetch(post(), { ...env, TURNSTILE_SITE_KEY: undefined }, { waitUntil() { } });
        expect(keyless.status).toBe(503);
    } finally {
        globalThis.fetch = original;
    }
    expect(calls).toEqual([{ url: 'https://challenges.cloudflare.com/turnstile/v0/siteverify', secret: SECRET, response: 'a-real-token', remoteip: VISITOR }]);
    expect(rows()).toHaveLength(1);
    const get = await worker.fetch(new Request(`${SITE}/api/waitlist`), env, { waitUntil() { } });
    expect(get.status).toBe(405);
});

test('keys set with spaces or a line break around them are read without them, and a test key so set is still refused', async () => {
    const padded = { turnstileSiteKey: ` ${SITE_KEY}\n`, turnstileSecret: `${SECRET}\n`, ipSalt: `  ${SALT} ` };
    expect((await send({ config: padded })).status).toBe(200);
    expect(verified).toEqual([{ secret: SECRET, token: 'token', ip: VISITOR }]);
    for (const config of [{ turnstileSecret: ' \n' }, { turnstileSiteKey: '   ' }, { ipSalt: '\n' },
        { turnstileSiteKey: ` ${TEST_SITE_KEYS[0]}\n` }, { turnstileSecret: `\n${TEST_SECRETS[0]} ` }]) {
        expect([config, (await send({ config, body: { email: 'other@example.com' } })).status]).toEqual([config, 503]);
    }
    expect(rows()).toHaveLength(1);
    const at = (url: string) => new Request(url);
    expect(siteKeyFor(at(`${SITE}/omnis`), ` ${SITE_KEY}\n`)).toBe(SITE_KEY);
    expect(siteKeyFor(at(`${SITE}/omnis`), ` ${TEST_KEYS.site} `)).toBe('');
    expect(siteKeyFor(at('http://127.0.0.1/omnis'), ' \n')).toBe(TEST_KEYS.site);
});
