import { html, nothing, type TemplateResult } from 'lit';
import { keyed } from 'lit/directives/keyed.js';
import { repeat } from 'lit/directives/repeat.js';
import type {
  ElementFormDraft,
  IdeogramElementType,
  IdeogramFormDraft,
} from '../../schema/ideogram-types.js';
import type { TypographySyncStatus } from '../../state/ideogram-canvas-store.js';
import { observeAcceptedChange, observeLiveDraftInput } from '../change-events.js';
import { renderPaletteControls } from './palette-controls.js';

export interface ElementsSectionCallbacks {
  readonly onBackgroundChange: (value: string) => void;
  readonly onAddElement: (type: IdeogramElementType) => void;
  readonly onRemoveElement: (index: number, focusFallbackId: string) => void;
  readonly onMoveElement: (index: number, direction: -1 | 1, focusTargetId: string) => void;
  readonly onUpdateElement: (index: number, patch: Partial<ElementFormDraft>) => void;
  readonly onAddElementColor: (elementIndex: number) => void;
  readonly onElementColorChange: (elementIndex: number, colorIndex: number, hex: string) => void;
  readonly onRemoveElementColor: (
    elementIndex: number,
    colorIndex: number,
    focusFallbackId: string,
  ) => void;
  readonly typographySyncStatus?: TypographySyncStatus | null;
  readonly magicElementBusy?: boolean;
  readonly magicIdea?: string;
  readonly onMagicIdeaChange?: (value: string) => void;
  readonly onMagicAddElement?: (type: IdeogramElementType) => void;
}

