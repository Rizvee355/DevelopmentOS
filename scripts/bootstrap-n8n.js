#!/usr/bin/env node
/**
 * DevelopmentOS — n8n Instance Bootstrapper
 *
 * Automates first-time setup against YOUR OWN running n8n instance via n8n's
 * Public API:
 *   1. Creates all 15 DevelopmentOS Data Tables idempotently with exact schemas.
 *   2. Seeds starter rows in `settings`, `provider_registry`, `model_registry`,
 *      `runner_registry`, and `execution_profiles` (only if those tables are empty).
 *   3. Configures all 10 canonical workflows with the newly created Data Table IDs,
 *      your Telegram user ID, a fresh webhook UUID, and your Host Agent URL.
 *   4. Writes configured workflows to `workflows/configured/` and optionally
 *      imports them into n8n (`--import`).
 *
 * Usage:
 *   node scripts/bootstrap-n8n.js --dry-run
 *   node scripts/bootstrap-n8n.js --import
 *
 * Required env (in `.env` or shell):
 *   N8N_BASE_URL           (default: http://127.0.0.1:5678)
 *   N8N_API_KEY            (n8n UI -> Settings -> n8n API)
 *   DEVOS_TELEGRAM_USER_ID (your numeric Telegram user ID)
 *   DEVOS_HOST_AGENT_URL   (default: http://127.0.0.1:7477)
 */
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { configureWorkflow, CANONICAL_WORKFLOWS } = require('./configure-workflows');

const ROOT = path.resolve(__dirname, '..');
const DRY_RUN = process.argv.includes('--dry-run');
const DO_IMPORT = process.argv.includes('--import');

