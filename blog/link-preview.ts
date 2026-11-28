// ─────────────────────────────────────────────────────────────────────────────
// Link previews — what a link card shows of the page a link leads to: its title,
// a line of its description, and its icon and picture when it has them.
// Pages are read at build time, each once, and only for a few seconds: one that
// cannot be read in that time, or says nothing to show, leaves its link as text.
// Its picture and icon are checked the same way, and left out when they would not show.
// Only addresses on the open internet are ever connected to, redirects included.
// ─────────────────────────────────────────────────────────────────────────────

import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { checkServerIdentity } from 'node:tls';
import { unesc } from './html';

export interface LinkPreview {
    title: string;
    /** Empty when the page has none */
    description: string;
    /** https URL of the page's picture (og:image), or null */
    image: string | null;
    /** https URL of the page's icon, or null */
    icon: string | null;
}

/** How long one page may take, from looking up its host to the last byte read, in ms. Its picture and icon get as long again. */
export const PREVIEW_TIMEOUT = 3_000;

/**
 * How long all the cards of a build may take together, in ms. Pages not read by then leave their
 * links as text, and the build goes on: the deploy job has 10 minutes in all.
 */
export const PREVIEWS_BUDGET = 60_000;

/** Bytes read of a page at most. What a card shows is in <head>, near the top. */
const MAX_BYTES = 1_000_000;

/** Pages read at the same time */
const CONCURRENCY = 6;

/** Redirects followed at most; each is checked as the first request is */
const MAX_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** Characters kept of a title and a description: what the card can show and some more */
const TITLE_LENGTH = 160;
const DESCRIPTION_LENGTH = 240;

/** A plain name, without anything that tells whose site is asking */
const USER_AGENT = 'Mozilla/5.0 (compatible; link-preview)';

/**
 * Sends a request for `url` over a connection to `address`, an address of its host that has been
 * checked to be on the open internet. Never follows a redirect: where each one leads is checked first.
 */
export type Connect = (url: string, init: RequestInit & { address: string }) => Promise<Response>;

/** The addresses of a host name */
export type Resolve = (hostname: string) => Promise<string[]>;

export interface PreviewOptions {
    connect?: Connect;
    resolve?: Resolve;
    /** For one page, in ms */
    timeout?: number;
    /** For all the pages of one call, in ms */
    budget?: number;
    /** Previews already asked for, by page: the dev server keeps one between requests */
    cache?: Map<string, Promise<LinkPreview | null>>;
}

interface Network {
    connect: Connect;
    resolve: Resolve;
    timeout: number;
}

/**
 * Addresses that are not on the open internet: this machine, private and shared networks, link-local
 * ones (where clouds answer with their metadata, 169.254.169.254), the address through which Azure's
 * hosts serve the machines on them (168.63.129.16; GitHub's runners are such machines), multicast, and
 * those set aside for documentation, benchmarks and the like. A link may lead anywhere, so the build
 * connects to none of them. IPv4 addresses written as IPv6 (::ffff:10.0.0.1) are held to the IPv4 ranges.
 */
const INTERNAL = new BlockList();
for (const [network, prefix] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
    ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
    ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
    // Azure's host: DNS, DHCP and the agent's channel of each virtual machine
    ['168.63.129.16', 32],
] as const) INTERNAL.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
    // Unspecified, loopback, and the old IPv4-compatible form
    ['::', 96],
    // NAT64, which would pass on to any IPv4 address, private ones too
    ['64:ff9b::', 96], ['64:ff9b:1::', 48],
    ['100::', 64], ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20], ['5f00::', 16],
    ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) INTERNAL.addSubnet(network, prefix, 'ipv6');

/** Whether an address is on the open internet, so that the build may connect to it */
export function isPublicAddress(address: string): boolean {
    const family = isIP(address);
    if (family === 0) return false;
    try {
        return !INTERNAL.check(address, family === 6 ? 'ipv6' : 'ipv4');
    } catch {
        return false;
    }
}

const resolveHost: Resolve = async (hostname) => (await lookup(hostname, { all: true, verbatim: true })).map(({ address }) => address);

/**
 * The real connection: to the address, with the host name in the Host header and in TLS, where the
 * certificate must be the host's. The address is used as it is, never looked up again.
 */
