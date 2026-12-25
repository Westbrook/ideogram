/**
 * Pure consumer discovery, applied-seed ledger helpers, deterministic in-place
 * re-apply logic, and staged propagation commit helpers for Phase 3B.
 *
 * Strictly excludes immutable `StoredGenerationRecord` history.
 * Zero browser-only globals at module evaluation time.
 */
import {
  extractAssetDescriptorText,
  isSingletonSceneKind,
  type SharedPaletteKind,
} from '../schema/elements-registry.js';
import type { ElementFormDraft, IdeogramFormDraft } from '../schema/ideogram-types.js';
import type { AbstractFrameMeta, AbstractIdeaRegion } from './abstract-scene-model.js';
import { artboardContentKey } from './board-canvas-merge.js';
import {
  type ActiveCanvasSessionRecord,
  type AppliedSeedLedgerEntry,
  type ArtboardPropagationCasUpdate,
  type BoardArtboardRecord,
  commitSeedPropagationInStorage,
  listMultiBoardCanvases,
  loadActiveCanvasSessionState,
  type SeedPropagationCommitResult,
  type SharedPaletteItem,
} from './workspace-storage.js';

export type MutableConsumerSurface = 'board-artboard' | 'canvas-pro-session';

export interface MutableSeedConsumer {
  readonly consumerKey: string;
  readonly surface: MutableConsumerSurface;
  readonly label: string;
  readonly canvasId?: string;
  readonly canvasName?: string;
  readonly artboardId?: string;
  readonly artboardTitle?: string;
  readonly artboard?: BoardArtboardRecord;
  readonly expectedContentKey?: string;
  readonly session?: ActiveCanvasSessionRecord;
  readonly draft: IdeogramFormDraft;
  readonly ledgerEntry: AppliedSeedLedgerEntry | null;
  readonly isLegacyPaletteOnly: boolean;
  readonly requiresLlmMerge: boolean;
  readonly canReapply: boolean;
  readonly cannotReapplyReason?: string;
}

export type PropagationRowDecision = 'accepted' | 'discarded_to_fork' | 'deferred_stale';

export interface PropagationRowResult {
  readonly consumer: MutableSeedConsumer;
  readonly decision: PropagationRowDecision;
  readonly nextDraft?: IdeogramFormDraft;
  readonly nextAbstractMeta?: AbstractFrameMeta;
}

/**
 * Extracts normalized descriptor + optional hex palette from any `SharedPaletteItem`
 * for `AppliedSeedLedgerEntry` and `POST /api/ollama/merge-seed`.
 */
export function extractSeedMergePayload(item: SharedPaletteItem): {
  readonly name: string;
  readonly descriptor: string;
  readonly colorPalette?: readonly string[];
} {
  const descriptor = extractAssetDescriptorText(item) || item.name;
  let colorPalette: readonly string[] | undefined;
  switch (item.kind) {
    case 'location':
      colorPalette = item.palette && item.palette.length > 0 ? item.palette : undefined;
      break;
    case 'color-palette':
      colorPalette = item.colors.length > 0 ? item.colors : undefined;
      break;
    case 'style':
      colorPalette = item.colorPalette.length > 0 ? item.colorPalette : undefined;
      break;
    case 'element':
    case 'character':
    case 'costume':
      colorPalette = item.element.colorPalette.length > 0 ? item.element.colorPalette : undefined;
      break;
    default:
      colorPalette = undefined;
  }
  return {
    name: item.name,
    descriptor,
    ...(colorPalette ? { colorPalette } : {}),
  };
}

/**
 * Upserts an `AppliedSeedLedgerEntry` and updates `paletteItemIds`:
 * - Singleton kinds (`location`, `time_of_day`, `season`, `composition`, `background`, `style`, `color-palette`):
 *   replaces any prior entry of the same `kind` and removes its superseded `seedId` from `paletteItemIds`.
 * - Multi-instance kinds (`element`, `character`, `costume`): keyed by `(seedId, mode, targetElementId)`.
 */
