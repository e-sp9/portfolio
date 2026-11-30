import { expect, test } from 'bun:test';
import { classifyReferrer, classifyVisitor, isHtmlPageRequest, pageviewPath, validateBeaconBody } from './analytics';
import worker from './worker';

test('referrer categories and UTM precedence', () => {
    for (const host of ['chatgpt.com', 'chat.openai.com', 'perplexity.ai', 'www.perplexity.ai', 'claude.ai', 'gemini.google.com', 'copilot.microsoft.com']) {
        expect(classifyReferrer(`https://${host}/private?q=secret`, null, 'esp-9.dev')).toBe('ai');
    }
    for (const source of ['chatgpt.com', 'openai', 'perplexity', 'claude', 'gemini', 'copilot']) {
        expect(classifyReferrer('https://google.com/', source, 'esp-9.dev')).toBe('ai');
    }
    for (const host of ['google.com', 'www.google.co.jp', 'bing.com']) {
        expect(classifyReferrer(`https://${host}`, null, 'esp-9.dev')).toBe('search');
    }
    for (const host of ['x.com', 't.co', 'twitter.com']) {
        expect(classifyReferrer(`https://${host}`, null, 'esp-9.dev')).toBe('social');
    }
    expect(classifyReferrer('https://chatgpt.com', 'bing', 'esp-9.dev')).toBe('search');
    expect(classifyReferrer('https://chatgpt.com', 'unknown', 'esp-9.dev')).toBe('other');
    expect(classifyReferrer('https://esp-9.dev/hire', null, 'esp-9.dev')).toBe('direct');
    for (const ref of [null, '']) expect(classifyReferrer(ref, null, 'esp-9.dev')).toBe('direct');
    for (const ref of ['garbage', 'https://chatgpt.com.evil.test', 'https://unknown.test']) {
        expect(classifyReferrer(ref, null, 'esp-9.dev')).toBe('other');
    }
});

