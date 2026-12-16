import { html, nothing, type TemplateResult } from 'lit';
import { keyed } from 'lit/directives/keyed.js';
import { repeat } from 'lit/directives/repeat.js';
import type {
  IdeogramFormDraft,
  IdeogramUploadedFileMeta,
  InstructionChangeType,
  InstructionEntryFormDraft,
  SnapbackConfig,
} from '../../schema/ideogram-types.js';
import { DEFAULT_SNAPBACK_CONFIG, IDEOGRAM_OPERATIONS } from '../../schema/ideogram-types.js';
import type { InstructionListKey } from '../../state/ideogram-store.js';
import { observeAcceptedChange, observeLiveDraftInput } from '../change-events.js';

export interface InstructionSectionCallbacks {
  readonly onHighLevelInstructionChange: (value: string) => void;
  readonly onAddInstructionEntry: (
    listKey: InstructionListKey,
    defaultType: InstructionChangeType,
  ) => void;
  readonly onUpdateInstructionEntry: (
    listKey: InstructionListKey,
    index: number,
    patch: Partial<InstructionEntryFormDraft>,
  ) => void;
  readonly onRemoveInstructionEntry: (
    listKey: InstructionListKey,
    index: number,
    focusFallbackId: string,
  ) => void;
  readonly onFilesChange: (
    slot: 'referenceImages' | 'styleReferenceImages' | 'characterReferenceImages',
    files: readonly IdeogramUploadedFileMeta[],
  ) => void;
  readonly onRawFilesChange?: (
    slot: 'referenceImages' | 'styleReferenceImages' | 'characterReferenceImages',
    files: readonly File[],
  ) => void;
  readonly onMaskFileChange: (file: IdeogramUploadedFileMeta | null) => void;
  readonly onSnapbackChange?: (patch: Partial<SnapbackConfig>) => void;
}

const CHANGE_TYPE_OPTIONS: readonly { value: InstructionChangeType; label: string }[] = [
  { value: 'object_replace', label: 'Object Replace' },
  { value: 'object_add', label: 'Object Add' },
  { value: 'object_remove', label: 'Object Remove' },
  { value: 'object_reference:object_same', label: 'Object Ref (Keep Same)' },
  { value: 'object_reference:object_modify', label: 'Object Ref (Modify)' },
  { value: 'character_reference:character_same', label: 'Character Ref (Keep Same)' },
  { value: 'character_reference:character_modify', label: 'Character Ref (Modify)' },
  { value: 'text_replace', label: 'Text Replace' },
  { value: 'text_reference:text_modify', label: 'Text Ref (Modify)' },
  { value: 'text_reference:text_same', label: 'Text Ref (Keep Same)' },
  { value: 'background_variation', label: 'Background Variation' },
  { value: 'background_reference', label: 'Background Ref' },
  { value: 'style_transfer', label: 'Style Transfer' },
  { value: 'style_reference', label: 'Style Ref' },
  { value: 'color_palette', label: 'Color Palette' },
  { value: 'style_change', label: 'Style Change' },
  { value: 'preserve', label: 'Preserve' },
];

function toUploadedMeta(files: readonly File[]): IdeogramUploadedFileMeta[] {
  return files.map((file) => ({
    name: file.name,
    mimeType: file.type || 'application/octet-stream',
    sizeBytes: file.size,
  }));
}

