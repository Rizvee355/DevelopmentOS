#!/usr/bin/env node
/**
 * DevelopmentOS — Workflow Configurator
 *
 * Generates ready-to-import copies of the canonical n8n workflows into
 * `workflows/configured/` (gitignored) with YOUR personal Telegram user ID,
 * a fresh Telegram webhook UUID, your Host Agent URL, and optional n8n
 * Data Table ID mappings.
 *
 * Usage:
 *   node scripts/configure-workflows.js --telegram-user-id 123456789
 *   node scripts/configure-workflows.js --telegram-user-id 123456789 --host-agent-url http://host.docker.internal:7477
 *   node scripts/configure-workflows.js --tables-json ./table-ids.json
 *
 * Values fall back to `.env` / environment variables:
 *   DEVOS_TELEGRAM_USER_ID
 *   DEVOS_HOST_AGENT_URL (default: http://127.0.0.1:7477)
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');

const CANONICAL_WORKFLOWS = [
  'wf_main_v2.json',
  'wf_queue_processor.json',
  'wf_decision_engine.json',
  'wf_ai_reasoning_service.json',
  'wf_mission_heartbeat.json',
  'wf_job_scheduler.json',
  'wf_auto_reports.json',
  'wf_daily_compaction.json',
  'wf_error_handler.json',
  'wf_setup_utilities.json',
];

function parseDotEnv(filePath) {
  const out = {};
  if (!fs.existsSync(filePath)) return out;
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
  }
  return out;
}

function argValue(flag) {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
}

function configureWorkflow(wf, { telegramUserId, hostAgentUrl, webhookId, tableMap }) {
  const copy = JSON.parse(JSON.stringify(wf));
  const normalizedUrl = hostAgentUrl.replace(/\/$/, '');

  function visit(obj) {
    if (Array.isArray(obj)) {
      obj.forEach(visit);
      return;
    }
    if (!obj || typeof obj !== 'object') return;

    if (obj.webhookId === 'REPLACE_WITH_FRESH_WEBHOOK_UUID') {
      obj.webhookId = webhookId;
    }
    if (typeof obj.chatId === 'string' && obj.chatId.includes('REPLACE_WITH_YOUR_TELEGRAM_USER_ID')) {
      obj.chatId = String(telegramUserId);
    }
    if (typeof obj.url === 'string' && obj.url.startsWith('http://127.0.0.1:7477')) {
      obj.url = obj.url.replace('http://127.0.0.1:7477', normalizedUrl);
    }
    if (obj.dataTableId && typeof obj.dataTableId === 'object' && obj.dataTableId.cachedResultName) {
      const name = obj.dataTableId.cachedResultName;
      if (tableMap && tableMap[name]) {
        obj.dataTableId.value = tableMap[name];
      }
    }
    if (typeof obj.jsCode === 'string') {
      obj.jsCode = obj.jsCode
        .replace(
          /const allowedIds = \[Number\(\(typeof \$env !== 'undefined' && \$env\.DEVOS_TELEGRAM_USER_ID\) \|\| 0\)\]\.filter\(Boolean\);[^\n]*/g,
          `const allowedIds = [${telegramUserId}];`
        )
        .replace(
          /Number\(\(typeof \$env !== 'undefined' && \$env\.DEVOS_TELEGRAM_USER_ID\) \|\| 0\)/g,
          String(telegramUserId)
        );
    }
    for (const val of Object.values(obj)) {
      visit(val);
    }
  }

  visit(copy);
  return copy;
}

function main() {
  const dotenv = parseDotEnv(path.join(ROOT, '.env'));
  const rawUserId = argValue('--telegram-user-id') || process.env.DEVOS_TELEGRAM_USER_ID || dotenv.DEVOS_TELEGRAM_USER_ID || '';
  if (!/^\d+$/.test(String(rawUserId).trim())) {
    console.error('Error: A numeric Telegram user ID is required.');
    console.error('Pass --telegram-user-id <YOUR_NUMERIC_ID> or set DEVOS_TELEGRAM_USER_ID in .env.');
    console.error('Tip: Message @userinfobot on Telegram to find your numeric user ID.');
    process.exit(1);
  }
  const telegramUserId = Number(String(rawUserId).trim());
  const hostAgentUrl = argValue('--host-agent-url') || process.env.DEVOS_HOST_AGENT_URL || dotenv.DEVOS_HOST_AGENT_URL || 'http://127.0.0.1:7477';
  const outDir = path.resolve(ROOT, argValue('--output') || path.join('workflows', 'configured'));
  const tablesJsonPath = argValue('--tables-json');
  const tableMap = tablesJsonPath ? JSON.parse(fs.readFileSync(tablesJsonPath, 'utf8')) : null;
  const webhookId = crypto.randomUUID();

  fs.mkdirSync(outDir, { recursive: true });

  for (const name of CANONICAL_WORKFLOWS) {
    const src = path.join(ROOT, 'workflows', name);
    const wf = JSON.parse(fs.readFileSync(src, 'utf8'));
    const configured = configureWorkflow(wf, { telegramUserId, hostAgentUrl, webhookId, tableMap });
    fs.writeFileSync(path.join(outDir, name), JSON.stringify(configured, null, 2) + '\n', 'utf8');
  }

  console.log(`Configured ${CANONICAL_WORKFLOWS.length} workflows into: ${outDir}`);
  console.log(`  Telegram allowlist user ID : ${telegramUserId}`);
  console.log(`  Host Agent URL             : ${hostAgentUrl}`);
  console.log(`  Generated webhook UUID     : ${webhookId}`);
  if (tableMap) {
    console.log(`  Mapped Data Tables         : ${Object.keys(tableMap).length}`);
  } else {
    console.log('  Note: Data Table IDs left as template values. Use scripts/bootstrap-n8n.js to auto-create and bind all 15 Data Tables.');
  }
}

if (require.main === module) {
  main();
}

module.exports = { configureWorkflow, CANONICAL_WORKFLOWS };
