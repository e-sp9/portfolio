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

export type Visitor = 'bot' | 'suspect' | 'human';

// Request values the visitor rules read. Only the resulting label is stored.
export interface VisitorSignals {
    userAgent: string | null;
    acceptLanguage: string | null;
    httpProtocol?: string;
}

// Known crawlers, link previews, headless browsers and scanners whose names do not end in bot, crawler or spider,
// compared whole and ignoring case.
const BOT_NAMES = new Set([
    'facebookexternalhit', 'facebookcatalog', 'meta-externalagent', 'meta-externalfetcher', 'chatgpt-user', 'claude-user',
    'perplexity-user', 'mistralai-user', 'google-inspectiontool', 'googleother', 'feedfetcher-google', 'mediapartners-google',
    'apis-google', 'google-read-aloud', 'applebot', 'storebot-google', 'microsoftpreview', 'bingvideopreview', 'bingpreview',
    'skypeuripreview', 'slurp', 'whatsapp', 'embedly', 'iframely', 'cardyb', 'feedly',
    'headlesschrome', 'phantomjs', 'slimerjs', 'htmlunit', 'jsdom', 'chrome-lighthouse', 'puppeteer', 'playwright', 'selenium',
    'zgrab', 'masscan', 'censysinspect', 'nmap',
]);

// HTTP tools and libraries. They are bots only as the first name of the User-Agent (curl/8.7.1, Java/17.0.2), because
// a browser can name one later: LG's Android Browser ends in `Java/Jbed/7.0`.
const HTTP_CLIENTS = new Set([
    'curl', 'wget', 'python', 'python-requests', 'python-urllib', 'python-httpx', 'aiohttp', 'httpx', 'go-http-client', 'java',
    'okhttp', 'axios', 'node', 'node-fetch', 'undici', 'deno', 'bun', 'dart', 'apache-httpclient', 'libwww-perl', 'lwp-request',
    'php', 'guzzlehttp', 'wordpress', 'http.rb', 'postmanruntime', 'insomnia', 'httpie', 'scrapy', 'dalvik',
]);

const words = (text: string) => text.toLowerCase().split(/[\s/;,]+/).filter(Boolean);
const isBotName = (name: string) => BOT_NAMES.has(name) || name.split(/[-_]/).some(part => /(?:bot|crawler|spider)$/.test(part));

// Whether the User-Agent names a bot. Comments in brackets mostly describe the platform and device, as in
// `(Linux; Android 10; PHP110 Build/QKQ1)` or Facebook's `[FBAN/FBIOS;FBDV/iPhone15,2]`, so square brackets are not read,
// and of a comment in round brackets only two kinds of item are: the item right after a leading `compatible`
// (`(compatible; Googlebot/2.1; …)`, also after `KHTML, like Gecko;`), and an item that is only a known bot name and
// its version (`(Applebot/0.1; …)`, `(X11; Linux x86_64; Storebot-Google/1.0)`).
function namesBot(userAgent: string): boolean {
    if (HTTP_CLIENTS.has(/^[^\s/;(]+/.exec(userAgent)?.[0].toLowerCase() ?? '')) return true;
    const comments: string[] = [];
    let outside = userAgent.replace(/\[[^\]]*\]/g, ' ');
    for (let last = ''; last !== outside;) {
        last = outside;
        outside = outside.replace(/\(([^()]*)\)/g, (_, comment: string) => { comments.push(comment); return ' '; });
    }
    return words(outside).some(isBotName) || comments.some(comment => {
        const items = comment.split(';').map(item => item.trim());
        const first = /^khtml, like gecko$/i.test(items[0] ?? '') ? 1 : 0;
        return (items[first]?.toLowerCase() === 'compatible' && words(items[first + 1] ?? '').some(isBotName)) ||
            items.some(item => BOT_NAMES.has(/^([^\s/]+)\/[^\s/]+$/.exec(item)?.[1]?.toLowerCase() ?? ''));
    });
}

// The first rule that matches gives the label; a pageview no rule matches is `human`. Add new rules here.
const VISITOR_RULES: [Visitor, (signals: VisitorSignals, userAgent: string) => boolean][] = [
    ['bot', (_, userAgent) => userAgent === ''],
    // curl/8.7.1, Googlebot/2.1, Slackbot-LinkExpanding, Bytespider, ChatGPT-User/1.0, HeadlessChrome/131.0.0.0
    ['bot', (_, userAgent) => namesBot(userAgent)],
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