export function upsertAppliedSeedLedger(
  existingLedger: readonly AppliedSeedLedgerEntry[] | undefined,
  existingPaletteItemIds: readonly string[] | undefined,
  nextEntry: AppliedSeedLedgerEntry,
): {
  readonly appliedSeeds: readonly AppliedSeedLedgerEntry[];
  readonly paletteItemIds: readonly string[];
} {
  const currentLedger = existingLedger ?? [];
  const currentIds = new Set(existingPaletteItemIds ?? []);

  let nextLedger: AppliedSeedLedgerEntry[];
  if (isSingletonSceneKind(nextEntry.kind)) {
    for (const entry of currentLedger) {
      if (entry.kind === nextEntry.kind && entry.seedId !== nextEntry.seedId) {
        currentIds.delete(entry.seedId);
      }
    }
    const filtered = currentLedger.filter((entry) => entry.kind !== nextEntry.kind);
    nextLedger = [...filtered, nextEntry];
  } else {
    const filtered = currentLedger.filter(
      (entry) =>
        !(
          entry.seedId === nextEntry.seedId &&
          entry.mode === nextEntry.mode &&
          (entry.targetElementId ?? '') === (nextEntry.targetElementId ?? '')
        ),
    );
    nextLedger = [...filtered, nextEntry];
  }

  currentIds.add(nextEntry.seedId);
  return {
    appliedSeeds: nextLedger,
    paletteItemIds: [...currentIds],
  };
}

/**
 * Returns the previous singleton ledger entry of `kind` (if present), used as
 * `previousSeed` when applying a new scene-modifier seed of the same kind.
 */
export function findPreviousSingletonEntry(
  existingLedger: readonly AppliedSeedLedgerEntry[] | undefined,
  kind: SharedPaletteKind,
): AppliedSeedLedgerEntry | null {
  if (!isSingletonSceneKind(kind) || !existingLedger) return null;
  return existingLedger.find((e) => e.kind === kind) ?? null;
}

/**
 * Candidate character-element picker rule for dual-mode `costume` `"Apply to character"`:
 * - All `type === 'obj'` elements are eligible targets.
 * - Elements linked to `kind === 'character'` in `appliedSeeds` or `AbstractIdeaRegion.kind === 'subject'`
 *   are prioritized and badged.
 * - Auto-target without opening a picker ONLY when exactly 1 explicitly character/subject-linked element exists.
 */
export interface CharacterTargetCandidate {
  readonly element: ElementFormDraft;
  readonly isExplicitCharacter: boolean;
  readonly label: string;
}

export function listCharacterTargetCandidates(params: {
  readonly draft: IdeogramFormDraft;
  readonly appliedSeeds?: readonly AppliedSeedLedgerEntry[];
  readonly abstractIdeas?: readonly AbstractIdeaRegion[];
}): {
  readonly candidates: readonly CharacterTargetCandidate[];
  readonly autoTargetElementId: string | null;
} {
  const charIds = new Set<string>();
  for (const entry of params.appliedSeeds ?? []) {
    if (entry.kind === 'character' && entry.targetElementId) {
      charIds.add(entry.targetElementId);
    }
  }
  for (const idea of params.abstractIdeas ?? []) {
    if (idea.kind === 'subject' && idea.id) {
      charIds.add(idea.id);
    }
  }

  const objElements = params.draft.caption.elements.filter((el) => el.type === 'obj');
  const candidates: CharacterTargetCandidate[] = objElements.map((el, idx) => {
    const isExplicitCharacter = charIds.has(el.id);
    const shortDesc = (el.desc || `Object ${idx + 1}`).trim();
    const label = shortDesc.length > 52 ? `${shortDesc.slice(0, 51)}…` : shortDesc;
    return { element: el, isExplicitCharacter, label };
  });

  candidates.sort((a, b) => Number(b.isExplicitCharacter) - Number(a.isExplicitCharacter));
  const explicitChars = candidates.filter((c) => c.isExplicitCharacter);
  const autoTargetElementId =
    explicitChars.length === 1 ? (explicitChars[0]?.element.id ?? null) : null;

  return { candidates, autoTargetElementId };
}

/**
 * Applies a deterministic `SharedPaletteItem` update in place onto `draft`
 * (used when propagating deterministic kinds without Ollama).
 */
