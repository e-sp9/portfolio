# Analytics

Use Cloudflare Web Analytics (RUM) for site-wide traffic. The Cloudflare setup
already inserts its beacon. The Worker uses the D1 database `portfolio`
(binding `VIEWS_DB`) for two counters:

| Table | What it counts |
| --- | --- |
| `page_views` | Cumulative views by normalized blog article path. A write increments `views` and updates `updated_at` (UTC), preserving the existing `first_counted_at`. |
| `daily_events` | Accepted `contact_click_x` beacons by page (`/` or `/hire`) and JST calendar day (UTC+9). Each write adds one click without sampling. `updated_at` is in UTC. |

The server stores aggregate counts, paths, and timestamps for these counters.
It does not store cookies, IP addresses, User-Agent strings, or session IDs.
The browser's `sessionStorage` is used only to avoid counting the same article
twice in one tab session. Its keys are never sent to the server.

## Beacons and view counts

An article sends `POST /api/views` with `{"path":"/blog/<id>"}` when it becomes
visible. Reloads, back/forward navigations, and browsers reporting
`navigator.webdriver === true` skip the write. Blog listings only read counts.
The X contact links send `POST /api/event` with `contact_click_x` and the page
path.

Both POST endpoints accept JSON up to 2048 bytes. A present `Origin` must
match the request's scheme, host, and port. If there is no `Origin`,
`Sec-Fetch-Site` must be `same-origin`. Whenever `Sec-Fetch-Site` is present,
it must be `same-origin` too. View beacons use the same 256-character path
limit and control-character check as GET requests. After validating the body,
the Worker uses `ctx.waitUntil` for the D1 write. For views, the background
task first sends a HEAD request to the static assets and counts the view
only if the normalized article path returns `200` with `Content-Type: text/html`.
The POST response is always `204 No Content` with `Cache-Control: no-store`,
including when the asset lookup or D1 fails.

`GET /api/views?path=/blog/abc` returns `{"path":"/blog/abc","views":1712}`.
Use `?paths=/blog/a,/blog/b` for up to 20 comma-separated paths in one request.
The response is keyed by path, for example `{"views":{"/blog/a":1712,"/blog/b":0}}`.
The API normalizes `.html` and trailing-slash aliases, deduplicates and sorts
batch paths, and caches successful counts for 60 seconds by normalized query.
Invalid input returns `400`. A path with no count returns `0`. An unavailable
or unsafe count returns `null` and the response uses `no-store`. The dev
server shares the endpoints and has no D1 binding.

## Production setup

Merging into `main` starts the production deploy. Apply the migration,
insert and verify the historical counts, then merge. If the new Worker
creates a row first, `ON CONFLICT DO NOTHING` skips its historical count.

1. Apply the D1 migrations. Wrangler tracks applied migrations, so this
   leaves the existing `page_views` schema and data in place. The
   `view_backfills` table and non-blog rows in `page_views` (such as `/`
   and `/hire`) stay in production D1.

   ```sh
   bunx wrangler d1 migrations apply portfolio --remote
   ```

2. Just before merging, check `portfolio_events` again for `contact_click_x`.
   Include any additional clicks in the counts by JST day and page before
   running the insert for the first time. Save the adjusted SQL as
   `backfill-contact-clicks.sql`. The three known clicks are:

   | UTC timestamp | Page | JST day |
   | --- | --- | --- |
   | 2026-11-25 14:21:27 | `/hire` | 2026-11-25 |
   | 2026-12-04 01:38:57 | `/` | 2026-12-04 |
   | 2026-12-04 15:00:57 | `/` | 2026-12-05 |

   Re-running the insert preserves existing rows.

   ```sql
   INSERT INTO daily_events (event, page, date_jst, count, updated_at)
   VALUES
       ('contact_click_x', '/hire', '2026-11-25', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
       ('contact_click_x', '/', '2026-12-04', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
       ('contact_click_x', '/', '2026-12-05', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
   ON CONFLICT(event, page, date_jst) DO NOTHING;
   ```

   ```sh
   bunx wrangler d1 execute portfolio --remote --file backfill-contact-clicks.sql
   ```

3. Before merging, verify that each JST day and page has the count you
   prepared in step 2. With the three known clicks alone, each row has a
   count of `1`.

   ```sh
   bunx wrangler d1 execute portfolio --remote --command "SELECT date_jst, page, count FROM daily_events WHERE event = 'contact_click_x' ORDER BY date_jst, page;"
   ```

## Domain redirects

`run_worker_first: true` keeps the Worker in front of static assets so it can
return the 301 redirects from `www.e-sp9.dev`, `esp-9.dev`, and
`www.esp-9.dev` to `https://e-sp9.dev`. Once the redirects move to Cloudflare
Redirect Rules, set `run_worker_first: ["/api/*"]` to run the Worker first
only for the API. See [Cloudflare's asset routing documentation](https://developers.cloudflare.com/workers/static-assets/binding/).
