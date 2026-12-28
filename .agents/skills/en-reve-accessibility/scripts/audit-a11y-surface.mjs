#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TAG_RE = /^en-[a-z0-9-]+$/;

function printHelp() {
  console.log(`Usage: node scripts/audit-a11y-surface.mjs <en-tag> [--root <path>] [--json] [--help]

Audit an En Reve element's source templates for accessibility surface patterns
(e.g., aria-hidden="true" on label-text/.en-label inside <label>, native semantics
and role attributes) and emit a Playwright/axe verification command.

Arguments:
  <en-tag>        Custom element tag name (e.g. en-checkbox, en-button)

Options:
  --root <path>   Repository root directory
  --json          Output machine-readable JSON
  --help          Show this help message and exit

Examples:
  node scripts/audit-a11y-surface.mjs en-checkbox
  node scripts/audit-a11y-surface.mjs en-rating --json`);
}

function fail(message) {
  console.error(`Error: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const opts = { tag: undefined, root: undefined, json: false, help: false };
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--root') {
      const next = argv[++i];
      if (!next || next.startsWith('-')) fail('Missing value for --root');
      opts.root = next;
    } else if (arg.startsWith('--root=')) {
      const val = arg.slice('--root='.length);
      if (!val) fail('Missing value for --root');
      opts.root = val;
    } else if (arg.startsWith('-')) {
      fail(`Unknown flag: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }
  if (opts.help) return opts;
  if (positionals.length === 0) fail('Missing required <en-tag> argument');
  if (positionals.length > 1) fail(`Unexpected extra arguments: ${positionals.slice(1).join(' ')}`);
  opts.tag = positionals[0];
  if (!TAG_RE.test(opts.tag)) {
    fail(`Invalid tag "${opts.tag}": must match /^en-[a-z0-9-]+$/`);
  }
  return opts;
}

function findRoot(explicitRoot) {
  if (explicitRoot !== undefined) {
    const resolved = path.resolve(process.cwd(), explicitRoot);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      fail(`--root path does not exist or is not a directory: ${explicitRoot}`);
    }
    return resolved;
  }
  const scriptDir = import.meta.dirname ?? path.dirname(fileURLToPath(import.meta.url));
  const starts = [process.cwd(), scriptDir];
  for (const start of starts) {
    let dir = path.resolve(start);
    while (true) {
      if (
        fs.existsSync(path.join(dir, 'packages/elements/package.json')) ||
        fs.existsSync(path.join(dir, 'skills/catalog.json'))
      ) {
        return dir;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return path.resolve(process.cwd());
}

function collectTsFiles(dirPath) {
  const results = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'tests') continue;
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (
      entry.isFile() &&
      entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.spec.ts') &&
      !entry.name.endsWith('.test.ts')
    ) {
      results.push(full);
    }
  }
  return results.sort();
}

function createFreshOutputDir() {
  for (let attempt = 0; attempt < 32; attempt++) {
    const candidate = `/tmp/en-reve-exec-${Date.now()}-${randomBytes(4).toString('hex')}`;
    if (!fs.existsSync(candidate)) return candidate;
  }
  fail('Could not allocate a non-existing EN_EXECUTION_OUTPUT path under /tmp');
}

