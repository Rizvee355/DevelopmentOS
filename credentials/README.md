# Credential Registry

Index of which credentials exist and what they're used for. **Never lists
actual secret values** — those live only in n8n's encrypted credential
store (or, for the host agent, in `execution/host-agent/config.json`,
which is itself excluded from the credential values shown here).

| Credential name (in n8n) | Type | Used by | Purpose |
|---|---|---|---|
| `Telegram account` | Telegram API | `DevelopmentOS v2` (Telegram Trigger, Send Reply), `DevOS - Queue Processor` (Notify Outcome), `DevOS - Error Handler` (Send Failure Reply) | Bot token for sending/receiving Telegram messages |
| `Host Agent Token` | Header Auth (`HttpHeaderAuth`) | `DevOS - Queue Processor` (Call Host Agent) | Bearer token authenticating n8n's HTTP calls to the host execution agent |

## Where the actual secrets live

- **Telegram bot token**: inside n8n's encrypted credential store only —
  never written to a file in this project.
- **Host agent token**: `execution/host-agent/config.json` (`token`
  field) — the *only* place it's written in plaintext, because the agent
  itself has to read it. The n8n credential holding the same value is
  encrypted at rest by n8n; this file is not. Treat it like any other
  secret file (don't commit it, don't paste it into chat/docs/screenshots).

## Rotating a credential

1. Generate a new value.
2. Update it in n8n (Credentials → edit → save) — remember this requires
   **republishing** any already-active workflow that references it, or
   the live version keeps using the old binding until you do (see
   `architecture/architecture-memory.md` on draft-vs-active versions).
2b. For the host agent token specifically: also update
    `execution/host-agent/config.json` and restart the agent process.
3. Confirm with a real test (e.g. `/build git:status`) before considering
   the rotation complete.