function renderSingleElementCard(
  element: ElementFormDraft,
  index: number,
  totalCount: number,
  formRevision: number,
  callbacks: ElementsSectionCallbacks,
): TemplateResult {
  const baseId = `field-element-${index}`;
  const formPrefix = `elements[${index}]`;
  const isText = element.type === 'text';
  const removeFallbackId =
    totalCount <= 1
      ? 'field-add-obj-element'
      : index + 1 < totalCount
        ? `field-element-${index}-remove`
        : `field-element-${index - 1}-remove`;

  return html`
    <div class="element-card" role="listitem" data-element-id=${element.id}>
      <input type="hidden" name=${`${formPrefix}.id`} value=${element.id} />
      <div class="element-card-header">
        <div class="element-card-title-group">
          <span class="element-order-pill">Element ${index + 1}</span>
          <span class="element-grammar-hint">
            ${
              isText
                ? 'type → bbox → text → desc → color_palette'
                : 'type → bbox → desc → color_palette'
            }
          </span>
        </div>
        <div class="element-card-actions">
          <en-button
            id=${`${baseId}-move-up`}
            variant="secondary"
            size="small"
            ?disabled=${index === 0}
            @click=${() => callbacks.onMoveElement(index, -1, `field-element-${index - 1}-move-up`)}
          >
            Move Up
          </en-button>
          <en-button
            id=${`${baseId}-move-down`}
            variant="secondary"
            size="small"
            ?disabled=${index === totalCount - 1}
            @click=${() =>
              callbacks.onMoveElement(index, 1, `field-element-${index + 1}-move-down`)}
          >
            Move Down
          </en-button>
          <en-button
            id=${`${baseId}-remove`}
            variant="ghost"
            size="small"
            ?disabled=${totalCount <= 1}
            @click=${() => callbacks.onRemoveElement(index, removeFallbackId)}
          >
            <en-icon slot="prefix" name="close" size="inherit"></en-icon>
            Remove
          </en-button>
        </div>
      </div>

      <div class="section-grid">
        ${keyed(
          `${element.id}:${formRevision}`,
          html`
            <en-segmented-control
              id=${`${baseId}-type`}
              name=${`${formPrefix}.type`}
              label=${`Element ${index + 1} Kind`}
              value=${element.type}
              @en-change=${(event: Event) =>
                observeAcceptedChange(
                  event,
                  (host: HTMLElement & { value: string }) => host.value,
                  (val) =>
                    callbacks.onUpdateElement(index, {
                      type: val === 'text' ? 'text' : 'obj',
                    }),
                )}
            >
              <en-segmented-item value="obj">Object (obj)</en-segmented-item>
              <en-segmented-item value="text">Typography (text)</en-segmented-item>
            </en-segmented-control>
          `,
        )}

        ${
          isText
            ? keyed(
                `${element.id}:text:${formRevision}`,
                html`
                <en-text-field
                  id=${`${baseId}-text`}
                  name=${`${formPrefix}.text`}
                  label="Verbatim Text Copy"
                  required
                  autocomplete="off"
                  placeholder="EXACT VERBATIM COPY…"
                  value=${element.text}
                  description="Exact characters to render. Specify typeface, weight, casing, material, and glow inside Description."
                  @en-input=${(event: Event) =>
                    observeLiveDraftInput(event, (val) =>
                      callbacks.onUpdateElement(index, { text: val }),
                    )}
                  @en-change=${(event: Event) =>
                    observeAcceptedChange(
                      event,
                      (host: HTMLElement & { value: string }) => host.value,
                      (val) => callbacks.onUpdateElement(index, { text: val }),
                    )}
                ></en-text-field>
                <ideogram-typography-controls
                  .element=${element}
                  .syncStatus=${callbacks.typographySyncStatus ?? null}
                  .formRevision=${formRevision}
                  .hideCanvasPreviewToggle=${true}
                ></ideogram-typography-controls>
              `,
              )
            : nothing
        }

        ${keyed(
          `${element.id}:desc:${formRevision}`,
          html`
            <en-textarea
              id=${`${baseId}-desc`}
              name=${`${formPrefix}.desc`}
              label=${`Element ${index + 1} Description`}
              required
              placeholder=${
                isText
                  ? 'Centered heavy uppercase geometric sans-serif display type…'
                  : 'Primary subject with tactile material, posture, and lighting cues…'
              }
              value=${element.desc}
              description="Single-ownership rule: give each countable prop its own element rather than re-claiming it inside a subject's description."
              @en-input=${(event: Event) =>
                observeLiveDraftInput(event, (val) =>
                  callbacks.onUpdateElement(index, { desc: val }),
                )}
              @en-change=${(event: Event) =>
                observeAcceptedChange(
                  event,
                  (host: HTMLElement & { value: string }) => host.value,
                  (val) => callbacks.onUpdateElement(index, { desc: val }),
                )}
            ></en-textarea>
          `,
        )}

        <input type="hidden" name=${`${formPrefix}.bbox_present`} value="1" />
        ${keyed(
          `${element.id}:bbox-toggle:${formRevision}`,
          html`
            <en-checkbox
              id=${`${baseId}-bbox-enabled`}
              name=${`${formPrefix}.bbox_enabled`}
              value="true"
              ?checked=${element.bboxEnabled}
              @en-change=${(event: Event) =>
                observeAcceptedChange(
                  event,
                  (host: HTMLElement & { checked: boolean }) => host.checked,
                  (checked) => callbacks.onUpdateElement(index, { bboxEnabled: checked }),
                )}
            >
              <span slot="label">
                Constrain Bounding Box <code>[y_min, x_min, y_max, x_max]</code>
              </span>
              <span slot="description">
                Normalized <code>0..1000</code> integers (<code>[0, 0]</code> top-left, vertical <strong>y</strong> first). Leave distant background clutter unboxed so shallow depth-of-field blurs naturally.
              </span>
            </en-checkbox>
          `,
        )}

        ${
          element.bboxEnabled
            ? keyed(
                `${element.id}:bbox-coords:${formRevision}`,
                html`
                <div class="bbox-grid" role="group" aria-label=${`Element ${index + 1} bounding box coordinates`}>
                  <en-number-field
                    id=${`${baseId}-bbox-ymin`}
                    name=${`${formPrefix}.y_min`}
                    label="y_min (Top 0–999)"
                    min="0"
                    max="999"
                    step="5"
                    required
                    value=${element.yMin}
                    decrement-label="Decrease y_min"
                    increment-label="Increase y_min"
                    @en-input=${(event: Event) =>
                      observeLiveDraftInput(event, (val) =>
                        callbacks.onUpdateElement(index, { yMin: val }),
                      )}
                    @en-change=${(event: Event) =>
                      observeAcceptedChange(
                        event,
                        (host: HTMLElement & { value: string }) => host.value,
                        (val) => callbacks.onUpdateElement(index, { yMin: val }),
                      )}
                  ></en-number-field>

                  <en-number-field
                    id=${`${baseId}-bbox-xmin`}
                    name=${`${formPrefix}.x_min`}
                    label="x_min (Left 0–999)"
                    min="0"
                    max="999"
                    step="5"
                    required
                    value=${element.xMin}
                    decrement-label="Decrease x_min"
                    increment-label="Increase x_min"
                    @en-input=${(event: Event) =>
                      observeLiveDraftInput(event, (val) =>
                        callbacks.onUpdateElement(index, { xMin: val }),
                      )}
                    @en-change=${(event: Event) =>
                      observeAcceptedChange(
                        event,
                        (host: HTMLElement & { value: string }) => host.value,
                        (val) => callbacks.onUpdateElement(index, { xMin: val }),
                      )}
                  ></en-number-field>

                  <en-number-field
                    id=${`${baseId}-bbox-ymax`}
                    name=${`${formPrefix}.y_max`}
                    label="y_max (Bottom 1–1000)"
                    min="1"
                    max="1000"
                    step="5"
                    required
                    value=${element.yMax}
                    decrement-label="Decrease y_max"
                    increment-label="Increase y_max"
                    @en-input=${(event: Event) =>
                      observeLiveDraftInput(event, (val) =>
                        callbacks.onUpdateElement(index, { yMax: val }),
                      )}
                    @en-change=${(event: Event) =>
                      observeAcceptedChange(
                        event,
                        (host: HTMLElement & { value: string }) => host.value,
                        (val) => callbacks.onUpdateElement(index, { yMax: val }),
                      )}
                  ></en-number-field>

                  <en-number-field
                    id=${`${baseId}-bbox-xmax`}
                    name=${`${formPrefix}.x_max`}
                    label="x_max (Right 1–1000)"
                    min="1"
                    max="1000"
                    step="5"
                    required
                    value=${element.xMax}
                    decrement-label="Decrease x_max"
                    increment-label="Increase x_max"
                    @en-input=${(event: Event) =>
                      observeLiveDraftInput(event, (val) =>
                        callbacks.onUpdateElement(index, { xMax: val }),
                      )}
                    @en-change=${(event: Event) =>
                      observeAcceptedChange(
                        event,
                        (host: HTMLElement & { value: string }) => host.value,
                        (val) => callbacks.onUpdateElement(index, { xMax: val }),
                      )}
                  ></en-number-field>
                </div>
              `,
              )
            : nothing
        }

        ${renderPaletteControls({
          idPrefix: `${baseId}-palette`,
          fieldNamePrefix: `${formPrefix}.color_palette`,
          legend: `Element ${index + 1} Local Palette (0–5 #RRGGBB Hexes)`,
          description: 'Use 2–3 key hexes on dense scenes to conserve the 2,048-token budget.',
          colors: element.colorPalette,
          maxColors: 5,
          onColorChange: (cIdx, hex) => callbacks.onElementColorChange(index, cIdx, hex),
          onAddColor: () => callbacks.onAddElementColor(index),
          onRemoveColor: (cIdx, fallbackId) =>
            callbacks.onRemoveElementColor(index, cIdx, fallbackId),
        })}
      </div>
    </div>
  `;
}

export function renderCompositionalSection(
  draft: IdeogramFormDraft,
  formRevision: number,
  callbacks: ElementsSectionCallbacks,
): TemplateResult {
  const elements = draft.caption.elements;

  return html`
    <en-card class="form-section-card">
      <div slot="header" class="section-card-header">
        <div>
          <h2 class="section-heading">Compositional Deconstruction</h2>
          <p class="section-subtitle">
            Third key: base spanning surfaces in <code>background</code>, followed by ordered hero <code>elements</code> (most important first).
          </p>
        </div>
        <en-badge variant="neutral">3 · compositional_deconstruction</en-badge>
      </div>

      <div class="section-grid">
        ${keyed(
          formRevision,
          html`
            <en-textarea
              id="field-background"
              name="background"
              label="Background &amp; Spanning Surfaces"
              required
              placeholder="Base environment, walls, floors, sky, dividing planes, and ambient bokeh details…"
              value=${draft.caption.background}
              description="Keep walls, wainscoting, floors, and sky in background (never boxed) to avoid adjacent material bleed. Add 'no cluttered text signs or stickers' on interior walls."
              @en-input=${(event: Event) =>
                observeLiveDraftInput(event, (val) => callbacks.onBackgroundChange(val))}
              @en-change=${(event: Event) =>
                observeAcceptedChange(
                  event,
                  (host: HTMLElement & { value: string }) => host.value,
                  (val) => callbacks.onBackgroundChange(val),
                )}
            ></en-textarea>
          `,
        )}

        <input type="hidden" name="elements_count" value=${String(elements.length)} />

        <div class="elements-toolbar">
          <div>
            <h3 class="subsection-heading">
              Ordered Scene Elements (${elements.length})
            </h3>
            <p class="helper-note">
              Sweet spot is 5–18 individual elements. Place primary subjects and hero props first.
            </p>
          </div>
          <div class="elements-toolbar-actions">
            <en-button
              id="field-add-obj-element"
              variant="secondary"
              size="small"
              @click=${() => callbacks.onAddElement('obj')}
            >
              <en-icon slot="prefix" name="plus" size="inherit"></en-icon>
              Add Object Element
            </en-button>
            <en-button
              id="field-add-text-element"
              variant="secondary"
              size="small"
              @click=${() => callbacks.onAddElement('text')}
            >
              <en-icon slot="prefix" name="plus" size="inherit"></en-icon>
              Add Typography Element
            </en-button>
          </div>
        </div>

        ${
          callbacks.onMagicAddElement
            ? html`
              <div
                class="elements-toolbar"
                style="padding:0.65rem 0.75rem;border-radius:8px;border:1px solid var(--en-color-line, oklch(0.5 0 0 / 0.18));background:var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));"
                data-testid="form-magic-element-bar"
              >
                <div style="flex:1 1 14rem;min-inline-size:0;">
                  <en-text-field
                    id="form-magic-idea-input"
                    label="AI Magic Element Idea (Optional)"
                    placeholder="e.g. brass lantern on the left, or vintage headline…"
                    value=${callbacks.magicIdea ?? ''}
                    @en-input=${(event: Event) =>
                      observeLiveDraftInput(event, (val) => callbacks.onMagicIdeaChange?.(val))}
                  ></en-text-field>
                </div>
                <div class="elements-toolbar-actions" style="align-self:flex-end;">
                  <en-button
                    id="form-magic-add-obj-button"
                    variant="secondary"
                    size="small"
                    ?loading=${Boolean(callbacks.magicElementBusy)}
                    ?disabled=${Boolean(callbacks.magicElementBusy)}
                    @click=${() => callbacks.onMagicAddElement?.('obj')}
                  >
                    <en-icon slot="prefix" name="sparkles" size="inherit"></en-icon>
                    + Magic Item
                  </en-button>
                  <en-button
                    id="form-magic-add-text-button"
                    variant="secondary"
                    size="small"
                    ?loading=${Boolean(callbacks.magicElementBusy)}
                    ?disabled=${Boolean(callbacks.magicElementBusy)}
                    @click=${() => callbacks.onMagicAddElement?.('text')}
                  >
                    <en-icon slot="prefix" name="sparkles" size="inherit"></en-icon>
                    + Magic Text
                  </en-button>
                </div>
              </div>
            `
            : nothing
        }

        <div class="elements-list" role="list" aria-label="Ordered scene elements">
          ${repeat(
            elements,
            (el) => el.id,
            (el, index) =>
              renderSingleElementCard(el, index, elements.length, formRevision, callbacks),
          )}
        </div>
      </div>
    </en-card>
  `;
}
