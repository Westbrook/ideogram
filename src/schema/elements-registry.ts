/**
 * Single SSR-safe source of truth for the 10-kind `/elements` asset taxonomy,
 * exhaustive metadata descriptors, canonical deduplication keys, and
 * metadata-only visual reference / pinned-hash extraction.
 *
 * Contains zero browser-only globals and zero runtime imports from storage modules.
 */
import type {
  AssetVisualRef,
  HarvestEntityKind,
  HarvestPromotionProvenance,
} from './harvest-types.js';
import type { ElementFormDraft, StyleBranch } from './ideogram-types.js';

export const SHARED_PALETTE_KINDS = [
  'element',
  'character',
  'costume',
  'background',
  'location',
  'time_of_day',
  'season',
  'style',
  'color-palette',
  'composition',
] as const;

export type SharedPaletteKind = (typeof SHARED_PALETTE_KINDS)[number];

export const ELEMENT_SUPER_GROUPS = ['subjects', 'scene', 'look'] as const;
export type ElementSuperGroup = (typeof ELEMENT_SUPER_GROUPS)[number];

export type SeedApplyMode = 'deterministic' | 'llm-merge';

export interface ForkProvenance {
  readonly paletteItemId: string;
  readonly entityId?: string;
  readonly forkedAt: string;
  readonly descriptorHash: string;
}

export interface OllamaAvailabilityGate {
  readonly reachable: boolean;
  readonly hasNormalizeModel: boolean;
}

export type ElementBadgeVariant = 'info' | 'neutral' | 'success' | 'warning' | 'danger';

export interface ElementSuperGroupDescriptor {
  readonly id: ElementSuperGroup;
  readonly label: string;
  readonly shortLabel: string;
  readonly kinds: readonly SharedPaletteKind[];
}

export const ELEMENT_SUPER_GROUP_REGISTRY: Readonly<
  Record<ElementSuperGroup, ElementSuperGroupDescriptor>
> = {
  subjects: {
    id: 'subjects',
    label: 'Subjects & Props',
    shortLabel: 'Subjects',
    kinds: ['element', 'character', 'costume'],
  },
  scene: {
    id: 'scene',
    label: 'Scene & Atmosphere',
    shortLabel: 'Scene',
    kinds: ['background', 'location', 'time_of_day', 'season'],
  },
  look: {
    id: 'look',
    label: 'Look & Framing',
    shortLabel: 'Look',
    kinds: ['style', 'color-palette', 'composition'],
  },
};

export interface ElementKindDescriptor {
  readonly kind: SharedPaletteKind;
  readonly label: string;
  readonly pluralLabel: string;
  readonly shortLabel: string;
  readonly superGroup: ElementSuperGroup;
  readonly badgeVariant: ElementBadgeVariant;
  readonly applyModes: readonly SeedApplyMode[];
  readonly supportsVisualRefs: boolean;
  readonly hasDescription: boolean;
}

