# Codex Configuration — Diagnosis & Resolution

**Date:** 19th July 2026 (UTC+6) · **Codex version:** 0.144.6 · **Type:** root-cause investigation

---

## 1. The reported problem

Codex ignored `OPENAI_API_BASE`, `OPENAI_API_KEY` and `CODEX_MODEL`, and kept starting with
`provider = Ollama`, `model = gemma4`.

## 2. Root cause

**Those three environment variables are not Codex configuration keys. Codex never reads them.**

They are OpenAI-SDK conventions. Codex resolves model and provider from `~/.codex/config.toml`,
which contained:

```toml
model                 = 'gemma4'
model_provider        = 'ollama-launch-codex-app'
model_catalog_json    = 'C:\Users\HP\.codex\ollama-launch-models.json'

[model_providers.ollama-launch-codex-app]
base_url = 'http://127.0.0.1:11434/v1/'   # local Ollama
wire_api = 'responses'
```

Confirmed by `codex doctor`:

```
model                    gemma4 · ollama-launch-codex-app
config.toml              C:\Users\HP\.codex\config.toml
default model provider   ollama-launch-codex-app
✗ reachability  ollama-launch-codex-app API base URL http://127.0.0.1:11434/v1/ connect failed (required)
✓ auth          OpenAI auth is not required for the active model provider
```

Three compounding facts:

1. **Setting those env vars produced no error.** There is no feedback that a setting was
   ignored — the system looked configured and was not.
2. **The pinned endpoint was dead.** Ollama was not running (`connect failed`), and 9router
   (`127.0.0.1:20128`) was not running either.
3. **`gemma4` was not even installed.** The local Ollama library holds `gemma3`, `gpt-oss:20b`,
   `llama3.2`, `qwen3.6`, `minimax-m3:cloud` — no `gemma4`. So the configured model could
   never have loaded regardless.

### The login was never the problem
`auth.json` exists with `auth_mode: chatgpt`. `codex doctor` reported *"OpenAI auth is not
required"* **because config.toml routed to Ollama** — the login was being bypassed, not missing.

Proof, overriding the provider only:

```
$ codex doctor -c model=gpt-5 -c model_provider=openai
  model                    gpt-5 · openai
✓ auth          auth is configured
✓ reachability  active provider endpoints are reachable over HTTP
                reachability mode  ChatGPT auth
                ChatGPT base URL   https://chatgpt.com/backend-api/ reachable (HTTP 403)
```

`auth` flipped from *"not required"* to **configured**, and reachability from ✗ to ✓.

---

## 3. Configuration precedence (measured)

Highest wins:

| Priority | Source |
|---|---|
| 1 | `-c key=value` CLI overrides |
| 2 | `--profile <name>` → `$CODEX_HOME/<name>.config.toml` |
| 3 | `~/.codex/config.toml` (base) |
| 4 | Built-in defaults |
| 5 | Environment variables — **only** where a provider block declares `env_key = "VAR"` |

`OPENAI_API_BASE` / `OPENAI_API_KEY` / `CODEX_MODEL` appear nowhere in this chain.
`CODEX_HOME` **is** honoured — it relocates the whole config directory.

---

## 4. The correct solution (no hacks)

Codex has a **native profile mechanism**:

```
-p, --profile <CONFIG_PROFILE_V2>
        Layer $CODEX_HOME/<name>.config.toml on top of the base user config
```

This is exactly the Launch Profile abstraction required, already supported upstream — so
DevelopmentOS uses it rather than editing the global config or inventing a parallel system.
Four `devos-*` profiles were generated, each self-contained (declaring its own
`[model_providers.*]` block) so none depends on the base config's Ollama pinning.

*(Aside: `CODEX_HOME` already contained 1096 `agy-*` / `antigravity-*` profiles referencing a
`model_provider = "omniroute"` that is **not defined** anywhere in the base config. They are
orphaned leftovers from another tool. Left untouched; the `devos-` prefix avoids collision.)*

---

## 5. Evidence of resolution

