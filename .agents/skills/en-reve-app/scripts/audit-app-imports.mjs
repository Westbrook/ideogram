#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCANNED_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs', '.html', '.css']);
const IGNORED_DIRS = new Set(['node_modules', 'dist', '.git']);

function printHelp() {
  console.log(`Usage: node scripts/audit-app-imports.mjs <target-path> [--allow-unregistered] [--json] [--help]

Audit an En Reve application directory or file for unsupported deep imports,
used custom element tags, explicit registration coverage, and theme setup.

Arguments:
  <target-path>         File or directory to audit

Options:
  --allow-unregistered  Allow used en-* tags without explicit define/*.js imports
  --root <path>         Repository root directory (for relative fallback resolution)
  --json                Output machine-readable JSON
  --help                Show this help message and exit

Examples:
  node scripts/audit-app-imports.mjs showcases/en-reve
  node scripts/audit-app-imports.mjs apps/docs/src/workflows/assets --json
  node scripts/audit-app-imports.mjs showcases/en-reve/src --allow-unregistered --json`);
}

function fail(message) {
  console.error(`Error: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const opts = {
    targetPath: undefined,
    allowUnregistered: false,
    root: undefined,
    json: false,
    help: false,
  };
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--allow-unregistered') {
      opts.allowUnregistered = true;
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
  if (positionals.length === 0) fail('Missing required <target-path> argument');
  if (positionals.length > 1) fail(`Unexpected extra arguments: ${positionals.slice(1).join(' ')}`);
  opts.targetPath = positionals[0];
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

function resolveTarget(targetArg, root) {
  const cwdCandidate = path.resolve(process.cwd(), targetArg);
  if (fs.existsSync(cwdCandidate)) return cwdCandidate;
  if (!path.isAbsolute(targetArg)) {
    const rootCandidate = path.resolve(root, targetArg);
    if (fs.existsSync(rootCandidate)) return rootCandidate;
  }
  fail(`Target path does not exist: ${targetArg}`);
}

function collectFiles(targetAbs) {
  const stat = fs.statSync(targetAbs);
  if (stat.isFile()) return [targetAbs];
  if (!stat.isDirectory()) fail(`Target is neither a file nor directory: ${targetAbs}`);
  const files = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && SCANNED_EXTENSIONS.has(path.extname(entry.name))) {
        files.push(full);
      }
    }
  }
  walk(targetAbs);
  return files.sort();
}

const opts = parseArgs(process.argv.slice(2));
if (opts.help) {
  printHelp();
  process.exit(0);
}

const root = findRoot(opts.root);
const targetAbs = resolveTarget(opts.targetPath, root);
const files = collectFiles(targetAbs);

const deepImports = [];
const usedTagsSet = new Set();
const registeredTagsSet = new Set();
let usesRegistryHelper = false;
let hasThemeSetup = false;

const sideEffectImportRe = /\bimport\s*['"](@en-reve\/[^'"]+)['"]/g;
const fromModuleRe = /\b(?:import|export)\s+(?:type\s+)?[^;'"]*\bfrom\s*['"](@en-reve\/[^'"]+)['"]/g;
const dynamicImportRe = /\bimport\s*\(\s*['"](@en-reve\/[^'"]+)['"]\s*\)/g;
const defineImportRe = /@en-reve\/elements\/define\/([a-z0-9-]+)\.js\b/g;
const registryHelperRe = /\bimport\s*\{[^;}]*\b(?:registerAll|registerDefinitions|registerDefinition)\b[^;}]*\}\s*from\s*['"]@en-reve\//;
const usedTagRe = /<(en-[a-z0-9-]+)(?=[\s>/])/g;
const themeSetupRe = /@en-reve\/tokens\/default\.css|\bemitThemeCSS\b|\bemitThemePairCSS\b|\bresolveTheme\b|['"]\.\/[^'"]*theme[^'"]*\.css['"]/;

const targetBaseForRel = fs.statSync(targetAbs).isDirectory() ? targetAbs : path.dirname(targetAbs);

for (const fileAbs of files) {
  const content = fs.readFileSync(fileAbs, 'utf8');
  const relFile = path.relative(targetBaseForRel, fileAbs).replaceAll('\\', '/') || path.basename(fileAbs);

  if (themeSetupRe.test(content)) {
    hasThemeSetup = true;
  }
  if (path.extname(fileAbs) === '.css') continue;

  const specifiers = new Set();
  for (const m of content.matchAll(sideEffectImportRe)) specifiers.add(m[1]);
  for (const m of content.matchAll(fromModuleRe)) specifiers.add(m[1]);
  for (const m of content.matchAll(dynamicImportRe)) specifiers.add(m[1]);

  for (const spec of specifiers) {
    if (/\/(?:dist|src|internal)\//.test(spec)) {
      deepImports.push({ file: relFile, specifier: spec });
    }
  }

  for (const m of content.matchAll(defineImportRe)) {
    registeredTagsSet.add(`en-${m[1]}`);
  }

  if (registryHelperRe.test(content)) {
    usesRegistryHelper = true;
  }

  for (const m of content.matchAll(usedTagRe)) {
    usedTagsSet.add(m[1]);
  }

  if (themeSetupRe.test(content)) {
    hasThemeSetup = true;
  }
}

const usedTags = [...usedTagsSet].sort();
const registeredTags = [...registeredTagsSet].sort();
const unregisteredTags = usesRegistryHelper
  ? []
  : usedTags.filter((tag) => !registeredTagsSet.has(tag));

const ok = deepImports.length === 0 && (opts.allowUnregistered || unregisteredTags.length === 0);

const relTarget = path.relative(root, targetAbs).replaceAll('\\', '/');
const displayTarget = relTarget && !relTarget.startsWith('..') ? relTarget : targetAbs;

const result = {
  target: displayTarget,
  ok,
  filesScanned: files.length,
  deepImports,
  usedTags,
  registeredTags,
  unregisteredTags,
  usesRegistryHelper,
  hasThemeSetup,
};

if (opts.json) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`Audit target: ${result.target} (${result.filesScanned} file(s)): ${ok ? 'OK' : 'FAILED'}`);
  console.log(`  Deep imports (${deepImports.length}): ${deepImports.map((d) => `${d.file} -> ${d.specifier}`).join(', ') || 'none'}`);
  console.log(`  Used tags (${usedTags.length}): ${usedTags.join(', ') || 'none'}`);
  console.log(`  Registered tags (${registeredTags.length}): ${registeredTags.join(', ') || 'none'}`);
  console.log(`  Uses registry helper: ${usesRegistryHelper}`);
  console.log(`  Unregistered tags (${unregisteredTags.length}): ${unregisteredTags.join(', ') || 'none'}`);
  console.log(`  Has theme setup: ${hasThemeSetup}`);
}

process.exit(ok ? 0 : 1);
