/**
 * Board prompt link: lets Form Studio (`/`) and Canvas Studio (`/canvas`) continue editing the
 * prompt of a Multi-Canvas board ("artboard") with every edit cycling back to that board.
 *
 * The controller is browser-only at call time but SSR-safe at module evaluation (no globals read).
 */
import type { IdeogramFormDraft, IdeogramIntrospectionPackage } from '../schema/ideogram-types.js';
import {
  buildBoardHref,
  findBoardLocation,
  readBoardPromptLinkParams,
} from './generation-routing.js';
import {
  type BoardArtboardRecord,
  type GenerationProvenanceMeta,
  listMultiBoardCanvases,
  updateBoardArtboardInStorage,
} from './workspace-storage.js';

export interface BoardPromptLink {
  readonly canvasId: string;
  readonly canvasName: string;
  readonly artboardId: string;
  readonly artboardTitle: string;
  readonly href: string;
}

export type BoardLinkSyncState = 'synced' | 'saving' | 'error' | 'missing';

export interface ResolvedBoardPromptLink {
  readonly link: BoardPromptLink;
  readonly artboard: BoardArtboardRecord;
}

/** Resolves `?canvasId=&artboardId=` from a location search string against stored boards. */
export async function resolveBoardPromptLinkFromSearch(
  search: string,
): Promise<ResolvedBoardPromptLink | null> {
  const params = readBoardPromptLinkParams(search);
  if (!params.canvasId || !params.artboardId) return null;
  const canvases = await listMultiBoardCanvases();
  const location = findBoardLocation(canvases, params.canvasId, params.artboardId);
  if (!location) return null;
  return {
    artboard: location.artboard,
    link: {
      canvasId: location.canvas.id,
      canvasName: location.canvas.name,
      artboardId: location.artboard.id,
      artboardTitle: location.artboard.title,
      href: buildBoardHref(location.canvas.id, location.artboard.id),
    },
  };
}

/** Removes board-link params from the current URL without adding a history entry. */
export function stripBoardLinkParamsFromUrl(): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  url.searchParams.delete('canvasId');
  url.searchParams.delete('artboardId');
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
}

export class BoardPromptSyncController {
  readonly link: BoardPromptLink;
  readonly #onState: (state: BoardLinkSyncState) => void;
  readonly #debounceMs: number;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #lastSyncedKey: string;
  #pendingDraft: IdeogramFormDraft | null = null;
  #disposed = false;

  constructor(
    link: BoardPromptLink,
    initialDraft: IdeogramFormDraft,
    onState: (state: BoardLinkSyncState) => void,
    debounceMs = 450,
  ) {
    this.link = link;
    this.#onState = onState;
    this.#debounceMs = debounceMs;
    this.#lastSyncedKey = JSON.stringify(initialDraft);
  }

  /** Provenance merged into generations produced while the link is active. */
  get provenance(): Partial<GenerationProvenanceMeta> {
    return {
      canvasId: this.link.canvasId,
      canvasName: this.link.canvasName,
      artboardId: this.link.artboardId,
      artboardTitle: this.link.artboardTitle,
    };
  }

  /** Debounces a write of the draft back to the linked artboard when it actually changed. */
  schedule(draft: IdeogramFormDraft): void {
    if (this.#disposed) return;
    if (JSON.stringify(draft) === this.#lastSyncedKey) return;
    this.#pendingDraft = draft;
    this.#onState('saving');
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      void this.flush();
    }, this.#debounceMs);
  }

  async flush(): Promise<void> {
    const draft = this.#pendingDraft;
    if (!draft || this.#disposed) return;
    this.#pendingDraft = null;
    const key = JSON.stringify(draft);
    try {
      const result = await updateBoardArtboardInStorage(
        this.link.canvasId,
        this.link.artboardId,
        (ab) => ({
          ...ab,
          draft: structuredClone(draft),
          paletteItemIds: [...(draft.caption.paletteItemIds ?? ab.paletteItemIds)],
          updatedAt: new Date().toISOString(),
        }),
      );
      if (this.#disposed) return;
      if (!result) {
        this.#onState('missing');
        return;
      }
      this.#lastSyncedKey = key;
      if (!this.#pendingDraft) this.#onState('synced');
    } catch {
      if (!this.#disposed) this.#onState('error');
    }
  }

  /** Makes a generation produced in Form/Canvas the linked board's latest render. */
  async recordGeneration(
    introspection: IdeogramIntrospectionPackage,
    imageUrl: string | null,
  ): Promise<void> {
    if (this.#disposed) return;
    await this.flush();
    const result = await updateBoardArtboardInStorage(
      this.link.canvasId,
      this.link.artboardId,
      (ab) => ({
        ...ab,
        latestGenerationId: introspection.imageId,
        latestImageUrl: imageUrl ?? introspection.imageUrl,
        latestSeed: introspection.seed,
        updatedAt: new Date().toISOString(),
      }),
    );
    if (!this.#disposed && !result) this.#onState('missing');
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}
