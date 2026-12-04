CREATE TABLE IF NOT EXISTS daily_events (
    event TEXT NOT NULL,
    page TEXT NOT NULL,
    date_jst TEXT NOT NULL CHECK (strftime('%Y-%m-%d', date_jst, '+0 days') IS date_jst),
    count INTEGER NOT NULL DEFAULT 0 CHECK (typeof(count) = 'integer' AND count >= 0),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (event, page, date_jst)
) STRICT;