export const ELEMENT_KIND_REGISTRY: Readonly<Record<SharedPaletteKind, ElementKindDescriptor>> = {
  element: {
    kind: 'element',
    label: 'Element',
    pluralLabel: 'Elements',
    shortLabel: 'Element',
    superGroup: 'subjects',
    badgeVariant: 'info',
    applyModes: ['deterministic'],
    supportsVisualRefs: true,
    hasDescription: true,
  },
  character: {
    kind: 'character',
    label: 'Character',
    pluralLabel: 'Characters',
    shortLabel: 'Character',
    superGroup: 'subjects',
    badgeVariant: 'info',
    applyModes: ['deterministic'],
    supportsVisualRefs: true,
    hasDescription: true,
  },
  costume: {
    kind: 'costume',
    label: 'Costume',
    pluralLabel: 'Costumes',
    shortLabel: 'Costume',
    superGroup: 'subjects',
    badgeVariant: 'neutral',
    applyModes: ['deterministic', 'llm-merge'],
    supportsVisualRefs: true,
    hasDescription: true,
  },
  background: {
    kind: 'background',
    label: 'Background',
    pluralLabel: 'Backgrounds',
    shortLabel: 'BG',
    superGroup: 'scene',
    badgeVariant: 'neutral',
    applyModes: ['deterministic'],
    supportsVisualRefs: false,
    hasDescription: true,
  },
  location: {
    kind: 'location',
    label: 'Location',
    pluralLabel: 'Locations',
    shortLabel: 'Location',
    superGroup: 'scene',
    badgeVariant: 'warning',
    applyModes: ['llm-merge'],
    supportsVisualRefs: true,
    hasDescription: true,
  },
  time_of_day: {
    kind: 'time_of_day',
    label: 'Time of Day',
    pluralLabel: 'Times of Day',
    shortLabel: 'Time',
    superGroup: 'scene',
    badgeVariant: 'warning',
    applyModes: ['llm-merge'],
    supportsVisualRefs: false,
    hasDescription: true,
  },
  season: {
    kind: 'season',
    label: 'Season',
    pluralLabel: 'Seasons',
    shortLabel: 'Season',
    superGroup: 'scene',
    badgeVariant: 'warning',
    applyModes: ['llm-merge'],
    supportsVisualRefs: false,
    hasDescription: true,
  },
  style: {
    kind: 'style',
    label: 'Style',
    pluralLabel: 'Styles',
    shortLabel: 'Style',
    superGroup: 'look',
    badgeVariant: 'neutral',
    applyModes: ['deterministic'],
    supportsVisualRefs: false,
    hasDescription: true,
  },
  'color-palette': {
    kind: 'color-palette',
    label: 'Color Palette',
    pluralLabel: 'Color Palettes',
    shortLabel: 'Palette',
    superGroup: 'look',
    badgeVariant: 'success',
    applyModes: ['deterministic'],
    supportsVisualRefs: false,
    hasDescription: false,
  },
  composition: {
    kind: 'composition',
    label: 'Composition',
    pluralLabel: 'Compositions',
    shortLabel: 'Comp',
    superGroup: 'look',
    badgeVariant: 'warning',
    applyModes: ['llm-merge'],
    supportsVisualRefs: true,
    hasDescription: true,
  },
};

export const OLLAMA_MERGE_OFFLINE_REASON =
  'Local Ollama with qwen4:latest is offline — start Ollama to apply LLM scene modifiers.';

export const OLLAMA_MERGE_MODEL_MISSING_REASON =
  'Local Ollama is running, but qwen4:latest is not installed.';

export function canApplySeedKind(
  kind: SharedPaletteKind,
  mode: SeedApplyMode,
  ollamaStatus?: OllamaAvailabilityGate | null,
): { readonly allowed: boolean; readonly reason?: string } {
  const descriptor = ELEMENT_KIND_REGISTRY[kind];
  if (!descriptor.applyModes.includes(mode)) {
    return {
      allowed: false,
      reason: `${descriptor.label} does not support ${mode} application.`,
    };
  }
  if (mode === 'deterministic') {
    return { allowed: true };
  }
  if (!ollamaStatus || !ollamaStatus.reachable) {
    return { allowed: false, reason: OLLAMA_MERGE_OFFLINE_REASON };
  }
  if (!ollamaStatus.hasNormalizeModel) {
    return { allowed: false, reason: OLLAMA_MERGE_MODEL_MISSING_REASON };
  }
  return { allowed: true };
}

export function isSingletonSceneKind(kind: SharedPaletteKind): boolean {
  return (
    kind === 'location' ||
    kind === 'time_of_day' ||
    kind === 'season' ||
    kind === 'composition' ||
    kind === 'background' ||
    kind === 'style' ||
    kind === 'color-palette'
  );
}

const SHARED_PALETTE_KIND_SET: ReadonlySet<string> = new Set(SHARED_PALETTE_KINDS);

export function isSharedPaletteKind(raw: unknown): raw is SharedPaletteKind {
  return typeof raw === 'string' && SHARED_PALETTE_KIND_SET.has(raw);
}

export function assertNeverKind(value: never): never {
  throw new Error(`Unhandled SharedPaletteKind: ${String(value)}`);
}

export function mapHarvestEntityKindToPaletteKind(kind: HarvestEntityKind): SharedPaletteKind {
  switch (kind) {
    case 'character':
      return 'character';
    case 'costume':
      return 'costume';
    case 'location':
      return 'location';
    case 'style':
      return 'style';
    case 'season':
      return 'season';
    case 'time_of_day':
      return 'time_of_day';
    case 'prop':
    case 'text':
      return 'element';
    default: {
      const _exhaustive: never = kind;
      throw new Error(`Unhandled HarvestEntityKind: ${String(_exhaustive)}`);
    }
  }
}

