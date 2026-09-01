-- Reference schema for the Mission Registry.
--
-- The plan originally called for this to be a literal SQLite file
-- (registry/missions.db). It is NOT — the live registry is n8n's built-in
-- Data Table feature (table "missions", id XVKYMN5VnNeApT9O, in the
-- "Rizvee Ahmed" personal project). See README.md in this folder for why.
--
-- This file exists so the shape is documented in one place, and so a real
-- SQLite/Postgres migration later (if the Data Table feature is ever
-- outgrown) has a schema to start from.

CREATE TABLE missions (
    mission_id   TEXT PRIMARY KEY,      -- e.g. M-482910
    command      TEXT NOT NULL,         -- e.g. /ping
    arguments    TEXT,                  -- everything after the first space
    project      TEXT NOT NULL,         -- e.g. DevelopmentOS
    priority     TEXT NOT NULL,         -- Low | High
    status       TEXT NOT NULL,         -- Running | Queued | Processing | Completed | Failed | Rejected
    result       TEXT,                  -- reply text / stub executor result
    duration_ms  INTEGER,               -- completed_at - (started_at or created_at), in ms
    created_at   TEXT NOT NULL,         -- ISO timestamp, set by Mission Builder
    completed_at TEXT,                  -- ISO timestamp, set on Completed/Failed
    chat_id      INTEGER NOT NULL,
    user         TEXT NOT NULL,

    -- Added in Layer 3 (Mission Registry & Queue):
    queued_at    TEXT,                  -- ISO timestamp, set when status becomes Queued
    started_at   TEXT,                  -- ISO timestamp, set when Queue Processor picks it up
    retry_count  INTEGER DEFAULT 0,     -- incremented on each simulated/real failure
    max_retries  INTEGER DEFAULT 3,     -- Queue Processor gives up after this many attempts
    depends_on   TEXT,                  -- mission_id this mission waits on, or empty
    last_error   TEXT                   -- most recent failure reason, if any
);