function renderInstructionList(
  title: string,
  description: string,
  listKey: InstructionListKey,
  fieldPrefix: string,
  entries: readonly InstructionEntryFormDraft[],
  defaultType: InstructionChangeType,
  formRevision: number,
  callbacks: InstructionSectionCallbacks,
): TemplateResult {
  const addButtonId = `field-add-${fieldPrefix}`;

  return html`
    <div class="instruction-group">
      <div class="elements-toolbar">
        <div>
          <h3 class="subsection-heading">${title} (${entries.length})</h3>
          <p class="helper-note">${description}</p>
        </div>
        <en-button
          id=${addButtonId}
          variant="secondary"
          size="small"
          @click=${() => callbacks.onAddInstructionEntry(listKey, defaultType)}
        >
          <en-icon slot="prefix" name="plus" size="inherit"></en-icon>
          Add Rule
        </en-button>
      </div>

      ${
        entries.length === 0
          ? html`<p class="palette-empty">No entries added for this array.</p>`
          : html`
            <div class="elements-list" role="list" aria-label=${title}>
              ${repeat(
                entries,
                (item) => item.id,
                (item, index) => {
                  const rowBase = `field-${fieldPrefix}-${index}`;
                  const fallbackId =
                    entries.length <= 1
                      ? addButtonId
                      : index + 1 < entries.length
                        ? `field-${fieldPrefix}-${index}-remove`
                        : `field-${fieldPrefix}-${index - 1}-remove`;

                  return html`
                    <div class="instruction-row" role="listitem">
                      <input
                        type="hidden"
                        name=${`${fieldPrefix}[${index}].id`}
                        value=${item.id}
                      />
                      <div class="instruction-row-fields">
                        ${keyed(
                          `${item.id}:${formRevision}`,
                          html`
                            <en-select
                              id=${`${rowBase}-type`}
                              name=${`${fieldPrefix}[${index}].type`}
                              label="Instruction Type"
                              value=${item.type}
                              @en-change=${(event: Event) =>
                                observeAcceptedChange(
                                  event,
                                  (host: HTMLElement & { value: string }) => host.value,
                                  (val) =>
                                    callbacks.onUpdateInstructionEntry(listKey, index, {
                                      type: val as InstructionChangeType,
                                    }),
                                )}
                            >
                              ${CHANGE_TYPE_OPTIONS.map(
                                (opt) => html`
                                  <en-select-option value=${opt.value}>
                                    ${opt.label}
                                  </en-select-option>
                                `,
                              )}
                            </en-select>

                            <en-textarea
                              id=${`${rowBase}-desc`}
                              name=${`${fieldPrefix}[${index}].desc`}
                              label="Instruction Detail"
                              placeholder="Natural-language spatial instruction…"
                              value=${item.desc}
                              @en-input=${(event: Event) =>
                                observeLiveDraftInput(event, (val) =>
                                  callbacks.onUpdateInstructionEntry(listKey, index, {
                                    desc: val,
                                  }),
                                )}
                              @en-change=${(event: Event) =>
                                observeAcceptedChange(
                                  event,
                                  (host: HTMLElement & { value: string }) => host.value,
                                  (val) =>
                                    callbacks.onUpdateInstructionEntry(listKey, index, {
                                      desc: val,
                                    }),
                                )}
                            ></en-textarea>
                          `,
                        )}
                      </div>
                      <div class="instruction-row-actions">
                        <en-button
                          id=${`${rowBase}-remove`}
                          variant="ghost"
                          size="small"
                          @click=${() =>
                            callbacks.onRemoveInstructionEntry(listKey, index, fallbackId)}
                        >
                          <en-icon slot="prefix" name="close" size="inherit"></en-icon>
                          Remove Rule
                        </en-button>
                      </div>
                    </div>
                  `;
                },
              )}
            </div>
          `
      }
    </div>
  `;
}

export interface InstructionSectionOptions {
  readonly bare?: boolean;
}