export const connectTo: Connect = (url, { address, headers, ...init }) => {
    const target = new URL(url);
    const host = target.hostname.replace(/^\[|\]$/g, '');
    target.hostname = isIP(address) === 6 ? `[${address}]` : address;
    const request: BunFetchRequestInit = {
        ...init,
        headers: { ...(headers as Record<string, string>), Host: new URL(url).host },
        tls: target.protocol === 'https:'
            ? { ...(isIP(host) ? {} : { serverName: host }), checkServerIdentity: (_name, cert) => checkServerIdentity(host, cert) }
            : undefined,
    };
    return fetch(target, request);
};

/**
 * Fetches `url` from the open internet only. Before each connection, the first and one for every
 * redirect, the host is looked up and each of its addresses must be public; the connection then goes
 * to one of those very addresses. Null when the request, or a redirect, would go anywhere else, or
 * when the redirects go on too long. With the response, the URL it answers for.
 */
async function fetchPublic(url: string, init: RequestInit, { connect, resolve }: Network): Promise<{ response: Response; url: string } | null> {
    let current = new URL(url);
    for (let redirects = 0; ; redirects++) {
        if ((current.protocol !== 'https:' && current.protocol !== 'http:') || current.username || current.password) return null;
        const host = current.hostname.replace(/^\[|\]$/g, '');
        const addresses = isIP(host) ? [host] : await resolve(host);
        if (addresses.length === 0 || !addresses.every(isPublicAddress)) return null;
        // IPv4 first: the build may run where there is no IPv6, as on GitHub's runners
        const address = addresses.find((a) => isIP(a) === 4) ?? addresses[0]!;
        const response = await connect(current.href, { ...init, redirect: 'manual', address });
        const location = REDIRECT_STATUSES.has(response.status) ? response.headers.get('location') : null;
        if (location === null) return { response, url: current.href };
        await response.body?.cancel();
        if (redirects >= MAX_REDIRECTS || !URL.canParse(location, current)) return null;
        current = new URL(location, current);
    }
}

/** The page a link leads to, which its preview is fetched and looked up by: its URL without the fragment */
export function pageKey(href: string): string {
    const url = new URL(href);
    url.hash = '';
    return url.href;
}

