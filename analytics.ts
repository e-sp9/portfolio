export type ReferrerCategory = 'ai' | 'search' | 'social' | 'other' | 'direct' | 'internal';

// Compare hosts the way the site answers them: www.* redirects to the bare host, and URL hostnames may end in a dot.
const siteHost = (host: string) => host.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');

function isSiteReferer(referer: string | null, selfHost: string): boolean {
    try {
        const url = new URL(referer ?? '');
        return ['http:', 'https:'].includes(url.protocol) && siteHost(url.hostname) === siteHost(selfHost);
    } catch { return false; }
}

export function classifyReferrer(referer: string | null, utmSource: string | null, selfHost: string): ReferrerCategory {
    // A move between pages of the site stays internal even when the link carries utm_source
    if (isSiteReferer(referer, selfHost)) return 'internal';
    let host: string;
    if (utmSource?.trim()) host = utmSource.trim().toLowerCase().replace(/^www\./, '');
    else {
        if (!referer) return 'direct';
        try {
            const url = new URL(referer);
            if (!['http:', 'https:'].includes(url.protocol)) return 'other';
            host = url.hostname.replace(/^www\./, '');
        } catch { return 'other'; }
    }
    if (['chatgpt.com', 'chat.openai.com', 'perplexity.ai', 'claude.ai', 'gemini.google.com', 'copilot.microsoft.com',
        'chatgpt', 'openai', 'perplexity', 'claude', 'gemini', 'copilot'].includes(host)) return 'ai';
    if (/^google\.(?:[a-z]{2,3}|co\.[a-z]{2}|com\.[a-z]{2})$/.test(host) ||
        ['google', 'bing', 'bing.com', 'duckduckgo.com', 'yahoo.com', 'search.yahoo.com'].includes(host)) return 'search';
    if (['x.com', 't.co', 'twitter.com', 'twitter'].includes(host)) return 'social';
    return 'other';
}

export function isHtmlPageRequest(request: Request, response: Response): boolean {
    const path = new URL(request.url).pathname;
    return request.method === 'GET' && (response.status === 200 || response.status === 404) && path !== '/api' && !path.startsWith('/api/') &&
        response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() === 'text/html';
}

export function pageviewPath(path: string): string {
    if (path === '/' || path === '/index.html') return '/';
    const clean = path.replace(/\/$/, '').replace(/\.html$/, '');
    if (/^\/(hire|things|work|blog)$/.test(clean) ||
        /^\/work\/[a-z0-9-]+$/.test(clean) || /^\/blog\/[A-Za-z0-9_-]+$/.test(clean) ||
        /^\/blog\/page\/(?:[2-9]|[1-9][0-9]+)$/.test(clean)) return clean;
    return 'unknown';
}

export const EVENT_NAMES = ['contact_click_x'] as const;
const CONTACT_PAGES = new Map([['/', '/'], ['/index.html', '/'], ['/hire', '/hire'], ['/hire.html', '/hire']]);

export function validateBeaconBody(body: unknown): { event: typeof EVENT_NAMES[number]; page: string } | null {
    if (!body || typeof body !== 'object') return null;
    const { event, page } = body as Record<string, unknown>;
    if (event !== EVENT_NAMES[0] || typeof page !== 'string') return null;
    const normalizedPage = CONTACT_PAGES.get(page);
    return normalizedPage ? { event, page: normalizedPage } : null;
}