**Direct execution through the Ollama provider:**
```
$ codex exec -c model=llama3.2 -c model_provider=ollama-launch-codex-app "Reply with exactly: CODEX_OLLAMA_OK"
  model: llama3.2   provider: ollama-launch-codex-app
  codex
  CODEX_OLLAMA_OK
  tokens used 2,057
```

**Via the native profile file** (`--profile devos-codex-ollama`):
```
  model: llama3.2   provider: devos-ollama      <- resolved from the profile, not the base config
  PROFILE_MECHANISM_OK
  tokens used 2,059
```

**Via the Host Agent, naming only a profile** (no `type`, no env, no provider details):
```
POST /execute {"mission_id":"PROFILE-E2E-2","profile":"codex-ollama","cwd":"Sandbox","prompt":"..."}
  HTTP 200 · exitCode 0 · duration 200337ms · timedOut false
agent.log:
  REQUEST mission=PROFILE-E2E-2 type=codex profile=codex-ollama provider=Ollama (local) ...
```
The runner type was resolved **from the profile alone**.

---

## 6. Two real bugs found and fixed during verification

### 6.1 `wire_api = "chat"` is rejected by codex 0.144.6
```
Error loading config.toml: `wire_api = "chat"` is no longer supported.
How to fix: set `wire_api = "responses"` in your provider config.
```
All four generated profiles were corrected to `responses`. Had this not been caught, four
broken profiles would have shipped.

### 6.2 Host Agent left stdin open → codex hung until timeout
The identical command finished in ~30 s from a shell but was **killed at the full 900 s**
through the agent:
```
REQUEST mission=PROFILE-E2E ... timeout=900000ms
RESULT  mission=PROFILE-E2E ... exit=null ms=900056 KILLED(timeout)
```
Cause: `codex exec` reads stdin for extra input even when given a prompt argument
(*"Reading additional input from stdin..."*). Node's default `spawn` gives the child an open
pipe that nothing writes to or closes, so codex waited forever for EOF. A shell supplies EOF;
the agent did not.

Fix: `stdio: ['ignore', 'pipe', 'pipe']`. After the fix the same call returned **exit 0 in
200 s**. This affected any stdin-reading runner, not only codex.

---

## 7. Honest limitation — the ChatGPT account cannot drive Codex

Authentication is valid and reachable, but **every** model slug tried is rejected:

| Model | Result |
|---|---|
| `gpt-5` | `The 'gpt-5' model is not supported when using Codex with a ChatGPT account.` |
| `gpt-5-codex` | same |
| `gpt-5.1-codex` | same |
| `codex-mini-latest` | same |

An identical error across four unrelated slugs points to a **plan entitlement limitation**
rather than a wrong model name. This is **not worked around** — Codex is usable today only
via a provider that accepts an API key (CodeMeF / OpenRouter / NVIDIA) or via local Ollama.

**To use Codex against OpenAI directly, the account needs a plan that includes Codex, or an
OpenAI API key configured through a provider block with `env_key`.**

---

## 8. Status after this work

| Item | State |
|---|---|
| Root cause | **Resolved** — config.toml, not env vars |
| ChatGPT login | Valid; bypassed by config, not missing |
| Codex execution | **Working** via `codex-ollama` (verified end-to-end) |
| `codex-codemef` / `-openrouter` / `-nvidia` | Config-ready placeholders; need credentials |
| Codex via ChatGPT account | **Blocked** — plan entitlement (documented, not hacked) |
| Base `config.toml` | **Left unmodified.** Profiles override per-launch; changing the global
  config would affect the operator's own interactive `codex` sessions. |

---

## 9. Recommended operator actions

1. **To make Codex genuinely useful**, supply one API credential — CodeMeF, OpenRouter or
   NVIDIA. Set the variable named in `launch-profiles.json`, fill the `REPLACE_` model/base_url
   in the matching `~/.codex/devos-codex-*.config.toml`, and it works with no code change.
2. **Optionally tidy the base config.** `model = 'gemma4'` still points at an uninstalled model
   on a dead endpoint. Interactive `codex` (without `--profile`) will keep failing until that is
   changed. DevelopmentOS is unaffected because it always names a profile.
3. **Leave the 1096 orphaned `agy-*`/`antigravity-*` profiles alone** unless you know what wrote
   them — they are inert but not ours to delete.