export function reapplyDeterministicSeedToDraft(
  draft: IdeogramFormDraft,
  item: SharedPaletteItem,
  targetElementId?: string,
): { readonly draft: IdeogramFormDraft; readonly updated: boolean } {
  switch (item.kind) {
    case 'color-palette':
      return {
        draft: {
          ...draft,
          caption: {
            ...draft.caption,
            colorPalette: [...item.colors],
          },
        },
        updated: true,
      };
    case 'style':
      return {
        draft: {
          ...draft,
          caption: {
            ...draft.caption,
            styleEnabled: true,
            styleBranch: item.styleBranch,
            aesthetics: item.aesthetics,
            lighting: item.lighting,
            photo: item.photo,
            medium: item.medium,
            artStyle: item.artStyle,
            colorPalette: [...item.colorPalette],
          },
        },
        updated: true,
      };
    case 'background':
      return {
        draft: {
          ...draft,
          caption: {
            ...draft.caption,
            background: item.background,
          },
        },
        updated: true,
      };
    case 'element':
    case 'character':
    case 'costume': {
      const idx = targetElementId
        ? draft.caption.elements.findIndex((el) => el.id === targetElementId)
        : -1;
      if (idx < 0) return { draft, updated: false };
      const existing = draft.caption.elements[idx];
      if (!existing) return { draft, updated: false };
      const nextElements = [...draft.caption.elements];
      nextElements[idx] = {
        ...existing,
        desc: item.element.desc || ('descriptor' in item ? item.descriptor : existing.desc),
        text: item.element.text || existing.text,
        colorPalette:
          item.element.colorPalette.length > 0
            ? [...item.element.colorPalette]
            : existing.colorPalette,
        sourcePaletteItemId: item.id,
      };
      return {
        draft: {
          ...draft,
          caption: {
            ...draft.caption,
            elements: nextElements,
          },
        },
        updated: true,
      };
    }
    default:
      return { draft, updated: false };
  }
}

/**
 * Preserves `/canvas-pro`'s `AbstractFrameMeta` across seed merges (since `AbstractScene`
 * derives directly from `IdeogramFormDraft` on load/save).
 */
export function projectDraftMergeToAbstractMeta(
  abstractMeta: AbstractFrameMeta | undefined,
  mergedDraft: IdeogramFormDraft,
): AbstractFrameMeta | undefined {
  if (!abstractMeta) return undefined;
  if (!abstractMeta.mutedIdeas || abstractMeta.mutedIdeas.length === 0) return abstractMeta;
  const elementsById = new Map(mergedDraft.caption.elements.map((el) => [el.id, el]));
  const nextMutedIdeas = abstractMeta.mutedIdeas.map((idea) => {
    const matched = elementsById.get(idea.id);
    if (!matched) return idea;
    return {
      ...idea,
      description: matched.desc || idea.description,
    };
  });
  return {
    ...abstractMeta,
    mutedIdeas: nextMutedIdeas,
  };
}

function classifyConsumer(
  base: Omit<MutableSeedConsumer, 'requiresLlmMerge' | 'canReapply' | 'cannotReapplyReason'>,
  seedKind: SharedPaletteKind,
): MutableSeedConsumer {
  const mode =
    base.ledgerEntry?.mode ??
    (seedKind === 'element' || seedKind === 'character' ? 'element' : 'modifier');
  const isLlmKind =
    seedKind === 'location' ||
    seedKind === 'composition' ||
    seedKind === 'time_of_day' ||
    seedKind === 'season' ||
    (seedKind === 'costume' && mode === 'modifier');

  if (isLlmKind) {
    if (seedKind === 'costume' && base.isLegacyPaletteOnly && !base.ledgerEntry?.targetElementId) {
      return {
        ...base,
        requiresLlmMerge: true,
        canReapply: false,
        cannotReapplyReason: 'Legacy reference lacks target character element — fork only.',
      };
    }
    return { ...base, requiresLlmMerge: true, canReapply: true };
  }

  // Deterministic element/character/costume-element requires targetElementId to update in place.
  if (seedKind === 'element' || seedKind === 'character' || seedKind === 'costume') {
    const targetId = base.ledgerEntry?.targetElementId;
    const exists = targetId ? base.draft.caption.elements.some((el) => el.id === targetId) : false;
    if (!targetId || !exists) {
      return {
        ...base,
        requiresLlmMerge: false,
        canReapply: false,
        cannotReapplyReason: targetId
          ? 'Linked element was removed from this artboard — fork only.'
          : 'Legacy reference lacks element link — fork only.',
      };
    }
  }
  return { ...base, requiresLlmMerge: false, canReapply: true };
}

