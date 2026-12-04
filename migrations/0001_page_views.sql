-- The view count each page shows (GET /api/views in worker.ts). The Worker adds 1 for every
-- human HTML 200 of a pageview path, keyed by that path. Only the path, the count and when the row
-- last changed are kept: no cookie, IP, User-Agent or session (docs/ANALYTICS.md).
CREATE TABLE IF NOT EXISTS page_views (
    path TEXT PRIMARY KEY NOT NULL,
    views INTEGER NOT NULL DEFAULT 0 CHECK (views >= 0),
    updated_at TEXT NOT NULL
);

-- The backfills of page_views from portfolio_events, one row each: a backfill whose id is here has
-- been added, and adding it again fails on the primary key (docs/ANALYTICS.md).
CREATE TABLE IF NOT EXISTS view_backfills (
    id TEXT PRIMARY KEY NOT NULL,
    cutoff_utc TEXT NOT NULL,
    applied_at TEXT NOT NULL
);
