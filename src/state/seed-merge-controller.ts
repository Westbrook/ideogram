/**
 * Shared SSR-safe signal state machine for Phase 3B LLM-managed seed merges.
 *
 * Uses a single in-flight slot (`AbortController` + `busy` signal) rather than
 * a request queue, guards against stale draft revisions, and never touches
 * browser-only globals at module evaluation time.
 */
import { Signal } from 'signal-polyfill';
import { resolveReferencePlateInfo } from '../harvest/reference-plate-client.js';
import type { IdeogramFormDraft } from '../schema/ideogram-types.js';
import type {
  SeedMergeKind,
  SeedMergePatch,
  SeedMergeResponse,
  SeedMergeTelemetry,
} from '../server/seed-merge-engine.js';
import {
  applySuggestedBboxAdjustmentsToDraft,
  computeDraftFieldDiffs,
  type PromptNormalizationFieldDiff,
  type SuggestedBboxAdjustment,
} from './draft-field-diff.js';
import type { SharedPaletteItem } from './workspace-storage.js';

export type SeedMergePhase = 'idle' | 'proposing' | 'previewing' | 'applying' | 'error';

export interface SeedMergePendingTarget {
  readonly seedId: string;
  readonly kind: SeedMergeKind;
  readonly name: string;
  readonly descriptor: string;
  readonly colorPalette?: readonly string[];
  readonly mode: 'apply' | 'replace';
  readonly previousSeed?: {
    readonly name: string;
    readonly descriptor: string;
    readonly colorPalette?: readonly string[];
  };
  readonly targetElementId?: string;
  /** Optional `/elements` item carrying a Phase 4A.1 ReferenceMultiLatent plate. */
  readonly referencePlateItem?: SharedPaletteItem;
}

export interface SeedMergePreviewState {
  readonly target: SeedMergePendingTarget;
  readonly baseDraft: IdeogramFormDraft;
  readonly baseDraftRevision: number;
  readonly mergedDraft: IdeogramFormDraft;
  readonly patch: SeedMergePatch;
  readonly suggestedBboxAdjustments: readonly SuggestedBboxAdjustment[];
  readonly includeBboxSuggestions: boolean;
  readonly attachReferenceImage: boolean;
  readonly diffs: readonly PromptNormalizationFieldDiff[];
  readonly telemetry: SeedMergeTelemetry;
}

export interface SeedMergeRequestBody {
  readonly draft: IdeogramFormDraft;
  readonly seed: {
    readonly id: string;
    readonly kind: SeedMergeKind;
    readonly name: string;
    readonly descriptor: string;
    readonly colorPalette?: readonly string[];
  };
  readonly mode: 'apply' | 'replace';
  readonly previousSeed?: {
    readonly name: string;
    readonly descriptor: string;
    readonly colorPalette?: readonly string[];
  };
  readonly targetElementId?: string;
  readonly allowBboxSuggestions?: boolean;
}

export type SeedMergeFetchFn = (
  body: SeedMergeRequestBody,
  signal: AbortSignal,
) => Promise<SeedMergeResponse>;

