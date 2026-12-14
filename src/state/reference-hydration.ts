import type { IdeogramFormDraft, IdeogramUploadedFileMeta } from '../schema/ideogram-types.js';

export interface HydratableAssetSource {
  readonly fileName: string;
  readonly imageUrl: string;
  readonly mimeType?: string;
}

export interface HydrateAttachmentsResult {
  readonly hydratedFromUrls: number;
  readonly usedSyntheticPlaceholder: boolean;
  readonly syntheticFileNames: readonly string[];
}

function findMatchingAssetUrl(
  metaName: string,
  sources: readonly HydratableAssetSource[],
): HydratableAssetSource | undefined {
  const exact = sources.find((s) => s.fileName === metaName && s.imageUrl.trim().length > 0);
  if (exact) return exact;
  const stem = metaName.replace(/\.[^.]+$/, '').toLowerCase();
  return sources.find(
    (s) =>
      s.imageUrl.trim().length > 0 &&
      (s.fileName.toLowerCase() === metaName.toLowerCase() ||
        s.fileName.replace(/\.[^.]+$/, '').toLowerCase() === stem),
  );
}

/**
 * Ensures `FormData` carries real binary `File` bytes for every attached reference, mask,
 * style reference, or character reference in the draft — fetching actual image bytes from
 * archived generations, canvas plates, data URLs, or local sample plates before ever falling
 * back to placeholder metadata.
 */
export async function hydrateFormDataAttachments(params: {
  readonly formData: FormData;
  readonly draft: IdeogramFormDraft;
  readonly retainedFilesByName: Map<string, File>;
  readonly assetSources: readonly HydratableAssetSource[];
  readonly fetchImpl?: typeof fetch;
}): Promise<HydrateAttachmentsResult> {
  const { formData, draft, retainedFilesByName, assetSources } = params;
  const fetchFn = params.fetchImpl ?? globalThis.fetch;

  let hydratedFromUrls = 0;
  let usedSyntheticPlaceholder = false;
  const syntheticFileNames: string[] = [];

  const resolveFileForMeta = async (meta: IdeogramUploadedFileMeta): Promise<File> => {
    const retained = retainedFilesByName.get(meta.name);
    if (retained && retained.size > 0) {
      return retained;
    }

    const source = findMatchingAssetUrl(meta.name, assetSources);
    if (source && typeof fetchFn === 'function') {
      try {
        const resp = await fetchFn(source.imageUrl);
        if (resp.ok) {
          const blob = await resp.blob();
          if (blob.size > 0) {
            const resolvedType = blob.type || source.mimeType || meta.mimeType || 'image/png';
            const file = new File([blob], meta.name, { type: resolvedType });
            retainedFilesByName.set(meta.name, file);
            hydratedFromUrls += 1;
            return file;
          }
        }
      } catch {
        // Fall through to synthetic metadata fallback below
      }
    }

    usedSyntheticPlaceholder = true;
    syntheticFileNames.push(meta.name);
    return new File([new Uint8Array(64)], meta.name, {
      type: meta.mimeType || 'image/png',
    });
  };

  const multiSlots: readonly {
    readonly formField: string;
    readonly metas: readonly IdeogramUploadedFileMeta[];
  }[] = [
    { formField: 'reference_images', metas: draft.attachments.referenceImages },
    { formField: 'style_reference_images', metas: draft.attachments.styleReferenceImages },
    { formField: 'character_reference_images', metas: draft.attachments.characterReferenceImages },
  ];

  for (const slot of multiSlots) {
    if (slot.metas.length === 0) continue;
    const existingNonEmpty = formData
      .getAll(slot.formField)
      .filter((entry): entry is File => entry instanceof File && entry.size > 0);
    if (existingNonEmpty.length >= slot.metas.length) continue;

    formData.delete(slot.formField);
    for (const meta of slot.metas) {
      const file = await resolveFileForMeta(meta);
      formData.append(slot.formField, file, file.name);
    }
  }

  if (draft.attachments.maskImage) {
    const existingMask = formData.get('mask_image');
    if (!(existingMask instanceof File && existingMask.size > 0)) {
      const maskFile = await resolveFileForMeta(draft.attachments.maskImage);
      formData.set('mask_image', maskFile, maskFile.name);
    }
  }

  return {
    hydratedFromUrls,
    usedSyntheticPlaceholder,
    syntheticFileNames,
  };
}
