-- Reference schema for checkpoints.
-- Live storage: n8n Data Table `checkpoints` (id NLZvTy0YXnWhIFQZ), same
-- pattern as the missions registry — not a file in this folder.

CREATE TABLE checkpoints (
    checkpoint_id  TEXT PRIMARY KEY,  -- e.g. CP-482910
    label          TEXT NOT NULL,     -- from /checkpoint arguments, or "unlabeled"
    snapshot_json  TEXT NOT NULL,     -- JSON: { taken_at, missions_total, queued, processing, completed, failed }
    mission_id     TEXT NOT NULL,     -- the mission that took this checkpoint
    chat_id        INTEGER NOT NULL,
    user           TEXT NOT NULL,
    created_at     TEXT NOT NULL
);
