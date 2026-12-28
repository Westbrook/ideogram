#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GROUP_OVERRIDE_PREFIXES = new Set([
  'control',
  'surface',
  'input',
  'choice',
  'option',
  'option-list',
  'overlay',
  'popup',
]);

function printHelp() {
  console.log(`Usage: node scripts/inspect-theme-hook.mjs [<token-or-css-prop>] [--css-file <path>] [--root <path>] [--json] [--help]

Inspect an En Reve token ID or CSS custom property (--en-*) across token
sources and customization contracts, and/or check whether a stylesheet file is
managed by packages/styles/css-authoring.json.

Arguments:
  <token-or-css-prop>   Token ID (e.g. color.action) or CSS custom property (e.g. --en-button-background)

Options:
  --css-file <path>     Stylesheet or adapter path to check against css-authoring.json
  --root <path>         Repository root directory
  --json                Output machine-readable JSON
  --help                Show this help message and exit

Examples:
  node scripts/inspect-theme-hook.mjs color.action
  node scripts/inspect-theme-hook.mjs --en-button-background --json
  node scripts/inspect-theme-hook.mjs --css-file packages/styles/src/generated/typography.ts --json`);
}

function fail(message) {
  console.error(`Error: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const opts = { query: null, cssFile: null, root: undefined, json: false, help: false };
  const positionals = [];
  let endOfFlags = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!endOfFlags && arg === '--') {
      endOfFlags = true;
    } else if (!endOfFlags && (arg === '--help' || arg === '-h')) {
      opts.help = true;
    } else if (!endOfFlags && arg === '--json') {
      opts.json = true;
    } else if (!endOfFlags && arg === '--css-file') {
      const next = argv[++i];
      if (!next || (next.startsWith('-') && !next.startsWith('--en-'))) fail('Missing value for --css-file');
      opts.cssFile = next;
    } else if (!endOfFlags && arg.startsWith('--css-file=')) {
      const val = arg.slice('--css-file='.length);
      if (!val) fail('Missing value for --css-file');
      opts.cssFile = val;
    } else if (!endOfFlags && arg === '--root') {
      const next = argv[++i];
      if (!next || (next.startsWith('-') && !next.startsWith('--en-'))) fail('Missing value for --root');
      opts.root = next;
    } else if (!endOfFlags && arg.startsWith('--root=')) {
      const val = arg.slice('--root='.length);
      if (!val) fail('Missing value for --root');
      opts.root = val;
    } else if (!endOfFlags && arg.startsWith('-') && !arg.startsWith('--en-')) {
      fail(`Unknown flag: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }
  if (opts.help) return opts;
  if (positionals.length > 1) fail(`Unexpected extra arguments: ${positionals.slice(1).join(' ')}`);
  if (positionals.length === 1) opts.query = positionals[0];
  if (!opts.query && !opts.cssFile) {
    fail('Provide <token-or-css-prop> and/or --css-file <path>');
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

function tokenIdToCssName(id) {
  const trimmed = id.startsWith('component.') ? id.slice('component.'.length) : id;
  return `--en-${trimmed.replaceAll('.', '-')}`;
}

function collectTokenIdsFromTokensJson(root) {
  const map = new Map(); // tokenId -> cssName
  const tokensJsonPath = path.join(root, 'packages/tokens/dist/tokens.json');
  if (!fs.existsSync(tokensJsonPath)) return map;
  try {
    const doc = JSON.parse(fs.readFileSync(tokensJsonPath, 'utf8'));
    function walk(node, prefix) {
      if (!node || typeof node !== 'object' || Array.isArray(node)) return;
      if (Object.hasOwn(node, '$value')) {
        map.set(prefix, tokenIdToCssName(prefix));
        return;
      }
      for (const [k, v] of Object.entries(node)) {
        if (k.startsWith('$')) continue;
        walk(v, prefix ? `${prefix}.${k}` : k);
      }
    }
    walk(doc, '');
  } catch {
    // Fall back to source parsing below.
  }
  return map;
}

function parseDefaultsJs(root) {
  const cssNames = new Set();
  const relPath = 'packages/tokens/dist/defaults.js';
  const absPath = path.join(root, relPath);
  if (!fs.existsSync(absPath)) return { cssNames, relPath, exists: false };
  const content = fs.readFileSync(absPath, 'utf8');
  for (const m of content.matchAll(/"(--en-[a-z0-9-]+)"\s*:/g)) {
    cssNames.add(m[1]);
  }
  return { cssNames, relPath, exists: true };
}

function parseSourceTs(root) {
  const relPath = 'packages/tokens/src/source.ts';
  const absPath = path.join(root, relPath);
  const tokenIds = new Set();
  if (!fs.existsSync(absPath)) return { tokenIds, relPath, exists: false };
  const src = fs.readFileSync(absPath, 'utf8');

  // Direct literal add(...) and dimension(...) calls.
  for (const m of src.matchAll(/\b(?:add|dimension)\(\s*['"]([a-z0-9.-]+)['"]/g)) {
    tokenIds.add(m[1]);
  }
  // Palette & semantic color roles.
  const paletteRoles = [
    'canvas', 'surface', 'surface-subtle', 'surface-raised', 'text', 'text-muted',
    'line', 'boundary', 'action', 'on-action', 'selected', 'focus',
    'danger-text', 'warning-text', 'success-text',
  ];
  for (const r of paletteRoles) {
    tokenIds.add(`palette.${r}`);
    tokenIds.add(`color.${r}`);
  }
  for (const r of ['action-hover', 'action-pressed', 'accent-subtle', 'accent-border']) {
    tokenIds.add(`color.${r}`);
  }
  for (const step of ['0', '0-5', '1', '1-5', '2', '2-5', '3', '4', '5', '6', '8', '12', '16']) {
    tokenIds.add(`space.${step}`);
  }
  for (const r of ['icon-label', 'control-description', 'label-control', 'fields', 'rows', 'sections', 'control-inline', 'panel', 'actions', 'control-block', 'badge-inline', 'badge-block']) {
    tokenIds.add(`space.${r}`);
  }
  for (const r of ['target-touch', 'icon', 'icon-small', 'avatar', 'spinner', 'progress', 'skeleton-line']) {
    tokenIds.add(`size.${r}`);
  }
  for (const r of ['control', 'container', 'dialog']) tokenIds.add(`radius.${r}`);
  for (const r of ['body', 'ui', 'data', 'metadata', 'heading-small', 'heading-medium', 'heading-large', 'input', 'label-strong']) {
    for (const p of ['family', 'size', 'line-height', 'weight', 'tracking', 'style']) {
      tokenIds.add(`font.${r}.${p}`);
    }
  }
  for (const r of ['immediate', 'fast', 'regular', 'slow', 'spin', 'enter', 'exit', 'focus-enter', 'focus-exit']) {
    tokenIds.add(`duration.${r}`);
  }
  for (const r of ['standard', 'enter', 'exit', 'focus-enter', 'focus-exit']) {
    tokenIds.add(`ease.${r}`);
  }
  for (const r of ['overlay', 'dialog']) tokenIds.add(`shadow.${r}`);
  for (const [id] of [
    ['button.background'], ['button.color'], ['input.background'], ['input.color'], ['card.background'],
    ['control.radius'], ['control.inline-padding'], ['control.min-size'], ['control.background'], ['control.color'], ['control.border-color'],
    ['button.border-color'], ['surface.radius'], ['surface.padding'], ['surface.background'], ['surface.color'], ['surface.border-color'],
  ]) {
    tokenIds.add(`component.${id}`);
  }
  for (const role of ['background', 'color', 'border-color', 'icon-color']) {
    tokenIds.add(`component.toast.${role}`);
    for (const variant of ['info', 'success', 'warning', 'danger']) {
      tokenIds.add(`component.toast.${variant}-${role}`);
    }
  }
  for (const role of ['background', 'color', 'border-color', 'hover-background', 'pressed-background', 'radius', 'inline-padding', 'block-padding', 'gap']) {
    tokenIds.add(`component.editor-token.${role}`);
  }
  for (const role of ['track-size', 'radius', 'checker-size']) {
    tokenIds.add(`component.color-slider.${role}`);
  }
  for (const family of ['button', 'input', 'option', 'overlay']) {
    for (const role of ['width', 'color', 'offset', 'halo-width', 'halo-color']) {
      tokenIds.add(`component.${family}.focus-${role}`);
    }
  }
  for (const family of ['presence', 'activity']) {
    for (const role of ['background', 'border-color', 'radius', 'padding', 'gap']) {
      tokenIds.add(`component.${family}.${role}`);
    }
  }
  for (const state of ['rest', 'hover', 'pressed']) {
    tokenIds.add(`component.button.${state}-background`);
    tokenIds.add(`component.button.${state}-color`);
  }
  for (const role of ['surface', 'card', 'button']) tokenIds.add(`component.${role}.shadow`);
  for (const family of ['popup', 'dialog', 'toast']) {
    for (const phase of ['enter', 'exit']) {
      tokenIds.add(`component.${family}.${phase}-duration`);
      tokenIds.add(`component.${family}.${phase}-ease`);
    }
  }
  return { tokenIds, relPath, exists: true };
}

function parseCustomizationData(root) {
  const relPath = 'packages/tokens/src/customization-data.ts';
  const absPath = path.join(root, relPath);
  const hooks = new Map(); // cssName -> { family, consumers }
  if (!fs.existsSync(absPath)) return { hooks, relPath, exists: false };
  const src = fs.readFileSync(absPath, 'utf8');

  const familyConsumers = new Map();
  const famStart = src.indexOf('export const customizationFamilies');
  const famEnd = src.indexOf('] as const;', famStart);
  if (famStart !== -1 && famEnd !== -1) {
    const famBlock = src.slice(famStart, famEnd);
    for (const m of famBlock.matchAll(/\[\s*['"]([a-z-]+)['"]\s*,\s*\[([^\]]*)\]/g)) {
      const fam = m[1];
      const files = [];
      for (const fm of m[2].matchAll(/(source|element)\(\s*['"]([^'"]+)['"]\s*\)/g)) {
        const prefix = fm[1] === 'source' ? 'packages/styles/src/' : 'packages/elements/src/';
        files.push(`${prefix}${fm[2]}.ts`);
      }
      familyConsumers.set(fam, files);
    }
  }

  for (const m of src.matchAll(/hook\(\s*['"](--en-[a-z0-9-]+)['"]\s*,\s*['"]([a-z-]+)['"]/g)) {
    const cssName = m[1];
    const family = m[2];
    hooks.set(cssName, {
      family,
      consumers: [...(familyConsumers.get(family) ?? [])],
    });
  }

  const directStart = src.indexOf('export const directHookConsumers');
  if (directStart !== -1) {
    const directBlock = src.slice(directStart);
    for (const m of directBlock.matchAll(/['"](--en-[a-z0-9-]+)['"]\s*:\s*\[([^\]]*)\]/g)) {
      const cssName = m[1];
      const files = [...m[2].matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1]);
      const existing = hooks.get(cssName) ?? { family: null, consumers: [] };
      hooks.set(cssName, {
        family: existing.family,
        consumers: files.length > 0 ? files : existing.consumers,
      });
    }
  }

  return { hooks, relPath, exists: true };
}

function classifyGroupOrComponent(tokenId, cssProperty) {
  if (tokenId && tokenId.startsWith('component.')) {
    const sub = tokenId.slice('component.'.length).split('.')[0];
    if (GROUP_OVERRIDE_PREFIXES.has(sub)) return 'group-override';
    return 'component-override';
  }
  if (cssProperty && cssProperty.startsWith('--en-')) {
    const rest = cssProperty.slice('--en-'.length);
    for (const prefix of GROUP_OVERRIDE_PREFIXES) {
      if (rest === prefix || rest.startsWith(`${prefix}-`)) {
        return 'group-override';
      }
    }
    return 'component-override';
  }
  return 'unknown';
}

function inspectCssAuthoring(root, cssFileArg) {
  const authoringRel = 'packages/styles/css-authoring.json';
  const authoringAbs = path.join(root, authoringRel);
  if (!fs.existsSync(authoringAbs)) {
    fail(`Missing ${authoringRel}`);
  }
  let config;
  try {
    config = JSON.parse(fs.readFileSync(authoringAbs, 'utf8'));
  } catch (err) {
    fail(`Failed to parse ${authoringRel}: ${err.message}`);
  }

  const absInput = path.resolve(process.cwd(), cssFileArg);
  const stylesRoot = path.join(root, 'packages/styles');
  let relToRoot = path.relative(root, absInput).replaceAll('\\', '/');
  let relToStyles = path.relative(stylesRoot, absInput).replaceAll('\\', '/');
  // Also allow repo-relative strings if invoked outside root or with non-existent path
  const normalizedArg = cssFileArg.replaceAll('\\', '/').replace(/^\.\//, '');
  const argInStyles = normalizedArg.startsWith('packages/styles/')
    ? normalizedArg.slice('packages/styles/'.length)
    : normalizedArg;

  const candidates = new Set([relToStyles, argInStyles, path.posix.basename(normalizedArg)]);
  const defs = Array.isArray(config.definitions) ? config.definitions : [];
  for (const def of defs) {
    if (candidates.has(def) || candidates.has(path.posix.basename(def))) {
      return {
        file: relToRoot.startsWith('..') ? normalizedArg : relToRoot,
        managedByCssAuthoring: true,
        editPath: `packages/styles/${def}`,
      };
    }
  }

  const entries = Array.isArray(config.entries) ? config.entries : [];
  for (const entry of entries) {
    const mod = entry.module;
    const matchTargets = new Set([
      entry.source,
      `src/generated/${mod}.ts`,
      `src/generated/${mod}.js`,
      `src/${mod}.ts`,
      `src/${mod}.js`,
      `dist/${mod}.css`,
      `dist/${mod}.js`,
      `dist/${mod}.d.ts`,
      `${mod}.css`,
      `${mod}.ts`,
    ]);
    if ([...candidates].some((c) => matchTargets.has(c))) {
      return {
        file: relToRoot.startsWith('..') ? normalizedArg : relToRoot,
        managedByCssAuthoring: true,
        editPath: `packages/styles/${entry.source}`,
      };
    }
  }

  return {
    file: relToRoot.startsWith('..') ? normalizedArg : relToRoot,
    managedByCssAuthoring: false,
    editPath: null,
  };
}

const opts = parseArgs(process.argv.slice(2));
if (opts.help) {
  printHelp();
  process.exit(0);
}

const root = findRoot(opts.root);
if (opts.cssFile) {
  const fromRoot = path.isAbsolute(opts.cssFile) ? opts.cssFile : path.resolve(root, opts.cssFile);
  const fromCwd = path.resolve(process.cwd(), opts.cssFile);
  if (!fs.existsSync(fromRoot) && !fs.existsSync(fromCwd)) {
    fail(`--css-file does not exist: ${opts.cssFile}`);
  }
}
const cssAuthoring = opts.cssFile ? inspectCssAuthoring(root, opts.cssFile) : null;

let queryResult = {
  query: null,
  found: null,
  kind: null,
  cssProperty: null,
  tokenId: null,
  sources: [],
};

if (opts.query) {
  const tokensJsonMap = collectTokenIdsFromTokensJson(root);
  const defaults = parseDefaultsJs(root);
  const sourceTs = parseSourceTs(root);
  const customData = parseCustomizationData(root);

  const allTokenIds = new Set([...tokensJsonMap.keys(), ...sourceTs.tokenIds]);
  const cssToTokenId = new Map();
  for (const id of allTokenIds) {
    const css = tokenIdToCssName(id);
    if (!cssToTokenId.has(css) || !id.startsWith('component.')) {
      cssToTokenId.set(css, id);
    }
  }

  const q = opts.query.trim();
  let found = false;
  let kind = 'unknown';
  let cssProperty = null;
  let tokenId = null;
  const sources = new Set();

  if (q.startsWith('--')) {
    cssProperty = q;
    tokenId = cssToTokenId.get(q) ?? null;
    const inDefaults = defaults.cssNames.has(q);
    const inCustom = customData.hooks.has(q);
    const inSource = tokenId !== null;

    if (inDefaults || inSource || inCustom) {
      found = true;
      if (inSource) sources.add(sourceTs.relPath);
      if (inDefaults) sources.add(defaults.relPath);
      if (inCustom) {
        sources.add(customData.relPath);
        for (const c of customData.hooks.get(q).consumers) sources.add(c);
      }
      if ((tokenId && !tokenId.startsWith('component.')) || (inDefaults && !inCustom)) {
        kind = 'semantic-token';
      } else {
        kind = classifyGroupOrComponent(tokenId, cssProperty);
      }
    }
  } else {
    tokenId = allTokenIds.has(q) ? q : null;
    const candidateCss = tokenIdToCssName(q);
    const inSource = tokenId !== null;
    const inDefaults = defaults.cssNames.has(candidateCss);
    const inCustom = customData.hooks.has(candidateCss);

    if (inSource || inDefaults) {
      found = true;
      tokenId = q;
      cssProperty = candidateCss;
      if (inSource) sources.add(sourceTs.relPath);
      if (inDefaults) sources.add(defaults.relPath);
      if (inCustom) {
        sources.add(customData.relPath);
        for (const c of customData.hooks.get(candidateCss).consumers) sources.add(c);
      }
      if (!q.startsWith('component.')) {
        kind = 'semantic-token';
      } else {
        kind = classifyGroupOrComponent(q, cssProperty);
      }
    }
  }

  queryResult = {
    query: q,
    found,
    kind,
    cssProperty,
    tokenId,
    sources: [...sources],
  };
}

const output = {
  ...queryResult,
  cssAuthoring,
};

if (opts.json) {
  console.log(JSON.stringify(output, null, 2));
} else {
  if (opts.query) {
    console.log(`Query:        ${output.query}`);
    console.log(`Found:        ${output.found}`);
    console.log(`Kind:         ${output.kind}`);
    console.log(`CSS Property: ${output.cssProperty ?? 'none'}`);
    console.log(`Token ID:     ${output.tokenId ?? 'none'}`);
    console.log(`Sources:      ${output.sources.join(', ') || 'none'}`);
  }
  if (output.cssAuthoring) {
    console.log(`CSS File:     ${output.cssAuthoring.file}`);
    console.log(`Managed:      ${output.cssAuthoring.managedByCssAuthoring}`);
    console.log(`Edit Path:    ${output.cssAuthoring.editPath ?? 'none'}`);
  }
}

if (opts.query && output.found === false) {
  process.exit(1);
}