const TABLE_SCHEMAS = {
  missions: [
    ['mission_id', 'string'], ['command', 'string'], ['arguments', 'string'],
    ['project', 'string'], ['priority', 'string'], ['status', 'string'],
    ['result', 'string'], ['duration_ms', 'number'], ['created_at', 'string'],
    ['completed_at', 'string'], ['chat_id', 'number'], ['user', 'string'],
    ['queued_at', 'string'], ['started_at', 'string'], ['retry_count', 'number'],
    ['max_retries', 'number'], ['depends_on', 'string'], ['last_error', 'string'],
    ['pre_approved', 'boolean'], ['approval_message_id', 'string'], ['rejection_reason', 'string'],
    ['last_heartbeat_at', 'string'], ['routing_mode', 'string'], ['preferred_profile', 'string'],
    ['last_profile', 'string'], ['tried_profiles', 'string'], ['provider_hop_count', 'number'],
    ['override', 'boolean'], ['session_id', 'string'], ['pending_question', 'string'],
    ['operator_answer', 'string'], ['operator_interactions', 'number'], ['operator_log', 'string'],
    ['waiting_since', 'string'],
  ],
  settings: [['key', 'string'], ['value', 'string']],
  provider_registry: [
    ['provider', 'string'], ['status', 'string'], ['auth', 'string'], ['health', 'string'],
    ['latency_ms', 'number'], ['models', 'string'], ['limits', 'string'], ['usage_count', 'number'],
    ['cost_usd', 'number'], ['priority', 'number'], ['fallback_order', 'number'],
    ['notes', 'string'], ['last_checked', 'string'],
  ],
  model_registry: [
    ['model_id', 'string'], ['provider', 'string'], ['context_window', 'number'],
    ['cost_in', 'number'], ['cost_out', 'number'], ['availability', 'string'],
    ['health', 'string'], ['priority', 'number'], ['notes', 'string'],
  ],
  runner_registry: [
    ['runner', 'string'], ['type', 'string'], ['status', 'string'], ['health', 'string'],
    ['capabilities', 'string'], ['priority', 'number'], ['fallback_order', 'number'], ['notes', 'string'],
  ],
  execution_profiles: [
    ['tier', 'string'], ['runner', 'string'], ['provider', 'string'], ['model', 'string'],
    ['enabled', 'boolean'], ['priority', 'number'], ['health', 'string'], ['notes', 'string'],
    ['timeout_count', 'number'], ['success_count', 'number'], ['fail_count', 'number'],
    ['consecutive_failures', 'number'], ['avg_latency_ms', 'number'], ['avg_runtime_ms', 'number'],
    ['avg_queue_wait_ms', 'number'], ['cost_score', 'number'], ['quality_score', 'number'],
    ['speed_score', 'number'], ['cooldown_minutes', 'number'], ['cooldown_until', 'string'],
    ['last_attempt_at', 'string'], ['last_success_at', 'string'], ['last_failure_at', 'string'],
    ['last_timeout_at', 'string'], ['last_latency_ms', 'number'], ['last_checked', 'string'],
    ['last_error', 'string'], ['endpoint_note', 'string'],
    ['time_window_start', 'string'], ['time_window_end', 'string'],
  ],
  execution_logs: [
    ['mission_id', 'string'], ['exec_id', 'string'], ['command', 'string'], ['type', 'string'],
    ['profile', 'string'], ['provider', 'string'], ['model', 'string'], ['cwd', 'string'],
    ['started_at', 'string'], ['finished_at', 'string'], ['duration_ms', 'number'],
    ['exit_code', 'number'], ['timed_out', 'boolean'], ['cancelled', 'boolean'],
    ['log_file', 'string'], ['stdout_tail', 'string'], ['stderr_tail', 'string'],
  ],
  mission_memory: [
    ['memory_id', 'string'], ['mission_id', 'string'], ['command', 'string'], ['args', 'string'],
    ['project', 'string'], ['runner', 'string'], ['provider', 'string'], ['model', 'string'],
    ['selection_reason', 'string'], ['fallback_events', 'string'], ['tokens_in', 'number'],
    ['tokens_out', 'number'], ['cost_usd', 'number'], ['duration_ms', 'number'],
    ['retries', 'number'], ['outcome', 'string'], ['summary', 'string'],
    ['key_output', 'string'], ['lessons', 'string'], ['created_at', 'string'],
  ],
  mission_templates: [
    ['template_id', 'string'], ['name', 'string'], ['command', 'string'],
    ['arguments', 'string'], ['description', 'string'], ['usage_count', 'number'],
    ['last_used_at', 'string'],
  ],
  project_registry: [
    ['project', 'string'], ['path', 'string'], ['repo', 'string'], ['status', 'string'],
    ['notes', 'string'], ['last_scanned_at', 'string'],
  ],
  project_sessions: [
    ['project', 'string'], ['channel', 'string'], ['session_id', 'string'], ['status', 'string'],
    ['last_mission_id', 'string'], ['last_used_at', 'string'], ['compacted_at', 'string'],
    ['updated_at', 'string'],
  ],
  ideas: [
    ['idea_id', 'string'], ['text', 'string'], ['status', 'string'],
    ['mission_id', 'string'], ['chat_id', 'number'], ['user', 'string'], ['created_at', 'string'],
  ],
  checkpoints: [
    ['checkpoint_id', 'string'], ['label', 'string'], ['snapshot_json', 'string'],
    ['mission_id', 'string'], ['chat_id', 'number'], ['user', 'string'], ['created_at', 'string'],
  ],
  scheduled_jobs: [
    ['job_id', 'string'], ['name', 'string'], ['command', 'string'], ['arguments', 'string'],
    ['interval_hours', 'number'], ['last_run_at', 'string'], ['enabled', 'boolean'],
    ['chat_id', 'number'], ['priority', 'string'],
  ],
  scheduled_missions: [
    ['schedule_id', 'string'], ['command', 'string'], ['arguments', 'string'],
    ['raw_time_spec', 'string'], ['scheduled_at', 'string'], ['status', 'string'],
    ['decision_level', 'string'], ['decision_reason', 'string'], ['approval_status', 'string'],
    ['fired_at', 'string'], ['fired_mission_id', 'string'], ['chat_id', 'number'],
    ['user', 'string'], ['created_at', 'string'],
  ],
};

