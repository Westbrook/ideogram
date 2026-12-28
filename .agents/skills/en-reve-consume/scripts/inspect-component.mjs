#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TAG_RE = /^en-[a-z0-9-]+$/;

function printHelp() {
  console.log(`Usage: node scripts/inspect-component.mjs <en-tag> [--root <path>] [--json] [--help]

Inspect an En Reve component's public API contract from generated metadata
(public-api.json, custom-elements.json, and public-types.json).

Arguments:
  <en-tag>        Custom element tag name (e.g. en-button, en-text-field)

Options:
  --root <path>   Workspace or consumer root directory to inspect
  --json          Output machine-readable JSON
  --help          Show this help message and exit

Examples:
  node scripts/inspect-component.mjs en-button
  node scripts/inspect-component.mjs en-data-table --json
  node scripts/inspect-component.mjs en-button --root /path/to/app --json`);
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
        fs.existsSync(path.join(dir, 'skills/catalog.json')) ||
        fs.existsSync(path.join(dir, 'node_modules/@en-reve/elements/package.json'))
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

function locateArtifactsDir(root) {
  const candidates = [
    path.join(root, 'packages/elements'),
    path.join(root, 'node_modules/@en-reve/elements'),
    root,
  ];
  const required = ['public-api.json', 'custom-elements.json', 'public-types.json'];
  for (const dir of candidates) {
    if (required.every((file) => fs.existsSync(path.join(dir, file)))) {
      return dir;
    }
  }
  fail(
    `Could not locate public-api.json, custom-elements.json, and public-types.json under ${candidates.join(', ')}`
  );
}

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    fail(`Failed to parse ${filePath}: ${err.message}`);
  }
}

const opts = parseArgs(process.argv.slice(2));
if (opts.help) {
  printHelp();
  process.exit(0);
}

const root = findRoot(opts.root);
const artifactsDir = locateArtifactsDir(root);

const publicApi = readJson(path.join(artifactsDir, 'public-api.json'));
const cem = readJson(path.join(artifactsDir, 'custom-elements.json'));
// Validate public-types.json is readable JSON as part of artifact verification.
readJson(path.join(artifactsDir, 'public-types.json'));

const components = Array.isArray(publicApi.components) ? publicApi.components : [];
const apiRecord = components.find((c) => c?.tagName === opts.tag);
if (!apiRecord) {
  fail(`Tag "${opts.tag}" not found in ${path.join(artifactsDir, 'public-api.json')}`);
}

const modules = Array.isArray(cem.modules) ? cem.modules : [];
let cemDecl;
for (const mod of modules) {
  const decls = Array.isArray(mod?.declarations) ? mod.declarations : [];
  const match = decls.find((d) => d?.tagName === opts.tag);
  if (match) {
    cemDecl = match;
    break;
  }
}
if (!cemDecl) {
  fail(`Declaration for "${opts.tag}" not found in ${path.join(artifactsDir, 'custom-elements.json')}`);
}

const shortName = opts.tag.slice(3);
const className = apiRecord.className ?? cemDecl.name ?? null;
const imports = {
  class: apiRecord.classImport ?? `@en-reve/elements/${shortName}.js`,
  define: apiRecord.definitionImport ?? `@en-reve/elements/define/${shortName}.js`,
  definition: `@en-reve/elements/definitions/${shortName}.js`,
};

const apiPublicFields = Array.isArray(apiRecord.members)
  ? apiRecord.members.filter((m) => m.kind === 'field' && m.privacy !== 'private' && m.privacy !== 'protected')
  : null;
const cemPublicFields = Array.isArray(cemDecl.members)
  ? cemDecl.members.filter((m) => m.kind === 'field' && m.privacy !== 'private' && m.privacy !== 'protected')
  : [];

const result = {
  tagName: opts.tag,
  className,
  imports,
  attributes: cemDecl.attributes ?? apiRecord.attributes ?? [],
  properties: apiPublicFields ?? cemPublicFields,
  events: apiRecord.events ?? cemDecl.events ?? [],
  slots: cemDecl.slots ?? apiRecord.slots ?? [],
  cssParts: cemDecl.cssParts ?? apiRecord.parts ?? [],
  cssProperties: cemDecl.cssProperties ?? apiRecord.cssProperties ?? [],
};

if (opts.json) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`${result.tagName} (${result.className})`);
  console.log(`Imports:`);
  console.log(`  class:      ${result.imports.class}`);
  console.log(`  define:     ${result.imports.define}`);
  console.log(`  definition: ${result.imports.definition}`);
  console.log(`Attributes (${result.attributes.length}): ${result.attributes.map((a) => a.name).join(', ') || 'none'}`);
  console.log(`Properties (${result.properties.length}): ${result.properties.map((p) => p.name).join(', ') || 'none'}`);
  console.log(`Events (${result.events.length}): ${result.events.map((e) => e.name).join(', ') || 'none'}`);
  console.log(`Slots (${result.slots.length}): ${result.slots.map((s) => s.name || '(default)').join(', ') || 'none'}`);
  console.log(`CSS Parts (${result.cssParts.length}): ${result.cssParts.map((p) => p.name).join(', ') || 'none'}`);
  console.log(`CSS Properties (${result.cssProperties.length}): ${result.cssProperties.map((p) => p.name).join(', ') || 'none'}`);
}
