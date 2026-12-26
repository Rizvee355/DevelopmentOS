# Contributing to DevelopmentOS

Thank you for your interest in contributing to DevelopmentOS! Contributions of bug fixes, documentation improvements, cross-platform Host Agent enhancements, new provider/model profiles, and workflow tests are welcome.

## 1. Fork and Clone

```bash
git clone https://github.com/<your-username>/DevelopmentOS.git
cd DevelopmentOS
```

DevelopmentOS has **zero external npm dependencies** for its Host Execution Agent, setup scripts, and offline test suite (Node.js 18+ built-ins only).

## 2. Local Development Setup

1. Copy configuration templates (never commit your real `.env` or `config.json`):
   ```bash
   cp .env.example .env
   cp execution/host-agent/config.example.json execution/host-agent/config.json
   ```
2. Generate a random 64-hex token for `execution/host-agent/config.json`:
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
3. Validate your setup:
   ```bash
   npm run validate
   ```

## 3. Running Tests

Run the full offline & isolated test suite (uses temporary mock config and an ephemeral port — never touches a live instance):

```bash
npm test
```

Run only fast unit & workflow checks:

```bash
npm run test:unit
```

## 4. Adding a New AI Provider or Launch Profile

1. **For Host Agent CLI runners (`launch-profiles.json`)**:
   - Add an entry under `profiles` in [`execution/host-agent/launch-profiles.json`](execution/host-agent/launch-profiles.json).
   - Store only the environment variable **name** (e.g., `"env_key": "MY_PROVIDER_API_KEY"`), never a literal secret value.
   - Mark `"status": "placeholder"` unless you have verified it end-to-end with evidence.
   - Document required CLI profile files (for Codex) or environment variables in [`docs/PROVIDER-MODEL-REGISTRY.md`](docs/PROVIDER-MODEL-REGISTRY.md) and `.env.example`.
2. **For n8n Data Tables (`provider_registry`, `model_registry`, `execution_profiles`)**:
   - Update starter seed rows in `scripts/bootstrap-n8n.js` if the provider is generally useful for new users.

## 5. Editing n8n Workflows Safely

- Never commit n8n export metadata (`shared`, `activeVersion`, personal email addresses, personal Telegram IDs, or personal webhook UUIDs).
- Keep Telegram authorization fail-closed (`0` or `$env.DEVOS_TELEGRAM_USER_ID` in canonical templates).
- Run `npm test` before opening a pull request — the CI suite verifies workflow JSON validity, Code node syntax compilation, Decision Engine rules, Execution Profile selection, and zero leaked secrets/PII.

## 6. Reporting Bugs & Proposing Improvements

- **Bugs**: Open an issue using the [Bug Report](.github/ISSUE_TEMPLATE/bug_report.md) template with OS, Node version, n8n version, and reproduction steps (redact all tokens/keys!).
- **Enhancements**: Open a [Feature Request](.github/ISSUE_TEMPLATE/feature_request.md) describing the problem, proposed change, and whether it affects the Host Agent, n8n workflows, or both.
- **Security Issues**: Follow [`SECURITY.md`](SECURITY.md) — do not post exploit details in public issues.

## Pull Request Checklist

- [ ] `npm test` passes cleanly
- [ ] No secrets, `.env` values, `config.json`, personal Telegram IDs, or personal URLs in `git diff`
- [ ] Documentation updated to reflect actual implemented behavior (do not document unbuilt features as implemented)
