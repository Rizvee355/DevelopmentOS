# Checkpoints

`/checkpoint <label>` snapshots the current mission counts (Queued/
Processing/Completed/Failed) from the `missions` table and saves them as
a row in the `checkpoints` Data Table, tagged with your label.
`/checkpoints` lists the 10 most recent.

**Current scope:** this is a lightweight "state marker," not a restore
point — there's no `/restore <checkpoint_id>` and no rollback mechanism.
It exists to answer "what did things look like when I did X" later, not
to undo anything. Build a real restore mechanism only when there's an
actual need to roll back to one (YAGNI) — likely tied to Layer 4's
execution engine gaining real project-modifying operations worth
reverting.