/** Text from a page as one line, at most `length` characters */
function clean(text: string, length: number): string {
    // Without the controls that would turn the text around, or the text after it on the card
    const line = unesc(text).replace(/[‪-‮⁦-⁩]/g, '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
    const chars = [...line];
    return chars.length > length ? `${chars.slice(0, length - 1).join('').trimEnd()}…` : line;
}

/** An https URL from a page, resolved against it; null for anything else (data:, javascript:, plain http) */
function httpsUrl(value: string | undefined, base: string): string | null {
    const href = unesc(value ?? '').trim();
    if (!href || !URL.canParse(href, base)) return null;
    const url = new URL(href, base);
    return url.protocol === 'https:' ? url.href : null;
}

/** Of the icons a page names, the one that looks best at 16px: a vector, else the smallest from 32px up */
function rankIcon(rel: string, sizes: string): number {
    if (rel.includes('apple-touch-icon')) return 3000;
    if (/\bany\b/i.test(sizes)) return 0;
    const size = Math.max(0, ...[...sizes.matchAll(/(\d+)x(\d+)/gi)].map((m) => Number(m[1])));
    if (size === 0) return 2000;
    return size >= 32 ? size : 2500 - size;
}

/**
 * The elements a head may hold (with <html> and <head> themselves). A browser takes any other element,
 * where neither </head> nor <body> is written, for the start of the body. The content of a <noscript>
 * comes to HTMLRewriter as text, so an <img> in one does not end the head.
 */
const HEAD_ELEMENTS = new Set(['html', 'head', 'base', 'link', 'meta', 'noscript', 'script', 'style', 'template', 'title']);

/**
 * What a card shows of a page, read from its <head>: Open Graph first, then the Twitter card,
 * then the plain title and description. Null when the page has no title. Nothing is taken from the
 * body, where an <svg> may have a <title> of its own. `base` is the URL the page came from, for its relative URLs.
 */
export async function parsePreview(html: string, base: string): Promise<LinkPreview | null> {
    const meta = new Map<string, string>();
    const icons: { href: string; rank: number }[] = [];
    let title: string | null = null;
    let reading = false;
    // Until </head>, <body>, or the first element that has no place in a head, as a browser reads it
    let inHead = true;
    // The contents of a <template> in the head are not the page's
    let inTemplate = 0;
    const inThePagesHead = () => inHead && inTemplate === 0;

    await new HTMLRewriter()
        .on('*', {
            element(el) {
                if (inTemplate > 0 || !inHead) return;
                if (el.tagName === 'template') {
                    inTemplate++;
                    el.onEndTag(() => {
                        inTemplate--;
                    });
                } else if (!HEAD_ELEMENTS.has(el.tagName)) {
                    inHead = false;
                }
            },
        })
        .on('head', {
            element(el) {
                el.onEndTag(() => {
                    inHead = false;
                });
            },
        })
        .on('body', {
            element() {
                inHead = false;
            },
        })
        .on('base[href]', {
            element(el) {
                const href = unesc(el.getAttribute('href') ?? '');
                if (inThePagesHead() && URL.canParse(href, base)) base = new URL(href, base).href;
            },
        })
        .on('meta[content]', {
            element(el) {
                const key = (el.getAttribute('property') ?? el.getAttribute('name') ?? '').trim().toLowerCase();
                if (inThePagesHead() && key && !meta.has(key)) meta.set(key, el.getAttribute('content')!);
            },
        })
        .on('link[rel][href]', {
            element(el) {
                const rel = el.getAttribute('rel')!.toLowerCase().split(/\s+/);
                if (!inThePagesHead() || (!rel.includes('icon') && !rel.includes('apple-touch-icon'))) return;
                icons.push({ href: el.getAttribute('href')!, rank: rankIcon(rel.join(' '), el.getAttribute('sizes') ?? '') });
            },
        })
        .on('title', {
            element(el) {
                if (!inThePagesHead() || title !== null) return;
                title = '';
                reading = true;
                el.onEndTag(() => {
                    reading = false;
                });
            },
            text(chunk) {
                if (reading) title += chunk.text;
            },
        })
        .transform(new Response(html))
        .text();

    // The first of these that says something; an empty og:title gives way to the <title>
    const first = (values: (string | null | undefined)[], length: number) =>
        values.map((value) => clean(value ?? '', length)).find(Boolean) ?? '';
    const name = first([meta.get('og:title'), meta.get('twitter:title'), title], TITLE_LENGTH);
    if (!name) return null;
    const image = ['og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src']
        .map((key) => httpsUrl(meta.get(key), base))
        .find((url) => url !== null);
    const icon = icons
        .sort((a, b) => a.rank - b.rank)
        .map(({ href }) => httpsUrl(href, base))
        .find((url) => url !== null);
    return {
        title: name,
        description: first([meta.get('og:description'), meta.get('twitter:description'), meta.get('description')], DESCRIPTION_LENGTH),
        image: image ?? null,
        icon: icon ?? null,
    };
}

/** The character encoding of a page: from its Content-Type, else from a <meta> in its first 1024 bytes, else UTF-8 */
function charsetOf(type: string, bytes: Uint8Array): string {
    const declared = /charset\s*=\s*["']?([\w.:-]+)/i.exec(type)?.[1];
    if (declared) return declared;
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
    return /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(head)?.[1] ?? 'utf-8';
}

/** The body of a response, up to `max` bytes. The rest is never downloaded. */
async function readBytes(response: Response, max: number): Promise<Uint8Array> {
    const reader = response.body?.getReader();
    if (!reader) return new Uint8Array();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (size < max) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        size += value.byteLength;
    }
    if (size >= max) await reader.cancel();
    const bytes = new Uint8Array(Math.min(size, max));
    let offset = 0;
    for (const chunk of chunks) {
        const part = chunk.subarray(0, bytes.length - offset);
        bytes.set(part, offset);
        offset += part.length;
    }
    return bytes;
}

/**
 * Runs `task` with a signal that aborts after `timeout` ms, or when `stop` does.
 * Null when it fails or is stopped; a look-up or a body that stalls is not waited for.
 */
async function within<T>(timeout: number, task: (signal: AbortSignal) => Promise<T>, stop?: AbortSignal): Promise<T | null> {
    const controller = new AbortController();
    const deadline = new Promise<null>((resolve) => controller.signal.addEventListener('abort', () => resolve(null)));
    const timer = setTimeout(() => controller.abort(), timeout);
    const abort = () => controller.abort();
    stop?.addEventListener('abort', abort);
    if (stop?.aborted) abort();
    try {
        return await Promise.race([task(controller.signal), deadline]);
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
        stop?.removeEventListener('abort', abort);
        controller.abort();
    }
}

/** What a card would show of a page, before its picture and icon are checked. Null when it is not an HTML page with a title. */
async function readPage(url: string, network: Network, signal: AbortSignal): Promise<LinkPreview | null> {
    const fetched = await fetchPublic(url, {
        signal,
        headers: { Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1', 'Accept-Language': 'ja,en;q=0.8', 'User-Agent': USER_AGENT },
    }, network);
    if (!fetched) return null;
    const { response } = fetched;
    const type = response.headers.get('content-type') ?? '';
    if (!response.ok || !/^\s*(text\/html|application\/xhtml\+xml)\b/i.test(type)) {
        await response.body?.cancel();
        return null;
    }
    const bytes = await readBytes(response, MAX_BYTES);
    const html = new TextDecoder(charsetOf(type, bytes)).decode(bytes);
    return parsePreview(html, fetched.url);
}

/**
 * Whether an image of another site shows on this one: it is there, it is an image, and it does not
 * keep itself to its own site. Browsers hold an <img> to its Cross-Origin-Resource-Policy, and
 * esp-9.dev is never the same site. Only the headers are read.
 */
async function showsHere(src: string, network: Network, signal: AbortSignal): Promise<boolean> {
    const fetched = await fetchPublic(src, { signal, headers: { Accept: 'image/*', 'User-Agent': USER_AGENT } }, network);
    if (!fetched) return false;
    const { response } = fetched;
    await response.body?.cancel();
    const policy = response.headers.get('cross-origin-resource-policy')?.trim().toLowerCase();
    return response.ok && /^\s*image\//i.test(response.headers.get('content-type') ?? '') && policy !== 'same-origin' && policy !== 'same-site';
}

function networkOf({ connect = connectTo, resolve = resolveHost, timeout = PREVIEW_TIMEOUT }: PreviewOptions): Network {
    return { connect, resolve, timeout };
}

/**
 * One page's preview, with its picture and icon kept only when they would show; each has the
 * timeout of its own to answer. `images` holds the checks of pictures and icons, so one that several
 * pages share is checked once. Everything stops when `stop` aborts.
 */
async function readOne(url: string, network: Network, images: Map<string, Promise<boolean>>, stop?: AbortSignal): Promise<LinkPreview | null> {
    const page = await within(network.timeout, (signal) => readPage(url, network, signal), stop);
    if (!page) return null;
    const check = (src: string | null) => {
        if (!src) return false;
        if (!images.has(src)) images.set(src, within(network.timeout, (signal) => showsHere(src, network, signal), stop).then(Boolean));
        return images.get(src)!;
    };
    const [image, icon] = await Promise.all([check(page.image), check(page.icon)]);
    return { ...page, image: image ? page.image : null, icon: icon ? page.icon : null };
}

/** Reads one page for its preview. Null for any failure: an error, a refusal, an internal address, too slow, not HTML, no title. */
export function readPreview(url: string, options: PreviewOptions = {}): Promise<LinkPreview | null> {
    return readOne(url, networkOf(options), new Map());
}

/**
 * Previews of the pages these links lead to, by `pageKey`. Each page is read once, however
 * many links lead to it, and a few at a time. Pages that could not be read are left out, and so are
 * those still being read when the budget runs out.
 */
export async function fetchPreviews(links: Iterable<string>, options: PreviewOptions = {}): Promise<Map<string, LinkPreview>> {
    const network = networkOf(options);
    const cache = options.cache ?? new Map<string, Promise<LinkPreview | null>>();
    const images = new Map<string, Promise<boolean>>();
    const pages = [...new Set([...links].map(pageKey))];

    const budget = new AbortController();
    const outOfTime = new Promise<null>((resolve) => budget.signal.addEventListener('abort', () => resolve(null)));
    const timer = setTimeout(() => budget.abort(), options.budget ?? PREVIEWS_BUDGET);
    let next = 0;
    const worker = async () => {
        while (next < pages.length && !budget.signal.aborted) {
            const page = pages[next++]!;
            if (!cache.has(page)) {
                const reading = readOne(page, network, images, budget.signal);
                cache.set(page, reading);
                // A page cut short by the budget is read again when asked again
                void reading.then((preview) => {
                    if (preview === null && budget.signal.aborted && cache.get(page) === reading) cache.delete(page);
                });
            }
            await Promise.race([cache.get(page), outOfTime]);
        }
    };
    try {
        await Promise.race([Promise.all(Array.from({ length: Math.min(CONCURRENCY, pages.length) }, worker)), outOfTime]);
    } finally {
        clearTimeout(timer);
    }

    const previews = new Map<string, LinkPreview>();
    for (const page of pages) {
        const reading = cache.get(page);
        // When the budget has run out, what has not come in by now is not waited for
        const preview = reading && (await Promise.race(budget.signal.aborted ? [reading, Promise.resolve(null)] : [reading]));
        if (preview) previews.set(page, preview);
    }
    return previews;
}
