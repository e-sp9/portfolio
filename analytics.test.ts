import { expect, test } from 'bun:test';
import { classifyReferrer, classifyVisitor, isHtmlPageRequest, pageviewPath, validateBeaconBody } from './analytics';
import worker from './worker';

test('referrer categories and UTM precedence', () => {
    for (const host of ['chatgpt.com', 'chat.openai.com', 'perplexity.ai', 'www.perplexity.ai', 'claude.ai', 'gemini.google.com', 'copilot.microsoft.com']) {
        expect(classifyReferrer(`https://${host}/private?q=secret`, null, 'e-sp9.dev')).toBe('ai');
    }
    for (const source of ['chatgpt.com', 'openai', 'perplexity', 'claude', 'gemini', 'copilot']) {
        expect(classifyReferrer('https://google.com/', source, 'e-sp9.dev')).toBe('ai');
    }
    for (const host of ['google.com', 'www.google.co.jp', 'bing.com']) {
        expect(classifyReferrer(`https://${host}`, null, 'e-sp9.dev')).toBe('search');
    }
    for (const host of ['x.com', 't.co', 'twitter.com']) {
        expect(classifyReferrer(`https://${host}`, null, 'e-sp9.dev')).toBe('social');
    }
    expect(classifyReferrer('https://chatgpt.com', 'bing', 'e-sp9.dev')).toBe('search');
    expect(classifyReferrer('https://chatgpt.com', 'unknown', 'e-sp9.dev')).toBe('other');
    expect(classifyReferrer('https://e-sp9.dev/hire', null, 'e-sp9.dev')).toBe('internal');
    for (const ref of [null, '']) expect(classifyReferrer(ref, null, 'e-sp9.dev')).toBe('direct');
    for (const ref of ['garbage', 'https://chatgpt.com.evil.test', 'https://unknown.test']) {
        expect(classifyReferrer(ref, null, 'e-sp9.dev')).toBe('other');
    }
});

test('referers from the site itself are internal; outside and missing referers keep their category', () => {
    const internal = ['https://e-sp9.dev/', 'https://e-sp9.dev/hire?private=secret#top', 'https://www.e-sp9.dev/blog',
        'https://E-SP9.DEV/work', 'https://e-sp9.dev./things', 'https://e-sp9.dev:443/', 'https://e-sp9.dev:8443/', 'http://e-sp9.dev/hire'];
    for (const self of ['e-sp9.dev', 'www.e-sp9.dev', 'E-SP9.DEV']) {
        for (const ref of internal) expect(classifyReferrer(ref, null, self)).toBe('internal');
    }
    for (const ref of ['https://blog.e-sp9.dev/', 'https://e-sp9.dev.evil.test/', 'https://note-sp9.dev/', 'https://evil.test/e-sp9.dev']) {
        expect(classifyReferrer(ref, null, 'e-sp9.dev')).toBe('other');
    }
    // The old domain only redirects (#131): its Referer comes from a page left open from before the move (docs/ANALYTICS.md)
    expect(classifyReferrer('https://esp-9.dev/hire', null, 'e-sp9.dev')).toBe('other');
    const outside = [['https://www.google.co.jp/', 'search'], ['https://t.co/abc', 'social'], ['https://chatgpt.com/', 'ai'],
        ['https://unknown.test/', 'other'], [null, 'direct'], ['', 'direct']] as const;
    for (const [ref, category] of outside) expect(classifyReferrer(ref, null, 'e-sp9.dev')).toBe(category);
    for (const ref of ['https://e-sp9.dev/hire', 'https://www.e-sp9.dev/']) {
        for (const source of ['chatgpt', 'bing', 'x.com', 'unknown']) expect(classifyReferrer(ref, source, 'e-sp9.dev')).toBe('internal');
    }
    for (const ref of [null, '', 'garbage', 'https://unknown.test/']) expect(classifyReferrer(ref, 'chatgpt', 'e-sp9.dev')).toBe('ai');
});

