/**
 * Synchronous JSON-only completed-output persistence for `VisionQueueManager`.
 *
 * Persists only small unacknowledged `outputs/<jobId>.json` envelopes under
 * `os.tmpdir()/ideogram-vision-queue/<workspaceHash>/outputs` (`mode: 0o700`) so
 * completed results survive Vite dev restarts without staging raw binary image
 * inputs in `/tmp` or breaking `VisionQueueManager`'s synchronous method signatures.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { VisionJobResponseEnvelope, VisionQueuedJobSummary } from '../schema/harvest-types.js';

const SAFE_JOB_ID_PATTERN = /^[a-zA-Z0-9_-]{8,80}$/;

export function isSafeVisionJobId(jobId: string): boolean {
  return SAFE_JOB_ID_PATTERN.test(jobId);
}

export function computeVisionWorkspaceHash(cwd = process.cwd()): string {
  return createHash('sha256').update(cwd).digest('hex').slice(0, 12);
}

export function resolveDefaultVisionStagingDir(cwd = process.cwd()): string {
  const envOverride = process.env.IDEOGRAM_VISION_STAGING_DIR?.trim();
  if (envOverride) {
    return resolve(envOverride);
  }
  return resolve(tmpdir(), 'ideogram-vision-queue', computeVisionWorkspaceHash(cwd));
}

export interface VisionQueueOutputJournalOptions {
  readonly stagingDir?: string;
}

export class VisionQueueOutputJournal {
  readonly stagingDir: string;
  readonly outputsDir: string;

  constructor(options?: VisionQueueOutputJournalOptions) {
    this.stagingDir = resolve(options?.stagingDir ?? resolveDefaultVisionStagingDir());
    this.outputsDir = join(this.stagingDir, 'outputs');
    this.#ensureDirs();
  }

  #ensureDirs(): void {
    mkdirSync(this.stagingDir, { recursive: true, mode: 0o700 });
    mkdirSync(this.outputsDir, { recursive: true, mode: 0o700 });
  }

  #resolveOutputPath(jobId: string): string | null {
    if (!isSafeVisionJobId(jobId)) return null;
    const candidate = resolve(this.outputsDir, `${jobId}.json`);
    if (!candidate.startsWith(`${this.outputsDir}/`) && candidate !== this.outputsDir) {
      return null;
    }
    return candidate;
  }

  writeJobOutputAtomic(jobId: string, envelope: VisionJobResponseEnvelope): boolean {
    const targetPath = this.#resolveOutputPath(jobId);
    if (!targetPath) return false;
    this.#ensureDirs();
    const tmpPath = join(this.outputsDir, `${jobId}.${randomUUID()}.tmp`);
    const payload = JSON.stringify(envelope);
    try {
      writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
      renameSync(tmpPath, targetPath);
      return true;
    } catch {
      try {
        unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure for temp file
      }
      return false;
    }
  }

  readJobOutput(jobId: string): VisionJobResponseEnvelope | null {
    const targetPath = this.#resolveOutputPath(jobId);
    if (!targetPath) return null;
    try {
      const raw = readFileSync(targetPath, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object') return null;
      const record = parsed as Partial<VisionJobResponseEnvelope>;
      if (!record.summary || typeof record.summary.jobId !== 'string') return null;
      return record as VisionJobResponseEnvelope;
    } catch {
      return null;
    }
  }

  removeJobOutput(jobId: string): boolean {
    const targetPath = this.#resolveOutputPath(jobId);
    if (!targetPath) return false;
    try {
      unlinkSync(targetPath);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Scans `outputs/*.json`, deletes expired (`> ttlMs`), stray `.tmp`, or corrupt JSON files,
   * and returns valid unacknowledged `VisionQueuedJobSummary` records sorted oldest-first.
   */
  loadAndSweepOutputs(ttlMs: number, nowMs = Date.now()): VisionQueuedJobSummary[] {
    this.#ensureDirs();
    let entries: string[];
    try {
      entries = readdirSync(this.outputsDir);
    } catch {
      return [];
    }

    const recovered: VisionQueuedJobSummary[] = [];

    for (const filename of entries) {
      const fullPath = join(this.outputsDir, filename);

      // Remove abandoned temp files from interrupted writes
      if (filename.endsWith('.tmp')) {
        try {
          unlinkSync(fullPath);
        } catch {
          // Ignore unlink failure
        }
        continue;
      }

      if (!filename.endsWith('.json')) continue;
      const jobId = filename.slice(0, -'.json'.length);
      if (!isSafeVisionJobId(jobId)) {
        try {
          unlinkSync(fullPath);
        } catch {
          // Ignore unlink failure
        }
        continue;
      }

      const envelope = this.readJobOutput(jobId);
      if (!envelope) {
        try {
          unlinkSync(fullPath);
        } catch {
          // Ignore corrupt cleanup failure
        }
        continue;
      }

      let completedAtMs = envelope.summary.completedAt
        ? Date.parse(envelope.summary.completedAt)
        : 0;
      if (!Number.isFinite(completedAtMs) || completedAtMs <= 0) {
        try {
          completedAtMs = statSync(fullPath).mtimeMs;
        } catch {
          completedAtMs = 0;
        }
      }

      if (completedAtMs > 0 && nowMs - completedAtMs > ttlMs) {
        try {
          unlinkSync(fullPath);
        } catch {
          // Ignore expiry unlink failure
        }
        continue;
      }

      recovered.push(envelope.summary);
    }

    recovered.sort((a, b) => {
      const ta = a.completedAt ? Date.parse(a.completedAt) : Date.parse(a.enqueuedAt);
      const tb = b.completedAt ? Date.parse(b.completedAt) : Date.parse(b.enqueuedAt);
      return ta - tb;
    });

    return recovered;
  }
}