async function defaultFetchSeedMerge(
  body: SeedMergeRequestBody,
  signal: AbortSignal,
): Promise<SeedMergeResponse> {
  const response = await fetch('/api/ollama/merge-seed', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as SeedMergeResponse & {
    error?: string;
    rejectReason?: string;
  };
  if (!response.ok) {
    throw new Error(
      data.error ??
        `Seed merge failed (HTTP ${response.status}${data.rejectReason ? `: ${data.rejectReason}` : ''}).`,
    );
  }
  return data;
}

export class SeedMergeController {
  readonly #phase = new Signal.State<SeedMergePhase>('idle');
  readonly #preview = new Signal.State<SeedMergePreviewState | null>(null);
  readonly #error = new Signal.State<string | null>(null);
  readonly #pendingTarget = new Signal.State<SeedMergePendingTarget | null>(null);
  readonly #fetchMerge: SeedMergeFetchFn;
  readonly #onBusyChange?: (busy: boolean) => void;
  #activeAbort: AbortController | null = null;
  #requestSeq = 0;

  readonly busy = new Signal.Computed<boolean>(() => {
    const p = this.#phase.get();
    return p === 'proposing' || p === 'applying';
  });

  readonly isOpen = new Signal.Computed<boolean>(() => this.#phase.get() !== 'idle');

  constructor(options?: {
    readonly fetchImpl?: SeedMergeFetchFn;
    readonly onBusyChange?: (busy: boolean) => void;
  }) {
    this.#fetchMerge = options?.fetchImpl ?? defaultFetchSeedMerge;
    this.#onBusyChange = options?.onBusyChange;
  }

  get phase(): SeedMergePhase {
    return this.#phase.get();
  }

  get preview(): SeedMergePreviewState | null {
    return this.#preview.get();
  }

  get error(): string | null {
    return this.#error.get();
  }

  get pendingTarget(): SeedMergePendingTarget | null {
    return this.#pendingTarget.get();
  }

  get isBusy(): boolean {
    return this.busy.get();
  }

  #setBusyPhase(phase: SeedMergePhase): void {
    const prevBusy = this.busy.get();
    this.#phase.set(phase);
    const nextBusy = this.busy.get();
    if (prevBusy !== nextBusy) {
      this.#onBusyChange?.(nextBusy);
    }
  }

  async propose(params: {
    readonly target: SeedMergePendingTarget;
    readonly draft: IdeogramFormDraft;
    readonly draftRevision: number;
    readonly allowBboxSuggestions?: boolean;
  }): Promise<SeedMergePreviewState | null> {
    if (this.isBusy) {
      return null;
    }
    this.#activeAbort?.abort();
    const controller = new AbortController();
    this.#activeAbort = controller;
    const seq = ++this.#requestSeq;

    this.#pendingTarget.set(params.target);
    this.#preview.set(null);
    this.#error.set(null);
    this.#setBusyPhase('proposing');

    try {
      const response = await this.#fetchMerge(
        {
          draft: params.draft,
          seed: {
            id: params.target.seedId,
            kind: params.target.kind,
            name: params.target.name,
            descriptor: params.target.descriptor,
            ...(params.target.colorPalette ? { colorPalette: params.target.colorPalette } : {}),
          },
          mode: params.target.mode,
          ...(params.target.previousSeed ? { previousSeed: params.target.previousSeed } : {}),
          ...(params.target.targetElementId
            ? { targetElementId: params.target.targetElementId }
            : {}),
          ...(params.allowBboxSuggestions ? { allowBboxSuggestions: true } : {}),
        },
        controller.signal,
      );

      if (seq !== this.#requestSeq || controller.signal.aborted) {
        return null;
      }

      const suggestions = response.suggestedBboxAdjustments ?? [];
      const diffs = computeDraftFieldDiffs(params.draft, response.mergedDraft, suggestions);
      const plateInfo = params.target.referencePlateItem
        ? resolveReferencePlateInfo(params.target.referencePlateItem)
        : null;
      const previewState: SeedMergePreviewState = {
        target: params.target,
        baseDraft: structuredClone(params.draft),
        baseDraftRevision: params.draftRevision,
        mergedDraft: response.mergedDraft,
        patch: response.patch,
        suggestedBboxAdjustments: suggestions,
        includeBboxSuggestions: false,
        attachReferenceImage: Boolean(plateInfo?.enabled),
        diffs,
        telemetry: response.telemetry,
      };
      this.#preview.set(previewState);
      this.#setBusyPhase('previewing');
      return previewState;
    } catch (error) {
      if (seq !== this.#requestSeq || controller.signal.aborted) {
        this.#setBusyPhase('idle');
        return null;
      }
      this.#error.set(error instanceof Error ? error.message : 'Seed merge failed.');
      this.#setBusyPhase('error');
      return null;
    } finally {
      if (this.#activeAbort === controller) {
        this.#activeAbort = null;
      }
    }
  }

  setIncludeBboxSuggestions(include: boolean): void {
    const current = this.#preview.get();
    if (!current || current.includeBboxSuggestions === include) return;
    this.#preview.set({
      ...current,
      includeBboxSuggestions: include,
    });
  }

  setAttachReferenceImage(attach: boolean): void {
    const current = this.#preview.get();
    if (!current || current.attachReferenceImage === attach) return;
    this.#preview.set({
      ...current,
      attachReferenceImage: attach,
    });
  }

  isStale(currentDraftRevision: number): boolean {
    const current = this.#preview.get();
    if (!current) return false;
    return current.baseDraftRevision !== currentDraftRevision;
  }

  buildAcceptedDraft(): {
    readonly draft: IdeogramFormDraft;
    readonly preview: SeedMergePreviewState;
  } | null {
    const current = this.#preview.get();
    if (!current) return null;
    const base = current.includeBboxSuggestions
      ? applySuggestedBboxAdjustmentsToDraft(current.mergedDraft, current.suggestedBboxAdjustments)
      : current.mergedDraft;
    const draft: IdeogramFormDraft =
      current.attachReferenceImage && current.target.referencePlateItem
        ? { ...base, operation: 'remix' }
        : base;
    return { draft, preview: current };
  }

  markApplied(): void {
    this.#activeAbort = null;
    this.#preview.set(null);
    this.#pendingTarget.set(null);
    this.#error.set(null);
    this.#setBusyPhase('idle');
  }

  cancel(): void {
    this.#requestSeq += 1;
    this.#activeAbort?.abort();
    this.#activeAbort = null;
    this.#preview.set(null);
    this.#pendingTarget.set(null);
    this.#error.set(null);
    this.#setBusyPhase('idle');
  }
}