export function renderMediaAttachmentsSection(
  draft: IdeogramFormDraft,
  callbacks: InstructionSectionCallbacks,
  options?: InstructionSectionOptions,
): TemplateResult | typeof nothing {
  const bare = options?.bare ?? false;
  const opSpec = IDEOGRAM_OPERATIONS.find((op) => op.id === draft.operation);
  if (!opSpec?.acceptsFiles) return nothing;

  const handleSlotChange = (
    slot: 'referenceImages' | 'styleReferenceImages' | 'characterReferenceImages',
    files: readonly File[],
  ): void => {
    if (callbacks.onRawFilesChange) {
      callbacks.onRawFilesChange(slot, files);
    } else {
      callbacks.onFilesChange(slot, toUploadedMeta(files));
    }
  };

  const snapback = draft.generation.snapback ?? DEFAULT_SNAPBACK_CONFIG;

  const body = html`
    <div class="section-grid">
      <p class="helper-note" style="margin:0;">
        References are passed positionally to ComfyUI <code>ReferenceMultiLatent</code>:
        <strong>image 1</strong> is the base image being edited; <strong>image 2..N</strong> supply
        supplemental subjects, products, or style references.
      </p>
      <div class="field-row-2 prop-grid-auto">
        <en-file-upload
          id="field-reference-images"
          name="reference_images"
          accept="image/png,image/jpeg,image/webp"
          multiple
          max-file-size="10485760"
          @en-change=${(event: Event) =>
            observeAcceptedChange(
              event,
              (host: HTMLElement & { files: readonly File[] }) => host.files,
              (files) => handleSlotChange('referenceImages', files),
            )}
        >
          <span slot="label">Reference Images (image 1..N)</span>
          <span slot="description">PNG, JPEG, or WebP up to 10&nbsp;MB each.</span>
        </en-file-upload>

        <en-file-upload
          id="field-mask-image"
          name="mask"
          accept="image/png,image/webp"
          max-file-size="10485760"
          @en-change=${(event: Event) =>
            observeAcceptedChange(
              event,
              (host: HTMLElement & { files: readonly File[] }) => host.files,
              (files) =>
                callbacks.onMaskFileChange(files[0] ? (toUploadedMeta(files)[0] ?? null) : null),
            )}
        >
          <span slot="label">Snapback Region Mask (Optional)</span>
          <span slot="description">White regions keep edits; black regions restore image 1 verbatim.</span>
        </en-file-upload>
      </div>

      ${
        draft.operation === 'edit'
          ? html`
            <input type="hidden" name="snapback_present" value="1" />
            <input
              type="hidden"
              name="snapback_enabled"
              value=${snapback.enabled ? 'true' : 'false'}
            />
            <input type="hidden" name="snapback_threshold" value=${String(snapback.changeThreshold)} />
            <input type="hidden" name="snapback_blur" value=${String(snapback.blur)} />
            <input type="hidden" name="snapback_feather" value=${String(snapback.feather)} />
            <input type="hidden" name="snapback_shade_match_present" value="1" />
            <input
              type="hidden"
              name="snapback_shade_match"
              value=${snapback.shadeMatch ? 'true' : 'false'}
            />
            <input type="hidden" name="snapback_mask_source" value=${snapback.maskSource} />
            <div
              style="display:flex;flex-wrap:wrap;gap:0.75rem;align-items:center;padding:0.65rem 0.75rem;border-radius:8px;border:1px solid var(--en-color-line, oklch(0.5 0 0 / 0.18));background:var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));"
            >
              <en-switch
                id="field-snapback-enabled"
                size="small"
                ?checked=${snapback.enabled}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { checked: boolean }) => host.checked,
                    (checked) => callbacks.onSnapbackChange?.({ enabled: checked }),
                  )}
              >
                Snapback Pixel Preservation (Zero-Drift Multi-Turn Edits)
              </en-switch>
              <en-badge variant=${snapback.enabled ? 'success' : 'neutral'}>
                Threshold ${snapback.changeThreshold} · Feather ${snapback.feather}px · Shade Match ${snapback.shadeMatch ? 'On' : 'Off'}
              </en-badge>
            </div>
          `
          : nothing
      }

      <en-accordion id="extended-media-accordion">
        <en-accordion-item value="style-and-character-refs">
          <span slot="label">Style &amp; Character Reference Uploads</span>
          <div class="accordion-body field-row-2 prop-grid-auto">
            <en-file-upload
              id="field-style-reference-images"
              name="style_reference_images"
              accept="image/png,image/jpeg,image/webp"
              multiple
              max-file-size="10485760"
              @en-change=${(event: Event) =>
                observeAcceptedChange(
                  event,
                  (host: HTMLElement & { files: readonly File[] }) => host.files,
                  (files) => handleSlotChange('styleReferenceImages', files),
                )}
            >
              <span slot="label">Style References</span>
              <span slot="description">Visual style exemplars for Ideogram API endpoints.</span>
            </en-file-upload>

            <en-file-upload
              id="field-character-reference-images"
              name="character_reference_images"
              accept="image/png,image/jpeg,image/webp"
              multiple
              max-file-size="10485760"
              @en-change=${(event: Event) =>
                observeAcceptedChange(
                  event,
                  (host: HTMLElement & { files: readonly File[] }) => host.files,
                  (files) => handleSlotChange('characterReferenceImages', files),
                )}
            >
              <span slot="label">Character References</span>
              <span slot="description">Subject consistency references across scenes.</span>
            </en-file-upload>
          </div>
        </en-accordion-item>
      </en-accordion>
    </div>
  `;

  if (bare) {
    return html`
      <section class="prop-group" aria-label="Reference and mask media">
        <div class="prop-group-header">
          <h3 class="prop-group-title">Reference &amp; Mask Media</h3>
          <en-badge variant="accent">multipart/form-data</en-badge>
        </div>
        ${body}
      </section>
    `;
  }

  return html`
    <en-card class="form-section-card">
      <div slot="header" class="section-card-header">
        <div>
          <h2 class="section-heading">Reference &amp; Mask Media (Multipart Form Transport)</h2>
          <p class="section-subtitle">
            Form-associated binary file controls submitted via <code>multipart/form-data</code> for Ideogram API reference, mask, style, and character workflows.
          </p>
        </div>
        <en-badge variant="accent">multipart/form-data</en-badge>
      </div>
      ${body}
    </en-card>
  `;
}

