-- The release notice of /omnis (POST /api/waitlist in worker.ts, waitlist-api.ts). One row per
-- address: no IP, User-Agent, cookie or anything else about the visitor is kept. Nothing on the
-- site reads the rows back; the owner exports them with wrangler (docs/WAITLIST.md).
-- email_norm: the address trimmed and in lower case, the key a second registration meets.
-- email_raw: the address as it was typed, without the spaces around it.
-- status: 'active', or 'unsubscribed' once the owner takes an address off the list by hand.
-- created_at, updated_at: ISO 8601 times in UTC.
CREATE TABLE IF NOT EXISTS omnis_waitlist (
    email_norm TEXT PRIMARY KEY NOT NULL CHECK (length(email_norm) BETWEEN 3 AND 254),
    email_raw TEXT NOT NULL CHECK (length(email_raw) BETWEEN 3 AND 254),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'unsubscribed')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
) STRICT;

-- Attempts per sender in the current window, for the rate limit of POST /api/waitlist. The sender
-- is kept only as a keyed SHA-256 of its IP address (HMAC with a secret salt), never the address
-- itself; rows whose window has ended are deleted as requests come in.
-- window_start: when the window began, in seconds since the epoch.
CREATE TABLE IF NOT EXISTS waitlist_rate_limits (
    ip_hash TEXT PRIMARY KEY NOT NULL,
    window_start INTEGER NOT NULL,
    count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0)
) STRICT;
