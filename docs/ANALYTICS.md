# Analytics

Workers Analytics Engine binding: `EVENTS`, dataset: `portfolio_events`.
Writes are best-effort and never block page delivery. No cookies, IPs, user
agents, full referrer URLs, query strings, or visitor/session identifiers are stored.

| Event | blobs | indexes | doubles |
| --- | --- | --- | --- |
| `pageview` | event, page pathname, category (`ai`, `search`, `social`, `other`, `direct`), visitor (`bot`, `suspect`, `human`) | event | 1 |
| `contact_click_x` | event, page pathname | event | 1 |

`utm_source` takes precedence over Referer; only its classification is stored.
GET requests are counted only with response status 200 or 404 and Content-Type `text/html`, regardless
of the URL extension or Accept header; `/api`, `/api/*`, and non-HTML responses are excluded.
Stored pageview paths are `/`, `/hire`, `/things`, `/work`, `/blog`,
`/work/<slug>` (`[a-z0-9-]+`, matching the case slugs), `/blog/<id>`
(`[A-Za-z0-9_-]+`, matching `POST_ID` in `blog/microcms.ts`), or `/blog/page/<n>`
(a decimal archive page number of 2 or greater, without leading zeros; page 1 is `/blog`).
`.html` aliases and an optional trailing slash normalize to clean paths;
`/index.html` becomes `/`.
All other 200 HTML paths are stored as the fixed value `unknown`. HTML 404s always
use the fixed path `not_found`. Both preserve the referral category without storing
the supplied path or query string. Other response statuses are not counted.
Contact beacons must be at most 2048 bytes and use an allowlisted event and page:
`/` or `/hire` (`/index.html` and `/hire.html` normalize to those paths).
Origin must match the request's full origin (scheme, host, and port); when absent,
Sec-Fetch-Site must be `same-origin`. A present Sec-Fetch-Site must also be `same-origin`.
Invalid beacons still return 204.
Origin checks, the capped body read, and allowlist validation finish before the 204;
only valid writes are scheduled through `ctx.waitUntil`, without awaiting the write.
Missing bindings and write failures do not affect the response.

```sql
-- Pageviews by referral category (last 7 days).
SELECT blob3 AS category, SUM(_sample_interval * double1) AS pageviews
FROM portfolio_events
WHERE index1 = 'pageview' AND timestamp > NOW() - INTERVAL '7' DAY
GROUP BY category
```

```sql
-- Contact clicks by page.
SELECT blob2 AS page, SUM(_sample_interval * double1) AS clicks
FROM portfolio_events
WHERE index1 = 'contact_click_x' AND timestamp > NOW() - INTERVAL '7' DAY
GROUP BY page
```

```sql
-- AI-referred pageviews alongside contact clicks, not attributed conversions.
SELECT blob2 AS page,
  SUM(IF(index1 = 'pageview' AND blob3 = 'ai', _sample_interval * double1, 0)) AS ai_views,
  SUM(IF(index1 = 'contact_click_x', _sample_interval * double1, 0)) AS clicks
FROM portfolio_events
WHERE timestamp > NOW() - INTERVAL '7' DAY
GROUP BY page
```

There are no session IDs: sessions, unique visitors, and AI-to-click attribution
cannot be reconstructed. These queries compare aggregate event counts only.

## Bot, suspect and human pageviews

`pageview` blob4 is `bot`, `suspect` or `human`, from `classifyVisitor` in `analytics.ts`, which
keeps every rule in one list. Rules are tried in this order and the first that matches gives the
label, HTML 404s included:

- `bot`: the User-Agent is missing or blank, or names a known crawler, link preview, HTTP tool or
  library, headless browser, or scanner.
- `suspect`: no `bot` rule matched, but Accept-Language is missing or blank (HTTP allows leaving it
  out, and Firefox does when no language is set), Cloudflare's `request.cf.httpProtocol` is
  `HTTP/1.0`, or the User-Agent is not shaped like a browser's, `Mozilla/<version> (` or
  `Opera/<version> (` (Opera Mini). Lynx and a bare `Mozilla/5.0` are suspects.
- `human`: everything else.