const STARTER_ROWS = {
  settings: [
    { key: 'provider', value: 'OpenRouter' },
    { key: 'model', value: 'nvidia/nemotron-3-ultra-550b-a55b:free' },
    { key: 'queue_paused', value: 'false' },
  ],
  provider_registry: [
    {
      provider: 'OpenRouter', status: 'enabled', auth: 'api_key (OPENROUTER_API_KEY)', health: 'unknown',
      latency_ms: 0, models: 'free & paid catalog', limits: 'Free tier rate-limited by provider',
      usage_count: 0, cost_usd: 0, priority: 1, fallback_order: 1,
      notes: 'Default reasoning backend (/ask, Decision Engine) and Codex launch profile', last_checked: '',
    },
    {
      provider: 'Anthropic', status: 'enabled', auth: 'claude CLI login or API key', health: 'unknown',
      latency_ms: 0, models: 'Claude Code CLI', limits: 'Per subscription / API tier',
      usage_count: 0, cost_usd: 0, priority: 2, fallback_order: 2,
      notes: 'Used by the claude-pro launch profile via Claude Code CLI', last_checked: '',
    },
    {
      provider: 'Ollama (local)', status: 'enabled', auth: 'none (local http://127.0.0.1:11434)', health: 'unknown',
      latency_ms: 0, models: 'llama3.2 (tool-calling)', limits: 'Local hardware RAM/CPU',
      usage_count: 0, cost_usd: 0, priority: 9, fallback_order: 9,
      notes: 'Offline fallback via codex-ollama / free-provider launch profile', last_checked: '',
    },
  ],
  model_registry: [
    {
      model_id: 'nvidia/nemotron-3-ultra-550b-a55b:free', provider: 'OpenRouter',
      context_window: 131072, cost_in: 0, cost_out: 0, availability: 'free',
      health: 'unknown', priority: 1, notes: 'Default free OpenRouter reasoning model (subject to provider availability)',
    },
    {
      model_id: 'nvidia/nemotron-3-super-120b-a12b:free', provider: 'OpenRouter',
      context_window: 131072, cost_in: 0, cost_out: 0, availability: 'free',
      health: 'unknown', priority: 2, notes: 'Free OpenRouter tool-calling model for Codex launch profile',
    },
    {
      model_id: 'llama3.2', provider: 'Ollama (local)',
      context_window: 131072, cost_in: 0, cost_out: 0, availability: 'free',
      health: 'unknown', priority: 9, notes: 'Local Ollama tool-calling model for offline testing',
    },
  ],
  runner_registry: [
    { runner: 'claude_code', type: 'ai_cli', status: 'enabled', health: 'unknown', capabilities: 'file-edit,shell,autonomous', priority: 1, fallback_order: 1, notes: 'Claude Code CLI' },
    { runner: 'codex', type: 'ai_cli', status: 'enabled', health: 'unknown', capabilities: 'file-edit,shell,sandboxed', priority: 2, fallback_order: 2, notes: 'OpenAI Codex CLI (supports OpenRouter/Ollama/NVIDIA profiles)' },
    { runner: 'git', type: 'local', status: 'enabled', health: 'unknown', capabilities: 'vcs', priority: 10, fallback_order: 10, notes: 'Local git commands' },
    { runner: 'node', type: 'local', status: 'enabled', health: 'unknown', capabilities: 'scripts', priority: 11, fallback_order: 11, notes: 'Local Node.js scripts' },
    { runner: 'powershell', type: 'local', status: 'enabled', health: 'unknown', capabilities: 'shell', priority: 12, fallback_order: 12, notes: 'Local PowerShell commands' },
  ],
  execution_profiles: [
    {
      tier: 'claude-pro', runner: 'claude_code', provider: 'Anthropic', model: 'claude-cli-default',
      enabled: true, priority: 1, health: 'ok', notes: 'Primary coding runner (requires claude CLI login)',
      timeout_count: 0, success_count: 0, fail_count: 0, consecutive_failures: 0,
      avg_latency_ms: 0, avg_runtime_ms: 0, avg_queue_wait_ms: 0, cost_score: 0, quality_score: 0,
      speed_score: 0, cooldown_minutes: 15, cooldown_until: '', last_attempt_at: '',
      last_success_at: '', last_failure_at: '', last_timeout_at: '', last_latency_ms: 0,
      last_checked: '', last_error: '', endpoint_note: 'Claude Code CLI', time_window_start: '', time_window_end: '',
    },
    {
      tier: 'openrouter', runner: 'codex', provider: 'OpenRouter', model: 'nvidia/nemotron-3-super-120b-a12b:free',
      enabled: true, priority: 5, health: 'ok', notes: 'Free-tier OpenRouter fallback via Codex launch profile',
      timeout_count: 0, success_count: 0, fail_count: 0, consecutive_failures: 0,
      avg_latency_ms: 0, avg_runtime_ms: 0, avg_queue_wait_ms: 0, cost_score: 0, quality_score: 0,
      speed_score: 0, cooldown_minutes: 15, cooldown_until: '', last_attempt_at: '',
      last_success_at: '', last_failure_at: '', last_timeout_at: '', last_latency_ms: 0,
      last_checked: '', last_error: '', endpoint_note: 'OPENROUTER_API_KEY env var', time_window_start: '', time_window_end: '',
    },
    {
      tier: 'free-provider', runner: 'codex', provider: 'Ollama (local)', model: 'llama3.2',
      enabled: true, priority: 9, health: 'ok', notes: 'Offline local Ollama fallback (requires `ollama serve`)',
      timeout_count: 0, success_count: 0, fail_count: 0, consecutive_failures: 0,
      avg_latency_ms: 0, avg_runtime_ms: 0, avg_queue_wait_ms: 0, cost_score: 0, quality_score: 0,
      speed_score: 0, cooldown_minutes: 15, cooldown_until: '', last_attempt_at: '',
      last_success_at: '', last_failure_at: '', last_timeout_at: '', last_latency_ms: 0,
      last_checked: '', last_error: '', endpoint_note: 'http://127.0.0.1:11434', time_window_start: '', time_window_end: '',
    },
  ],
};