test('HTML request detection excludes API and non-GET', () => {
    const html = new Response('', { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    for (const path of ['/', '/hire', '/hire.html', '/foo.php']) expect(isHtmlPageRequest(new Request(`https://e-sp9.dev${path}`), html)).toBe(true);
    for (const path of ['/api/event', '/api']) expect(isHtmlPageRequest(new Request(`https://e-sp9.dev${path}`), html)).toBe(false);
    expect(isHtmlPageRequest(new Request('https://e-sp9.dev/', { method: 'POST' }), html)).toBe(false);
    expect(isHtmlPageRequest(new Request('https://e-sp9.dev/', { headers: { Accept: 'text/html' } }), new Response(''))).toBe(false);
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
    macChrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
    windowsChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
    androidChrome: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36',
    edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0',
    iphoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1',
    ipadSafari: 'Mozilla/5.0 (iPad; CPU OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1',
    ipadDesktopSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15',
    firefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0',
    samsungInternet: 'Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36',
    androidWebView: 'Mozilla/5.0 (Linux; Android 10; PHP110 Build/QKQ1.191222.002; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.230 Mobile Safari/537.36',
    xAndroid: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240805.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/127.0.6533.103 Mobile Safari/537.36 TwitterAndroid',
    xIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Twitter for iPhone/11.20',
    lineIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/14.20.0',
    lineAndroid: 'Mozilla/5.0 (Linux; Android 14; SO-51D Build/68.1.A.2.170; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/127.0.6533.103 Mobile Safari/537.36 Line/14.20.0/IAB',
    facebookIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/480.0.0.38.107;FBBV/680000000;FBDV/iPhone15,2;FBMD/iPhone;FBSN/iOS;FBSV/18.6;FBSS/3;FBID/phone;FBLC/ja_JP;FBOP/5;FBRV/0]',
    facebookAndroid: 'Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/127.0.6533.103 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/480.0.0.40.109;]',
    instagram: 'Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/127.0.6533.103 Mobile Safari/537.36 Instagram 357.0.0.25.101 Android (34/14; 480dpi; 1080x2340; samsung; SM-S918B; dm3q; qcom; ja_JP; 650000000)',
    cubot: 'Mozilla/5.0 (Linux; Android 11; CUBOT X50) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
    operaMini: 'Opera/9.80 (Android; Opera Mini/36.2.2254/119.132; U; id) Presto/2.12.423 Version/12.16',
    lgAndroidBrowser: 'Mozilla/5.0 (Linux; U; Android 1.6; fr-fr; LG-GT540 ; Build/Donut) AppleWebKit/528.5+ (KHTML, like Gecko) Version/3.1.2 Mobile Safari/525.20.1 Java/Jbed/7.0 Profile/MIDP-2.1 Configuration/CLDC-1.1 MMS/LG-Android-MMS-V1.0/1.2',
};

const visitor = (userAgent: string | null, acceptLanguage: string | null = 'ja,en-US;q=0.9', httpProtocol = 'HTTP/2') =>
    classifyVisitor({ userAgent, acceptLanguage, httpProtocol });

test('browsers, in-app browsers and WebViews are human', () => {
    for (const userAgent of Object.values(BROWSERS)) expect(visitor(userAgent)).toBe('human');
    expect(visitor(BROWSERS.firefox, 'en-US,en;q=0.5', 'HTTP/1.1')).toBe('human');
    expect(classifyVisitor({ userAgent: BROWSERS.macChrome, acceptLanguage: 'ja' })).toBe('human');
});

test('device names are not read as product names', () => {
    for (const device of ['PHP110', 'BOT-X1', 'RoboBot 5', 'Spider S1', 'Web Crawler 3', 'Scan Pro', 'Fetch 5', 'Preview 2', 'Monitor S',
        'Mega-User', 'Python 7', 'curl', 'Java', 'Node', 'WhatsApp', 'HeadlessChrome', 'zgrab']) {
        expect(visitor(`Mozilla/5.0 (Linux; Android 14; ${device} Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/127.0.6533.103 Mobile Safari/537.36`)).toBe('human');
        expect(visitor(`Mozilla/5.0 (Linux; Android 14; ${device}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36`)).toBe('human');
    }
    for (const device of ['FBDV/RoboBot', 'FBDV/CUBOT/DS', 'FBDV/Applebot/1.0']) {
        expect(visitor(BROWSERS.facebookIphone.replace('FBDV/iPhone15,2', device))).toBe('human');
    }
    for (const platform of ['Linux; Android 10; CUBOT/1.0 Build/QKQ1.191222.002; wv', 'Linux; Android 10; CUBOT; Compatible Mode',
        'Linux; Android 10; compatible; CUBOT X50', 'Linux; Android 10; WhatsApp Build/QKQ1.191222.002; wv']) {
        expect(visitor(`Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.230 Mobile Safari/537.36`)).toBe('human');
    }
});

test('no User-Agent, known crawlers, link previews, HTTP tools, headless browsers and scanners are bots', () => {
    for (const userAgent of [
        null, '', '   ',
        'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
        'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.204 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/116.0.1938.76 Safari/537.36',
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)',
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)',
        'Mozilla/5.0 (Linux; Android 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Mobile Safari/537.36 (compatible; Bytespider; spider-feedback@bytedance.com)',
        'Mozilla/5.0 (compatible; PetalBot;+https://webmaster.petalsearch.com/site/petalbot)',
        'Mozilla/5.0 (X11; Linux x86_64; Storebot-Google/1.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/79.0.3945.88 Safari/537.36',
        'Mozilla/5.0 (compatible; Google-InspectionTool/1.0)', 'Mozilla/5.0 (compatible; GoogleOther)',
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; MicrosoftPreview/2.0; +https://aka.ms/MicrosoftPreview) Chrome/W.X.Y.Z Safari/537.36',
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; MicrosoftPreview/2.0; +https://aka.ms/MicrosoftPreview) Chrome/100.0.4896.127 Safari/537.36',
        'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/W.X.Y.Z\u202fMobile Safari/537.36  (compatible; MicrosoftPreview/2.0; +https://aka.ms/MicrosoftPreview)',
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; BingVideoPreview/1.0; +https://aka.ms/microsoftbots) Chrome/W.X.Y.Z Safari/537.36',
        'Mozilla/5.0 (Windows NT 6.1; WOW64) AppleWebKit/534+ (KHTML, like Gecko) BingPreview/1.0b',
        'Mozilla/5.0 (Windows NT 6.1; WOW64) SkypeUriPreview Preview/0.5 skype-url-preview@microsoft.com',
        'AdsBot-Google (+http://www.google.com/adsbot.html)',
        'Mozilla/5.0 (compatible; Yahoo! Slurp; http://help.yahoo.com/help/us/ysearch/slurp)',
        'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)', 'meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)',
        'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)', 'TelegramBot (like TwitterBot)', 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
        'WhatsApp/2.23.20.0 A',
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36',
        'Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 Chrome-Lighthouse',
        'curl/8.7.1', 'Wget/1.21.4', 'Java/17.0.2', 'Java/1.8.0_392', 'python-requests/2.32.3', 'Python-urllib/3.12', 'Python/3.12 aiohttp/3.9.5', 'Go-http-client/1.1',
        'okhttp/4.12.0', 'axios/1.7.7', 'node-fetch/1.0 (+https://github.com/bitinn/node-fetch)', 'PHP/8.2.12', 'GuzzleHttp/7', 'libwww-perl/6.72',
        'Dalvik/2.1.0 (Linux; U; Android 13; SM-S918B Build/TP1A.220624.014)',
        'Mozilla/5.0 zgrab/0.x', 'masscan/1.3 (https://github.com/robertdavidgraham/masscan)',
        'Mozilla/5.0 (compatible; CensysInspect/1.1; +https://about.censys.io/)', 'Mozilla/5.0 (compatible; Nmap Scripting Engine; https://nmap.org/book/nse.html)',
    ]) {
        expect(visitor(userAgent)).toBe('bot');
        expect(visitor(userAgent, null, 'HTTP/1.0')).toBe('bot');
    }
});

