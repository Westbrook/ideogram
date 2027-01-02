/**
 * Shared isomorphic types and ceiling constants for the local `/evals` durable FIFO job queue,
 * 3-phase SHA-256 input staging store, and multiplexed SSE event stream.
 *
 * Zero DOM, `node:*`, `Signal`, or `fetch` dependencies.
 */
import type {
  HarvestEvalFixtureEntry,
  MultiRefManifestCase,
  ReferenceFidelityManifestCase,
  Stage0PixelReport,
} from '../schema/harvest-types.js';
import type {
  EvalRunConfig,
  EvalRunInputsState,
  EvalRunRecord,
  EvalSuccessCriteria,
  EvalSuiteSpec,
  EvalTrackKind,
  EvalTrialRecord,
} from '../state/eval-metrics.js';
import type { HarvestClusteringManifestSet } from '../state/harvest-clustering-eval-suite.js';

export const MAX_QUEUED_EVAL_JOBS = 8;
export const MAX_TERMINAL_JOB_HISTORY = 64;
export const UPLOAD_LEASE_MS = 15 * 60_000; // 15 minutes
export const ERROR_RETRY_TTL_MS = 24 * 60 * 60_000; // 24 hours
export const MAX_STAGING_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB
export const MAX_PREVIEW_CACHE_BYTES = 128 * 1024 * 1024; // 128 MiB
export const MAX_STEP_ATTEMPTS = 2;
export const MAX_CONSECUTIVE_STEP_CRASHES = 3;
export const MAX_SSE_SUBSCRIBERS = 16;
export const SSE_REPLAY_RING_SIZE = 512;
export const COMFY_RECOVERY_HISTORY_MAX_ITEMS = 32;

export type EvalJobKind =
  | 'eval-initial-run'
  | 'eval-retry-trials'
  | 'eval-rescore'
  | 'eval-sidecar-pass';

export type EvalJobStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'completed'
  | 'cancelled'
  | 'failed';

export type EvalActiveStepKind = 'trial' | 'shared-derivation' | 'post-run-enrichment';

export interface EvalJobWaveCursor {
  readonly currentWaveIndex: number;
  readonly totalWaves: number;
  readonly waveLabel: string;
  readonly completedStepKeys: readonly string[];
}

export interface EvalActiveStepCheckpoint {
  readonly stepKey: string;
  readonly stepKind: EvalActiveStepKind;
  readonly waveIndex: number;
  readonly affectedTrialIds: readonly string[];
  readonly seed: number;
  readonly runtimeTag: string;
  readonly stepAttemptCount: number;
  readonly startedAt: string;
  readonly serverBootId: string;
  readonly comfyPromptId?: string;
  readonly cleanShutdown?: boolean;
}

export interface EvalQueueJob {
  readonly jobId: string;
  readonly kind: EvalJobKind;
  readonly runId: string;
  readonly trackKind?: EvalTrackKind;
  readonly suiteIds: readonly string[];
  readonly targetTrialIds?: readonly string[];
  readonly forceRender?: boolean;
  readonly status: EvalJobStatus;
  readonly enqueuedAt: string;
  readonly startedAt?: string;
  readonly completedAt?: string;
  readonly pinnedBlobHashes: readonly string[];
  readonly pinnedDerivedCacheKeys: readonly string[];
  readonly cursor: EvalJobWaveCursor;
  readonly waveIntermediates?: Readonly<Record<string, unknown>>;
  readonly activeStep: EvalActiveStepCheckpoint | null;
  readonly submittedComfyPromptIds: readonly string[];
  readonly consecutiveStepCrashes: number;
  readonly pauseRequested?: boolean;
  readonly warning?: string | null;
  readonly error?: string | null;
  readonly rescoreCriteria?: EvalSuccessCriteria;
  readonly sidecarThreshold?: number;
}

export type EvalGpuState =
  | 'idle'
  | 'running'
  | 'yielding_to_interactive'
  | 'yielding_to_comfy'
  | 'waiting_for_vision_queue'
  | 'handoff';

export interface QueueJobSummary {
  readonly jobId: string;
  readonly kind: EvalJobKind;
  readonly runId: string;
  readonly trackKind?: EvalTrackKind;
  readonly suiteIds: readonly string[];
  readonly status: EvalJobStatus;
  readonly queuePosition: number;
  readonly currentWaveIndex: number;
  readonly totalWaves: number;
  readonly waveLabel: string;
  readonly completedSteps: number;
  readonly pauseRequested?: boolean;
  readonly activeRuntimeTag?: string;
  readonly enqueuedAt: string;
  readonly startedAt?: string;
  readonly completedAt?: string;
  readonly error?: string | null;
  readonly warning?: string | null;
}

export type EvalStagedBlobRole = 'measure_png8' | 'vision_webp1024' | 'compare_webp512';

export interface EvalStagedFixtureAsset {
  readonly fixtureId: string;
  readonly diskFixtureId?: string;
  readonly measurePng8Sha256?: string;
  readonly visionWebp1024Sha256?: string;
  readonly compareWebp512BySlot?: Readonly<Record<string, string>>;
  readonly normalizedWidth?: number;
  readonly normalizedHeight?: number;
  readonly stage0Report?: Stage0PixelReport;
}

