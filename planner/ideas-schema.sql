-- Reference schema for the idea backlog.
-- Live storage: n8n Data Table `ideas` (id hj5u29dWWkqoeXzm), same pattern
-- and same rationale as the missions registry (see registry/README.md) —
-- not a file in this folder.

CREATE TABLE ideas (
    idea_id     TEXT PRIMARY KEY,   -- e.g. I-482910
    text        TEXT NOT NULL,      -- free-text idea content (from /idea arguments)
    status      TEXT NOT NULL,      -- New | Reviewed | Actioned | Archived
    mission_id  TEXT NOT NULL,      -- the mission that logged it
    chat_id     INTEGER NOT NULL,
    user        TEXT NOT NULL,
    created_at  TEXT NOT NULL
);