/**
 * Minimal structural view of a `SharedPaletteItem` used by registry helpers
 * so `src/schema/elements-registry.ts` has zero runtime imports from storage.
 */
export type RegistryPaletteItemShape =
  | {
      readonly kind: 'element';
      readonly element: ElementFormDraft;
      readonly cropRecipe?: { readonly sourceContentHash: string };
      readonly visualRefs?: readonly AssetVisualRef[];
      readonly promotedFrom?: HarvestPromotionProvenance;
    }
  | {
      readonly kind: 'character' | 'costume';
      readonly element: ElementFormDraft;
      readonly descriptor: string;
      readonly aliases: readonly string[];
      readonly visualRefs?: readonly AssetVisualRef[];
      readonly promotedFrom?: HarvestPromotionProvenance;
    }
  | {
      readonly kind: 'location';
      readonly descriptor: string;
      readonly aliases: readonly string[];
      readonly palette?: readonly string[];
      readonly visualRefs?: readonly AssetVisualRef[];
      readonly promotedFrom?: HarvestPromotionProvenance;
    }
  | {
      readonly kind: 'composition';
      readonly descriptor: string;
      readonly visualRefs?: readonly AssetVisualRef[];
      readonly promotedFrom?: HarvestPromotionProvenance;
    }
  | {
      readonly kind: 'time_of_day' | 'season';
      readonly descriptor: string;
      readonly promotedFrom?: HarvestPromotionProvenance;
    }
  | {
      readonly kind: 'color-palette';
      readonly colors: readonly string[];
      readonly promotedFrom?: HarvestPromotionProvenance;
    }
  | {
      readonly kind: 'style';
      readonly styleBranch: StyleBranch;
      readonly aesthetics: string;
      readonly lighting: string;
      readonly photo: string;
      readonly medium: string;
      readonly artStyle: string;
      readonly colorPalette: readonly string[];
      readonly promotedFrom?: HarvestPromotionProvenance;
    }
  | {
      readonly kind: 'background';
      readonly background: string;
      readonly promotedFrom?: HarvestPromotionProvenance;
    };