export interface EvalRunInputBundle {
  readonly version: 1;
  readonly runId: string;
  readonly trackKind: EvalTrackKind;
  readonly suites: readonly EvalSuiteSpec[];
  readonly config: EvalRunConfig;
  readonly criteria: EvalSuccessCriteria;
  readonly modelLabel: string;
  readonly strategyLabels: Readonly<Record<string, string>>;
  readonly promptOverrides?: Readonly<Record<string, string>>;
  readonly customVisionModelId?: string;
  readonly seedsByTrialKey: Readonly<Record<string, number>>;
  readonly referencedBlobHashes: readonly string[];
  readonly previewBlobHashes: readonly string[];
  readonly fixturesById: Readonly<Record<string, EvalStagedFixtureAsset>>;
  readonly harvestFixtures?: readonly HarvestEvalFixtureEntry[];
  readonly referenceCases?: readonly ReferenceFidelityManifestCase[];
  readonly multiRefCases?: readonly MultiRefManifestCase[];
  readonly clusteringSets?: readonly HarvestClusteringManifestSet[];
  readonly deriveOptions?: {
    readonly includeBiRefNet?: boolean;
    readonly rerenderEdit?: boolean;
  };
  readonly createdAt: string;
}

export interface StagingPreflightItem {
  readonly sha256: string;
  readonly role: EvalStagedBlobRole;
  readonly bytes: number;
  readonly normalizedWidth?: number;
  readonly normalizedHeight?: number;
}

export interface StagingPreflightRequest {
  readonly items: readonly StagingPreflightItem[];
}

export interface StagingPreflightResponse {
  readonly uploadSessionId: string;
  readonly missingHashes: readonly string[];
  readonly leaseExpiresAt: string;
}

export interface EvalStagingStatusSummary {
  readonly totalBlobs: number;
  readonly totalBytes: number;
  readonly pinnedBlobs: number;
  readonly pinnedBytes: number;
  readonly previewBlobs: number;
  readonly previewBytes: number;
  readonly activeUploadSessions: number;
  readonly derivedCacheBytes: number;
  readonly maxStagingBytes: number;
  readonly maxPreviewCacheBytes: number;
}

export type EvalCreateJobRequest =
  | {
      readonly kind: 'eval-initial-run';
      readonly uploadSessionId?: string;
      readonly inputBundle: EvalRunInputBundle;
    }
  | {
      readonly kind: 'eval-retry-trials';
      readonly runId: string;
      readonly targetTrialIds?: readonly string[];
      readonly forceRender?: boolean;
      readonly uploadSessionId?: string;
    }
  | {
      readonly kind: 'eval-rescore';
      readonly runId: string;
      readonly criteria?: EvalSuccessCriteria;
    }
  | {
      readonly kind: 'eval-sidecar-pass';
      readonly runId: string;
      readonly sidecarThreshold?: number;
    };

export interface EvalQueueSnapshotResponse {
  readonly seq: number;
  readonly evalQueueSupported: boolean;
  readonly gpuState: EvalGpuState;
  readonly activeRouteTags: readonly string[];
  readonly jobs: readonly QueueJobSummary[];
  readonly stagingSummary: EvalStagingStatusSummary | null;
}

export type EvalQueueSseEvent =
  | {
      readonly seq: number;
      readonly type: 'queue_updated';
      readonly gpuState: EvalGpuState;
      readonly activeRouteTags: readonly string[];
      readonly jobs: readonly QueueJobSummary[];
    }
  | {
      readonly seq: number;
      readonly type: 'job_progress';
      readonly job: QueueJobSummary;
    }
  | {
      readonly seq: number;
      readonly type: 'trial_checkpointed';
      readonly runId: string;
      readonly trial: EvalTrialRecord;
      readonly inputsState?: EvalRunInputsState;
    }
  | {
      readonly seq: number;
      readonly type: 'run_updated';
      readonly run: EvalRunRecord;
    }
  | {
      readonly seq: number;
      readonly type: 'resync_required';
      readonly earliestSeq: number;
      readonly latestSeq: number;
    };

export type ClientSubmissionPhase = 'idle' | 'packaging' | 'uploading';

export function isTerminalEvalJobStatus(status: EvalJobStatus): boolean {
  return status === 'completed' || status === 'cancelled' || status === 'failed';
}

export function isExecutionErrorTrialStatus(status: EvalTrialRecord['status']): boolean {
  return status === 'infra_error' || status === 'error' || status === 'cancelled';
}

export function isValidSha256Hex(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value);
}

export function toQueueJobSummary(job: EvalQueueJob, queuePosition: number): QueueJobSummary {
  return {
    jobId: job.jobId,
    kind: job.kind,
    runId: job.runId,
    ...(job.trackKind ? { trackKind: job.trackKind } : {}),
    suiteIds: job.suiteIds,
    status: job.status,
    queuePosition,
    currentWaveIndex: job.cursor.currentWaveIndex,
    totalWaves: job.cursor.totalWaves,
    waveLabel: job.cursor.waveLabel,
    completedSteps: job.cursor.completedStepKeys.length,
    ...(job.pauseRequested ? { pauseRequested: true } : {}),
    ...(job.activeStep?.runtimeTag ? { activeRuntimeTag: job.activeStep.runtimeTag } : {}),
    enqueuedAt: job.enqueuedAt,
    ...(job.startedAt ? { startedAt: job.startedAt } : {}),
    ...(job.completedAt ? { completedAt: job.completedAt } : {}),
    ...(job.error !== undefined ? { error: job.error } : {}),
    ...(job.warning !== undefined ? { warning: job.warning } : {}),
  };
}
