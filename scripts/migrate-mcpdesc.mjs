#!/usr/bin/env node
/**
 * Migrates MCP Description documents to 0.9.1 (default) or 0.9.0 using pinned
 * mcpcontract CLIs:
 *   0.7.0 → 0.8.0  mcpcontract@2.0.5 convert
 *   0.8.0 → 0.9.0  mcpcontract@2.4.0-rc.3 migrate
 *   0.9.0 → 0.9.1  mcpcontract@2.4.0-rc.3 migrate
 *   then           mcpcontract@2.4.0-rc.3 validate --schema mcpdesc --strict
 *
 * Usage: node scripts/migrate-mcpdesc.mjs [--to <0.9.0|0.9.1>] [--out-dir <dir>] <file>...
 * Files are rewritten in place unless --out-dir is given. Stops at the first
 * file with conversion blockers or validation errors.
 *
 * In 0.9.1, a present root list (tools, resources, resourceTemplates, prompts)
 * asserts the server's complete inventory, while an omitted list means unknown.
 * Review list completeness in migrated files.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

const CONVERT_CLI = '@cisco_open/mcptoolkit-contract@2.0.5';
const MIGRATE_CLI = '@cisco_open/mcptoolkit-contract@2.4.0-rc.3';
const TARGETS = ['0.9.0', '0.9.1'];
const NPX = process.platform === 'win32' ? 'npx.cmd' : 'npx';

function usage(message) {
  if (message) console.error(`Error: ${message}`);
  console.error('Usage: node scripts/migrate-mcpdesc.mjs [--to <0.9.0|0.9.1>] [--out-dir <dir>] <file>...');
  process.exit(2);
}

function parseArgs(argv) {
  const files = [];
  let outDir;
  let to = '0.9.1';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--to') {
      to = argv[++i];
      if (!TARGETS.includes(to)) usage(`--to must be one of: ${TARGETS.join(', ')}`);
    } else if (argv[i] === '--out-dir') {
      outDir = argv[++i];
      if (!outDir) usage('--out-dir requires a value');
    } else if (argv[i] === '-h' || argv[i] === '--help') {
      usage();
    } else {
      files.push(argv[i]);
    }
  }
  if (files.length === 0) usage('no input files');
  return { files, outDir, to };
}

function readMcpdescVersion(file) {
  const text = readFileSync(file, 'utf8');
  const doc = /\.ya?ml$/i.test(file) ? parseYaml(text) : JSON.parse(text);
  return doc?.mcpdesc;
}

function mcpcontract(pkg, args) {
  execFileSync(NPX, ['-y', '-p', pkg, 'mcpcontract', ...args], { stdio: 'inherit' });
}

function printReport(reportPath) {
  try {
    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    console.error(`  status: ${report.status}`);
    for (const d of report.diagnostics ?? []) {
      console.error(`  - [${d.severity ?? 'error'}] ${d.rule ?? d.code ?? ''} ${d.path ?? ''}: ${d.message ?? ''}`);
    }
  } catch {
    console.error(`  (no readable report at ${reportPath})`);
  }
}

function migrateStep(current, name, ext, workDir, suffix) {
  const output = join(workDir, `${name}.${suffix}${ext}`);
  const report = join(workDir, `${name}.${suffix}.report.json`);
  try {
    mcpcontract(MIGRATE_CLI, ['migrate', current, '-o', output, '--report', report, '-q']);
  } catch (error) {
    printReport(report);
    throw error;
  }
  const { status } = JSON.parse(readFileSync(report, 'utf8'));
  if (status !== 'converted') {
    printReport(report);
    throw new Error(`migration did not complete (status: ${status})`);
  }
  return output;
}

function migrateFile(input, outDir, workDir, to) {
  const ext = extname(input);
  const name = basename(input, ext);
  const target = outDir ? join(outDir, basename(input)) : input;
  const version = readMcpdescVersion(input);

  console.log(`\n== ${input} (mcpdesc ${version ?? 'unknown'})`);

  let current = input;
  if (version === '0.7.0') {
    const v08 = join(workDir, `${name}.v08${ext}`);
    mcpcontract(CONVERT_CLI, ['convert', current, '--to-format', 'mcpdesc', '-o', v08, '-q']);
    current = v08;
  } else if (version === '0.9.1' && to === '0.9.0') {
    throw new Error('cannot migrate mcpdesc 0.9.1 down to 0.9.0');
  } else if (!['0.8.0', '0.9.0', '0.9.1'].includes(version)) {
    throw new Error(`unsupported mcpdesc version: ${version}`);
  }

  if (readMcpdescVersion(current) === '0.8.0') {
    current = migrateStep(current, name, ext, workDir, 'v090');
  }

  if (to === '0.9.1' && readMcpdescVersion(current) === '0.9.0') {
    current = migrateStep(current, name, ext, workDir, 'v091');
    console.log('ℹ Review list completeness: in 0.9.1, present tools/resources/resourceTemplates/prompts lists assert the complete inventory.');
  }

  mcpcontract(MIGRATE_CLI, ['validate', current, '--schema', 'mcpdesc', '--strict']);

  if (resolve(current) !== resolve(target)) copyFileSync(current, target);
  console.log(`✔ ${target}`);
}

const { files, outDir, to } = parseArgs(process.argv.slice(2));
if (outDir) mkdirSync(outDir, { recursive: true });
const workDir = mkdtempSync(join(tmpdir(), 'mcpdesc-migrate-'));

try {
  for (const file of files) migrateFile(file, outDir, workDir, to);
} catch (error) {
  console.error(`\n✖ ${error.message}`);
  process.exitCode = 1;
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
