/**
 * SSR-safe concrete `/harvest` pasteboard stage types.
 *
 * Decouples `pasteboard-gpu-plane.ts` from IndexedDB via `PasteboardImageSource`
 * without introducing speculative multi-surface abstractions for `/boards*`.
 */
import type { IdeogramBBox } from '../schema/ideogram-types.js';

export interface HarvestStageGroup {
  readonly id: string;
  readonly title: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly accentColor?: string;
  readonly virtual?: boolean;
}

export interface HarvestStageOverlayBox {
  readonly elementIndex: number;
  readonly bbox: IdeogramBBox;
  readonly type: 'obj' | 'text';
  readonly label: string;
  readonly color: string;
  readonly selected?: boolean;
}

export interface HarvestStageNode {
  readonly id: string;
  readonly groupId: string | null;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly imageKey: string;
  readonly title: string;
  readonly statusLabel: string;
  readonly aspectRatio: number;
  readonly opacity: number;
  readonly spotlightScore: number;
  readonly matchBadge?: string;
  readonly palette: readonly string[];
  readonly overlayBoxes: readonly HarvestStageOverlayBox[];
  readonly readonly?: boolean;
  readonly nodeKind?: 'card' | 'generation';
  readonly generationId?: string;
  readonly evicted?: boolean;
}

export interface HarvestStageEdgeMemberLink {
  readonly itemId: string;
  readonly elementIndex?: number;
  readonly elementLabel?: string;
}

export interface HarvestStageEdgeEntity {
  readonly entityId: string;
  readonly kind: string;
  readonly canonicalName: string;
  readonly visualDescriptor: string;
  readonly aliases: readonly string[];
  readonly status: 'tentative' | 'confirmed' | 'rejected';
  readonly conflictCount: number;
  readonly memberCount: number;
  readonly fromMember?: HarvestStageEdgeMemberLink;
  readonly toMember?: HarvestStageEdgeMemberLink;
  readonly allMemberItemIds: readonly string[];
}

export interface HarvestStageEdge {
  readonly id: string;
  readonly fromNodeId: string;
  readonly toNodeId: string;
  readonly color: string;
  readonly dashed?: boolean;
  readonly entities: readonly HarvestStageEdgeEntity[];
  readonly summary: string;
}

export interface PasteboardSpotlightConfig {
  readonly targetHex: string;
  readonly threshold: number;
}

export interface PasteboardImageSource {
  getThumbBitmap(key: string): Promise<ImageBitmap | null>;
  getHiResBitmap(key: string): Promise<ImageBitmap | null>;
}

export interface HarvestStageElementSelection {
  readonly cardId: string;
  readonly elementIndex: number;
}
