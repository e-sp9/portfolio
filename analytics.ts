export type ReferrerCategory = 'ai' | 'search' | 'social' | 'other' | 'direct';

export function classifyReferrer(referer: string | null, utmSource: string | null, selfHost: string): ReferrerCategory {
    let host: string;
    if (utmSource?.trim()) host = utmSource.trim().toLowerCase().replace(/^www\./, '');
    else {
        if (!referer) return 'direct';
        try {
            const url = new URL(referer);
            if (!['http:', 'https:'].includes(url.protocol)) return 'other';
            if (url.hostname === selfHost) return 'direct';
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

export type Visitor = 'bot' | 'human';

// Request values the bot rules read. Only the resulting label is stored.
export interface VisitorSignals {
    userAgent: string | null;
    acceptLanguage: string | null;
    httpProtocol?: string;
}

// Words that mark crawlers and link previews, headless browsers, HTTP tools and scanners in a User-Agent.
// `(?<!cu)bot` keeps Cubot phones human. A URL in the User-Agent is a crawler's contact page.
const BOT_USER_AGENT = new RegExp([
    '(?<!cu)bot', 'crawl', 'spider', 'slurp', 'archiv', 'scrap', 'fetch', 'preview', 'monitor', 'facebookexternalhit',
    '-user\\b', 'google-', '-google', 'googleother',
    'headless', 'phantomjs', 'selenium', 'webdriver', 'puppeteer', 'playwright', 'lighthouse',
    'curl', 'wget', 'python', 'go-http-client', 'java/', 'okhttp', 'axios', 'node-fetch', 'undici', 'httpclient',
    'libwww', 'ruby', 'php', 'postman', 'httpie', 'powershell',
    'scan', 'zgrab', 'nmap', 'nuclei', 'nikto', 'sqlmap',
    'https?://',
].join('|'), 'i');

// A pageview is a bot when any rule matches. Add new rules here.
const BOT_RULES: ((signals: VisitorSignals) => boolean)[] = [
    // No User-Agent, or one that does not start like a browser's `Mozilla/5.0 (platform` (curl/8.7.1, Go-http-client/1.1, Mozilla/5.0).
    ({ userAgent }) => !/^(?:mozilla|opera)\/[\d.]+ \(/i.test(userAgent?.trim() ?? ''),
    ({ userAgent }) => BOT_USER_AGENT.test(userAgent ?? ''),
    // Browsers send Accept-Language with every page load.
    ({ acceptLanguage }) => !acceptLanguage?.trim(),
    // From Cloudflare's request.cf, free on every plan. Browsers use HTTP/1.1 or newer.
    ({ httpProtocol }) => httpProtocol === 'HTTP/1.0',
];

export function classifyVisitor(signals: VisitorSignals): Visitor {
    return BOT_RULES.some(rule => rule(signals)) ? 'bot' : 'human';
}