function isLabelTextElement(tagHtml) {
  const hasIdLabelText = /\bid\s*=\s*(?:["']label-text["']|\$\{[^}]*label-text[^}]*\})/.test(tagHtml);
  const hasPartLabelText = /\bpart\s*=\s*["'][^"']*\blabel-text\b[^"']*["']/.test(tagHtml);
  const hasClassEnLabel = /\bclass\s*=\s*["'][^"']*\ben-label\b[^"']*["']/.test(tagHtml);
  return hasIdLabelText || hasPartLabelText || hasClassEnLabel;
}

const opts = parseArgs(process.argv.slice(2));
if (opts.help) {
  printHelp();
  process.exit(0);
}

const root = findRoot(opts.root);
const tagName = opts.tag;
const shortName = tagName.slice(3);

const cemPath = path.join(root, 'packages/elements/custom-elements.json');
const srcDirPath = path.join(root, 'packages/elements/src', shortName);
const srcFilePath = path.join(root, 'packages/elements/src', `${shortName}.ts`);

if (fs.existsSync(cemPath)) {
  let cem;
  try {
    cem = JSON.parse(fs.readFileSync(cemPath, 'utf8'));
  } catch (err) {
    fail(`Failed to parse ${cemPath}: ${err.message}`);
  }
  const modules = Array.isArray(cem.modules) ? cem.modules : [];
  const foundInCem = modules.some(
    (m) => Array.isArray(m?.declarations) && m.declarations.some((d) => d?.tagName === tagName)
  );
  if (!foundInCem) {
    fail(`Tag "${tagName}" was not found in packages/elements/custom-elements.json`);
  }
} else if (!fs.existsSync(srcDirPath) && !fs.existsSync(srcFilePath)) {
  fail(`Neither packages/elements/custom-elements.json nor packages/elements/src/${shortName}(.ts) exists`);
}

const filesToScan = [];
if (fs.existsSync(srcDirPath) && fs.statSync(srcDirPath).isDirectory()) {
  filesToScan.push(...collectTsFiles(srcDirPath));
} else if (fs.existsSync(srcFilePath) && fs.statSync(srcFilePath).isFile()) {
  filesToScan.push(srcFilePath);
}

const findings = [];
let hasNativeControls = false;
let hasRoleAttributes = false;
const nativeFiles = new Set();

const labelBlockRe = /<label[^>]*>[\s\S]*?aria-hidden=["']true["'][\s\S]*?<\/label>/g;
const hiddenElementRe = /<[a-zA-Z][a-zA-Z0-9-]*\b[^>]*\baria-hidden\s*=\s*["']true["'][^>]*>/g;
const nativeControlRe = /<(?:button|input|select|textarea|a|fieldset|legend|label|table|ul|ol|nav|dialog|details|summary|output|progress|meter)\b/;
const roleAttrRe = /\brole\s*=\s*["'{$]/;

for (const absFile of filesToScan) {
  const relFile = path.relative(root, absFile).replaceAll('\\', '/');
  const content = fs.readFileSync(absFile, 'utf8');

  for (const labelMatch of content.matchAll(labelBlockRe)) {
    const labelBlock = labelMatch[0];
    for (const elMatch of labelBlock.matchAll(hiddenElementRe)) {
      if (isLabelTextElement(elMatch[0])) {
        findings.push({
          severity: 'error',
          rule: 'aria-hidden-in-label',
          file: relFile,
          detail: 'Found aria-hidden="true" on label-text/.en-label element inside <label>.',
        });
      }
    }
  }

  if (nativeControlRe.test(content)) {
    hasNativeControls = true;
    nativeFiles.add(relFile);
  }
  if (roleAttrRe.test(content)) {
    hasRoleAttributes = true;
    nativeFiles.add(relFile);
  }
}

const semanticsParts = [];
if (hasNativeControls) semanticsParts.push('native controls');
if (hasRoleAttributes) semanticsParts.push('role= attributes');

findings.push({
  severity: 'info',
  rule: 'native-semantics',
  file: [...nativeFiles][0] ?? (filesToScan[0] ? path.relative(root, filesToScan[0]).replaceAll('\\', '/') : `packages/elements/src/${shortName}`),
  detail:
    semanticsParts.length > 0
      ? `Detected ${semanticsParts.join(' and ')} across ${filesToScan.length} scanned file(s).`
      : `No direct native control tags or role= attributes detected in ${filesToScan.length} scanned file(s); verify delegated/inherited host semantics.`,
});

const outputDir = createFreshOutputDir();
const elementConfig = `packages/elements/src/${shortName}/tests/playwright.config.ts`;
const configPath = fs.existsSync(path.join(root, elementConfig))
  ? elementConfig
  : 'probes/api-contracts/playwright.config.ts';
const recommendedCommand = `EN_EXECUTION_OUTPUT=${outputDir} tooling/test-pipeline/with-toolchain.sh npx playwright test --config ${configPath}`;

const ok = !findings.some((f) => f.severity === 'error');
const result = { tagName, ok, findings, recommendedCommand };

if (opts.json) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`${tagName}: ${ok ? 'OK' : 'ERRORS FOUND'}`);
  for (const f of findings) {
    console.log(`  [${f.severity.toUpperCase()}] ${f.rule} (${f.file}): ${f.detail}`);
  }
  console.log(`Recommended command: ${recommendedCommand}`);
}

process.exit(ok ? 0 : 1);