test('HTML request detection excludes API and non-GET', () => {
    const html = new Response('', { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    for (const path of ['/', '/hire', '/hire.html', '/foo.php']) expect(isHtmlPageRequest(new Request(`https://esp-9.dev${path}`), html)).toBe(true);
    for (const path of ['/api/event', '/api']) expect(isHtmlPageRequest(new Request(`https://esp-9.dev${path}`), html)).toBe(false);
    expect(isHtmlPageRequest(new Request('https://esp-9.dev/', { method: 'POST' }), html)).toBe(false);
    expect(isHtmlPageRequest(new Request('https://esp-9.dev/', { headers: { Accept: 'text/html' } }), new Response(''))).toBe(false);
});

test('beacon validator accepts only allowlisted events and paths', () => {
    expect(validateBeaconBody({ event: 'contact_click_x', page: '/hire' })).toEqual({ event: 'contact_click_x', page: '/hire' });
    for (const [page, normalized] of [['/', '/'], ['/index.html', '/'], ['/hire.html', '/hire']] as const) {
        expect(validateBeaconBody({ event: 'contact_click_x', page })).toEqual({ event: 'contact_click_x', page: normalized });
    }
    for (const body of [null, {}, { event: 'evil', page: '/' }, ...['https://evil.test', '//evil.test', '/?secret=x', '/#secret', '/\\evil'].map(page => ({ event: 'contact_click_x', page }))]) {
        expect(validateBeaconBody(body)).toBeNull();
    }
});

test('pageview paths normalize published route shapes and redact other paths', () => {
    expect(pageviewPath('/')).toBe('/');
    expect(pageviewPath('/index.html')).toBe('/');
    for (const path of ['/hire', '/things', '/work', '/blog', '/work/staffing-db', '/work/vc-crm', '/blog/aZ_09-id']) {
        for (const alias of [path, `${path}/`, `${path}.html`]) expect(pageviewPath(alias)).toBe(path);
    }
    for (const path of ['', '/users/alice@example.com', '/work/alice@example', '/work/UPPER', '/work/with_underscore',
        '/blog/alice@example', '/blog/a.b', '/blog/a%20b', '/blog/id/extra', '/hire//', '/unknown']) {
        expect(pageviewPath(path)).toBe('unknown');
    }
});

test('blog archive pageview paths normalize aliases and redact noncanonical paths', () => {
    for (const path of ['/blog/page/2', '/blog/page/9', '/blog/page/10', '/blog/page/21']) {
        for (const alias of [path, `${path}/`, `${path}.html`]) expect(pageviewPath(alias)).toBe(path);
    }
    for (const suffix of ['0', '1', '01', '02', '-2', 'abc', '2.5', '2junk', '2/extra']) {
        expect(pageviewPath(`/blog/page/${suffix}`)).toBe('unknown');
    }
});

const BROWSERS = {
    chrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
    iphoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1',
    firefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0',
    androidChrome: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36',
    edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0',
    cubot: 'Mozilla/5.0 (Linux; Android 11; CUBOT X50) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
    instagram: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 357.0.0.0 (iPhone14,5; iOS 18_1; ja_JP; ja; scale=3.00; 1170x2532; 0)',
    operaMini: 'Opera/9.80 (Android; Opera Mini/36.2.2254/119.132; U; id) Presto/2.12.423 Version/12.16',
};

test('browsers with Accept-Language are human', () => {
    for (const userAgent of Object.values(BROWSERS)) {
        expect(classifyVisitor({ userAgent, acceptLanguage: 'ja,en-US;q=0.9,en;q=0.8', httpProtocol: 'HTTP/2' })).toBe('human');
    }
    expect(classifyVisitor({ userAgent: BROWSERS.chrome, acceptLanguage: 'ja' })).toBe('human');
    expect(classifyVisitor({ userAgent: BROWSERS.firefox, acceptLanguage: 'en-US,en;q=0.5', httpProtocol: 'HTTP/1.1' })).toBe('human');
});

test('crawlers, previews, headless browsers, tools and scanners are bots', () => {
    for (const userAgent of [
        'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
        'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.204 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/116.0.1938.76 Safari/537.36',
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)',
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)',
        'Mozilla/5.0 (Linux; Android 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Mobile Safari/537.36 (compatible; Bytespider; spider-feedback@bytedance.com)',
        'Mozilla/5.0 (compatible; Google-InspectionTool/1.0)',
        'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
        'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)',
        'WhatsApp/2.23.20.0 A',
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36',
        'Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 Chrome-Lighthouse',
        'curl/8.7.1', 'Wget/1.21.4', 'python-requests/2.32.3', 'Python-urllib/3.12', 'Go-http-client/1.1', 'okhttp/4.12.0', 'axios/1.7.7',
        'Mozilla/5.0 (compatible; CensysInspect/1.1; +https://about.censys.io/)', 'Mozilla/5.0 (compatible; Nmap Scripting Engine)',
        'Mozilla/5.0', 'Mozilla/5.0 zgrab/0.x', '-', '', '   ',
    ]) {
        expect(classifyVisitor({ userAgent, acceptLanguage: 'en-US,en;q=0.9' })).toBe('bot');
    }
    expect(classifyVisitor({ userAgent: null, acceptLanguage: 'en-US' })).toBe('bot');
});

test('a browser User-Agent without Accept-Language or over HTTP/1.0 is a bot', () => {
    for (const acceptLanguage of [null, '', ' ']) expect(classifyVisitor({ userAgent: BROWSERS.chrome, acceptLanguage })).toBe('bot');
    expect(classifyVisitor({ userAgent: BROWSERS.chrome, acceptLanguage: 'ja', httpProtocol: 'HTTP/1.0' })).toBe('bot');
});

async function fetchPage(path: string, events?: { writeDataPoint: (point: any) => void }, init?: RequestInit, contentType = 'text/html', status = 200) {
    const pending: Promise<unknown>[] = [];
    const response = await worker.fetch(new Request(`https://esp-9.dev${path}`, init), {
        ASSETS: { fetch: async () => new Response('page', { status, headers: { 'Content-Type': contentType } }) },
        EVENTS: events,
    }, { waitUntil: promise => { pending.push(promise); } });
    await Promise.all(pending);
    return response;
}

