import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = process.cwd();
const MANIFEST_PATH = path.join(REPO_ROOT, 'dist', 'client', '.vite', 'manifest.json');

interface ViteManifestEntry {
  readonly file: string;
  readonly src?: string;
  readonly isEntry?: boolean;
  readonly imports?: readonly string[];
  readonly dynamicImports?: readonly string[];
}

function collectTransitiveFiles(
  manifest: Record<string, ViteManifestEntry>,
  entryKey: string,
  visited = new Set<string>(),
): Set<string> {
  if (visited.has(entryKey)) return visited;
  const entry = manifest[entryKey];
  if (!entry) return visited;
  visited.add(entryKey);
  for (const imp of entry.imports ?? []) {
    collectTransitiveFiles(manifest, imp, visited);
  }
  for (const dyn of entry.dynamicImports ?? []) {
    collectTransitiveFiles(manifest, dyn, visited);
  }
  return visited;
}

describe('Harvest Phase 2E bundle isolation & En Reve contract gates', () => {
  it('keeps pasteboard, harvest store, and fflate out of non-harvest entry bundles', () => {
    if (!existsSync(MANIFEST_PATH)) {
      throw new Error(
        `Missing Vite client manifest at ${MANIFEST_PATH}. Run "npm run build" before running bundle isolation checks.`,
      );
    }

    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as Record<
      string,
      ViteManifestEntry
    >;

    const checkedEntries = [
      'index.html',
      'canvas.html',
      'canvas-pro.html',
      'boards.html',
      'boards-pro.html',
      'generations.html',
      'evals.html',
    ];

    const forbiddenSubstrings = [
      'pasteboard-gpu-plane',
      'ideogram-pasteboard-stage',
      'ideogram-harvest-store',
      'fflate',
    ];

    for (const entryKey of checkedEntries) {
      expect(manifest[entryKey], `manifest should contain ${entryKey}`).toBeDefined();
      const keys = collectTransitiveFiles(manifest, entryKey);
      const files = [...keys].map((k) => `${k} -> ${manifest[k]?.file ?? ''}`);
      for (const forbidden of forbiddenSubstrings) {
        const hit = files.find((f) => f.includes(forbidden));
        expect(hit, `${entryKey} must not pull in ${forbidden}`).toBeUndefined();
      }
    }
  });

  it('uses valid En Reve control sizes and en-change events across Phase 2E and 3A components', () => {
    const componentFiles = [
      'src/components/ideogram-harvest-drawer.ts',
      'src/components/ideogram-harvest-inspector.ts',
      'src/components/ideogram-harvest-app.ts',
      'src/components/ideogram-harvest-triage-drawer.ts',
      'src/components/ideogram-pasteboard-stage.ts',
      'src/components/ideogram-boards-pro-app.ts',
      'src/components/ideogram-boards-app.ts',
      'src/components/ideogram-canvas-pro-app.ts',
      'src/components/ideogram-canvas-app.ts',
      'src/components/ideogram-generations-app.ts',
      'src/components/ideogram-asset-card.ts',
      'src/components/ideogram-asset-palette.ts',
      'src/components/ideogram-jit-idea-palette.ts',
      'src/components/ideogram-seed-merge-dialog.ts',
      'src/components/ideogram-seed-propagation-dialog.ts',
    ];

    for (const rel of componentFiles) {
      const content = readFileSync(path.join(REPO_ROOT, rel), 'utf8');
      expect(content.includes('size="sm"'), `${rel} must not use size="sm"`).toBe(false);
      expect(content.includes('@en-close'), `${rel} must not bind @en-close`).toBe(false);
    }
  });
});