export function renderInstructionCaptionSection(
  draft: IdeogramFormDraft,
  formRevision: number,
  callbacks: InstructionSectionCallbacks,
  options?: InstructionSectionOptions,
): TemplateResult {
  const bare = options?.bare ?? false;
  const body = html`
    <div class="section-grid">
      ${keyed(
        formRevision,
        html`
          <en-textarea
            id="field-high-level-instruction"
            name="high_level_instruction"
            label="High-Level Edit Instruction"
            required
            placeholder="Replace the upper-right neon sign while keeping subjects and lighting identical…"
            value=${draft.instruction.highLevelInstruction}
            @en-input=${(event: Event) =>
              observeLiveDraftInput(event, (val) => callbacks.onHighLevelInstructionChange(val))}
            @en-change=${(event: Event) =>
              observeAcceptedChange(
                event,
                (host: HTMLElement & { value: string }) => host.value,
                (val) => callbacks.onHighLevelInstructionChange(val),
              )}
          ></en-textarea>
        `,
      )}

      ${renderInstructionList(
        'Content Change Instructions',
        'Targeted additions, replacements, or text edits.',
        'contentChanges',
        'content_changes',
        draft.instruction.contentChanges,
        'object_replace',
        formRevision,
        callbacks,
      )}

      ${renderInstructionList(
        'Content That Stays The Same',
        'Subjects, props, and architecture that must remain untouched.',
        'contentPreserved',
        'content_preserved',
        draft.instruction.contentPreserved,
        'preserve',
        formRevision,
        callbacks,
      )}

      ${renderInstructionList(
        'Style Change Instructions',
        'Optional lighting, color grade, or medium modifications.',
        'styleChanges',
        'style_changes',
        draft.instruction.styleChanges,
        'style_change',
        formRevision,
        callbacks,
      )}

      ${renderInstructionList(
        'Style That Stays The Same',
        'Film stock, camera angle, depth of field, and tone to preserve.',
        'stylePreserved',
        'style_preserved',
        draft.instruction.stylePreserved,
        'preserve',
        formRevision,
        callbacks,
      )}
    </div>
  `;

  if (bare) {
    return html`
      <section class="prop-group" aria-label="Reference editing instruction caption">
        <div class="prop-group-header">
          <h3 class="prop-group-title">Instruction Caption</h3>
          <en-badge variant="neutral">instruction_caption</en-badge>
        </div>
        ${body}
      </section>
    `;
  }

  return html`
    <en-card class="form-section-card">
      <div slot="header" class="section-card-header">
        <div>
          <h2 class="section-heading">Reference Editing Instruction Caption</h2>
          <p class="section-subtitle">
            Ideogram 4.6 Dev <code>instruction_caption</code> schema using natural-language spatial edits and explicit preservation lists.
          </p>
        </div>
        <en-badge variant="neutral">instruction_caption</en-badge>
      </div>
      ${body}
    </en-card>
  `;
}