/**
 * Finds all mutable consumers (`multi_canvases` artboards and `/canvas-pro` active session)
 * referencing `seedId`. Strictly excludes immutable `StoredGenerationRecord` history.
 */
export async function findMutableSeedConsumers(
  seedId: string,
  seedKind: SharedPaletteKind,
): Promise<readonly MutableSeedConsumer[]> {
  const consumers: MutableSeedConsumer[] = [];
  const canvases = await listMultiBoardCanvases();

  for (const canvas of canvases) {
    for (const ab of canvas.artboards) {
      const ledgerEntry = ab.appliedSeeds?.find((e) => e.seedId === seedId) ?? null;
      const hasPaletteRef =
        ab.paletteItemIds.includes(seedId) ||
        Boolean(ab.draft.caption.paletteItemIds?.includes(seedId));
      if (!ledgerEntry && !hasPaletteRef) continue;

      consumers.push(
        classifyConsumer(
          {
            consumerKey: `board:${canvas.id}~${ab.id}`,
            surface: 'board-artboard',
            label: `${canvas.name} / ${ab.title}`,
            canvasId: canvas.id,
            canvasName: canvas.name,
            artboardId: ab.id,
            artboardTitle: ab.title,
            artboard: ab,
            expectedContentKey: artboardContentKey(ab),
            draft: ab.draft,
            ledgerEntry,
            isLegacyPaletteOnly: !ledgerEntry,
          },
          seedKind,
        ),
      );
    }
  }

  const sessionRes = loadActiveCanvasSessionState();
  if (sessionRes.status === 'valid') {
    const session = sessionRes.session;
    const ledgerEntry = session.appliedSeeds?.find((e) => e.seedId === seedId) ?? null;
    const hasPaletteRef = Boolean(session.draft.caption.paletteItemIds?.includes(seedId));
    if (ledgerEntry || hasPaletteRef) {
      consumers.push(
        classifyConsumer(
          {
            consumerKey: 'session:canvas-pro',
            surface: 'canvas-pro-session',
            label: 'Canvas Pro (active session)',
            session,
            draft: session.draft,
            ledgerEntry,
            isLegacyPaletteOnly: !ledgerEntry,
          },
          seedKind,
        ),
      );
    }
  }

  return consumers;
}

/**
 * Finds all seed IDs that currently have at least one consumer marked `syncState: 'stale'`.
 */
export async function findStaleSeedIds(): Promise<ReadonlySet<string>> {
  const stale = new Set<string>();
  const canvases = await listMultiBoardCanvases();
  for (const canvas of canvases) {
    for (const ab of canvas.artboards) {
      for (const entry of ab.appliedSeeds ?? []) {
        if (entry.syncState === 'stale') stale.add(entry.seedId);
      }
    }
  }
  const sessionRes = loadActiveCanvasSessionState();
  if (sessionRes.status === 'valid') {
    for (const entry of sessionRes.session.appliedSeeds ?? []) {
      if (entry.syncState === 'stale') stale.add(entry.seedId);
    }
  }
  return stale;
}

/**
 * Commits propagation results via `commitSeedPropagationInStorage()`.
 * Creates/reuses a single deduplicated fork if any row chose `discarded_to_fork`.
 */
