#!/usr/bin/env node
/**
 * Stamps deterministic image metadata and Stage 0 measured OKLab palettes onto
 * Harvest evaluation manifest fixtures using the exact browser math from
 * `src/harvest/stage0-pixel-pass.ts` (headless Chromium via Playwright).
 *
 * Updates for each target fixture:
 *   - `contentHash` (raw-byte SHA-256) and `isPlaceholderHash: false`
 *   - `normalizedWidth` / `normalizedHeight` (EXIF-normalized dimensions)
 *   - `expectedPalette` (Stage 0 global OKLab palette, <= 16 hex)
 *   - `groundTruthBoxes[i].colorPalette` (center-weighted OKLab crop, <= 5 hex)
 *
 * Usage:
 *   npm run harvest:stamp -- fx-text-01
 *   npm run harvest:stamp -- --all
 *   npm run harvest:stamp -- fx-text-01 --max-colors 6 --dry-run
 *   node scripts/stamp-harvest-fixture.mjs --manifest <path> --images <dir> fx-text-01
 */
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { build } from 'vite';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DEFAULT_MANIFEST = resolve(REPO_ROOT, 'evals-fixtures/manifests/harvest-phase1-manifest.json');
const DEFAULT_IMAGES_DIR = resolve(REPO_ROOT, 'evals-fixtures/images');
const STAMP_URL = 'http://127.0.0.1/__harvest_stamp__/';

const USAGE = `Usage: node scripts/stamp-harvest-fixture.mjs [options] <fixtureId... | --all>

Options:
  --all                 Stamp every fixture listed in the manifest
  --manifest <path>     Manifest JSON path (default: evals-fixtures/manifests/harvest-phase1-manifest.json)
  --images <dir>        Fixture images directory (default: evals-fixtures/images)
  --max-colors <1..16>  Max colors for expectedPalette (default: 16, matching Stage 0)
  --dry-run             Print computed updates without writing the manifest
  -h, --help            Show this help message
`;

function parseArgs(argv) {
  const opts = {
    all: false,
    dryRun: false,
    help: false,
    manifestPath: DEFAULT_MANIFEST,
    imagesDir: DEFAULT_IMAGES_DIR,
    maxColors: 16,
    fixtureIds: [],
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--all') {
      opts.all = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--manifest') {
      const value = argv[++i];
      if (!value) throw new Error('Missing value for --manifest');
      opts.manifestPath = resolve(value);
    } else if (arg === '--images') {
      const value = argv[++i];
      if (!value) throw new Error('Missing value for --images');
      opts.imagesDir = resolve(value);
    } else if (arg === '--max-colors') {
      const raw = argv[++i];
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 16) {
        throw new Error(`--max-colors must be an integer between 1 and 16 (got "${raw ?? ''}").`);
      }
      opts.maxColors = parsed;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      opts.fixtureIds.push(arg);
    }
  }

  return opts;
}