test('a missing Accept-Language, HTTP/1.0 or an unknown User-Agent not shaped like a browser is a suspect', () => {
    for (const acceptLanguage of [null, '', ' ']) {
        expect(visitor(BROWSERS.firefox, acceptLanguage)).toBe('suspect');
        expect(visitor(BROWSERS.iphoneSafari, acceptLanguage)).toBe('suspect');
    }
    expect(visitor(BROWSERS.windowsChrome, 'ja', 'HTTP/1.0')).toBe('suspect');
    for (const userAgent of ['Lynx/2.8.9rel.1 libwww-FM/2.14 SSL-MM/1.4.1 OpenSSL/1.1.1w', 'Mozilla/5.0', '-', 'Ruby', 'xfa1']) {
        expect(visitor(userAgent)).toBe('suspect');
    }
});

async function fetchPage(path: string, events?: { writeDataPoint: (point: any) => void }, init?: RequestInit, contentType = 'text/html', status = 200) {
    const pending: Promise<unknown>[] = [];
    const response = await worker.fetch(new Request(new URL(path, 'https://e-sp9.dev'), init), {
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

test('pageviews and HTML 404s store only the visitor label, never the request headers', async () => {
    const points: unknown[] = [];
    const events = { writeDataPoint: (point: unknown) => { points.push(point); } };
    const browser = { headers: { 'User-Agent': BROWSERS.iphoneSafari, 'Accept-Language': 'ja-JP,ja;q=0.9', Referer: 'https://x.com/' } };
    const noLanguage = { headers: { 'User-Agent': BROWSERS.firefox } };
    const crawler = { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'Accept-Language': 'en' } };
    await fetchPage('/hire', events, browser);
    await fetchPage('/missing', events, browser, 'text/html', 404);
    await fetchPage('/hire', events, noLanguage);
    await fetchPage('/hire', events, crawler);
    await fetchPage('/wp-login.php', events, crawler, 'text/html', 404);
    expect(points).toEqual([
        { blobs: ['pageview', '/hire', 'social', 'human'], indexes: ['pageview'], doubles: [1] },
        { blobs: ['pageview', 'not_found', 'social', 'human'], indexes: ['pageview'], doubles: [1] },
        { blobs: ['pageview', '/hire', 'direct', 'suspect'], indexes: ['pageview'], doubles: [1] },
        { blobs: ['pageview', '/hire', 'direct', 'bot'], indexes: ['pageview'], doubles: [1] },
        { blobs: ['pageview', 'not_found', 'direct', 'bot'], indexes: ['pageview'], doubles: [1] },
    ]);
});

test('pageviews reached from a page on the site are recorded as internal', async () => {
    const points: unknown[] = [];
    const events = { writeDataPoint: (point: unknown) => { points.push(point); } };
    await fetchPage('/hire', events, { headers: { Referer: 'https://e-sp9.dev/' } });
    await fetchPage('/hire?utm_source=chatgpt', events, { headers: { Referer: 'https://e-sp9.dev/' } });
    await fetchPage('/hire?utm_source=chatgpt', events, { headers: { Referer: 'https://unknown.test/' } });
    await fetchPage('/hire', events);
    await fetchPage('/missing', events, { headers: { Referer: 'https://e-sp9.dev/blog' } }, 'text/html', 404);
    expect(points).toEqual([
        { blobs: ['pageview', '/hire', 'internal', 'bot'], indexes: ['pageview'], doubles: [1] },
        { blobs: ['pageview', '/hire', 'internal', 'bot'], indexes: ['pageview'], doubles: [1] },
        { blobs: ['pageview', '/hire', 'ai', 'bot'], indexes: ['pageview'], doubles: [1] },
        { blobs: ['pageview', '/hire', 'direct', 'bot'], indexes: ['pageview'], doubles: [1] },
        { blobs: ['pageview', 'not_found', 'internal', 'bot'], indexes: ['pageview'], doubles: [1] },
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

test('same-origin beacon on e-sp9.dev returns 204 and schedules a write', async () => {
    const pending: Promise<unknown>[] = [];
    const points: unknown[] = [];
    const response = await worker.fetch(new Request('https://e-sp9.dev/api/event', {
        method: 'POST', headers: { Origin: 'https://e-sp9.dev' },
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
            method: 'POST', headers: { Origin: 'https://e-sp9.dev' },
            body: JSON.stringify({ event: 'contact_click_x', page: '/hire' }),
        });
        expect(response.status).toBe(204);
    }
});

test('beacons drop invalid, oversized, cross-origin and disallowed data', async () => {
    const points: unknown[] = [];
    const events = { writeDataPoint: (point: unknown) => { points.push(point); } };
    for (const [body, origin] of [
        [JSON.stringify({ event: 'contact_click_x', page: '/hire' }), 'https://e-sp9.dev'],
        [JSON.stringify({ event: 'evil', page: '/' }), 'https://e-sp9.dev'],
        ['{', 'https://e-sp9.dev'], ['x'.repeat(2049), 'https://e-sp9.dev'],
        [JSON.stringify({ event: 'contact_click_x', page: '/' }), 'https://evil.test'],
        // A page left open on the old domain is another origin
        [JSON.stringify({ event: 'contact_click_x', page: '/' }), 'https://esp-9.dev'],
        [JSON.stringify({ event: 'contact_click_x', page: '/' }), 'http://e-sp9.dev'],
        [JSON.stringify({ event: 'contact_click_x', page: '/' }), 'https://e-sp9.dev:8443'],
        [JSON.stringify({ event: 'contact_click_x', page: '/users/alice@example.com' }), 'https://e-sp9.dev'],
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

test.each(['e-sp9.dev', 'E-SP9.DEV'])('apex %s serves assets and records an internal pageview', async host => {
    const points: unknown[] = [];
    const response = await fetchPage(`https://${host}/`, {
        writeDataPoint: (point: unknown) => { points.push(point); },
    }, { headers: { Referer: `https://${host}/hire` } });
    expect(response.status).toBe(200);
    expect(response.headers.get('Location')).toBeNull();
    expect(await response.text()).toBe('page');
    expect(points).toEqual([{ blobs: ['pageview', '/', 'internal', 'bot'], indexes: ['pageview'], doubles: [1] }]);
});

test.each([
    ['esp-9.dev', 'e-sp9.dev'],
    ['ESP-9.DEV', 'e-sp9.dev'],
    ['www.esp-9.dev', 'e-sp9.dev'],
    ['www.e-sp9.dev', 'e-sp9.dev'],
    ['WWW.E-SP9.DEV', 'e-sp9.dev'],
    ['other.example', 'e-sp9.dev'],
])('%s redirects to %s with path and query before assets or analytics', async (host, destination) => {
    const pathAndQuery = '/blog/a%20b?x=1&y=%2F';
    const response = await worker.fetch(new Request(`https://${host}${pathAndQuery}`), {
        ASSETS: { fetch: async () => { throw new Error('must not fetch'); } },
        EVENTS: { writeDataPoint() { throw new Error('must not record'); } },
    }, { waitUntil() { throw new Error('must not schedule'); } });
    expect(response.status).toBe(301);
    expect(response.headers.get('Location')).toBe(`https://${destination}${pathAndQuery}`);
});

const neverServed = {
    ASSETS: { fetch: async () => { throw new Error('must not fetch'); } },
    EVENTS: { writeDataPoint() { throw new Error('must not record'); } },
};
const neverScheduled = { waitUntil() { throw new Error('must not schedule'); } };

test('the old domain redirects every path to e-sp9.dev with a 301 in one hop, over https and without a port', async () => {
    for (const [from, to] of [
        ['https://esp-9.dev/', 'https://e-sp9.dev/'],
        ['https://esp-9.dev/blog/abc123?via=x&utm_source=chatgpt', 'https://e-sp9.dev/blog/abc123?via=x&utm_source=chatgpt'],
        ['https://www.esp-9.dev/work/case-1', 'https://e-sp9.dev/work/case-1'],
        ['http://esp-9.dev/hire', 'https://e-sp9.dev/hire'],
        ['http://www.e-sp9.dev/things?a=1', 'https://e-sp9.dev/things?a=1'],
        ['https://esp-9.dev:8443/robots.txt', 'https://e-sp9.dev/robots.txt'],
        ['https://esp-9.dev/no/such/page', 'https://e-sp9.dev/no/such/page'],
        // An empty query is left out
        ['https://esp-9.dev/hire?', 'https://e-sp9.dev/hire'],
    ]) {
        const response = await worker.fetch(new Request(from!), neverServed, neverScheduled);
        expect([from, response.status, response.headers.get('Location')]).toEqual([from, 301, to]);
    }
    // A beacon sent to the old domain is redirected too, and not recorded
    const beacon = await worker.fetch(new Request('https://esp-9.dev/api/event', {
        method: 'POST', headers: { Origin: 'https://esp-9.dev' }, body: JSON.stringify({ event: 'contact_click_x', page: '/' }),
    }), neverServed, neverScheduled);
    expect([beacon.status, beacon.headers.get('Location')]).toEqual([301, 'https://e-sp9.dev/api/event']);
});

test('e-sp9.dev itself is served whatever its scheme and port: only the other hosts are brought to https', async () => {
    for (const url of ['https://e-sp9.dev/hire', 'http://e-sp9.dev/hire', 'https://e-sp9.dev:8443/hire?']) {
        const asked: string[] = [];
        const response = await worker.fetch(new Request(url), {
            ASSETS: { fetch: async (request: Request) => { asked.push(request.url); return new Response('page', { headers: { 'Content-Type': 'text/plain' } }); } },
        }, { waitUntil() {} });
        expect([response.status, await response.text(), asked]).toEqual([200, 'page', [url]]);
    }
});

test('Wrangler registers all four custom domains: e-sp9.dev is served, every other host redirects to it', async () => {
    const config = Bun.JSONC.parse(await Bun.file(new URL('./wrangler.jsonc', import.meta.url)).text()) as {
        routes: { pattern: string; custom_domain: boolean }[];
        assets: { run_worker_first?: boolean };
    };
    expect(config.routes.toSorted((a, b) => a.pattern.localeCompare(b.pattern))).toEqual([
        { pattern: 'e-sp9.dev', custom_domain: true },
        { pattern: 'esp-9.dev', custom_domain: true },
        { pattern: 'www.e-sp9.dev', custom_domain: true },
        { pattern: 'www.esp-9.dev', custom_domain: true },
    ]);
    // Without it, assets would be served on the other hosts without the redirect
    expect(config.assets.run_worker_first).toBe(true);
    for (const { pattern } of config.routes) {
        const response = await worker.fetch(new Request(`https://${pattern}/hire?x=1`), {
            ASSETS: { fetch: async () => new Response('page', { headers: { 'Content-Type': 'text/html' } }) },
        }, { waitUntil() {} });
        if (pattern === 'e-sp9.dev') expect(await response.text()).toBe('page');
        else expect([pattern, response.status, response.headers.get('Location')]).toEqual([pattern, 301, 'https://e-sp9.dev/hire?x=1']);
    }
});
