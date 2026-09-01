# Launch Profile Architecture

**Created:** 19th July 2026 · **Type:** Infrastructure (no user-facing features)
**Status:** implemented and verified — see `CODEX-DIAGNOSIS-2026-07-19.md` for evidence.

---

## 1. The chain

```
Runner  ->  Launch Profile  ->  Provider  ->  Authentication
                            ->  Model     ->  Environment
                            ->  MCP       ->  Capabilities
```

| Layer | Meaning | Where it lives |
|---|---|---|
| **Runner** | The executable process that does work (`claude_code`, `codex`, `cline`, `powershell`, `node`, `git`) | `RUNNERS` in `agent.js`; catalogued in `runner_registry` |
| **Launch Profile** | A named, complete recipe for starting one runner against one backend | `execution/host-agent/launch-profiles.json` |
| **Provider** | Who serves the model (Anthropic, CodeMeF, OpenRouter, NVIDIA, Ollama) | profile `provider` + `provider_registry` |
| **Authentication** | How the provider is authorised — subscription, API key, or none | profile `authentication` (stores the **variable name**, never the secret) |
| **Model** | The model id, where the runner allows one to be chosen | profile `model` |
| **Environment** | Env vars the runner needs at spawn time | profile `env`, `${VAR}` expanded at launch |
| **MCP** | Which MCP servers the runner exposes | profile `mcp.mode` — see §5 |
| **Capabilities** | What the profile can do (`file-edit`, `shell`, `sandboxed`, `offline`, …) | profile `capabilities` |

---

## 2. Why Launch Profiles replace direct environment-variable management

**This is not an abstraction for its own sake. Ad-hoc env-var configuration actively
hid a real failure for weeks.**

The previous approach was "launch runner + set some env vars". For Codex that silently
did nothing:

- `OPENAI_API_BASE`, `OPENAI_API_KEY`, `CODEX_MODEL` **are not Codex configuration keys.**
  They are OpenAI-SDK conventions. Codex never reads them.
- Codex resolves model and provider from `~/.codex/config.toml`, which pinned
  `model = 'gemma4'` and `model_provider = 'ollama-launch-codex-app'` (a local Ollama
  endpoint that was not even running).
- So every attempt to "point Codex at a provider" via environment variables changed
  nothing at all, and Codex kept trying to reach a dead local endpoint.

The failure mode is the important part: **setting an env var produces no error.** There is
no feedback that the setting was ignored. The system looked configured and was not.

A launch profile removes the guesswork:

| Before | After |
|---|---|
| Caller assembles provider details per call | Caller names a profile: `{"profile": "codex-ollama"}` |
| Wrong variable name fails **silently** | Unknown profile fails **loudly** with the list of valid names |
| Missing credential surfaces as a confusing provider/auth error deep in the run | Missing credential is refused **before launch**, naming the exact variable |
| Provider knowledge duplicated at every call site | Encapsulated once, in one file |

---

## 3. How each runner is configured (they genuinely differ)

### Codex — native profile files
Codex has its **own** profile mechanism; DevelopmentOS uses it rather than inventing one:

```
codex exec --profile <name>     # layers $CODEX_HOME/<name>.config.toml over the base config
```

DevelopmentOS-managed files are prefixed `devos-` and are **self-contained** — each declares
its own `[model_providers.*]` block so it does not inherit whatever the base `config.toml`
happens to contain:

```toml
model                  = "llama3.2"
model_provider         = "devos-ollama"
model_context_window   = 131072

[model_providers.devos-ollama]
name     = "Ollama (local)"
base_url = "http://127.0.0.1:11434/v1/"
wire_api = "responses"
```

Codex reads an API key from the environment **only** when the provider block declares
`env_key = "SOME_VAR"`. There is no generic fallback.

### Claude Code — environment variables
Claude Code has no equivalent profile-file mechanism, so its provider switch is done with
`ANTHROPIC_BASE_URL` / `ANTHROPIC_API_KEY`, supplied by the profile's `env` block.

**The runner stays identical across Claude profiles — only the auth backend changes.**
Same binary, same MCP servers, same skills, same prompts, same tooling. That is deliberate:
it is far simpler and more reliable than swapping runners, and it means a provider switch
cannot alter behaviour in any way other than which backend answers.

### Local runners — no profile needed
`powershell`, `node`, `git` have no provider or model. They are launched directly and are
unaffected by profiles.

---

## 4. Configuration precedence (measured, not assumed)

**Codex**, highest wins:

