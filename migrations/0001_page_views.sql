-- The view count each page shows (GET /api/views in worker.ts). The Worker adds 1 for every
-- human HTML 200 of a pageview path, keyed by that path. Only the path, the count and two times are
-- kept: no cookie, IP, User-Agent or session (docs/ANALYTICS.md).
-- views: a whole number. An INTEGER column of SQLite keeps a fraction such as 0.5 as it is, so
--   the CHECK refuses anything but an integer.
-- updated_at: when the row last changed.
-- first_counted_at: when the row was made, by the first view the Worker counted for the path or by
--   a backfill; never changed after. The backfill reads its cutoff from it (docs/ANALYTICS.md).
CREATE TABLE IF NOT EXISTS page_views (
    path TEXT PRIMARY KEY NOT NULL,
    views INTEGER NOT NULL DEFAULT 0 CHECK (typeof(views) = 'integer' AND views >= 0),
    updated_at TEXT NOT NULL,
    first_counted_at TEXT NOT NULL
);

-- The backfills of page_views from portfolio_events, one row each: a backfill whose id is here has
-- been added, and adding it again fails on the primary key (docs/ANALYTICS.md).
CREATE TABLE IF NOT EXISTS view_backfills (
    id TEXT PRIMARY KEY NOT NULL,
    cutoff_utc TEXT NOT NULL,
    applied_at TEXT NOT NULL
);
