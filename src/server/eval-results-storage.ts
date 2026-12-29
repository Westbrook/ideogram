/**
 * Disk persistence manager for `<repo>/evals-results/` (JSON manifests/baselines in Git text,
 * PNG trial outputs tracked via Git LFS in `.gitattributes`).
 *
 * Gracefully degrades to read-only no-op on serverless platforms (e.g., Netlify Functions)
 * while writing structured run artifacts directly on local dev/standalone Node servers.
 */
import { randomUUID } from 'node:crypto';
import {
  copyFile,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  unlink,
} from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { EvalRunRecord, EvalSuiteBaseline, EvalTrialRecord } from '../state/eval-metrics.js';

export interface EvalResultsIndex {
  readonly version: 1;
  readonly updatedAt: string;
  readonly runs: readonly {
    readonly runId: string;
    readonly dirName: string;
    readonly startedAt: string;
    readonly completedAt?: string;
    readonly status: EvalRunRecord['status'];
    readonly suiteIds: readonly string[];
    readonly trialCount: number;
    readonly modelLabel: string;
  }[];
  readonly baselines: Readonly<Record<string, EvalSuiteBaseline>>;
}

export interface SaveRunOptions {
  /** When provided, only these trial IDs' `trials/<stem>.json` files are rewritten. */
  readonly dirtyTrialIds?: ReadonlySet<string>;
}

const MUTEX_KEY = '__ideogramEvalResultsMutexes';

function getRootMutexMap(): Map<string, Promise<unknown>> {
  const host = globalThis as Record<string, unknown>;
  if (!(host[MUTEX_KEY] instanceof Map)) {
    host[MUTEX_KEY] = new Map<string, Promise<unknown>>();
  }
  return host[MUTEX_KEY] as Map<string, Promise<unknown>>;
}

async function withRootMutex<T>(rootDir: string, fn: () => Promise<T>): Promise<T> {
  const key = resolve(rootDir);
  const map = getRootMutexMap();
  const prev = map.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  map.set(
    key,
    next.catch(() => {}),
  );
  return next;
}

async function writeFileAtomic(targetPath: string, content: Uint8Array | string): Promise<void> {
  const dir = dirname(targetPath);
  const name = basename(targetPath);
  const tmpPath = join(dir, `.${name}.${randomUUID()}.tmp`);
  await mkdir(dir, { recursive: true });
  const fh = await open(tmpPath, 'w');
  try {
    if (typeof content === 'string') {
      await fh.writeFile(content, 'utf8');
    } else {
      await fh.writeFile(content);
    }
    await fh.datasync();
  } finally {
    await fh.close();
  }
  try {
    await rename(tmpPath, targetPath);
  } catch (error) {
    await unlink(tmpPath).catch(() => {});
    throw error;
  }
}

function fnv1aHex8(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function sanitizeSegment(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]/g, '_') || 'item';
  if (cleaned.length <= 80) return cleaned;
  return `${cleaned.slice(0, 71)}_${fnv1aHex8(raw)}`;
}

function isSinglePathSegment(raw: string): boolean {
  return (
    Boolean(raw) &&
    raw !== '.' &&
    raw !== '..' &&
    !raw.includes('/') &&
    !raw.includes('\\') &&
    !raw.includes('\0') &&
    !raw.includes('..')
  );
}

function buildTrialStem(trial: EvalTrialRecord): string {
  const fixturePart = trial.seedMergeMeta?.fixtureId
    ? `__${sanitizeSegment(trial.seedMergeMeta.fixtureId)}`
    : '';
  const modelPart = trial.modelId ? `__${sanitizeSegment(trial.modelId)}` : '';
  return `${sanitizeSegment(trial.caseId)}__${sanitizeSegment(trial.strategyId)}${fixturePart}${modelPart}__trial-${trial.trialIndex}_seed-${trial.seed}`;
}

export class EvalResultsStorage {
  readonly rootDir: string;

  constructor(rootDir?: string) {
    this.rootDir = resolve(rootDir ?? process.env.IDEOGRAM_EVALS_DIR ?? 'evals-results');
  }

  get indexPath(): string {
    return join(this.rootDir, 'index.json');
  }

  get baselinesDir(): string {
    return join(this.rootDir, 'baselines');
  }

  get runsDir(): string {
    return join(this.rootDir, 'runs');
  }