test('page is returned with missing or throwing analytics binding', async () => {
    expect(await (await fetchPage('/')).text()).toBe('page');
    expect(await (await fetchPage('/', { writeDataPoint() { throw new Error('unavailable'); } })).text()).toBe('page');
});

test('pageview records only path/category and non-HTML assets are not recorded', async () => {
    const points: unknown[] = [];
    const events = { writeDataPoint: (point: unknown) => { points.push(point); } };
    await fetchPage('/hire?private=secret', events, { headers: { Referer: 'https://chatgpt.com/private' } });
    expect(points).toEqual([{ blobs: ['pageview', '/hire', 'ai', 'bot'], indexes: ['pageview'], doubles: [1] }]);
    await fetchPage('/model.glb', events, undefined, 'application/octet-stream');
    await fetchPage('/missing', events, undefined, 'text/plain');
    await fetchPage('/api', events);
    await fetchPage('/api/example', events);
    await fetchPage('/', events, { method: 'POST' });
    expect(points).toHaveLength(1);
    await fetchPage('/foo.php', events);
    expect(points[1]).toEqual({ blobs: ['pageview', 'unknown', 'direct', 'bot'], indexes: ['pageview'], doubles: [1] });
});

test('pageviews and HTML 404s store only the bot or human label, never the request headers', async () => {
    const points: unknown[] = [];
    const events = { writeDataPoint: (point: unknown) => { points.push(point); } };
    const browser = { headers: { 'User-Agent': BROWSERS.iphoneSafari, 'Accept-Language': 'ja-JP,ja;q=0.9', Referer: 'https://x.com/' } };
    const crawler = { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' } };
    await fetchPage('/hire', events, browser);
    await fetchPage('/missing', events, browser, 'text/html', 404);
    await fetchPage('/hire', events, crawler);
    await fetchPage('/wp-login.php', events, crawler, 'text/html', 404);
    expect(points).toEqual([
        { blobs: ['pageview', '/hire', 'social', 'human'], indexes: ['pageview'], doubles: [1] },
        { blobs: ['pageview', 'not_found', 'social', 'human'], indexes: ['pageview'], doubles: [1] },
        { blobs: ['pageview', '/hire', 'direct', 'bot'], indexes: ['pageview'], doubles: [1] },
        { blobs: ['pageview', 'not_found', 'direct', 'bot'], indexes: ['pageview'], doubles: [1] },
    ]);
});

test('blog archive pageview writes the canonical path only for successful HTML', async () => {
    const points: unknown[] = [];
    const events = { writeDataPoint: (point: unknown) => { points.push(point); } };
    const init = { headers: { Referer: 'https://chatgpt.com/' } };
    expect((await fetchPage('/blog/page/2?private=secret', events, init)).status).toBe(200);
    expect((await fetchPage('/blog/page/99', events, init, 'text/html', 404)).status).toBe(404);
    expect((await fetchPage('/blog/page/02', events, init)).status).toBe(200);
    expect(points).toEqual([
        { blobs: ['pageview', '/blog/page/2', 'ai', 'bot'], indexes: ['pageview'], doubles: [1] },
        { blobs: ['pageview', 'not_found', 'ai', 'bot'], indexes: ['pageview'], doubles: [1] },
        { blobs: ['pageview', 'unknown', 'ai', 'bot'], indexes: ['pageview'], doubles: [1] },
    ]);
});

test('HTML 404s are redacted, other errors excluded and unexpected successful paths redacted', async () => {
    const points: unknown[] = [];
    const events = { writeDataPoint: (point: unknown) => { points.push(point); } };
    for (const status of [500, 301]) await fetchPage('/hire', events, undefined, 'text/html', status);
    expect(points).toEqual([]);
    await fetchPage('/users/alice@example.com', events, { headers: { Referer: 'https://chatgpt.com/' } });
    await fetchPage('/users/alice@example.com?private=secret', events, { headers: { Referer: 'https://chatgpt.com/' } }, 'text/html', 404);
    expect(points).toEqual([
        { blobs: ['pageview', 'unknown', 'ai', 'bot'], indexes: ['pageview'], doubles: [1] },
        { blobs: ['pageview', 'not_found', 'ai', 'bot'], indexes: ['pageview'], doubles: [1] },
    ]);
});

test('validated beacon writes are scheduled rather than executed synchronously', async () => {
    const pending: Promise<unknown>[] = [];
    const points: unknown[] = [];
    const response = await worker.fetch(new Request('https://esp-9.dev/api/event', {
        method: 'POST', headers: { Origin: 'https://esp-9.dev' },
        body: JSON.stringify({ event: 'contact_click_x', page: '/hire' }),
    }), {
        ASSETS: { fetch: async () => { throw new Error('must not fetch'); } },
        EVENTS: { writeDataPoint: point => { points.push(point); } },
    }, { waitUntil(promise) {
        expect(promise).toBeInstanceOf(Promise);
        expect(points).toEqual([]);
        pending.push(promise);
    } });
    expect(response.status).toBe(204);
    expect(pending).toHaveLength(1);
    await Promise.all(pending);
    expect(points).toEqual([{ blobs: ['contact_click_x', '/hire'], indexes: ['contact_click_x'], doubles: [1] }]);
});

test('beacon returns 204 with missing or throwing analytics binding', async () => {
    for (const events of [undefined, { writeDataPoint() { throw new Error('unavailable'); } }]) {
        const response = await fetchPage('/api/event', events, {
            method: 'POST', headers: { Origin: 'https://esp-9.dev' },
            body: JSON.stringify({ event: 'contact_click_x', page: '/hire' }),
        });
        expect(response.status).toBe(204);
    }
});

test('beacons drop invalid, oversized, cross-origin and disallowed data', async () => {
    const points: unknown[] = [];
    const events = { writeDataPoint: (point: unknown) => { points.push(point); } };
    for (const [body, origin] of [
        [JSON.stringify({ event: 'contact_click_x', page: '/hire' }), 'https://esp-9.dev'],
        [JSON.stringify({ event: 'evil', page: '/' }), 'https://esp-9.dev'],
        ['{', 'https://esp-9.dev'], ['x'.repeat(2049), 'https://esp-9.dev'],
        [JSON.stringify({ event: 'contact_click_x', page: '/' }), 'https://evil.test'],
        [JSON.stringify({ event: 'contact_click_x', page: '/' }), 'http://esp-9.dev'],
        [JSON.stringify({ event: 'contact_click_x', page: '/' }), 'https://esp-9.dev:8443'],
        [JSON.stringify({ event: 'contact_click_x', page: '/users/alice@example.com' }), 'https://esp-9.dev'],
    ] as const) {
        expect((await fetchPage('/api/event', events, { method: 'POST', body, headers: { Origin: origin } })).status).toBe(204);
    }
    expect(points).toEqual([{ blobs: ['contact_click_x', '/hire'], indexes: ['contact_click_x'], doubles: [1] }]);
});

test('beacon requires same-origin fetch metadata when Origin is absent', async () => {
    const points: unknown[] = [];
    const events = { writeDataPoint: (point: unknown) => { points.push(point); } };
    for (const site of [null, 'cross-site', 'same-origin']) {
        await fetchPage('/api/event', events, {
            method: 'POST', body: JSON.stringify({ event: 'contact_click_x', page: '/hire' }),
            headers: site ? { 'Sec-Fetch-Site': site } : {},
        });
    }
    expect(points).toEqual([{ blobs: ['contact_click_x', '/hire'], indexes: ['contact_click_x'], doubles: [1] }]);
});

test('www redirect preserves status, path and query before assets or analytics', async () => {
    const response = await worker.fetch(new Request('https://www.esp-9.dev/hire?x=1'), {
        ASSETS: { fetch: async () => { throw new Error('must not fetch'); } },
        EVENTS: { writeDataPoint() { throw new Error('must not record'); } },
    }, { waitUntil() { throw new Error('must not schedule'); } });
    expect(response.status).toBe(301);
    expect(response.headers.get('Location')).toBe('https://esp-9.dev/hire?x=1');
});