1. `-c key=value` CLI overrides
2. `--profile <name>` → `$CODEX_HOME/<name>.config.toml`
3. `~/.codex/config.toml` (base)
4. Built-in defaults
5. **Environment variables — only where a provider block names one via `env_key`.**
   `OPENAI_API_BASE` / `OPENAI_API_KEY` / `CODEX_MODEL` are **never** consulted.

**Claude Code:** environment variables are the switch (`ANTHROPIC_BASE_URL`, `ANTHROPIC_API_KEY`).

---

## 5. MCP — one server, different consumption

**Do not duplicate MCP configuration.** The DevelopmentOS MCP server is defined once and
consumed differently per runner, because each runner discovers MCP its own way:

| Runner | How MCP is configured | Profile field |
|---|---|---|
| **Codex** | `[mcp_servers.<name>]` in `~/.codex/config.toml` (a profile may add its own block) | `mcp.mode = "codex_config"` |
| **Claude Code** | Claude Code's own MCP config, loaded by the CLI | `mcp.mode = "inherit"` |
| **Local runners** | Not applicable | — |

The base Codex config currently defines one server (`MCP_DOCKER`, a Docker MCP gateway).
DevelopmentOS does **not** inject MCP servers into Claude Code; it inherits whatever the
CLI is configured with. Consequence to keep in mind: **MCP availability is not guaranteed to
be identical across runners**, so a capability that depends on an MCP server must not be
assumed present just because another runner has it.

---

## 6. Capability ownership — DevelopmentOS vs Claude Skills

These are different things and must not be conflated.

**DevelopmentOS capabilities** — owned by the platform, available regardless of which runner
or provider executes a mission. They live in n8n workflows and data tables:

- Mission History · Mission Memory · Execution Logs · Queue
- Provider Registry · Runner Registry · Model Registry · Project Registry
- Cost Tracking · Artifacts

**Claude Skills** — Claude-specific functionality belonging to the Claude Code runner,
loaded by that CLI.

The rule: **a DevelopmentOS capability must never be implemented as a Claude Skill.** If it
were, the capability would vanish the moment a mission ran on Codex — the platform would
appear to lose its memory or history purely because of which runner was selected. Everything
in the first list is therefore stored in n8n data tables and reachable from Telegram
independently of the runner.

---

## 7. Using a profile

```jsonc
// Launch by profile name. No type, no env, no provider details.
POST /execute
{ "mission_id": "M-123", "profile": "codex-ollama", "cwd": "Sandbox", "prompt": "..." }
```

The profile pins the runner, so `type` is optional. Supplying a contradictory `type` is
**rejected** rather than silently resolved.

```
GET /profiles      # registry + live `configured` status (never returns secrets)
```

Omitting `profile` preserves the previous behaviour exactly — profiles are additive and
existing callers are unaffected.

---

## 8. Current profiles

| Profile | Runner | Provider | Status | Priority |
|---|---|---|---|---|
| `claude-pro` | claude_code | Anthropic (subscription) | **verified** | 1 |
| `claude-api-codemef` | claude_code | CodeMeF | placeholder | 2 |
| `codex-codemef` | codex | CodeMeF | placeholder | 3 |
| `codex-openrouter` | codex | OpenRouter | placeholder | 4 |
| `codex-nvidia` | codex | NVIDIA NIM | placeholder | 5 |
| `codex-ollama` | codex | Ollama (local) | **verified** | 9 (last — operator preference) |

`placeholder` means correctly formed but **not proven**, because the required endpoint or
credential does not exist on this host. Each is activated by supplying its credential — no
code change. A placeholder is refused at launch with the exact missing variable named.

---

## 9. Known limitations (honest)

- **Codex requires tool-calling models.** `gemma3` is installed locally but Ollama rejects
  it: *"does not support tools"*. `llama3.2` works.
- **`wire_api = "chat"` is no longer supported** in codex 0.144.6 — it must be `"responses"`.
  Providers that only speak chat-completions may therefore not work with this Codex version;
  this is untested for OpenRouter/NVIDIA and is why those remain placeholders.
- **The ChatGPT account cannot drive Codex.** Auth is valid and reachable, but every model
  slug tried (`gpt-5`, `gpt-5-codex`, `gpt-5.1-codex`, `codex-mini-latest`) returns
  *"not supported when using Codex with a ChatGPT account."* This looks like a plan
  entitlement limit, not a configuration error — recorded rather than worked around.
- **`llama3.2` is small** (1.9 GB). It proves the path; it is not suitable for real work.
- **Ollama must be started manually** (`ollama serve`); nothing starts it automatically.
- **Profiles do not yet drive automatic routing.** Selection is still manual. Time-window and
  fallback routing remain deferred (`Future-Backlog.md` §1) — this refactor supplies the
  foundation they need, nothing more.