  /**
   * Removes interrupted `.*.tmp` files left behind under `evals-results/` after a crash.
   */
  async sweepOrphanTempFiles(): Promise<number> {
    let removed = 0;
    const visit = async (dir: string): Promise<void> => {
      let entries: Array<{ name: string; isDirectory: () => boolean; isFile: () => boolean }>;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          await visit(full);
        } else if (entry.isFile() && entry.name.endsWith('.tmp')) {
          await unlink(full)
            .then(() => {
              removed += 1;
            })
            .catch(() => {});
        }
      }
    };
    await visit(this.rootDir);
    return removed;
  }

  async #rebuildIndexFromDisk(): Promise<EvalResultsIndex> {
    const runs: Array<EvalResultsIndex['runs'][number]> = [];
    try {
      const dirNames = (await readdir(this.runsDir)).sort().reverse();
      for (const dirName of dirNames) {
        if (!isSinglePathSegment(dirName)) continue;
        try {
          const raw = await readFile(join(this.runsDir, dirName, 'summary.json'), 'utf8');
          const parsed = JSON.parse(raw) as EvalRunRecord;
          if (!parsed?.runId) continue;
          runs.push({
            runId: parsed.runId,
            dirName,
            startedAt: parsed.startedAt,
            completedAt: parsed.completedAt,
            status: parsed.status,
            suiteIds: parsed.suiteIds,
            trialCount: Array.isArray(parsed.trials) ? parsed.trials.length : 0,
            modelLabel: parsed.modelLabel,
          });
        } catch {
          // Skip incomplete/corrupt run folder
        }
      }
    } catch {
      // runs dir does not exist yet
    }
    runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt));

    const baselines: Record<string, EvalSuiteBaseline> = {};
    try {
      const files = await readdir(this.baselinesDir);
      for (const file of files) {
        if (!file.endsWith('.baseline.json')) continue;
        try {
          const raw = await readFile(join(this.baselinesDir, file), 'utf8');
          const parsed = JSON.parse(raw) as EvalSuiteBaseline;
          if (parsed?.suiteId) {
            baselines[parsed.suiteId] = parsed;
          }
        } catch {
          // ignore corrupt baseline file
        }
      }
    } catch {
      // baselines dir does not exist yet
    }

    const rebuilt: EvalResultsIndex = {
      version: 1,
      updatedAt: new Date().toISOString(),
      runs: runs.slice(0, 100),
      baselines,
    };
    return rebuilt;
  }

  async readIndex(): Promise<EvalResultsIndex> {
    try {
      const raw = await readFile(this.indexPath, 'utf8');
      const parsed = JSON.parse(raw) as EvalResultsIndex;
      if (parsed && Array.isArray(parsed.runs)) {
        return parsed;
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') {
        return {
          version: 1,
          updatedAt: new Date().toISOString(),
          runs: [],
          baselines: {},
        };
      }
      // Corrupt index.json -> rebuild from disk summaries & baselines
      const rebuilt = await this.#rebuildIndexFromDisk();
      await writeFileAtomic(this.indexPath, `${JSON.stringify(rebuilt, null, 2)}\n`).catch(
        () => {},
      );
      return rebuilt;
    }
    const rebuilt = await this.#rebuildIndexFromDisk();
    await writeFileAtomic(this.indexPath, `${JSON.stringify(rebuilt, null, 2)}\n`).catch(() => {});
    return rebuilt;
  }

  async #findExistingRunDirName(runId: string): Promise<string | null> {
    const index = await this.readIndex();
    const indexed = index.runs.find((item) => item.runId === runId);
    if (indexed?.dirName && isSinglePathSegment(indexed.dirName)) {
      return indexed.dirName;
    }

    const suffix = `_${sanitizeSegment(runId)}`;
    try {
      const entries = (await readdir(this.runsDir)).sort();
      const matched = entries.find((name) => isSinglePathSegment(name) && name.endsWith(suffix));
      return matched ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Resolves an existing run directory (checking `index.json` first, then scanning
   * `runs/*_${sanitizeSegment(runId)}`) or creates a new `${ts}_${sanitizeSegment(runId)}` folder.
   */
  async resolveOrCreateRunDir(
    runId: string,
    startedAt?: string,
  ): Promise<{ readonly dirName: string; readonly runDir: string; readonly trialsDir: string }> {
    const existing = await this.#findExistingRunDirName(runId);
    const ts = (startedAt || new Date().toISOString()).replace(/[:.]/g, '-').slice(0, 19);
    const dirName = existing ?? `${ts}_${sanitizeSegment(runId)}`;
    const runDir = join(this.runsDir, dirName);
    const trialsDir = join(runDir, 'trials');
    await mkdir(trialsDir, { recursive: true });
    return { dirName, runDir, trialsDir };
  }

  /**
   * Reads a single run's full `summary.json` directly by `runId`.
   */
  async readRun(runId: string): Promise<EvalRunRecord | null> {
    if (!runId) return null;
    const dirName = await this.#findExistingRunDirName(runId);
    if (!dirName) return null;
    try {
      const raw = await readFile(join(this.runsDir, dirName, 'summary.json'), 'utf8');
      const parsed = JSON.parse(raw) as EvalRunRecord;
      return parsed?.runId ? parsed : null;
    } catch {
      return null;
    }
  }

  /**
   * Persists a single trial PNG artifact incrementally inside `<runDir>/trials/<fileName>`.
   */
  async saveTrialArtifact(
    runId: string,
    fileName: string,
    pngBytes: Uint8Array,
    startedAt?: string,
  ): Promise<{
    readonly persistedToDisk: boolean;
    readonly diskImagePath?: string;
    readonly error?: string;
  }> {
    if (!isSinglePathSegment(fileName)) {
      return { persistedToDisk: false, error: 'Artifact fileName must be a single path segment.' };
    }
    return withRootMutex(this.rootDir, async () => {
      try {
        const rootLabel = basename(this.rootDir) || 'evals-results';
        const { dirName, trialsDir } = await this.resolveOrCreateRunDir(runId, startedAt);
        const outPath = join(trialsDir, fileName);
        await writeFileAtomic(outPath, pngBytes);
        return {
          persistedToDisk: true,
          diskImagePath: `${rootLabel}/runs/${dirName}/trials/${fileName}`,
        };
      } catch (error) {
        return {
          persistedToDisk: false,
          error: error instanceof Error ? error.message : 'Failed to write trial artifact.',
        };
      }
    });
  }

  /**
   * Copies a trial artifact from `sourceRunId` into `targetRunId` so `cache-resume` hits
   * remain self-contained if the older run is deleted.
   */
  async copyTrialArtifactFromRun(
    sourceRunId: string,
    fileName: string,
    targetRunId: string,
    targetStartedAt?: string,
  ): Promise<{
    readonly copied: boolean;
    readonly url?: string;
    readonly diskImagePath?: string;
  }> {
    if (!sourceRunId || !targetRunId || !isSinglePathSegment(fileName)) {
      return { copied: false };
    }
    return withRootMutex(this.rootDir, async () => {
      const sourceDirName = await this.#findExistingRunDirName(sourceRunId);
      if (!sourceDirName) return { copied: false };
      const sourceRootAbs = resolve(this.runsDir, sourceDirName, 'trials');
      const sourceAbs = resolve(sourceRootAbs, fileName);
      if (!sourceAbs.startsWith(`${sourceRootAbs}${sep}`)) return { copied: false };
      try {
        const realRoot = await realpath(sourceRootAbs);
        const realSrc = await realpath(sourceAbs);
        if (!realSrc.startsWith(`${realRoot}${sep}`)) return { copied: false };
        const rootLabel = basename(this.rootDir) || 'evals-results';
        const { dirName, trialsDir } = await this.resolveOrCreateRunDir(
          targetRunId,
          targetStartedAt,
        );
        const targetPath = join(trialsDir, fileName);
        await copyFile(realSrc, targetPath);
        return {
          copied: true,
          url: `/api/evals/runs/${encodeURIComponent(targetRunId)}/files/${encodeURIComponent(fileName)}`,
          diskImagePath: `${rootLabel}/runs/${dirName}/trials/${fileName}`,
        };
      } catch {
        return { copied: false };
      }
    });
  }

  /**
   * Reads a single-segment artifact file from `<runDir>/trials/` with `realpath` containment.
   */
  async readRunFile(
    runId: string,
    fileName: string,
  ): Promise<{ readonly bytes: Uint8Array; readonly contentType: string } | null> {
    if (!runId || !isSinglePathSegment(fileName)) {
      throw new Error('Invalid runId or artifact fileName.');
    }
    const dirName = await this.#findExistingRunDirName(runId);
    if (!dirName) return null;

    const trialsRootAbs = resolve(this.runsDir, dirName, 'trials');
    const candidate = resolve(trialsRootAbs, fileName);
    if (!candidate.startsWith(`${trialsRootAbs}${sep}`)) {
      throw new Error('Artifact path escapes run trials directory.');
    }

    let realRoot: string;
    let realCandidate: string;
    try {
      realRoot = await realpath(trialsRootAbs);
      realCandidate = await realpath(candidate);
    } catch {
      return null;
    }

    if (!realCandidate.startsWith(`${realRoot}${sep}`)) {
      throw new Error('Artifact symlink escapes run trials directory.');
    }

    const buffer = await readFile(realCandidate);
    const lower = fileName.toLowerCase();
    const contentType = lower.endsWith('.png')
      ? 'image/png'
      : lower.endsWith('.json')
        ? 'application/json; charset=utf-8'
        : 'application/octet-stream';
    return { bytes: new Uint8Array(buffer), contentType };
  }

  async listRuns(limit = 30): Promise<{
    readonly runs: readonly EvalRunRecord[];
    readonly baselines: Readonly<Record<string, EvalSuiteBaseline>>;
  }> {
    const index = await this.readIndex();
    const runs: EvalRunRecord[] = [];
    for (const entry of index.runs.slice(0, limit)) {
      try {
        const summaryRaw = await readFile(
          join(this.runsDir, entry.dirName, 'summary.json'),
          'utf8',
        );
        const parsed = JSON.parse(summaryRaw) as EvalRunRecord;
        if (parsed && parsed.runId) {
          runs.push(parsed);
        }
      } catch {
        // Skip missing/corrupted run dir
      }
    }

    // Also pick up any standalone baseline files in baselines/
    const baselines: Record<string, EvalSuiteBaseline> = { ...index.baselines };
    try {
      const files = await readdir(this.baselinesDir);
      for (const file of files) {
        if (!file.endsWith('.baseline.json')) continue;
        try {
          const raw = await readFile(join(this.baselinesDir, file), 'utf8');
          const parsed = JSON.parse(raw) as EvalSuiteBaseline;
          if (parsed?.suiteId) {
            baselines[parsed.suiteId] = parsed;
          }
        } catch {
          // ignore
        }
      }
    } catch {
      // baselines dir not created yet
    }

    return { runs, baselines };
  }

  async saveRun(
    run: EvalRunRecord,
    trialImagesBase64?: Readonly<Record<string, string>>,
    options?: SaveRunOptions,
  ): Promise<{ readonly persistedToDisk: boolean; readonly diskPath?: string }> {
    return withRootMutex(this.rootDir, async () => {
      try {
        const rootLabel = basename(this.rootDir) || 'evals-results';
        const { dirName, runDir, trialsDir } = await this.resolveOrCreateRunDir(
          run.runId,
          run.startedAt,
        );
        const dirtyTrialIds = options?.dirtyTrialIds;

        const updatedTrials: EvalTrialRecord[] = [];
        for (const trial of run.trials) {
          const isDirty = !dirtyTrialIds || dirtyTrialIds.has(trial.id);
          const stem = buildTrialStem(trial);
          let diskImagePath = trial.diskImagePath;
          const b64 = trialImagesBase64?.[trial.id];
          if (b64) {
            const cleanB64 = b64.includes(',') ? (b64.split(',')[1] ?? '') : b64;
            if (cleanB64) {
              const pngPath = join(trialsDir, `${stem}.png`);
              await writeFileAtomic(pngPath, Buffer.from(cleanB64, 'base64'));
              diskImagePath = `${rootLabel}/runs/${dirName}/trials/${stem}.png`;
            }
          }

          const finalTrial: EvalTrialRecord = {
            ...trial,
            ...(diskImagePath ? { diskImagePath } : {}),
          };
          updatedTrials.push(finalTrial);
          if (isDirty || Boolean(b64)) {
            await writeFileAtomic(
              join(trialsDir, `${stem}.json`),
              `${JSON.stringify(finalTrial, null, 2)}\n`,
            );
          }
        }

        const persistedRun: EvalRunRecord = {
          ...run,
          trials: updatedTrials,
          persistedToDisk: true,
          diskPath: `${rootLabel}/runs/${dirName}`,
        };
        await writeFileAtomic(
          join(runDir, 'summary.json'),
          `${JSON.stringify(persistedRun, null, 2)}\n`,
        );

        const index = await this.readIndex();
        const filtered = index.runs.filter((item) => item.runId !== run.runId);
        const nextIndex: EvalResultsIndex = {
          version: 1,
          updatedAt: new Date().toISOString(),
          runs: [
            {
              runId: run.runId,
              dirName,
              startedAt: run.startedAt,
              completedAt: run.completedAt,
              status: run.status,
              suiteIds: run.suiteIds,
              trialCount: updatedTrials.length,
              modelLabel: run.modelLabel,
            },
            ...filtered,
          ].slice(0, 100),
          baselines: index.baselines,
        };
        await writeFileAtomic(this.indexPath, `${JSON.stringify(nextIndex, null, 2)}\n`);

        return { persistedToDisk: true, diskPath: `${rootLabel}/runs/${dirName}` };
      } catch {
        return { persistedToDisk: false };
      }
    });
  }

  /**
   * Executes an atomic read-modify-write mutation against a single run's `summary.json`
   * under the storage mutex so concurrent votes and server checkpoints never clobber each other.
   */
  async mutateRun(
    runId: string,
    mutator: (current: EvalRunRecord) => {
      readonly run: EvalRunRecord;
      readonly dirtyTrialIds?: ReadonlySet<string>;
    } | null,
  ): Promise<EvalRunRecord | null> {
    return withRootMutex(this.rootDir, async () => {
      const dirName = await this.#findExistingRunDirName(runId);
      if (!dirName) return null;
      const runDir = join(this.runsDir, dirName);
      const trialsDir = join(runDir, 'trials');
      let current: EvalRunRecord;
      try {
        const raw = await readFile(join(runDir, 'summary.json'), 'utf8');
        current = JSON.parse(raw) as EvalRunRecord;
      } catch {
        return null;
      }
      const outcome = mutator(current);
      if (!outcome) return null;
      const { run, dirtyTrialIds } = outcome;
      for (const trial of run.trials) {
        if (!dirtyTrialIds || dirtyTrialIds.has(trial.id)) {
          const stem = buildTrialStem(trial);
          await writeFileAtomic(
            join(trialsDir, `${stem}.json`),
            `${JSON.stringify(trial, null, 2)}\n`,
          );
        }
      }
      const rootLabel = basename(this.rootDir) || 'evals-results';
      const persistedRun: EvalRunRecord = {
        ...run,
        persistedToDisk: true,
        diskPath: `${rootLabel}/runs/${dirName}`,
      };
      await writeFileAtomic(
        join(runDir, 'summary.json'),
        `${JSON.stringify(persistedRun, null, 2)}\n`,
      );
      const index = await this.readIndex();
      const filtered = index.runs.filter((item) => item.runId !== run.runId);
      const nextIndex: EvalResultsIndex = {
        version: 1,
        updatedAt: new Date().toISOString(),
        runs: [
          {
            runId: run.runId,
            dirName,
            startedAt: run.startedAt,
            completedAt: run.completedAt,
            status: run.status,
            suiteIds: run.suiteIds,
            trialCount: run.trials.length,
            modelLabel: run.modelLabel,
          },
          ...filtered,
        ].slice(0, 100),
        baselines: index.baselines,
      };
      await writeFileAtomic(this.indexPath, `${JSON.stringify(nextIndex, null, 2)}\n`);
      return persistedRun;
    });
  }

  async saveBaseline(baseline: EvalSuiteBaseline): Promise<{ readonly persistedToDisk: boolean }> {
    return withRootMutex(this.rootDir, async () => {
      try {
        await mkdir(this.baselinesDir, { recursive: true });
        const filePath = join(
          this.baselinesDir,
          `${sanitizeSegment(baseline.suiteId)}.baseline.json`,
        );
        await writeFileAtomic(filePath, `${JSON.stringify(baseline, null, 2)}\n`);

        const index = await this.readIndex();
        const nextIndex: EvalResultsIndex = {
          ...index,
          updatedAt: new Date().toISOString(),
          baselines: {
            ...index.baselines,
            [baseline.suiteId]: baseline,
          },
        };
        await writeFileAtomic(this.indexPath, `${JSON.stringify(nextIndex, null, 2)}\n`);
        return { persistedToDisk: true };
      } catch {
        return { persistedToDisk: false };
      }
    });
  }

  async deleteRun(runId: string): Promise<{ readonly deleted: boolean }> {
    return withRootMutex(this.rootDir, async () => {
      try {
        const index = await this.readIndex();
        const target = index.runs.find((r) => r.runId === runId);
        const dirName = target?.dirName ?? (await this.#findExistingRunDirName(runId));
        if (dirName) {
          const runDir = join(this.runsDir, dirName);
          await rm(runDir, { recursive: true, force: true });
        }
        const nextRuns = index.runs.filter((r) => r.runId !== runId);
        const nextIndex: EvalResultsIndex = {
          ...index,
          updatedAt: new Date().toISOString(),
          runs: nextRuns,
        };
        await mkdir(this.rootDir, { recursive: true });
        await writeFileAtomic(this.indexPath, `${JSON.stringify(nextIndex, null, 2)}\n`);
        return { deleted: true };
      } catch {
        return { deleted: false };
      }
    });
  }
}