export async function commitPropagationPlan(params: {
  readonly previousSeed: SharedPaletteItem;
  readonly updatedSeed: SharedPaletteItem;
  readonly rowResults: readonly PropagationRowResult[];
}): Promise<SeedPropagationCommitResult> {
  const needsFork = params.rowResults.some((r) => r.decision === 'discarded_to_fork');
  const now = new Date().toISOString();
  const prevPayload = extractSeedMergePayload(params.previousSeed);
  const nextPayload = extractSeedMergePayload(params.updatedSeed);

  // Two-step prepare: if a fork is needed, `commitSeedPropagationInStorage` assigns or reuses
  // the fork ID during Phase 2; compute placeholder repoints cleanly via a temporary lookup token.
  const FORK_ID_PLACEHOLDER = '__PHASE3B_FORK_ID__';

  const applyRowToLedger = (
    currentLedger: readonly AppliedSeedLedgerEntry[] | undefined,
    currentPaletteIds: readonly string[] | undefined,
    row: PropagationRowResult,
  ): {
    readonly appliedSeeds: readonly AppliedSeedLedgerEntry[];
    readonly paletteItemIds: readonly string[];
  } => {
    const baseEntry: AppliedSeedLedgerEntry = row.consumer.ledgerEntry ?? {
      seedId: params.previousSeed.id,
      kind: params.previousSeed.kind,
      mode:
        params.previousSeed.kind === 'element' || params.previousSeed.kind === 'character'
          ? 'element'
          : 'modifier',
      appliedName: prevPayload.name,
      appliedDescriptor: prevPayload.descriptor,
      ...(prevPayload.colorPalette ? { appliedPalette: prevPayload.colorPalette } : {}),
      appliedUpdatedAt: params.previousSeed.updatedAt,
      syncState: 'synced',
    };

    if (row.decision === 'accepted') {
      const nextEntry: AppliedSeedLedgerEntry = {
        ...baseEntry,
        seedId: params.updatedSeed.id,
        appliedName: nextPayload.name,
        appliedDescriptor: nextPayload.descriptor,
        ...(nextPayload.colorPalette ? { appliedPalette: nextPayload.colorPalette } : {}),
        appliedUpdatedAt: now,
        syncState: 'synced',
      };
      return upsertAppliedSeedLedger(currentLedger, currentPaletteIds, nextEntry);
    }

    if (row.decision === 'deferred_stale') {
      // Preserve ORIGINAL `appliedDescriptor` across consecutive offline edits!
      const staleEntry: AppliedSeedLedgerEntry = {
        ...baseEntry,
        seedId: params.updatedSeed.id,
        syncState: 'stale',
      };
      return upsertAppliedSeedLedger(currentLedger, currentPaletteIds, staleEntry);
    }

    // `discarded_to_fork`: repoint ledger + paletteItemIds to frozen fork ID (`syncState: 'synced'`).
    const remainingLedger = (currentLedger ?? []).filter(
      (e) =>
        !(
          e.seedId === params.previousSeed.id &&
          (e.targetElementId ?? '') === (baseEntry.targetElementId ?? '')
        ),
    );
    const nextIds = (currentPaletteIds ?? []).filter((id) => id !== params.previousSeed.id);
    if (!nextIds.includes(FORK_ID_PLACEHOLDER)) nextIds.push(FORK_ID_PLACEHOLDER);
    return {
      appliedSeeds: [
        ...remainingLedger,
        {
          ...baseEntry,
          seedId: FORK_ID_PLACEHOLDER,
          syncState: 'synced',
        },
      ],
      paletteItemIds: nextIds,
    };
  };

  // Pre-build updates using placeholder; resolve real fork ID inside a first commit pass if needed.
  const artboardUpdates: ArtboardPropagationCasUpdate[] = [];
  let sessionUpdate: ActiveCanvasSessionRecord | null = null;

  for (const row of params.rowResults) {
    if (
      row.consumer.surface === 'board-artboard' &&
      row.consumer.artboard &&
      row.consumer.canvasId &&
      row.consumer.artboardId &&
      row.consumer.expectedContentKey
    ) {
      const ab = row.consumer.artboard;
      const { appliedSeeds, paletteItemIds } = applyRowToLedger(
        ab.appliedSeeds,
        ab.paletteItemIds,
        row,
      );
      const nextDraft = row.nextDraft ?? ab.draft;
      artboardUpdates.push({
        canvasId: row.consumer.canvasId,
        artboardId: row.consumer.artboardId,
        expectedContentKey: row.consumer.expectedContentKey,
        nextArtboard: {
          ...ab,
          draft: {
            ...nextDraft,
            caption: {
              ...nextDraft.caption,
              paletteItemIds,
            },
          },
          paletteItemIds,
          appliedSeeds,
        },
      });
    } else if (row.consumer.surface === 'canvas-pro-session' && row.consumer.session) {
      const sess = row.consumer.session;
      const { appliedSeeds, paletteItemIds } = applyRowToLedger(
        sess.appliedSeeds,
        sess.draft.caption.paletteItemIds,
        row,
      );
      const nextDraft = row.nextDraft ?? sess.draft;
      sessionUpdate = {
        ...sess,
        draft: {
          ...nextDraft,
          caption: {
            ...nextDraft.caption,
            paletteItemIds,
          },
        },
        appliedSeeds,
        ...(row.nextAbstractMeta ? { abstractMeta: row.nextAbstractMeta } : {}),
      };
    }
  }

  // If no fork is needed, commit everything directly in one call.
  if (!needsFork) {
    return commitSeedPropagationInStorage({
      previousSeed: params.previousSeed,
      updatedSeed: params.updatedSeed,
      needsFork: false,
      artboardUpdates,
      sessionUpdate,
    });
  }

  // Allocate/reuse the fork and persist seed + fork atomically first, then swap placeholder IDs cleanly.
  const firstPass = await commitSeedPropagationInStorage({
    previousSeed: params.previousSeed,
    updatedSeed: params.updatedSeed,
    needsFork: true,
    artboardUpdates: [],
    sessionUpdate: null,
  });

  const realForkId = firstPass.forkedSeed?.id;
  if (!realForkId) {
    return firstPass;
  }

  const replaceForkPlaceholder = (
    ledger: readonly AppliedSeedLedgerEntry[] | undefined,
    ids: readonly string[] | undefined,
  ): {
    readonly appliedSeeds: readonly AppliedSeedLedgerEntry[];
    readonly paletteItemIds: readonly string[];
  } => ({
    appliedSeeds: (ledger ?? []).map((e) =>
      e.seedId === FORK_ID_PLACEHOLDER ? { ...e, seedId: realForkId } : e,
    ),
    paletteItemIds: [
      ...new Set((ids ?? []).map((id) => (id === FORK_ID_PLACEHOLDER ? realForkId : id))),
    ],
  });

  const resolvedArtboards: ArtboardPropagationCasUpdate[] = artboardUpdates.map((upd) => {
    const fixed = replaceForkPlaceholder(
      upd.nextArtboard.appliedSeeds,
      upd.nextArtboard.paletteItemIds,
    );
    return {
      ...upd,
      nextArtboard: {
        ...upd.nextArtboard,
        paletteItemIds: fixed.paletteItemIds,
        appliedSeeds: fixed.appliedSeeds,
        draft: {
          ...upd.nextArtboard.draft,
          caption: {
            ...upd.nextArtboard.draft.caption,
            paletteItemIds: fixed.paletteItemIds,
          },
        },
      },
    };
  });

  let resolvedSession: ActiveCanvasSessionRecord | null = null;
  if (sessionUpdate) {
    const fixed = replaceForkPlaceholder(
      sessionUpdate.appliedSeeds,
      sessionUpdate.draft.caption.paletteItemIds,
    );
    resolvedSession = {
      ...sessionUpdate,
      appliedSeeds: fixed.appliedSeeds,
      draft: {
        ...sessionUpdate.draft,
        caption: {
          ...sessionUpdate.draft.caption,
          paletteItemIds: fixed.paletteItemIds,
        },
      },
    };
  }

  const secondPass = await commitSeedPropagationInStorage({
    previousSeed: firstPass.savedSeed,
    updatedSeed: firstPass.savedSeed,
    needsFork: false,
    artboardUpdates: resolvedArtboards,
    sessionUpdate: resolvedSession,
  });

  return {
    savedSeed: firstPass.savedSeed,
    forkedSeed: firstPass.forkedSeed,
    committedArtboardKeys: secondPass.committedArtboardKeys,
    staleConflictArtboardKeys: secondPass.staleConflictArtboardKeys,
    sessionCommitted: secondPass.sessionCommitted,
  };
}