function parseDotEnv(filePath) {
  const out = {};
  if (!fs.existsSync(filePath)) return out;
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq <= 0) continue;
    out[t.slice(0, eq).trim()] = t.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
  }
  return out;
}

function apiRequest(baseUrl, apiKey, method, apiPath, bodyObj) {
  return new Promise((resolve, reject) => {
    const url = new URL(`/api/v1${apiPath}`, baseUrl);
    const lib = url.protocol === 'https:' ? https : http;
    const body = bodyObj !== undefined ? JSON.stringify(bodyObj) : null;
    const req = lib.request(url, {
      method,
      headers: {
        'X-N8N-API-KEY': apiKey,
        ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}),
      },
      timeout: 30000,
    }, (res) => {
      let raw = '';
      res.on('data', (d) => { raw += d; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: JSON.parse(raw || '{}') }); }
        catch { resolve({ status: res.statusCode, json: null, raw }); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error(`Timeout calling ${method} ${apiPath}`)));
    if (body) req.write(body);
    req.end();
  });
}

async function main() {
  const env = { ...parseDotEnv(path.join(ROOT, '.env')), ...process.env };
  const baseUrl = (env.N8N_BASE_URL || 'http://127.0.0.1:5678').replace(/\/$/, '');
  const apiKey = env.N8N_API_KEY || '';
  const telegramUserId = Number(env.DEVOS_TELEGRAM_USER_ID || 0);
  const hostAgentUrl = env.DEVOS_HOST_AGENT_URL || 'http://127.0.0.1:7477';

  if (DRY_RUN) {
    console.log('DevelopmentOS n8n Bootstrap — DRY RUN');
    console.log(`  Target n8n URL       : ${baseUrl}`);
    console.log(`  Data Tables to ensure: ${Object.keys(TABLE_SCHEMAS).length} (${Object.keys(TABLE_SCHEMAS).join(', ')})`);
    console.log(`  Starter seed tables  : ${Object.keys(STARTER_ROWS).join(', ')}`);
    console.log(`  Workflows to prepare : ${CANONICAL_WORKFLOWS.length}`);
    process.exit(0);
  }

  if (!apiKey) {
    console.error('Error: N8N_API_KEY is not set. Create one in n8n UI -> Settings -> n8n API and add it to .env.');
    process.exit(1);
  }
  if (!telegramUserId) {
    console.error('Error: DEVOS_TELEGRAM_USER_ID is not set. Add your numeric Telegram user ID to .env.');
    process.exit(1);
  }

  console.log(`Connecting to n8n at ${baseUrl}...`);
  const listResp = await apiRequest(baseUrl, apiKey, 'GET', '/data-tables?limit=100');
  if (listResp.status !== 200) {
    console.error(`Failed to list Data Tables (HTTP ${listResp.status}):`, listResp.raw || listResp.json);
    process.exit(1);
  }
  const existing = new Map(((listResp.json && listResp.json.data) || []).map((t) => [t.name, t.id]));
  const tableMap = {};

  for (const [name, cols] of Object.entries(TABLE_SCHEMAS)) {
    if (existing.has(name)) {
      tableMap[name] = existing.get(name);
      console.log(`  [EXISTS] Data Table "${name}" (${tableMap[name]})`);
      continue;
    }
    const createResp = await apiRequest(baseUrl, apiKey, 'POST', '/data-tables', {
      name,
      columns: cols.map(([cName, cType]) => ({ name: cName, type: cType })),
    });
    if (createResp.status < 200 || createResp.status >= 300 || !createResp.json?.id) {
      console.error(`  [FAIL] Could not create Data Table "${name}" (HTTP ${createResp.status}):`, createResp.raw || createResp.json);
      process.exit(1);
    }
    tableMap[name] = createResp.json.id;
    console.log(`  [CREATE] Data Table "${name}" (${tableMap[name]})`);
  }

  // Seed empty starter tables
  for (const [tableName, rows] of Object.entries(STARTER_ROWS)) {
    const tid = tableMap[tableName];
    const current = await apiRequest(baseUrl, apiKey, 'GET', `/data-tables/${tid}/rows?limit=5`);
    const existingRows = (current.json && current.json.data) || [];
    if (existingRows.length > 0) {
      console.log(`  [SKIP SEED] "${tableName}" already has ${existingRows.length} row(s)`);
      continue;
    }
    const seedResp = await apiRequest(baseUrl, apiKey, 'POST', `/data-tables/${tid}/rows`, { data: rows });
    if (seedResp.status >= 200 && seedResp.status < 300) {
      console.log(`  [SEEDED] "${tableName}" with ${rows.length} starter row(s)`);
    } else {
      console.warn(`  [WARN] Could not seed "${tableName}" (HTTP ${seedResp.status})`);
    }
  }

  // Generate configured workflows
  const outDir = path.join(ROOT, 'workflows', 'configured');
  fs.mkdirSync(outDir, { recursive: true });
  const webhookId = crypto.randomUUID();
  fs.writeFileSync(path.join(outDir, 'table-ids.json'), JSON.stringify(tableMap, null, 2) + '\n', 'utf8');

  for (const fileName of CANONICAL_WORKFLOWS) {
    const src = JSON.parse(fs.readFileSync(path.join(ROOT, 'workflows', fileName), 'utf8'));
    const configured = configureWorkflow(src, { telegramUserId, hostAgentUrl, webhookId, tableMap });
    fs.writeFileSync(path.join(outDir, fileName), JSON.stringify(configured, null, 2) + '\n', 'utf8');

    if (DO_IMPORT) {
      const payload = {
        name: configured.name,
        nodes: configured.nodes,
        connections: configured.connections,
        settings: configured.settings || { executionOrder: 'v1' },
      };
      const imp = await apiRequest(baseUrl, apiKey, 'POST', '/workflows', payload);
      if (imp.status >= 200 && imp.status < 300) {
        console.log(`  [IMPORTED] ${configured.name} (id=${imp.json?.id})`);
      } else {
        console.warn(`  [WARN] Import failed for ${configured.name} (HTTP ${imp.status})`);
      }
    }
  }

  console.log(`\nBootstrap complete! Configured workflows saved to ${outDir}`);
  console.log('Next steps in n8n UI:');
  console.log('  1. Create your credentials: Telegram account, OpenRouter account, and Host Agent Token (HTTP Header Auth).');
  console.log('  2. Bind those credentials to the imported workflows and activate them.');
  console.log('  3. Start your Host Execution Agent (`npm run agent`) and send /ping to your Telegram bot.');
}

if (require.main === module) {
  main().catch((e) => { console.error('Bootstrap failed:', e.message); process.exit(1); });
}

module.exports = { TABLE_SCHEMAS, STARTER_ROWS };