Names are compared whole, ignoring case, never as parts of a longer word. They are each
`name/version` in the User-Agent, and the words outside the comments that describe the platform and
device: `(Linux; Android 10; PHP110 Build/QKQ1)` and Facebook's `[FBAN/FBIOS;FBDV/iPhone15,2]` are
skipped, while a `(compatible; …)` comment, where crawlers often name themselves, is read. A name is
a bot when any part of it between `-` and `_` ends in `bot`, `crawler` or `spider` (`Googlebot`,
`Slackbot-LinkExpanding`, `Bytespider`), or when it is one of these:

- crawlers and link previews: `facebookexternalhit`, `facebookcatalog`, `meta-externalagent`,
  `meta-externalfetcher`, `chatgpt-user`, `claude-user`, `perplexity-user`, `mistralai-user`,
  `google-inspectiontool`, `googleother`, `feedfetcher-google`, `mediapartners-google`,
  `apis-google`, `google-read-aloud`, `slurp`, `whatsapp`, `embedly`, `iframely`, `cardyb`,
  `mastodon`, `feedly`
- HTTP tools and libraries: `curl`, `wget`, `python`, `python-requests`, `python-urllib`,
  `python-httpx`, `aiohttp`, `httpx`, `go-http-client`, `java`, `okhttp`, `axios`, `node`,
  `node-fetch`, `undici`, `deno`, `bun`, `dart`, `apache-httpclient`, `libwww-perl`, `lwp-request`,
  `php`, `guzzlehttp`, `wordpress`, `http.rb`, `postmanruntime`, `insomnia`, `httpie`,
  `windowspowershell`, `scrapy`, `dalvik`, `cfnetwork`
- headless browsers and browser automation: `headlesschrome`, `phantomjs`, `slimerjs`, `htmlunit`,
  `jsdom`, `chrome-lighthouse`, `puppeteer`, `playwright`, `selenium`
- scanners: `zgrab`, `masscan`, `censysinspect`, `nmap`

Lynx sends `libwww-FM`, which is not `libwww-perl`, so Lynx is a suspect rather than a bot.

Only the label is stored: not the User-Agent, Accept-Language, protocol, or which rule matched.
Bots and suspects are still recorded and get the same response. `request.cf.botManagement` is set
only with Cloudflare Bot Management (Enterprise), and `request.cf.asn` would count people behind a
VPN in the cloud as bots, so neither is used.

Pageviews written before the label are unclassified: their blob4 is none of `bot`, `suspect` and
`human`. They mix bots and people and cannot be split afterwards, and `blob4 = 'human'` leaves them
out, so compare human counts only from the deploy onward. Totals without a blob4 filter still compare
with the older records.

```sql
-- Human pageviews and HTML 404s (last 7 days).
SELECT SUM(IF(blob2 != 'not_found', _sample_interval * double1, 0)) AS pageviews,
  SUM(IF(blob2 = 'not_found', _sample_interval * double1, 0)) AS not_found
FROM portfolio_events
WHERE index1 = 'pageview' AND blob4 = 'human' AND timestamp > NOW() - INTERVAL '7' DAY
```

```sql
-- Human pageviews by referral category, HTML 404s excluded (last 7 days).
SELECT blob3 AS category, SUM(_sample_interval * double1) AS pageviews
FROM portfolio_events
WHERE index1 = 'pageview' AND blob4 = 'human' AND blob2 != 'not_found'
  AND timestamp > NOW() - INTERVAL '7' DAY
GROUP BY category
```

```sql
-- Bot and suspect pageviews and HTML 404s (last 7 days).
SELECT blob4 AS visitor,
  SUM(IF(blob2 != 'not_found', _sample_interval * double1, 0)) AS pageviews,
  SUM(IF(blob2 = 'not_found', _sample_interval * double1, 0)) AS not_found
FROM portfolio_events
WHERE index1 = 'pageview' AND (blob4 = 'bot' OR blob4 = 'suspect')
  AND timestamp > NOW() - INTERVAL '7' DAY
GROUP BY visitor
```

```sql
-- Pageviews by visitor label and day. A visitor other than bot, suspect and human is a pageview
-- written before the label.
SELECT toStartOfInterval(timestamp, INTERVAL '1' DAY) AS day, blob4 AS visitor,
  SUM(IF(blob2 != 'not_found', _sample_interval * double1, 0)) AS pageviews,
  SUM(IF(blob2 = 'not_found', _sample_interval * double1, 0)) AS not_found
FROM portfolio_events
WHERE index1 = 'pageview' AND timestamp > NOW() - INTERVAL '7' DAY
GROUP BY day, visitor
ORDER BY day, visitor
```
