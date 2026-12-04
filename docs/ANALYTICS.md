# Analytics

Workers Analytics Engine binding: `EVENTS`, dataset: `portfolio_events`.
Writes are best-effort and never block page delivery. No cookies, IPs, user
agents, full referrer URLs, query strings, or visitor/session identifiers are stored.

| Event | blobs | indexes | doubles |
| --- | --- | --- | --- |
| `pageview` | event, page pathname, category (`ai`, `search`, `social`, `other`, `direct`, `internal`), visitor (`bot`, `suspect`, `human`) | event | 1 |
| `contact_click_x` | event, page pathname | event | 1 |

`utm_source` takes precedence over Referer; only its classification is stored.
The exception is a Referer from the site's own host: it is `internal` (a move between pages of the
site), with or without `utm_source`. The hosts are compared ignoring letter case, a trailing dot, and
a leading `www.`; other subdomains are `other`. `direct` means neither `utm_source` nor a Referer was sent.
Before this rule was deployed (#99), `direct` also included moves within the site, and they cannot be
separated afterwards. Those were pageviews without `utm_source` whose Referer host was exactly
`esp-9.dev`; Referers from `www.esp-9.dev` or `esp-9.dev.` were `other`.
Since the move from `esp-9.dev` to `e-sp9.dev` (#131), the Worker redirects requests to the old domain
before anything is recorded, so they are not counted; the page they land on is. A Referer from the old
domain (a page of it left open from before the move) is `other`.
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
-- Pageviews that came from outside the site, without moves between its pages (last 7 days).
-- Ranges before the #99 deploy still include those moves in direct; to compare weeks, start after it
-- with AND timestamp >= toDateTime('YYYY-MM-DD hh:mm:ss') (UTC).
SELECT blob3 AS category, SUM(_sample_interval * double1) AS pageviews
FROM portfolio_events
WHERE index1 = 'pageview' AND blob3 != 'internal' AND timestamp > NOW() - INTERVAL '7' DAY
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

Names are compared whole, ignoring case, never as parts of a longer word. A User-Agent names a bot
when one of these holds:

- Its first name is an HTTP tool or library: `curl/8.7.1`, `Java/17.0.2`, `python-requests/2.32.3`.
  Later in the User-Agent the same names do not count, because a browser can name one there: LG's
  Android Browser ends in `Java/Jbed/7.0`.
- A word outside brackets is a bot name.
- In a comment in round brackets, the item right after a leading `compatible` holds a bot name
  (`(compatible; Googlebot/2.1; …)`, also after `KHTML, like Gecko;` as in
  `(KHTML, like Gecko; compatible; MicrosoftPreview/2.0; …)`), or an item is only one of the listed
  names and its version (`(Applebot/0.1; …)`, `(X11; Linux x86_64; Storebot-Google/1.0)`).

Nothing else inside brackets is read: comments describe the platform and device, as in
`(Linux; Android 10; PHP110 Build/QKQ1)`, `(Linux; Android 10; CUBOT; Compatible Mode)` or Facebook's
`[FBAN/FBIOS;FBDV/iPhone15,2]`. A bot name is a name any part of which between `-` and `_` ends in
`bot`, `crawler` or `spider` (`Googlebot`, `Slackbot-LinkExpanding`, `Bytespider`), or one of these:

- crawlers and link previews: `facebookexternalhit`, `facebookcatalog`, `meta-externalagent`,
  `meta-externalfetcher`, `chatgpt-user`, `claude-user`, `perplexity-user`, `mistralai-user`,
  `google-inspectiontool`, `googleother`, `feedfetcher-google`, `mediapartners-google`,
  `apis-google`, `google-read-aloud`, `applebot`, `storebot-google`, `microsoftpreview`,
  `bingvideopreview`, `bingpreview`, `skypeuripreview`, `slurp`, `whatsapp`, `embedly`, `iframely`,
  `cardyb`, `feedly`
- headless browsers and browser automation: `headlesschrome`, `phantomjs`, `slimerjs`, `htmlunit`,
  `jsdom`, `chrome-lighthouse`, `puppeteer`, `playwright`, `selenium`
- scanners: `zgrab`, `masscan`, `censysinspect`, `nmap`

The HTTP tools and libraries, counted only as the first name, are `curl`, `wget`, `python`,
`python-requests`, `python-urllib`, `python-httpx`, `aiohttp`, `httpx`, `go-http-client`, `java`,
`okhttp`, `axios`, `node`, `node-fetch`, `undici`, `deno`, `bun`, `dart`, `apache-httpclient`,
`libwww-perl`, `lwp-request`, `php`, `guzzlehttp`, `wordpress`, `http.rb`, `postmanruntime`,
`insomnia`, `httpie`, `scrapy` and `dalvik`. Lynx starts with `Lynx/` and sends `libwww-FM`, which is
not `libwww-perl`, so Lynx is a suspect rather than a bot.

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
-- Human pageviews from outside the site by referral category, HTML 404s apart (last 7 days).
-- Every row with blob4 = 'human' was written after #99 was deployed, so internal is already split out.
SELECT blob3 AS category,
  SUM(IF(blob2 != 'not_found', _sample_interval * double1, 0)) AS pageviews,
  SUM(IF(blob2 = 'not_found', _sample_interval * double1, 0)) AS not_found
FROM portfolio_events
WHERE index1 = 'pageview' AND blob4 = 'human' AND blob3 != 'internal'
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

## View counts (D1)

A blog post shows how many times people have viewed it. D1 counts the views of every page, so
that other pages can show theirs later, but only blog posts show a count, and `GET /api/views`
answers for blog posts only. The counts are in the D1 database
`portfolio` (binding `VIEWS_DB` in `wrangler.jsonc`), table `page_views`
(`migrations/0001_page_views.sql`): `path` (a pageview path, primary key), `views` (an integer of 0
or more; a `CHECK` refuses anything else, since an `INTEGER` column of SQLite would keep `0.5` as it
is), `updated_at` (when the row last changed) and `first_counted_at` (when the row was made, by the
first view the Worker counted for the path or by a backfill, and never changed after). Both times
are ISO 8601 in UTC. Like the events above, nothing about the visitor is stored: no cookie, IP,
User-Agent or session.

The Worker adds 1 to the count of a path for a GET HTML 200 whose pageview path is not `unknown`
and whose visitor is `human`, the same request that writes the `pageview` point. So D1 counts what
`portfolio_events` counts with `blob4 = 'human' AND blob2 NOT IN ('not_found', 'unknown')`; bots,
suspects, HTML 404s and the API are not counted. One statement adds the view, so views that come at
the same time are all added:

```sql
INSERT INTO page_views (path, views, updated_at, first_counted_at) VALUES (?1, 1, ?2, ?2)
ON CONFLICT(path) DO UPDATE SET views = views + 1, updated_at = excluded.updated_at
```

It runs through `ctx.waitUntil` and never holds up or fails the page: without the binding, or when
D1 fails, the view is just not counted.

### GET /api/views

`GET /api/views?path=<pathname>` reads the count of a blog post and never adds to one. `path` is
normalized like the pageview paths, so `/blog/abc.html` and `/blog/abc/` read `/blog/abc`. Only a
normalized path of the form `/blog/<id>` is answered; the counts D1 keeps for `/`, `/blog`,
`/blog/page/<n>`, `/work`, `/work/<slug>`, `/things` and `/hire` are not.

| Request | Status | Body | Cache-Control |
| --- | --- | --- | --- |
| Missing, repeated or combined `path` / `paths`, or an invalid path or list | 400 | `{"error":"invalid_path"}` | `no-store` |
| No binding, or D1 fails | 200 | `{"path":"/blog/abc","views":null}` | `no-store` |
| Otherwise | 200 | `{"path":"/blog/abc","views":1712}`, `0` for a path never counted | `public, max-age=60, s-maxage=60` |
| A method other than GET | 405 with `Allow: GET` | none | `no-store` |

`GET /api/views?paths=/blog/a,/blog/b` reads multiple counts in one D1 query. Give 1 to 20
comma-separated paths before deduplication, with at most 256 characters per path and 5,139
characters total after URL decoding. Empty entries, control characters and paths that do
not normalize to a blog post are invalid in either form. The Worker deduplicates and sorts
the normalized paths. The response has the form `{"views":{"/blog/a":1926,"/blog/b":0}}`,
with `0` for unrecorded paths. An unsafe count becomes `null`. If D1 is unavailable or the query
fails, every requested count is `null`. Any response containing a `null` count uses `no-store`.

JSON answers carry `X-Content-Type-Options: nosniff` and no `Access-Control-Allow-Origin`: only
the site's own pages read them. The Worker and the dev server (`index.ts`) answer with the same code
(`page-views-api.ts`). The dev server has no D1 binding. The Workers cache (`caches.default`)
keeps successful counts for 60 seconds per normalized path or sorted set of paths, depending on
the query parameter.

`page-views.ts` fills the `data-page-views` marks at the bottom right of each blog list card
and article sheet. It uses `path` for one unique path and `paths` in batches of up to 20 for multiple
paths. `theme-switch.ts` loads it only on pages with a mark. The mark stays hidden until a
positive safe integer arrives (`1 view`, `1,926 views`) and stays hidden in print.

### Creating the tables and adding the earlier views

The tables are created, and the earlier views added, by hand, with a Cloudflare login that can
edit D1. The deploy only binds the database.

1. Create the tables before the deploy that binds `VIEWS_DB` goes live:

   ```sh
   bunx wrangler d1 migrations apply portfolio --remote
   ```

   Running it again changes nothing: wrangler keeps the applied migrations in its table
   `d1_migrations`, and the statements are `CREATE TABLE IF NOT EXISTS`. Until the tables exist,
   views are not counted and blog posts show no count.
2. Deploy, and note when the deploy started, in UTC: the start of the deploy step of the GitHub
   Actions run, or when the new version was created (**Workers & Pages → portfolio →
   Deployments**, or `bunx wrangler versions list`). Both come before the new Worker counts a view.
3. Find the cutoff, the time up to which the earlier views are added. D1 holds every view from
   the first one the new Worker counted, so the cutoff must not be later than that view:

   ```sql
   SELECT MIN(first_counted_at) FROM page_views
   ```

   The cutoff is the earlier of this time and the start of the deploy (step 2), in
   `YYYY-MM-DD hh:mm:ss` (UTC), with the fraction of a second dropped. When the query gives `NULL`,
   the cutoff is the start of the deploy all the same, never when it finished: the Worker writes a
   pageview to Analytics Engine before it adds it to D1 through `ctx.waitUntil`, so a view of the
   new Worker can be in `portfolio_events` before D1 has a row for it. Run this before the
   backfill (step 5), which makes rows of its own. While the deploy reaches every data center,
   for a few seconds, the old Worker still serves some pages: those views are in `portfolio_events`
   but not in D1, and fall after the cutoff, so a few views may be left out. None is counted twice.
4. Read the human pageviews in `portfolio_events` from 2026-11-30 09:36:00 UTC (18:36 JST) to the
   cutoff, by path, with the Analytics Engine SQL API. 09:36:00 is a lower bound a little before
   the deploy that added blob4 (09:37:01 to 09:37:08 UTC); the pageviews written before that deploy
   have no label, and `blob4 = 'human'` leaves them out. `double1` is 1 for every pageview, so the
   count is the sum of `_sample_interval`, and `round` and `toUInt32` make it a whole number:

   ```sql
   SELECT blob2 AS path, toUInt32(round(SUM(_sample_interval))) AS views
   FROM portfolio_events
   WHERE index1 = 'pageview' AND blob4 = 'human' AND blob2 NOT IN ('not_found', 'unknown')
     AND timestamp >= toDateTime('2026-11-30 09:36:00') AND timestamp < toDateTime('<CUTOFF>')
   GROUP BY path
   ORDER BY path
   ```

5. Write them into `backfill.sql`, one row `('<PATH>', <VIEWS>)` for each path, `<CUTOFF>` as in
   step 3, and run it once, as one request:

   ```sh
   bunx wrangler d1 execute portfolio --remote --file backfill.sql
   ```

   The first statement records the backfill in `view_backfills`, and the second adds the counts.
   wrangler sends the file to D1's import, which runs it whole or not at all ("if the execution
   fails to complete, your DB will return to its original state and you can safely retry", as
   wrangler says). Run again, the first statement fails on the primary key and nothing is added.
   During the import D1 answers no other query, so for those seconds the Worker counts no view and
   blog posts show no count. Do not add `BEGIN` or `COMMIT`: D1 runs the file in a transaction of
   its own and refuses transaction statements.

   Use wrangler, not the D1 REST API (`POST /accounts/{account_id}/d1/database/{database_id}/query`)
   or an MCP tool that calls it. Cloudflare's API reference says that statements joined by
   semicolons in one `sql`, as in each item of a `batch`, "will be executed as a batch", but it
   does not say that a failed statement undoes the others in the request. D1's reference says that
   only of `batch()` in a Worker binding ("If a statement fails or D1 cannot commit the
   transaction, none of the changes in the batch take effect"). Never send the two statements as
   two requests either: when the second does not run, the first has already recorded the
   backfill, and running the file again adds nothing until that row of `view_backfills` is
   deleted.

   A `views` with a fraction fails the `CHECK` of `page_views`, and the whole file with it.

   ```sql
   -- backfill.sql: the human pageviews before the cutoff, added to page_views once
   INSERT INTO view_backfills (id, cutoff_utc, applied_at)
   VALUES ('portfolio_events-human-2026-11-30T09:36Z', '<CUTOFF>', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));
   INSERT INTO page_views (path, views, updated_at, first_counted_at)
   SELECT column1, column2, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
   FROM (VALUES
       ('<PATH>', <VIEWS>)
   ) AS backfill
   WHERE column2 > 0
   ON CONFLICT(path) DO UPDATE SET views = views + excluded.views, updated_at = excluded.updated_at;
   ```

6. Check with `SELECT * FROM view_backfills` and
   `SELECT path, views FROM page_views ORDER BY views DESC`.

The counts are close, not exact: Analytics Engine may sample (`_sample_interval`), and the views
the old Worker served during the deploy are left out (step 3).
