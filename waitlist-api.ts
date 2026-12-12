import type { Context, D1Database } from './analytics-api';
import { isValidEmail, normalizeEmail, trimEmail } from './waitlist-email';

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/waitlist: the release notice form on /omnis (omnis-waitlist.ts).
// Takes one address and keeps it in D1 (migrations/0003_omnis_waitlist.sql),
// the same answer for a new address and one already there. Nothing reads the
// list back over HTTP and nothing is mailed from here (docs/WAITLIST.md).
//
// In order: the keys (on e-sp9.dev, without D1, the Turnstile site key and
// secret, or the salt for the hash, or with one of Cloudflare's test keys,
// nothing is taken: 503, before D1 or Turnstile is asked anything), the same
// origin only, a body of 2 KB at most, a hidden field that only bots fill
// (answered as if registered, nothing kept), the address, the rate limit per
// sender in D1 (a keyed hash of the IP address, never the address itself), and
// Cloudflare Turnstile, whose token must have been issued on e-sp9.dev for this
// form. Only at localhost (the dev server, wrangler dev with --local-upstream)
// do the test keys stand in for missing ones, so the whole flow runs locally.
// ─────────────────────────────────────────────────────────────────────────────

/** The largest body taken: an address and the hidden field. The Turnstile token comes in TOKEN_HEADER. */
export const MAX_BODY = 2048;
/** The Turnstile token, up to 2048 characters: kept out of the body and its limit */
export const TOKEN_HEADER = 'X-Turnstile-Token';
const MAX_TOKEN = 2048;
/** Attempts a sender may make in a window, counted before Turnstile and the write */
export const RATE_LIMIT = { windowSeconds: 600, max: 5 };

/**
 * Cloudflare's Turnstile keys that always pass, for local use only
 * (developers.cloudflare.com/turnstile/troubleshooting/testing/)
 */
export const TEST_KEYS = { site: '1x00000000000000000000AA', secret: '1x0000000000000000000000000000000AA' };
/** Every test key, site key or secret, that passes, fails or asks for an interaction: 1x, 2x or 3x and zeros */
const TEST_KEY = /^[123]x0{10,}/i;
export const isTurnstileTestKey = (key: string) => TEST_KEY.test(key);
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
/** The host Turnstile must have issued the token on, outside local use */
const SITE_HOST = 'e-sp9.dev';

export interface WaitlistConfig {
    db?: D1Database;
    /** Site key of the Turnstile widget (TURNSTILE_SITE_KEY): without it the page asks for no token */
    turnstileSiteKey?: string;
    /** Secret of the Turnstile widget (TURNSTILE_SECRET_KEY) */
    turnstileSecret?: string;
    /** Key of the hash the rate limit keeps senders under (WAITLIST_IP_SALT) */
    ipSalt?: string;
}

export interface SiteverifyResult {
    success: boolean;
    hostname?: string;
    action?: string;
}

export interface WaitlistDeps {
    verify: (secret: string, token: string, ip: string | null) => Promise<SiteverifyResult>;
    now: () => number;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * A request to this machine, by the host of its URL alone: the dev server, or
 * wrangler dev started with --local-upstream 127.0.0.1 (without it, wrangler dev
 * passes requests on as for e-sp9.dev). e-sp9.dev and every other host is the
 * site, whatever CF-Connecting-IP says: wrangler dev passes on the one a client sends.
 */
export function isLocalRequest(request: Request): boolean {
    return LOCAL_HOSTS.has(new URL(request.url).hostname);
}

/** The keys to take an address with: the test keys stand in for missing ones locally; elsewhere null unless all are real */
/** A configured value without the spaces or line break around it (a secret pasted with a newline) */
const clean = (value?: string) => value?.trim() ?? '';

function keysFor(request: Request, config: WaitlistConfig): { secret: string; salt: string; local: boolean } | null {
    const [siteKey, secret, salt] = [clean(config.turnstileSiteKey), clean(config.turnstileSecret), clean(config.ipSalt)];
    if (isLocalRequest(request)) return { secret: secret || TEST_KEYS.secret, salt: salt || 'local', local: true };
    if (!siteKey || !secret || !salt || isTurnstileTestKey(siteKey) || isTurnstileTestKey(secret)) return null;
    return { secret, salt, local: false };
}

/** The Turnstile site key for the page: the test key locally where none is set; on the site only a real one */
export function siteKeyFor(request: Request, configured?: string): string {
    const key = clean(configured);
    if (isLocalRequest(request)) return key || TEST_KEYS.site;
    return key && !isTurnstileTestKey(key) ? key : '';
}

/** What the Worker serves the site's files from (wrangler.jsonc assets) */
export interface Assets {
    fetch(request: Request): Promise<Response>;
}

/**
 * /omnis with the site key on its form (data-sitekey), which omnis-waitlist.ts reads.
 * The key can change without a build, so the page is never revalidated against the
 * file's own ETag (a 304 would keep a form without the key): asked for without the
 * browser's conditions, and sent without validators, to be fetched again every time.
 */
export async function serveOmnisPage(request: Request, assets: Assets, siteKey: string): Promise<Response> {
    const headers = new Headers(request.headers);
    headers.delete('If-None-Match');
    headers.delete('If-Modified-Since');
    const page = await assets.fetch(new Request(request, { headers }));
    const type = page.headers.get('Content-Type') ?? '';
    if (page.status !== 200 || !type.startsWith('text/html')) return page;
    const html = siteKey
        ? new HTMLRewriter().on('form#waitlist-form', { element: form => void form.setAttribute('data-sitekey', siteKey) }).transform(page)
        : page;
    const fresh = new Response(html.body, html);
    fresh.headers.delete('ETag');
    fresh.headers.delete('Last-Modified');
    fresh.headers.set('Cache-Control', 'no-cache');
    return fresh;
}

function reply(status: number, body: { ok: boolean; error?: string }, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            ...headers,
        },
    });
}

