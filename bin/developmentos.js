#!/usr/bin/env node
/**
 * DevelopmentOS CLI — Unified zero-dependency entrypoint.
 *
 * Commands:
 *   developmentos validate [--strict]         Run preflight config & workflow validator
 *   developmentos configure [options]         Generate per-user workflows into workflows/configured/
 *   developmentos bootstrap [--dry-run|--import]  Create 15 n8n Data Tables & import workflows
 *   developmentos agent                       Start the Host Execution Agent (127.0.0.1:7477)
 *   developmentos test [--unit-only]          Run the clean-environment verification suite
 *   developmentos version | --version         Print version
 *   developmentos help | --help               Print usage
 */
'use strict';

const path = require('path');
const { spawnSync } = require('child_process');
const pkg = require('../package.json');

const ROOT = path.resolve(__dirname, '..');
const [cmd = 'help', ...rest] = process.argv.slice(2);

const ROUTES = {
  validate: path.join(ROOT, 'scripts', 'validate-config.js'),
  configure: path.join(ROOT, 'scripts', 'configure-workflows.js'),
  bootstrap: path.join(ROOT, 'scripts', 'bootstrap-n8n.js'),
  agent: path.join(ROOT, 'execution', 'host-agent', 'agent.js'),
  test: path.join(ROOT, 'tests', 'run-all.js'),
};

function printHelp() {
  console.log(`DevelopmentOS CLI v${pkg.version} (${pkg.license})
Self-hosted AI development control plane (n8n + Host Execution Agent + Telegram)

Usage:
  developmentos <command> [options]

Commands:
  validate  [--strict]                   Check config, launch profiles, and canonical workflows
  configure --telegram-user-id <id>      Generate ready-to-import workflows in workflows/configured/
  bootstrap [--dry-run | --import]       Create 15 n8n Data Tables, seed starter rows, import workflows
  agent                                  Start the Host Execution Agent HTTP server
  test      [--unit-only]                Run clean-environment test suite (86+ checks)
  version                                Print CLI version
  help                                   Show this help message

Container image (GHCR):
  docker pull ghcr.io/rizvee355/developmentos:latest
  docker run --rm ghcr.io/rizvee355/developmentos:latest validate

Docs: https://github.com/Rizvee355/DevelopmentOS
Showcase: https://assistant.dev-os.tech/`);
}

if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
  printHelp();
  process.exit(0);
}

if (cmd === 'version' || cmd === '--version' || cmd === '-v') {
  console.log(`developmentos ${pkg.version}`);
  process.exit(0);
}

const target = ROUTES[cmd];
if (!target) {
  console.error(`Unknown command: "${cmd}". Run "developmentos help" for usage.`);
  process.exit(1);
}

const result = spawnSync(process.execPath, [target, ...rest], {
  stdio: 'inherit',
  cwd: process.cwd(),
  env: process.env,
});
process.exit(result.status === null ? 1 : result.status);
