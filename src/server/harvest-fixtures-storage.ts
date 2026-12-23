/**
 * Local fixture manifest loader and gitignored image reader for `/evals` `harvest-extraction`.
 *
 * Enforces `realpath` + trailing `path.sep` containment, magic-byte MIME detection,
 * and raw-byte `SHA-256` verification against tracked manifest entries.
 */
import { createHash } from 'node:crypto';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve, sep } from 'node:path';
import { normalizeHarvestFixture, validateManifestFixture } from '../schema/harvest-manifest.js';
import {
  detectRasterImageMimeType,
  type HarvestEvalFixtureEntry,
  type HarvestFixturesApiResponse,
  type HarvestManifestFile,
} from '../schema/harvest-types.js';

export class HarvestFixtureError extends Error {
  readonly statusCode: 400 | 404 | 422;

  constructor(message: string, statusCode: 400 | 404 | 422) {
    super(message);
    this.name = 'HarvestFixtureError';
    this.statusCode = statusCode;
  }
}

export interface HarvestFixtureFileResult {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly filename: string;
  readonly contentHash: string;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function isSafeFixtureId(raw: string): boolean {
  return /^[a-zA-Z0-9._-]+$/.test(raw) && !raw.includes('..');
}

export class HarvestFixturesStorage {
  readonly rootDir: string;

  constructor(rootDir?: string) {
    this.rootDir = resolve(rootDir ?? process.env.IDEOGRAM_EVALS_FIXTURES_DIR ?? 'evals-fixtures');
  }

  get manifestsDir(): string {
    return join(this.rootDir, 'manifests');
  }

  get imagesDir(): string {
    return join(this.rootDir, 'images');
  }

  async loadAllEntries(): Promise<readonly HarvestEvalFixtureEntry[]> {
    const entries: HarvestEvalFixtureEntry[] = [];
    let files: string[];
    try {
      files = (await readdir(this.manifestsDir)).filter((f) => f.endsWith('.json')).sort();
    } catch {
      return [];
    }

    const seenIds = new Map<string, string>();
    for (const file of files) {
      try {
        const raw = await readFile(join(this.manifestsDir, file), 'utf8');
        const parsed = JSON.parse(raw) as HarvestManifestFile;
        if (parsed?.manifestVersion === 1 && Array.isArray(parsed.fixtures)) {
          for (const item of parsed.fixtures) {
            if (item && typeof item.fixtureId === 'string' && typeof item.filename === 'string') {
              const prevFile = seenIds.get(item.fixtureId);
              if (prevFile) {
                console.warn(
                  `[harvest-fixtures] Duplicate fixtureId "${item.fixtureId}" in "${file}" (already loaded from "${prevFile}").`,
                );
              } else {
                seenIds.set(item.fixtureId, file);
              }
              const problems = validateManifestFixture(item);
              if (problems.length > 0) {
                console.warn(`[harvest-fixtures] ${file}: ${problems.join(' ')}`);
              }
              entries.push(normalizeHarvestFixture(item));
            }
          }
        }
      } catch {
        // Ignore unreadable or malformed manifest files
      }
    }
    return entries;
  }

  async #resolveSafeImagePath(filename: string): Promise<string> {
    if (!filename || isAbsolute(filename) || filename.includes('\0')) {
      throw new HarvestFixtureError('Invalid fixture filename path.', 400);
    }
    const candidate = resolve(this.imagesDir, filename);
    const imagesRootAbs = resolve(this.imagesDir);
    if (!candidate.startsWith(`${imagesRootAbs}${sep}`)) {
      throw new HarvestFixtureError('Fixture path escapes images directory.', 400);
    }

    let realRoot: string;
    try {
      realRoot = await realpath(imagesRootAbs);
    } catch {
      throw new HarvestFixtureError('Fixture images directory does not exist.', 404);
    }

    let realCandidate: string;
    try {
      realCandidate = await realpath(candidate);
    } catch {
      throw new HarvestFixtureError('Fixture image file not found on disk.', 404);
    }

    if (!realCandidate.startsWith(`${realRoot}${sep}`)) {
      throw new HarvestFixtureError('Fixture symlink escapes images directory.', 400);
    }
    return realCandidate;
  }

  async listFixtures(): Promise<HarvestFixturesApiResponse> {
    const entries = await this.loadAllEntries();
    const results: Array<HarvestEvalFixtureEntry & { readonly availableOnDisk: boolean }> = [];
    for (const entry of entries) {
      let availableOnDisk = false;
      try {
        const resolvedPath = await this.#resolveSafeImagePath(entry.filename);
        const fileStat = await stat(resolvedPath);
        availableOnDisk = fileStat.isFile();
      } catch {
        availableOnDisk = false;
      }
      results.push({ ...entry, availableOnDisk });
    }
    return {
      manifestVersion: 1,
      fixturesDir: basename(this.rootDir),
      fixtures: results,
    };
  }

  async readFixtureFile(fixtureId: string): Promise<HarvestFixtureFileResult> {
    if (!isSafeFixtureId(fixtureId)) {
      throw new HarvestFixtureError(`Invalid fixtureId "${fixtureId}".`, 400);
    }
    const entries = await this.loadAllEntries();
    const entry = entries.find((item) => item.fixtureId === fixtureId);
    if (!entry) {
      throw new HarvestFixtureError(`Unknown fixture "${fixtureId}".`, 404);
    }

    const resolvedPath = await this.#resolveSafeImagePath(entry.filename);
    const buffer = await readFile(resolvedPath);
    const bytes = new Uint8Array(buffer);
    const mimeType = detectRasterImageMimeType(bytes);
    if (!mimeType) {
      throw new HarvestFixtureError(
        `Fixture "${fixtureId}" failed raster image magic-byte validation.`,
        422,
      );
    }

    const actualHash = sha256Hex(bytes);
    if (
      !entry.isPlaceholderHash &&
      entry.contentHash.trim().toLowerCase() !== actualHash.toLowerCase()
    ) {
      throw new HarvestFixtureError(
        `Fixture "${fixtureId}" SHA-256 mismatch (expected ${entry.contentHash.slice(0, 12)}..., got ${actualHash.slice(0, 12)}...).`,
        422,
      );
    }

    return {
      bytes,
      mimeType,
      filename: entry.filename,
      contentHash: actualHash,
    };
  }
}