const fail = (status: number, error: string, headers?: Record<string, string>) => reply(status, { ok: false, error }, headers);

/** Sent from a page of this site: the Origin of the request's own URL, and not cross-site where the browser says */
function fromSameOrigin(request: Request): boolean {
    if (request.headers.get('Origin') !== new URL(request.url).origin) return false;
    const site = request.headers.get('Sec-Fetch-Site');
    return site === null || site === 'same-origin';
}

/** The body as text, or null past MAX_BODY bytes (read no further) */
async function readBody(request: Request): Promise<string | null> {
    const length = Number(request.headers.get('Content-Length'));
    if (length > MAX_BODY) return null;
    if (!request.body) return '';
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BODY) {
            await reader.cancel().catch(() => { });
            return null;
        }
        chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, at);
        at += chunk.byteLength;
    }
    return new TextDecoder().decode(bytes);
}

async function hashSender(salt: string, ip: string): Promise<string> {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', encoder.encode(salt), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(ip)));
    return Array.from(mac, byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function siteverify(secret: string, token: string, ip: string | null): Promise<SiteverifyResult> {
    const form = new FormData();
    form.append('secret', secret);
    form.append('response', token);
    if (ip) form.append('remoteip', ip);
    const response = await fetch(SITEVERIFY, { method: 'POST', body: form });
    if (!response.ok) throw new Error(`siteverify answered ${response.status}`);
    return await response.json() as SiteverifyResult;
}

// One attempt more for the sender, in a new window once the last one has ended
const COUNT_ATTEMPT = 'INSERT INTO waitlist_rate_limits (ip_hash, window_start, count) VALUES (?1, ?2, 1) '
    + 'ON CONFLICT(ip_hash) DO UPDATE SET '
    + 'count = CASE WHEN window_start <= ?3 THEN 1 ELSE count + 1 END, '
    + 'window_start = CASE WHEN window_start <= ?3 THEN excluded.window_start ELSE window_start END '
    + 'RETURNING window_start, count';
const FORGET_ENDED = 'DELETE FROM waitlist_rate_limits WHERE window_start <= ?1';
const ADD_ADDRESS = 'INSERT INTO omnis_waitlist (email_norm, email_raw, status, created_at, updated_at) '
    + "VALUES (?1, ?2, 'active', ?3, ?3) ON CONFLICT(email_norm) DO NOTHING";

const DEFAULT_DEPS: WaitlistDeps = { verify: siteverify, now: () => Date.now() };

export async function answerWaitlist(
    request: Request,
    config: WaitlistConfig,
    ctx?: Context,
    deps: WaitlistDeps = DEFAULT_DEPS,
): Promise<Response> {
    if (request.method !== 'POST') return fail(405, 'method_not_allowed', { Allow: 'POST' });
    // Before anything is read or asked: on the site, all four in place and none of them a test key
    const keys = keysFor(request, config);
    const { db } = config;
    if (!keys || !db) return fail(503, 'unavailable');
    const { secret, salt, local } = keys;
    if (!fromSameOrigin(request)) return fail(403, 'forbidden');
    const mediaType = request.headers.get('Content-Type')?.split(';', 1)[0]?.trim().toLowerCase();
    if (mediaType !== 'application/json') return fail(415, 'unsupported_media_type');
    const text = await readBody(request);
    if (text === null) return fail(413, 'too_large');

    let body: unknown;
    try {
        body = JSON.parse(text);
    } catch {
        return fail(400, 'bad_request');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'bad_request');
    const { email, website } = body as { email?: unknown; website?: unknown };

    // Only a bot fills the hidden field: it is told it is registered, and nothing is kept or checked
    if (typeof website === 'string' && website.trim() !== '') return reply(200, { ok: true });
    if (typeof email !== 'string' || !isValidEmail(email)) return fail(400, 'invalid_email');

    const ip = request.headers.get('CF-Connecting-IP');
    const now = Math.floor(deps.now() / 1000);
    const ended = now - RATE_LIMIT.windowSeconds;
    let attempts: { window_start: number; count: number } | null;
    try {
        attempts = await db.prepare(COUNT_ATTEMPT).bind(await hashSender(salt, ip ?? ''), now, ended).first();
    } catch {
        return fail(503, 'unavailable');
    }
    ctx?.waitUntil(db.prepare(FORGET_ENDED).bind(ended).run().catch(() => { }));
    if (!attempts) return fail(503, 'unavailable');
    if (attempts.count > RATE_LIMIT.max) {
        const wait = Math.max(1, attempts.window_start + RATE_LIMIT.windowSeconds - now);
        return fail(429, 'rate_limited', { 'Retry-After': String(wait) });
    }

    const token = request.headers.get(TOKEN_HEADER) ?? '';
    if (!token || token.length > MAX_TOKEN) return fail(403, 'challenge_failed');
    let verdict: SiteverifyResult;
    try {
        verdict = await deps.verify(secret, token, ip);
    } catch {
        return fail(503, 'unavailable');
    }
    // On the site, a token issued on it for this form, always. Locally the test keys answer for any host and action.
    const issuedHere = local
        ? isTurnstileTestKey(secret) || verdict.action === 'waitlist'
        : verdict.hostname === SITE_HOST && verdict.action === 'waitlist';
    if (verdict.success !== true || !issuedHere) return fail(403, 'challenge_failed');

    try {
        const at = new Date(deps.now()).toISOString();
        await db.prepare(ADD_ADDRESS).bind(normalizeEmail(email), trimEmail(email), at).run();
    } catch {
        return fail(503, 'unavailable');
    }
    return reply(200, { ok: true });
}
