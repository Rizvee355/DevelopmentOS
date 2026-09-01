# Reports

`/report` (Layer 6) generates reports live, on demand, delivered via
Telegram only — nothing is written to a file here. Modes: today (default),
`week`, `errors`, or a specific `M-xxxxxx` mission. See
`telegram/commands.md` for the full grammar.

**Why no files:** the n8n container can't write to this folder directly
(no host filesystem access — same constraint documented in
`architecture/architecture-memory.md`), and there's no current need to
persist reports beyond the Telegram message itself. If historical report
archives are ever needed, generate them through the host agent (same
bridge Layer 4 execution uses) rather than building a second bridge.
