# Planner — Ideas & Backlog

`/idea <text>` logs a row to the `ideas` Data Table with `status: "New"`.
`/ideas` reports counts by status and lists the open backlog (everything
still `New`, newest first).

**Backlog = ideas with `status: "New"`.** There's no separate backlog
store — "backlog" is just a view over `ideas`, to avoid keeping two stores
in sync for what's the same underlying list.

**Current limitation:** there's no command yet to move an idea from `New`
to `Reviewed`/`Actioned`/`Archived` — the status field exists in the schema
(see `ideas-schema.sql`) and `/ideas` already reports all four buckets, but
nothing writes anything other than `New` today. Add a `/idea-review
<idea_id>` (or similar) command when that's actually needed — don't
build the transition commands speculatively before there's a real backlog
big enough to need triaging.
