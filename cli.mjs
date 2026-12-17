#!/usr/bin/env node
// cli.mjs — unified CLI entrypoint for agy-dsh-bridge (npm bin).
//
// Usage:
//   agy-dsh-bridge                      Start the MCP stdio server (default)
//   agy-dsh-bridge serve                Start the MCP stdio server
//   agy-dsh-bridge install [options]    Install or upgrade Antigravity plugin & DSH profile
//   agy-dsh-bridge uninstall [options]  Roll back installation
//   agy-dsh-bridge selftest [prompt]    Run live end-to-end self-test
//   agy-dsh-bridge --version            Print version
//   agy-dsh-bridge --help               Show help

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SERVER_VERSION } from './lib/settings.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const cmd = args[0];

if (!cmd || cmd === 'serve' || cmd === 'mcp') {
  if (args.length > 1) {
    const extra = args[1];
    if (extra === '-h' || extra === '--help') {
      printHelp();
      process.exit(0);
    }
    console.error(`Unknown option for "${cmd}": "${extra}". Run \`agy-dsh-bridge --help\` for usage.`);
    process.exit(1);
  }
  await import('./dsh-mcp.mjs');
} else if (cmd === '-v' || cmd === '--version' || cmd === 'version') {
  console.log(`agy-dsh-bridge v${SERVER_VERSION}`);
} else if (cmd === '-h' || cmd === '--help' || cmd === 'help') {
  printHelp();
} else if (cmd === 'install' || cmd === 'setup') {
  runScript('install.mjs', args.slice(1));
} else if (cmd === 'uninstall' || cmd === 'remove') {
  runScript('uninstall.mjs', args.slice(1));
} else if (cmd === 'selftest') {
  runScript('selftest.mjs', args.slice(1));
} else {
  console.error(`Unknown command: "${cmd}". Run \`agy-dsh-bridge --help\` for usage.`);
  process.exit(1);
}

function runScript(filename, forwardArgs) {
  const scriptPath = path.join(HERE, filename);
  const result = spawnSync(process.execPath, [scriptPath, ...forwardArgs], {
    stdio: 'inherit',
  });
  if (result.error) {
    console.error(`Failed to launch ${filename}: ${result.error.message}`);
    process.exit(1);
  }
  if (result.signal) {
    process.exit(128);
  }
  process.exit(result.status ?? 0);
}

function printHelp() {
  console.log(`agy-dsh-bridge v${SERVER_VERSION}
Zero-runtime-dependency MCP bridge & Antigravity sidebar plugin for DeepSeek Harness (DSH).

Usage:
  agy-dsh-bridge                      Start the MCP stdio server (default)
  agy-dsh-bridge serve                Start the MCP stdio server
  agy-dsh-bridge install [options]    Install/upgrade Antigravity plugin & DSH headless profile
  agy-dsh-bridge uninstall [options]  Remove Antigravity registration (and optional DSH data)
  agy-dsh-bridge selftest [prompt]    Run live end-to-end self-test against local DSH
  agy-dsh-bridge --version            Print version
  agy-dsh-bridge --help               Show this help

Install options:
  --mode plugin|standalone            Install as Antigravity sidebar plugin (default) or standalone MCP
  --copy                              Copy self-contained runtime into plugin/runtime dir (auto for npm/npx)
  --link                              Reference current directory directly (default for git checkouts)
  --keep-timeout                      Keep an existing positive timeoutSeconds instead of migrating to -1

Uninstall options:
  --remove-profile                    Also delete ~/.dsh/profiles/agy-bridge
  --remove-settings                   Also delete ~/.dsh/agy-bridge.json

Quick start:
  npx -y agy-dsh-bridge install
`);
}
