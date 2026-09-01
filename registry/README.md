# Mission Registry

**Live storage:** n8n Data Table `missions` (id `XVKYMN5VnNeApT9O`), not a file
in this folder. `mission-schema.sql` documents the intended shape for
reference and for a future migration.

**Why not a real SQLite file:** this project's n8n stack already hit constant
"Database ping failed" timeouts when n8n's own database lived on a SQLite file
over a Windows bind mount, and was migrated to a named Docker volume to fix
it (see project memory `docker-n8n-setup`). Hand-rolling a second SQLite file
for the Mission Registry, read from a Windows bind mount by the same
container, would very likely hit the same locking/timeout problem. Using
n8n's Data Table keeps the registry inside the same volume-backed storage
that's already known to be stable.

**Current columns** (set by `Mission Builder` / `Mission Registry` insert node):
`mission_id, command, arguments, project, priority, status, created_at,
chat_id, user`.

**Columns required for Layer 3 (queue/retry/dependencies/full logging) — NOT
yet added, must be created manually via the n8n Data Table UI**
(Data Tables aren't managed by the workflow import/export CLI):

| Column        | Type   |
|---------------|--------|
| `result`      | String |
| `duration_ms` | Number |
| `completed_at`| String |
| `queued_at`   | String |
| `started_at`  | String |
| `retry_count` | Number |
| `max_retries` | Number |
| `depends_on`  | String |
| `last_error`  | String |

Until these exist, the frozen Layer 2 instant commands (`/start /ping /help
/status /time`) and `/queue` work fine (they only touch `status`, or only
read). `DevOS - Queue Processor` and the queueable commands (`/build
/create /audit /deploy /report /idea /checkpoint`) will error at the
`Mark Processing` / `Queue Mission Row` / `Write Final Outcome` Data Table
nodes until these columns are added — this is an isolated failure limited to
the new Layer 3 path, not a regression risk to anything already working.