function normalizeText(value: string | undefined | null): string {
  return (value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function normalizeHexList(colors: readonly string[] | undefined): string {
  if (!colors || colors.length === 0) return '';
  const unique = new Set<string>();
  for (const hex of colors) {
    const trimmed = hex.trim().toUpperCase();
    if (trimmed) unique.add(trimmed);
  }
  return [...unique].sort().join(',');
}

/**
 * Secondary content-only deduplication key (never anchored on `promotedFrom.entityId`).
 * Used by `ElementsCatalogIndex` to suppress duplicate live-board element entries when
 * an artboard applies an entity-anchored `character` / `costume` / `element`.
 */
export function computeAssetContentDedupeKey(item: RegistryPaletteItemShape): string {
  switch (item.kind) {
    case 'element':
      return `fp:v1:element:${item.element.type}:${normalizeText(item.element.text)}|${normalizeText(item.element.desc)}|${normalizeHexList(item.element.colorPalette)}`;
    case 'character':
    case 'costume':
      return `fp:v1:${item.kind}:${item.element.type}:${normalizeText(item.element.text)}|${normalizeText(item.element.desc || item.descriptor)}|${normalizeHexList(item.element.colorPalette)}`;
    case 'color-palette':
      return `fp:v1:color-palette:${normalizeHexList(item.colors)}`;
    case 'style':
      return `fp:v1:style:${item.styleBranch}|${normalizeText(item.aesthetics)}|${normalizeText(item.lighting)}|${normalizeText(item.photo)}|${normalizeText(item.medium)}|${normalizeText(item.artStyle)}|${normalizeHexList(item.colorPalette)}`;
    case 'background':
      return `fp:v1:background:${normalizeText(item.background)}`;
    case 'location':
      return `fp:v1:location:${normalizeText(item.descriptor)}|${normalizeHexList(item.palette)}`;
    case 'composition':
    case 'time_of_day':
    case 'season':
      return `fp:v1:${item.kind}:${normalizeText(item.descriptor)}`;
    default:
      return assertNeverKind(item);
  }
}

/**
 * Canonical deduplication key for any `SharedPaletteItem`:
 * - Entity-anchored when `promotedFrom.entityId` is present (`fp:v1:<kind>:entity:<entityId>`).
 * - Otherwise delegates to `computeAssetContentDedupeKey(item)`.
 */
export function computeAssetDedupeKey(item: RegistryPaletteItemShape): string {
  const entityId = item.promotedFrom?.entityId?.trim();
  if (entityId) {
    return `fp:v1:${item.kind}:entity:${entityId}`;
  }
  return computeAssetContentDedupeKey(item);
}

/**
 * Pure descriptor text extracted for copy actions, previews, and search indexing.
 */
export function extractAssetDescriptorText(item: RegistryPaletteItemShape): string {
  switch (item.kind) {
    case 'element':
      return item.element.type === 'text' && item.element.text
        ? `${item.element.text} — ${item.element.desc}`
        : item.element.desc;
    case 'character':
    case 'costume':
      return item.descriptor || item.element.desc;
    case 'location':
    case 'composition':
    case 'time_of_day':
    case 'season':
      return item.descriptor;
    case 'background':
      return item.background;
    case 'color-palette':
      return item.colors.map((c) => c.toUpperCase()).join(' ');
    case 'style':
      return [item.aesthetics, item.lighting, item.photo || item.artStyle, item.medium]
        .filter((s) => s.trim().length > 0)
        .join(' · ');
    default:
      return assertNeverKind(item);
  }
}

/**
 * Extracts bounded metadata-only visual references, preserving legacy `ElementPaletteItem.cropRecipe`.
 */
export function extractItemVisualRefs(item: RegistryPaletteItemShape): readonly AssetVisualRef[] {
  if ('visualRefs' in item && item.visualRefs && item.visualRefs.length > 0) {
    return item.visualRefs;
  }
  if (item.kind === 'element' && item.cropRecipe) {
    return [
      {
        contentHash: item.cropRecipe.sourceContentHash,
        cropRecipe: item.promotedFrom?.cropRecipe,
        role: 'primary',
      },
    ];
  }
  if (item.promotedFrom?.contentHash && ELEMENT_KIND_REGISTRY[item.kind].supportsVisualRefs) {
    return [
      {
        contentHash: item.promotedFrom.contentHash,
        ...(item.promotedFrom.cropRecipe ? { cropRecipe: item.promotedFrom.cropRecipe } : {}),
        role: 'primary',
      },
    ];
  }
  return [];
}

/**
 * Computes the complete deduplicated set of `contentHash`es pinned in `ideogram-harvest-v1`
 * for a palette item (covering Phase 3A `pinnedContentHashes` / `visualRefs` AND legacy
 * Phase 2 `promotedFrom.contentHash` / `cropRecipe.sourceContentHash`).
 */
export function extractPinnedContentHashes(item: RegistryPaletteItemShape): readonly string[] {
  const hashes = new Set<string>();
  for (const h of item.promotedFrom?.pinnedContentHashes ?? []) {
    if (h) hashes.add(h);
  }
  if ('visualRefs' in item && item.visualRefs) {
    for (const ref of item.visualRefs) {
      if (ref.contentHash) hashes.add(ref.contentHash);
      if (ref.cropRecipe?.sourceContentHash) hashes.add(ref.cropRecipe.sourceContentHash);
    }
  }
  if (item.kind === 'element' && item.cropRecipe?.sourceContentHash) {
    hashes.add(item.cropRecipe.sourceContentHash);
  }
  if (item.promotedFrom?.contentHash) {
    hashes.add(item.promotedFrom.contentHash);
  }
  if (item.promotedFrom?.cropRecipe?.sourceContentHash) {
    hashes.add(item.promotedFrom.cropRecipe.sourceContentHash);
  }
  return [...hashes];
}

/**
 * Deterministic full-payload hash over normalized `name` plus the kind's canonical
 * content fields (`computeAssetContentDedupeKey`). Used to deduplicate fork-on-diverge
 * snapshots by `(originSeedId, descriptorHash)`.
 */
export function computeSeedDescriptorHash(
  item: RegistryPaletteItemShape & { readonly name?: string },
): string {
  const payload = `${normalizeText(item.name)}|${computeAssetContentDedupeKey(item)}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < payload.length; i += 1) {
    hash ^= payload.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fh_${(hash >>> 0).toString(36)}`;
}
