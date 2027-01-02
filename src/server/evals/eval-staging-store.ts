/**
 * Content-addressed SHA-256 input staging store (`evals-fixtures/.eval-runtime/`) with
 * session-leased preflight-to-commit protection and role-split stateless mark-and-sweep GC.
 *
 * - Heavy `measure_png8` and `compare_webp512` blobs are pinned while a run has a non-terminal
 *   job or an execution-error trial (`infra_error | error | cancelled`) within `ERROR_RETRY_TTL_MS`.
 *   Clean runs (including low-rubric `failed` / `schema_reject` scores) unlink heavy plates immediately.
 * - One compact `vision_webp1024` preview per dropped fixture stays retained under `MAX_PREVIEW_CACHE_BYTES`
 *   while `runId` remains in `EvalResultsStorage`'s index so reattached tabs render Trial Inspector previews.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, realpath, rename, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import {
  ERROR_RETRY_TTL_MS,
  type EvalRunInputBundle,
  type EvalStagedBlobRole,
  type EvalStagingStatusSummary,
  isExecutionErrorTrialStatus,
  isValidSha256Hex,
  MAX_PREVIEW_CACHE_BYTES,
  MAX_STAGING_BYTES,
  type StagingPreflightItem,
  type StagingPreflightResponse,
  UPLOAD_LEASE_MS,
} from '../../evals/eval-queue-types.js';
import type { EvalRunInputsState, EvalRunRecord } from '../../state/eval-metrics.js';
import { inspectPng8Header } from '../png-codec.js';

export class EvalStagingError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'EvalStagingError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface EvalStagingStoreOptions {
  readonly runtimeDir?: string;
  readonly nowMs?: () => number;
}

export interface BlobRecord {
  readonly sha256: string;
  readonly ext: 'png' | 'webp';
  readonly path: string;
  readonly contentType: 'image/png' | 'image/webp';
  readonly bytes: number;
  readonly mtimeMs: number;
}

interface UploadLeaseSession {
  readonly sessionId: string;
  readonly hashes: Set<string>;
  expiresAtMs: number;
}

function isWebpMagicBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  );
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function sanitizeRunIdFile(runId: string): string {
  return runId.replace(/[^a-zA-Z0-9._-]/g, '_') || 'run';
}

function extForRole(role: EvalStagedBlobRole): 'png' | 'webp' {
  return role === 'measure_png8' ? 'png' : 'webp';
}

async function writeAtomicMode0600(targetPath: string, data: Uint8Array | string): Promise<void> {
  const dir = dirname(targetPath);
  const name = basename(targetPath);
  const tmpPath = join(dir, `.${name}.${randomUUID()}.part`);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const fh = await open(tmpPath, 'w', 0o600);
  try {
    if (typeof data === 'string') {
      await fh.writeFile(data, 'utf8');
    } else {
      await fh.writeFile(data);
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

export class EvalStagingStore {
  readonly runtimeDir: string;
  readonly #nowMs: () => number;
  readonly #uploadLeases = new Map<string, UploadLeaseSession>();

  constructor(options?: EvalStagingStoreOptions) {
    this.runtimeDir = resolve(
      options?.runtimeDir ??
        process.env.IDEOGRAM_EVAL_RUNTIME_DIR ??
        'evals-fixtures/.eval-runtime',
    );
    this.#nowMs = options?.nowMs ?? (() => Date.now());
  }

  get blobsDir(): string {
    return join(this.runtimeDir, 'blobs');
  }

  get runInputsDir(): string {
    return join(this.runtimeDir, 'run-inputs');
  }

  get tmpDir(): string {
    return join(this.runtimeDir, 'tmp');
  }

  async ensureDirs(): Promise<void> {
    await mkdir(this.runtimeDir, { recursive: true, mode: 0o700 });
    await mkdir(this.blobsDir, { recursive: true, mode: 0o700 });
    await mkdir(this.runInputsDir, { recursive: true, mode: 0o700 });
    await mkdir(this.tmpDir, { recursive: true, mode: 0o700 });
  }

  async #assertContained(targetPath: string): Promise<string> {
    await this.ensureDirs();
    const realRoot = await realpath(this.runtimeDir);
    const parentReal = await realpath(dirname(targetPath));
    const resolved = join(parentReal, basename(targetPath));
    if (!resolved.startsWith(`${realRoot}${sep}`)) {
      throw new EvalStagingError(400, 'path_escape', 'Staging path escapes runtime directory.');
    }
    return resolved;
  }

  #pruneExpiredLeases(now: number): void {
    for (const [sessionId, session] of this.#uploadLeases.entries()) {
      if (session.expiresAtMs <= now) {
        this.#uploadLeases.delete(sessionId);
      }
    }
  }

  #getLeasedHashes(now: number): Set<string> {
    this.#pruneExpiredLeases(now);
    const out = new Set<string>();
    for (const session of this.#uploadLeases.values()) {
      for (const h of session.hashes) out.add(h);
    }
    return out;
  }

  async #findBlobOnDisk(sha256: string): Promise<BlobRecord | null> {
    if (!isValidSha256Hex(sha256)) return null;
    for (const ext of ['png', 'webp'] as const) {
      const candidate = join(this.blobsDir, `${sha256}.${ext}`);
      try {
        const info = await stat(candidate);
        if (!info.isFile()) continue;
        return {
          sha256,
          ext,
          path: candidate,
          contentType: ext === 'png' ? 'image/png' : 'image/webp',
          bytes: info.size,
          mtimeMs: info.mtimeMs,
        };
      } catch {
        // try next extension
      }
    }
    return null;
  }

  async hasBlob(sha256: string): Promise<boolean> {
    return (await this.#findBlobOnDisk(sha256)) !== null;
  }

  async readBlob(sha256: string): Promise<{
    readonly bytes: Uint8Array;
    readonly contentType: 'image/png' | 'image/webp';
    readonly ext: 'png' | 'webp';
  } | null> {
    if (!isValidSha256Hex(sha256)) {
      throw new EvalStagingError(
        400,
        'invalid_sha256',
        'SHA-256 hash must be 64 lowercase hex characters.',
      );
    }
    const found = await this.#findBlobOnDisk(sha256);
    if (!found) return null;
    const realRoot = await realpath(this.runtimeDir);
    const realPath = await realpath(found.path);
    if (!realPath.startsWith(`${realRoot}${sep}`)) {
      throw new EvalStagingError(400, 'path_escape', 'Blob symlink escapes runtime directory.');
    }
    const buf = await readFile(realPath);
    return {
      bytes: new Uint8Array(buf),
      contentType: found.contentType,
      ext: found.ext,
    };
  }

  async preflight(items: readonly StagingPreflightItem[]): Promise<StagingPreflightResponse> {
    await this.ensureDirs();
    const now = this.#nowMs();
    this.#pruneExpiredLeases(now);
    const uploadSessionId = `up_${randomUUID()}`;
    const expiresAtMs = now + UPLOAD_LEASE_MS;
    const leased = new Set<string>();
    const missingHashes: string[] = [];

    for (const item of items) {
      if (!isValidSha256Hex(item.sha256)) {
        throw new EvalStagingError(400, 'invalid_sha256', `Invalid SHA-256 digest: ${item.sha256}`);
      }
      const existing = await this.#findBlobOnDisk(item.sha256);
      const expectedExt = extForRole(item.role);
      if (existing && existing.ext === expectedExt) {
        leased.add(item.sha256);
      } else {
        missingHashes.push(item.sha256);
        leased.add(item.sha256);
      }
    }

    this.#uploadLeases.set(uploadSessionId, {
      sessionId: uploadSessionId,
      hashes: leased,
      expiresAtMs,
    });

    return {
      uploadSessionId,
      missingHashes: Array.from(new Set(missingHashes)),
      leaseExpiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  async putBlob(
    sha256: string,
    role: EvalStagedBlobRole,
    bytes: Uint8Array,
    uploadSessionId?: string,
  ): Promise<{ readonly sha256: string; readonly bytes: number; readonly leaseExpiresAt: string }> {
    if (!isValidSha256Hex(sha256)) {
      throw new EvalStagingError(
        400,
        'invalid_sha256',
        'SHA-256 hash must be 64 lowercase hex characters.',
      );
    }
    const actualHash = sha256Hex(bytes);
    if (actualHash !== sha256) {
      throw new EvalStagingError(
        422,
        'sha256_mismatch',
        `Uploaded bytes SHA-256 (${actualHash}) does not match path hash (${sha256}).`,
      );
    }

    if (role === 'measure_png8') {
      const check = inspectPng8Header(bytes, 1024);
      if (!check.valid) {
        throw new EvalStagingError(
          415,
          'unsupported_image_format',
          check.reason ?? 'Expected normalized 8-bit non-interlaced PNG (<= 1024px).',
        );
      }
    } else if (!isWebpMagicBytes(bytes)) {
      throw new EvalStagingError(
        415,
        'unsupported_image_format',
        `Expected image/webp payload for role "${role}".`,
      );
    }

    const ext = extForRole(role);
    const targetPath = await this.#assertContained(join(this.blobsDir, `${sha256}.${ext}`));
    await writeAtomicMode0600(targetPath, bytes);

    const now = this.#nowMs();
    this.#pruneExpiredLeases(now);
    const expiresAtMs = now + UPLOAD_LEASE_MS;
    if (uploadSessionId) {
      const session = this.#uploadLeases.get(uploadSessionId) ?? {
        sessionId: uploadSessionId,
        hashes: new Set<string>(),
        expiresAtMs,
      };
      session.hashes.add(sha256);
      session.expiresAtMs = expiresAtMs;
      this.#uploadLeases.set(uploadSessionId, session);
    }

    return {
      sha256,
      bytes: bytes.byteLength,
      leaseExpiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  releaseUploadSession(uploadSessionId?: string): void {
    if (!uploadSessionId) return;
    this.#uploadLeases.delete(uploadSessionId);
  }

  async findMissingHashes(hashes: readonly string[]): Promise<string[]> {
    const missing: string[] = [];
    for (const h of new Set(hashes)) {
      if (!isValidSha256Hex(h)) {
        missing.push(h);
        continue;
      }
      const found = await this.#findBlobOnDisk(h);
      if (!found) missing.push(h);
    }
    return missing;
  }

  async saveRunInputBundle(bundle: EvalRunInputBundle): Promise<void> {
    const targetPath = await this.#assertContained(
      join(this.runInputsDir, `${sanitizeRunIdFile(bundle.runId)}.json`),
    );
    await writeAtomicMode0600(targetPath, `${JSON.stringify(bundle, null, 2)}\n`);
  }

  async readRunInputBundle(runId: string): Promise<EvalRunInputBundle | null> {
    try {
      const targetPath = await this.#assertContained(
        join(this.runInputsDir, `${sanitizeRunIdFile(runId)}.json`),
      );
      const raw = await readFile(targetPath, 'utf8');
      const parsed = JSON.parse(raw) as EvalRunInputBundle;
      return parsed?.runId ? parsed : null;
    } catch {
      return null;
    }
  }

  async deleteRunInputBundle(runId: string): Promise<void> {
    try {
      const targetPath = await this.#assertContained(
        join(this.runInputsDir, `${sanitizeRunIdFile(runId)}.json`),
      );
      await unlink(targetPath);
    } catch {
      // ignore missing
    }
  }

  async listAllRunInputBundles(): Promise<EvalRunInputBundle[]> {
    await this.ensureDirs();
    const out: EvalRunInputBundle[] = [];
    try {
      const files = await readdir(this.runInputsDir);
      for (const file of files) {
        if (!file.endsWith('.json')) continue;
        try {
          const raw = await readFile(join(this.runInputsDir, file), 'utf8');
          const parsed = JSON.parse(raw) as EvalRunInputBundle;
          if (parsed?.runId) out.push(parsed);
        } catch {
          // ignore corrupt bundle
        }
      }
    } catch {
      // directory missing
    }
    return out;
  }

  async computeRunInputsState(
    run: EvalRunRecord,
    hasActiveJob: boolean,
  ): Promise<{
    readonly inputsState: EvalRunInputsState;
    readonly inputsExpiresAt?: string;
    readonly missingInputHashes?: readonly string[];
  }> {
    const bundle = await this.readRunInputBundle(run.runId);
    if (
      !bundle ||
      (bundle.referencedBlobHashes.length === 0 && bundle.previewBlobHashes.length === 0)
    ) {
      return { inputsState: 'not_required' };
    }
    if (bundle.referencedBlobHashes.length === 0) {
      const missingPreviews = await this.findMissingHashes(bundle.previewBlobHashes);
      return missingPreviews.length === 0
        ? { inputsState: 'preview_only' }
        : { inputsState: 'expired', missingInputHashes: missingPreviews };
    }
    const missingHeavy = await this.findMissingHashes(bundle.referencedBlobHashes);
    const hasErrors = run.trials.some((t) => isExecutionErrorTrialStatus(t.status));
    const completedAtMs = Date.parse(run.completedAt ?? run.startedAt);
    const expiresAtMs = Number.isFinite(completedAtMs)
      ? completedAtMs + ERROR_RETRY_TTL_MS
      : this.#nowMs() + ERROR_RETRY_TTL_MS;

    if (hasActiveJob || (hasErrors && this.#nowMs() <= expiresAtMs)) {
      if (missingHeavy.length === 0) {
        return {
          inputsState: 'pinned',
          ...(!hasActiveJob ? { inputsExpiresAt: new Date(expiresAtMs).toISOString() } : {}),
        };
      }
      return { inputsState: 'expired', missingInputHashes: missingHeavy };
    }
    if (missingHeavy.length === 0) {
      return { inputsState: 'pinned' };
    }
    if (bundle.previewBlobHashes.length > 0) {
      const missingPreviews = await this.findMissingHashes(bundle.previewBlobHashes);
      if (missingPreviews.length === 0) {
        return { inputsState: 'preview_only' };
      }
    }
    return { inputsState: 'expired', missingInputHashes: missingHeavy };
  }

  async #listAllBlobs(): Promise<Map<string, BlobRecord>> {
    await this.ensureDirs();
    const map = new Map<string, BlobRecord>();
    try {
      const files = await readdir(this.blobsDir);
      for (const file of files) {
        const match = /^([0-9a-f]{64})\.(png|webp)$/.exec(file);
        if (!match) continue;
        const sha256 = match[1]!;
        const ext = match[2]! as 'png' | 'webp';
        const fullPath = join(this.blobsDir, file);
        try {
          const info = await stat(fullPath);
          if (!info.isFile()) continue;
          map.set(sha256, {
            sha256,
            ext,
            path: fullPath,
            contentType: ext === 'png' ? 'image/png' : 'image/webp',
            bytes: info.size,
            mtimeMs: info.mtimeMs,
          });
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
    return map;
  }

  /**
   * Role-split stateless mark-and-sweep garbage collector.
   *
   * - Sweeps `run-inputs/<runId>.json` for runs absent from both `nonTerminalRunIds` and `indexedRunsById`.
   * - Marks `referencedBlobHashes` (`measure_png8`, `compare_webp512`) live iff active job OR execution error within 24h TTL,
   *   enforcing `MAX_STAGING_BYTES` by evicting oldest completed error-retained runs first.
   * - Marks `previewBlobHashes` (`vision_webp1024`) live while in `indexedRunsById`, enforcing `MAX_PREVIEW_CACHE_BYTES`.
   * - Protects any hash held by an active `uploadSessionId` lease.
   */
  async sweepUnreferencedBlobs(
    nonTerminalRunIds: ReadonlySet<string>,
    indexedRunsById: ReadonlyMap<string, EvalRunRecord>,
  ): Promise<{
    readonly unlinkedBlobs: number;
    readonly unlinkedBytes: number;
    readonly removedBundles: number;
  }> {
    const now = this.#nowMs();
    const leasedHashes = this.#getLeasedHashes(now);
    const bundles = await this.listAllRunInputBundles();
    const blobs = await this.#listAllBlobs();

    let removedBundles = 0;
    const liveBundles: EvalRunInputBundle[] = [];
    for (const bundle of bundles) {
      if (!nonTerminalRunIds.has(bundle.runId) && !indexedRunsById.has(bundle.runId)) {
        await this.deleteRunInputBundle(bundle.runId);
        removedBundles += 1;
      } else {
        liveBundles.push(bundle);
      }
    }

    const pinnedHeavy = new Set<string>();
    const errorRetainedRuns: Array<{ bundle: EvalRunInputBundle; completedAtMs: number }> = [];

    for (const bundle of liveBundles) {
      if (nonTerminalRunIds.has(bundle.runId)) {
        for (const h of bundle.referencedBlobHashes) pinnedHeavy.add(h);
        continue;
      }
      const run = indexedRunsById.get(bundle.runId);
      if (!run) continue;
      const hasExecutionErrors = run.trials.some((t) => isExecutionErrorTrialStatus(t.status));
      if (!hasExecutionErrors) continue;
      const completedAtMs = Date.parse(run.completedAt ?? run.startedAt);
      if (!Number.isFinite(completedAtMs) || now - completedAtMs > ERROR_RETRY_TTL_MS) continue;
      errorRetainedRuns.push({ bundle, completedAtMs });
    }

    // Newest error-retained runs get priority inside MAX_STAGING_BYTES
    errorRetainedRuns.sort((a, b) => b.completedAtMs - a.completedAtMs);
    let heavyBytes = 0;
    for (const h of pinnedHeavy) {
      heavyBytes += blobs.get(h)?.bytes ?? 0;
    }
    for (const entry of errorRetainedRuns) {
      let addedBytes = 0;
      const newHashes: string[] = [];
      for (const h of entry.bundle.referencedBlobHashes) {
        if (pinnedHeavy.has(h)) continue;
        const b = blobs.get(h);
        if (b) {
          addedBytes += b.bytes;
          newHashes.push(h);
        }
      }
      if (heavyBytes + addedBytes <= MAX_STAGING_BYTES) {
        for (const h of newHashes) pinnedHeavy.add(h);
        heavyBytes += addedBytes;
      }
    }

    // Compact preview retention for dropped fixtures (newest indexed runs first)
    const previewRuns = liveBundles
      .map((bundle) => {
        const run = indexedRunsById.get(bundle.runId);
        const ts = Date.parse(run?.completedAt ?? run?.startedAt ?? bundle.createdAt);
        return { bundle, ts: Number.isFinite(ts) ? ts : 0 };
      })
      .sort((a, b) => b.ts - a.ts);

    const pinnedPreviews = new Set<string>();
    let previewBytes = 0;
    for (const entry of previewRuns) {
      if (nonTerminalRunIds.has(entry.bundle.runId)) {
        for (const h of entry.bundle.previewBlobHashes) {
          if (!pinnedPreviews.has(h)) {
            pinnedPreviews.add(h);
            previewBytes += blobs.get(h)?.bytes ?? 0;
          }
        }
        continue;
      }
      let added = 0;
      const newHashes: string[] = [];
      for (const h of entry.bundle.previewBlobHashes) {
        if (pinnedPreviews.has(h) || pinnedHeavy.has(h)) continue;
        const b = blobs.get(h);
        if (b) {
          added += b.bytes;
          newHashes.push(h);
        }
      }
      if (previewBytes + added <= MAX_PREVIEW_CACHE_BYTES) {
        for (const h of newHashes) pinnedPreviews.add(h);
        previewBytes += added;
      }
    }

    let unlinkedBlobs = 0;
    let unlinkedBytes = 0;
    for (const [sha256, record] of blobs.entries()) {
      if (pinnedHeavy.has(sha256) || pinnedPreviews.has(sha256) || leasedHashes.has(sha256)) {
        continue;
      }
      try {
        await unlink(record.path);
        unlinkedBlobs += 1;
        unlinkedBytes += record.bytes;
      } catch {
        // ignore race
      }
    }

    return { unlinkedBlobs, unlinkedBytes, removedBundles };
  }

  async getStatusSummary(
    nonTerminalRunIds: ReadonlySet<string>,
    indexedRunsById: ReadonlyMap<string, EvalRunRecord>,
    derivedCacheBytes = 0,
  ): Promise<EvalStagingStatusSummary> {
    const now = this.#nowMs();
    this.#pruneExpiredLeases(now);
    const blobs = await this.#listAllBlobs();
    const bundles = await this.listAllRunInputBundles();

    const heavySet = new Set<string>();
    const previewSet = new Set<string>();
    for (const bundle of bundles) {
      const run = indexedRunsById.get(bundle.runId);
      const isPinned =
        nonTerminalRunIds.has(bundle.runId) ||
        Boolean(
          run &&
            run.trials.some((t) => isExecutionErrorTrialStatus(t.status)) &&
            now - Date.parse(run.completedAt ?? run.startedAt) <= ERROR_RETRY_TTL_MS,
        );
      if (isPinned) {
        for (const h of bundle.referencedBlobHashes) heavySet.add(h);
      }
      if (nonTerminalRunIds.has(bundle.runId) || indexedRunsById.has(bundle.runId)) {
        for (const h of bundle.previewBlobHashes) previewSet.add(h);
      }
    }

    let totalBytes = 0;
    let pinnedBlobs = 0;
    let pinnedBytes = 0;
    let previewBlobs = 0;
    let previewBytes = 0;
    for (const [sha256, rec] of blobs.entries()) {
      totalBytes += rec.bytes;
      if (heavySet.has(sha256)) {
        pinnedBlobs += 1;
        pinnedBytes += rec.bytes;
      } else if (previewSet.has(sha256)) {
        previewBlobs += 1;
        previewBytes += rec.bytes;
      }
    }

    return {
      totalBlobs: blobs.size,
      totalBytes,
      pinnedBlobs,
      pinnedBytes,
      previewBlobs,
      previewBytes,
      activeUploadSessions: this.#uploadLeases.size,
      derivedCacheBytes,
      maxStagingBytes: MAX_STAGING_BYTES,
      maxPreviewCacheBytes: MAX_PREVIEW_CACHE_BYTES,
    };
  }
}