async function bundleStage0ForBrowser() {
  const stage0Path = resolve(REPO_ROOT, 'src/harvest/stage0-pixel-pass.ts');
  const source = [
    `import { measureElementPalettes, runStage0PixelPass } from ${JSON.stringify(stage0Path)};`,
    'globalThis.__harvestStamp = async ({ base64, boxes, maxPaletteColors }) => {',
    '  const binary = atob(base64);',
    '  const bytes = new Uint8Array(binary.length);',
    '  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);',
    '  const blob = new Blob([bytes]);',
    '  const { report } = await runStage0PixelPass(blob, { maxPaletteColors });',
    '  const boxPalettes = boxes.length > 0 ? await measureElementPalettes(blob, boxes) : [];',
    '  return {',
    '    normalizedWidth: report.normalizedWidth,',
    '    normalizedHeight: report.normalizedHeight,',
    '    expectedPalette: report.globalPalette,',
    '    boxPalettes,',
    '  };',
    '};',
  ].join('\n');

  const workDir = await mkdtemp(join(tmpdir(), 'harvest-stamp-'));
  const entryPath = join(workDir, 'entry.mjs');
  try {
    await writeFile(entryPath, source, 'utf8');
    const result = await build({
      configFile: false,
      logLevel: 'silent',
      build: {
        write: false,
        target: 'es2022',
        minify: false,
        lib: {
          entry: entryPath,
          formats: ['es'],
          fileName: 'harvest-stamp',
        },
      },
    });

    const outputs = Array.isArray(result) ? result : [result];
    for (const output of outputs) {
      if ('output' in output) {
        const chunk = output.output.find((item) => item.type === 'chunk');
        if (chunk) return chunk.code;
      }
    }
    throw new Error('Failed to bundle src/harvest/stage0-pixel-pass.ts for browser execution.');
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

async function resolveSafeImagePath(imagesDir, filename) {
  if (!filename || filename.includes('/') || filename.includes('\\') || filename === '..') {
    throw new Error(`Unsafe fixture filename: "${filename}"`);
  }
  const dirReal = await realpath(imagesDir);
  const targetReal = await realpath(resolve(dirReal, filename));
  const prefix = dirReal.endsWith(sep) ? dirReal : `${dirReal}${sep}`;
  if (!targetReal.startsWith(prefix)) {
    throw new Error(`Fixture image escapes images directory: "${filename}"`);
  }
  return targetReal;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(USAGE);
    return;
  }
  if (!opts.all && opts.fixtureIds.length === 0) {
    process.stderr.write(`${USAGE}\nError: specify at least one fixtureId or --all.\n`);
    process.exitCode = 1;
    return;
  }

  const rawManifest = await readFile(opts.manifestPath, 'utf8');
  const manifest = JSON.parse(rawManifest);
  if (!Array.isArray(manifest.fixtures)) {
    throw new Error(`Manifest missing fixtures[] array: ${opts.manifestPath}`);
  }

  const byId = new Map(manifest.fixtures.map((fx) => [fx.fixtureId, fx]));
  const targets = opts.all
    ? manifest.fixtures
    : opts.fixtureIds.map((id) => {
        const fx = byId.get(id);
        if (!fx) throw new Error(`Fixture "${id}" not found in ${opts.manifestPath}`);
        return fx;
      });

  const bundleCode = await bundleStage0ForBrowser();
  const browser = await chromium.launch({ headless: true });

  let updatedCount = 0;
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    // Intercept a loopback origin so Web Crypto (crypto.subtle) is available with no open port.
    await page.route(STAMP_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><meta charset="utf-8"><title>stamp</title>',
      }),
    );
    await page.goto(STAMP_URL);
    await page.addScriptTag({ type: 'module', content: bundleCode });
    await page.waitForFunction(() => typeof globalThis.__harvestStamp === 'function');

    for (const fx of targets) {
      let imagePath;
      try {
        imagePath = await resolveSafeImagePath(opts.imagesDir, fx.filename);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (opts.all) {
          process.stderr.write(`skip ${fx.fixtureId}: ${message}\n`);
          continue;
        }
        throw new Error(`Missing image for ${fx.fixtureId} (${fx.filename}): ${message}`);
      }

      const bytes = await readFile(imagePath);
      const contentHash = createHash('sha256').update(bytes).digest('hex');
      const boxes = (fx.groundTruthBoxes ?? []).map((box) => box.bbox);

      const measured = await page.evaluate(
        (payload) => globalThis.__harvestStamp(payload),
        {
          base64: bytes.toString('base64'),
          boxes,
          maxPaletteColors: opts.maxColors,
        },
      );

      fx.contentHash = contentHash;
      fx.isPlaceholderHash = false;
      fx.normalizedWidth = measured.normalizedWidth;
      fx.normalizedHeight = measured.normalizedHeight;
      fx.expectedPalette = measured.expectedPalette;

      const gtBoxes = fx.groundTruthBoxes ?? [];
      for (let i = 0; i < gtBoxes.length; i += 1) {
        const boxPalette = measured.boxPalettes[i] ?? [];
        if (boxPalette.length > 0) {
          gtBoxes[i].colorPalette = boxPalette;
        }
      }

      updatedCount += 1;
      process.stdout.write(
        `${opts.dryRun ? '[dry-run] ' : ''}stamped ${fx.fixtureId}: ${measured.normalizedWidth}x${measured.normalizedHeight}, ` +
          `sha256=${contentHash.slice(0, 12)}…, global=${measured.expectedPalette.length} colors [${measured.expectedPalette.join(' ')}], ` +
          `boxes=${gtBoxes.map((b) => (b.colorPalette ?? []).length).join('/')}\n`,
      );
    }
  } finally {
    await browser.close();
  }

  if (updatedCount === 0) {
    process.stderr.write('No fixtures updated.\n');
    process.exitCode = 1;
    return;
  }

  if (!opts.dryRun) {
    await writeFile(opts.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    process.stdout.write(`Wrote ${opts.manifestPath}\n`);
  }
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
