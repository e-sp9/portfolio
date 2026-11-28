// ─────────────────────────────────────────────────────────────────────────────
// Link previews — what a link card shows of the page a link leads to: its title,
// a line of its description, and its icon and picture when it has them.
// Pages are read at build time, each once, and only for a few seconds: one that
// cannot be read in that time, or says nothing to show, leaves its link as text.
// Its picture and icon are checked the same way, and left out when they would not show.
// ─────────────────────────────────────────────────────────────────────────────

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

/** How long one page may take, from the request to the last byte read, in ms. Its picture and icon get as long again. */
export const PREVIEW_TIMEOUT = 3_000;

/** Bytes read of a page at most. What a card shows is in <head>, near the top. */
const MAX_BYTES = 1_000_000;

/** Pages read at the same time */
const CONCURRENCY = 6;

/** Characters kept of a title and a description: what the card can show and some more */
const TITLE_LENGTH = 160;
const DESCRIPTION_LENGTH = 240;

/** A plain name, without anything that tells whose site is asking */
const USER_AGENT = 'Mozilla/5.0 (compatible; link-preview)';

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export interface PreviewOptions {
    fetch?: Fetch;
    /** In ms */
    timeout?: number;
    /** Previews already asked for, by page: the dev server keeps one between requests */
    cache?: Map<string, Promise<LinkPreview | null>>;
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
 * What a card shows of a page, read from its <head>: Open Graph first, then the Twitter card,
 * then the plain title and description. Null when the page has no title.
 * `base` is the URL the page came from, for its relative URLs.
 */
export async function parsePreview(html: string, base: string): Promise<LinkPreview | null> {
    const meta = new Map<string, string>();
    const icons: { href: string; rank: number }[] = [];
    let title: string | null = null;
    let reading = false;

    await new HTMLRewriter()
        .on('base[href]', {
            element(el) {
                const href = unesc(el.getAttribute('href') ?? '');
                if (URL.canParse(href, base)) base = new URL(href, base).href;
            },
        })
        .on('meta[content]', {
            element(el) {
                const key = (el.getAttribute('property') ?? el.getAttribute('name') ?? '').trim().toLowerCase();
                if (key && !meta.has(key)) meta.set(key, el.getAttribute('content')!);
            },
        })
        .on('link[rel][href]', {
            element(el) {
                const rel = el.getAttribute('rel')!.toLowerCase().split(/\s+/);
                if (!rel.includes('icon') && !rel.includes('apple-touch-icon')) return;
                icons.push({ href: el.getAttribute('href')!, rank: rankIcon(rel.join(' '), el.getAttribute('sizes') ?? '') });
            },
        })
        // The first <title>; an <svg> may have its own further down
        .on('title', {
            element(el) {
                if (title !== null) return;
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

/** Runs `task` with a signal that aborts after `timeout` ms. Null when it fails or runs out of time. */
async function within<T>(timeout: number, task: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    // A body that stalls is given up on, too: the abort ends the wait
    const deadline = new Promise<null>((resolve) => controller.signal.addEventListener('abort', () => resolve(null)));
    try {
        return await Promise.race([task(controller.signal), deadline]);
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
        controller.abort();
    }
}

/** What a card would show of a page, before its picture and icon are checked. Null when it is not an HTML page with a title. */
async function readPage(url: string, fetch: Fetch, signal: AbortSignal): Promise<LinkPreview | null> {
    const response = await fetch(url, {
        signal,
        redirect: 'follow',
        headers: { Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1', 'Accept-Language': 'ja,en;q=0.8', 'User-Agent': USER_AGENT },
    });
    const type = response.headers.get('content-type') ?? '';
    if (!response.ok || !/^\s*(text\/html|application\/xhtml\+xml)\b/i.test(type)) {
        await response.body?.cancel();
        return null;
    }
    const bytes = await readBytes(response, MAX_BYTES);
    const html = new TextDecoder(charsetOf(type, bytes)).decode(bytes);
    return parsePreview(html, response.url || url);
}

/**
 * Whether an image of another site shows on this one: it is there, it is an image, and it does not
 * keep itself to its own site. Browsers hold an <img> to its Cross-Origin-Resource-Policy, and
 * esp-9.dev is never the same site. Only the headers are read.
 */
async function showsHere(src: string, fetch: Fetch, signal: AbortSignal): Promise<boolean> {
    const response = await fetch(src, { signal, redirect: 'follow', headers: { Accept: 'image/*', 'User-Agent': USER_AGENT } });
    await response.body?.cancel();
    const policy = response.headers.get('cross-origin-resource-policy')?.trim().toLowerCase();
    return response.ok && /^\s*image\//i.test(response.headers.get('content-type') ?? '') && policy !== 'same-origin' && policy !== 'same-site';
}

/**
 * Reads one page for its preview. Null for any failure: an error, a refusal, too slow, not HTML, no title.
 * Its picture and icon are kept only when they would show; each has `timeout` of its own to answer.
 * `images` holds the checks of pictures and icons, so one that several pages share is checked once.
 */
export async function readPreview(
    url: string,
    { fetch = globalThis.fetch, timeout = PREVIEW_TIMEOUT }: PreviewOptions = {},
    images = new Map<string, Promise<boolean>>(),
): Promise<LinkPreview | null> {
    const page = await within(timeout, (signal) => readPage(url, fetch, signal));
    if (!page) return null;
    const check = (src: string | null) => {
        if (!src) return false;
        if (!images.has(src)) images.set(src, within(timeout, (signal) => showsHere(src, fetch, signal)).then(Boolean));
        return images.get(src)!;
    };
    const [image, icon] = await Promise.all([check(page.image), check(page.icon)]);
    return { ...page, image: image ? page.image : null, icon: icon ? page.icon : null };
}

/**
 * Previews of the pages these links lead to, by `pageKey`. Each page is read once, however
 * many links lead to it, and a few at a time. Pages that could not be read are left out.
 */
export async function fetchPreviews(links: Iterable<string>, options: PreviewOptions = {}): Promise<Map<string, LinkPreview>> {
    const cache = options.cache ?? new Map<string, Promise<LinkPreview | null>>();
    const images = new Map<string, Promise<boolean>>();
    const pages = [...new Set([...links].map(pageKey))];
    let next = 0;
    const worker = async () => {
        while (next < pages.length) {
            const page = pages[next++]!;
            if (!cache.has(page)) cache.set(page, readPreview(page, options, images));
            await cache.get(page);
        }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pages.length) }, worker));

    const previews = new Map<string, LinkPreview>();
    for (const page of pages) {
        const preview = await cache.get(page)!;
        if (preview) previews.set(page, preview);
    }
    return previews;
}
