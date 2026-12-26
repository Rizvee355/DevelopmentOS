#!/usr/bin/env node
/**
 * DevelopmentOS — Configuration & Repository Preflight Validator
 *
 * Checks that a local installation has valid, fail-closed configuration and
 * that all canonical workflow JSON files are syntactically valid.
 *
 * Usage:
 *   node scripts/validate-config.js              # offline validation
 *   node scripts/validate-config.js --strict     # require config.json & .env to be configured
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const STRICT = process.argv.includes('--strict');
const PLACEHOLDER_TOKEN = 'REPLACE_ME__64_HEX_CHARS__SEE_README';

const CANONICAL_WORKFLOWS = [
  'workflows/wf_main_v2.json',
  'workflows/wf_queue_processor.json',
  'workflows/wf_decision_engine.json',
  'workflows/wf_ai_reasoning_service.json',
  'workflows/wf_mission_heartbeat.json',
  'workflows/wf_job_scheduler.json',
  'workflows/wf_auto_reports.json',
  'workflows/wf_daily_compaction.json',
  'workflows/wf_error_handler.json',
  'workflows/wf_setup_utilities.json',
];

let passes = 0;
let warnings = 0;
let failures = 0;

function ok(msg) { passes++; console.log(`  [PASS] ${msg}`); }
function warn(msg) { warnings++; console.log(`  [WARN] ${msg}`); }
function fail(msg) { failures++; console.error(`  [FAIL] ${msg}`); }

function parseDotEnv(filePath) {
  const out = {};
  if (!fs.existsSync(filePath)) return out;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    out[key] = val;
  }
  return out;
}

console.log('DevelopmentOS Preflight Validator');
console.log('=================================');

// 1. Node version
const major = Number(process.versions.node.split('.')[0]);
if (major >= 18) ok(`Node.js version v${process.versions.node} (>= 18 required)`);
else fail(`Node.js v${process.versions.node} is too old; please install Node.js 18+`);

// 2. Host Agent config
const agentDir = path.join(ROOT, 'execution', 'host-agent');
const configPath = process.env.HOST_AGENT_CONFIG || path.join(agentDir, 'config.json');
const examplePath = path.join(agentDir, 'config.example.json');
if (fs.existsSync(examplePath)) {
  try {
    JSON.parse(fs.readFileSync(examplePath, 'utf8'));
    ok('execution/host-agent/config.example.json is valid JSON');
  } catch (e) {
    fail(`config.example.json invalid JSON: ${e.message}`);
  }
} else {
  fail('Missing execution/host-agent/config.example.json');
}

if (fs.existsSync(configPath)) {
  try {
    const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (typeof cfg.token === 'string' && cfg.token.trim().length >= 32 && cfg.token !== PLACEHOLDER_TOKEN) {
      ok('Host Agent config.json has a non-placeholder bearer token');
    } else {
      fail('Host Agent config.json has a missing, short (<32 chars), or placeholder token. Generate one with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"');
    }
    if (cfg.allowedRoot && fs.existsSync(cfg.allowedRoot)) {
      ok(`Host Agent allowedRoot exists (${cfg.allowedRoot})`);
    } else {
      const msg = `Host Agent allowedRoot does not exist yet: ${cfg.allowedRoot || '(unset)'}`;
      if (STRICT) fail(msg); else warn(msg);
    }
    if (cfg.bindHost && cfg.bindHost !== '127.0.0.1' && cfg.bindHost !== 'localhost') {
      warn(`Host Agent bindHost is "${cfg.bindHost}" — binding beyond 127.0.0.1 exposes command execution to the network.`);
    } else {
      ok(`Host Agent bindHost is loopback (${cfg.bindHost || '127.0.0.1'})`);
    }
  } catch (e) {
    fail(`Host Agent config.json failed to parse: ${e.message}`);
  }
} else {
  const msg = 'execution/host-agent/config.json not created yet (copy config.example.json to config.json and set a 64-hex token)';
  if (STRICT) fail(msg); else warn(msg);
}

// 3. Launch Profiles registry
const profilesPath = path.join(agentDir, 'launch-profiles.json');
if (fs.existsSync(profilesPath)) {
  try {
    const lp = JSON.parse(fs.readFileSync(profilesPath, 'utf8'));
    const names = Object.keys(lp.profiles || {});
    if (names.length > 0) ok(`launch-profiles.json loaded (${names.length} profiles: ${names.join(', ')})`);
    else fail('launch-profiles.json defines zero profiles');
  } catch (e) {
    fail(`launch-profiles.json invalid JSON: ${e.message}`);
  }
} else {
  fail('Missing execution/host-agent/launch-profiles.json');
}

// 4. .env check (never print secret values)
const envPath = path.join(ROOT, '.env');
if (fs.existsSync(envPath)) {
  const env = parseDotEnv(envPath);
  if (env.DEVOS_TELEGRAM_USER_ID && /^\d+$/.test(env.DEVOS_TELEGRAM_USER_ID)) {
    ok('.env has a numeric DEVOS_TELEGRAM_USER_ID');
  } else {
    const msg = '.env is missing a numeric DEVOS_TELEGRAM_USER_ID (required for Telegram bot auth)';
    if (STRICT) fail(msg); else warn(msg);
  }
  if (env.WEBHOOK_URL && env.WEBHOOK_URL.startsWith('https://') && !env.WEBHOOK_URL.includes('your-subdomain')) {
    ok('.env has an HTTPS WEBHOOK_URL configured');
  } else {
    warn('.env WEBHOOK_URL is not set to a real HTTPS URL yet (required for Telegram webhooks)');
  }
} else {
  const msg = '.env file not found (copy .env.example to .env for scripts/configure-workflows.js and scripts/bootstrap-n8n.js)';
  if (STRICT) fail(msg); else warn(msg);
}

// 5. Canonical workflow JSON integrity
for (const rel of CANONICAL_WORKFLOWS) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) {
    fail(`Missing canonical workflow: ${rel}`);
    continue;
  }
  try {
    const wf = JSON.parse(fs.readFileSync(full, 'utf8'));
    if (!Array.isArray(wf.nodes) || wf.nodes.length === 0) {
      fail(`${rel} has no nodes`);
    } else if (wf.shared || wf.activeVersion) {
      fail(`${rel} still contains personal export metadata (shared/activeVersion)`);
    } else {
      ok(`${rel} valid (${wf.nodes.length} nodes)`);
    }
  } catch (e) {
    fail(`${rel} invalid JSON: ${e.message}`);
  }
}

console.log(`\nSummary: ${passes} passed, ${warnings} warning(s), ${failures} failure(s)`);
process.exit(failures > 0 ? 1 : 0);
