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

export type Visitor = 'bot' | 'suspect' | 'human';

// Request values the visitor rules read. Only the resulting label is stored.
export interface VisitorSignals {
    userAgent: string | null;
    acceptLanguage: string | null;
    httpProtocol?: string;
}

// Known crawlers, link previews, HTTP tools, headless browsers and scanners whose names do not end in
// bot, crawler or spider. Each is compared, ignoring case, with whole names in the User-Agent.
const BOT_NAMES = new Set([
    'facebookexternalhit', 'facebookcatalog', 'meta-externalagent', 'meta-externalfetcher', 'chatgpt-user', 'claude-user',
    'perplexity-user', 'mistralai-user', 'google-inspectiontool', 'googleother', 'feedfetcher-google', 'mediapartners-google',
    'apis-google', 'google-read-aloud', 'slurp', 'whatsapp', 'embedly', 'iframely', 'cardyb', 'mastodon', 'feedly',
    'curl', 'wget', 'python', 'python-requests', 'python-urllib', 'python-httpx', 'aiohttp', 'httpx', 'go-http-client',
    'java', 'okhttp', 'axios', 'node', 'node-fetch', 'undici', 'deno', 'bun', 'dart', 'apache-httpclient', 'libwww-perl',
    'lwp-request', 'php', 'guzzlehttp', 'wordpress', 'http.rb', 'postmanruntime', 'insomnia', 'httpie', 'windowspowershell',
    'scrapy', 'dalvik', 'cfnetwork',
    'headlesschrome', 'phantomjs', 'slimerjs', 'htmlunit', 'jsdom', 'chrome-lighthouse', 'puppeteer', 'playwright', 'selenium',
    'zgrab', 'masscan', 'censysinspect', 'nmap',
]);

// Names in the User-Agent, lower-cased: every `name/version` (Googlebot/2.1, curl/8.7.1), and the words outside the
// comments that describe the platform and device, where device names such as PHP110 stand:
// `(Linux; Android 10; PHP110 Build/QKQ1)`, or Facebook's `[FBAN/FBIOS;FBDV/iPhone15,2]`. Crawlers often name
// themselves in a `(compatible; …)` comment, which is read.
function userAgentNames(userAgent: string): string[] {
    const products = [...userAgent.matchAll(/([^\s/;,()[\]]+)\//g)].map(match => match[1]!);
    let named = userAgent.replace(/\[[^\]]*\]/g, ' ');
    for (let last = ''; last !== named;) {
        last = named;
        named = named.replace(/\(([^()]*)\)/g, (_, comment: string) => /\bcompatible\b/i.test(comment) ? ` ${comment} ` : ' ');
    }
    return [...products, ...named.split(/[\s/;,()[\]]+/)].filter(Boolean).map(name => name.toLowerCase());
}

const isBotName = (name: string) =>
    BOT_NAMES.has(name) || name.split(/[-_]/).some(part => /(?:bot|crawler|spider)$/.test(part));

// The first rule that matches gives the label; a pageview no rule matches is `human`. Add new rules here.
const VISITOR_RULES: [Visitor, (signals: VisitorSignals, userAgent: string) => boolean][] = [
    ['bot', (_, userAgent) => userAgent === ''],
    // Googlebot/2.1, Slackbot-LinkExpanding, Bytespider, ChatGPT-User/1.0, curl/8.7.1, HeadlessChrome/131.0.0.0
    ['bot', (_, userAgent) => userAgentNames(userAgent).some(isBotName)],
    // HTTP allows leaving Accept-Language out, and Firefox does when no language is set.
    ['suspect', ({ acceptLanguage }) => !acceptLanguage?.trim()],
    // httpProtocol is in Cloudflare's request.cf on every plan.
    ['suspect', ({ httpProtocol }) => httpProtocol === 'HTTP/1.0'],
    // Not shaped like a browser's `Mozilla/5.0 (platform` (Opera Mini: `Opera/9.80 (`): Lynx/2.8.9rel.1, a bare Mozilla/5.0.
    ['suspect', (_, userAgent) => !/^(?:mozilla|opera)\/[\d.]+ \(/i.test(userAgent)],
];

export function classifyVisitor(signals: VisitorSignals): Visitor {
    const userAgent = signals.userAgent?.trim() ?? '';
    return VISITOR_RULES.find(([, matches]) => matches(signals, userAgent))?.[0] ?? 'human';
}
