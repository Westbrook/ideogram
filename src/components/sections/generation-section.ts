import { html, nothing, type TemplateResult } from 'lit';
import { keyed } from 'lit/directives/keyed.js';
import type {
  AspectRatioPreset,
  DiffusionBearModelsStatus,
  IdeogramFormDraft,
  IdeogramOperation,
} from '../../schema/ideogram-types.js';
import {
  ASPECT_RATIO_PRESETS,
  DEFAULT_IDEOGRAM_OPERATION,
  IDEOGRAM_OPERATIONS,
} from '../../schema/ideogram-types.js';
import { observeAcceptedChange, observeLiveDraftInput } from '../change-events.js';

export interface GenerationSectionCallbacks {
  readonly onOperationChange: (op: IdeogramOperation) => void;
  readonly onModelChange: (model: string) => void;
  readonly onAspectPresetChange: (preset: AspectRatioPreset) => void;
  readonly onDimensionsChange: (width: string, height: string) => void;
  readonly onStepsChange: (steps: string) => void;
  readonly onSeedChange: (seed: string) => void;
  readonly onMagicPromptChange: (enabled: boolean) => void;
  readonly onExtendedFieldChange: (
    field: 'renderingSpeed' | 'numImages' | 'negativePrompt' | 'apiStyleType' | 'imageWeight',
    value: string,
  ) => void;
}

export interface GenerationSectionOptions {
  readonly bare?: boolean;
}

export function renderGenerationSection(
  draft: IdeogramFormDraft,
  modelsStatus: DiffusionBearModelsStatus,
  formRevision: number,
  seedRevision: number,
  callbacks: GenerationSectionCallbacks,
  options?: GenerationSectionOptions,
): TemplateResult {
  const bare = options?.bare ?? false;
  const currentOp =
    IDEOGRAM_OPERATIONS.find((item) => item.id === draft.operation) ?? DEFAULT_IDEOGRAM_OPERATION;

  const modelChoices =
    modelsStatus.models.length > 0
      ? modelsStatus.models
      : [
          {
            id: 'ideogram-4.6-dev-fp8',
            label: 'Ideogram 4.6 Dev Q4 8.7B',
            installed: true,
            defaultSteps: 12,
            maxSteps: 48,
            defaultWidth: 1024,
            defaultHeight: 1024,
            supportsBoundingBox: true,
            supportsMagicPrompt: true,
          },
        ];

  const hasCurrentModel = modelChoices.some((m) => m.id === draft.generation.model);

  const statusBadge = html`
    <en-badge variant=${currentOp.localDiffusionBearSupport === 'full' ? 'success' : 'accent'}>
      ${
        currentOp.localDiffusionBearSupport === 'full'
          ? 'Local DiffusionBear Ready'
          : 'Envelope Ready'
      }
    </en-badge>
  `;

  const body = html`
    <div class="section-grid">
      <section class=${bare ? 'prop-group' : 'section-Plain'} aria-label="Target operation and model">
        ${
          bare
            ? html`
              <div class="prop-group-header">
                <h3 class="prop-group-title">Target &amp; Model</h3>
                ${statusBadge}
              </div>
            `
            : nothing
        }
        <div class="field-row-2 prop-grid-selects">
          ${keyed(
            formRevision,
            html`
              <en-select
                id="field-operation"
                name="operation"
                label="Ideogram API Operation"
                value=${draft.operation}
                description=${currentOp.summary}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) => callbacks.onOperationChange(val as IdeogramOperation),
                  )}
              >
                ${IDEOGRAM_OPERATIONS.map(
                  (op) => html`<en-select-option value=${op.id}>${op.label}</en-select-option>`,
                )}
              </en-select>

              <en-select
                id="field-generation-model"
                name="model"
                label="Local DiffusionBear Model"
                value=${draft.generation.model}
                description="Sent as 'model' (never 'base_model') to POST /api/generate."
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) => callbacks.onModelChange(val),
                  )}
              >
                ${modelChoices.map(
                  (m) => html`
                    <en-select-option value=${m.id} ?disabled=${!m.installed}>
                      ${m.label} (${m.id})${m.installed ? '' : ' — Not installed'}
                    </en-select-option>
                  `,
                )}
                ${
                  hasCurrentModel || !draft.generation.model
                    ? nothing
                    : html`<en-select-option value=${draft.generation.model}>
                      ${draft.generation.model}
                    </en-select-option>`
                }
              </en-select>
            `,
          )}
        </div>
      </section>

      <section class=${bare ? 'prop-group' : 'section-Plain'} aria-label="Frame dimensions">
        ${bare ? html`<h3 class="prop-group-title">Frame Geometry</h3>` : nothing}
        ${keyed(
          formRevision,
          html`
            <div class="field-row-3 prop-grid-dimensions">
              <en-select
                id="field-aspect-preset"
                name="aspect_preset"
                label="Aspect Ratio Preset"
                value=${draft.generation.aspectPreset}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) => callbacks.onAspectPresetChange(val as AspectRatioPreset),
                  )}
              >
                ${ASPECT_RATIO_PRESETS.map(
                  (preset) => html`
                    <en-select-option value=${preset.preset}>${preset.label}</en-select-option>
                  `,
                )}
                <en-select-option value="custom">Custom Dimensions</en-select-option>
              </en-select>

              <en-number-field
                id="field-generation-width"
                name="width"
                label="Width (px)"
                min="256"
                max="2048"
                step="64"
                required
                value=${draft.generation.width}
                decrement-label="Decrease image width"
                increment-label="Increase image width"
                @en-input=${(event: Event) =>
                  observeLiveDraftInput(event, (val) =>
                    callbacks.onDimensionsChange(val, draft.generation.height),
                  )}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) => callbacks.onDimensionsChange(val, draft.generation.height),
                  )}
              ></en-number-field>

              <en-number-field
                id="field-generation-height"
                name="height"
                label="Height (px)"
                min="256"
                max="2048"
                step="64"
                required
                value=${draft.generation.height}
                decrement-label="Decrease image height"
                increment-label="Increase image height"
                @en-input=${(event: Event) =>
                  observeLiveDraftInput(event, (val) =>
                    callbacks.onDimensionsChange(draft.generation.width, val),
                  )}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) => callbacks.onDimensionsChange(draft.generation.width, val),
                  )}
              ></en-number-field>
            </div>
          `,
        )}
      </section>

      <section class=${bare ? 'prop-group' : 'section-Plain'} aria-label="Sampling and seed">
        ${bare ? html`<h3 class="prop-group-title">Sampling &amp; Determinism</h3>` : nothing}
        <div class="field-row-2 prop-grid-numbers">
          ${keyed(
            formRevision,
            html`
              <en-number-field
                id="field-generation-steps"
                name="steps"
                label="Sampling Steps"
                min="1"
                max="48"
                step="1"
                required
                value=${draft.generation.steps}
                description="Ideogram 4.6 Dev natively converges in 12 steps."
                decrement-label="Decrease sampling steps"
                increment-label="Increase sampling steps"
                @en-input=${(event: Event) =>
                  observeLiveDraftInput(event, (val) => callbacks.onStepsChange(val))}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) => callbacks.onStepsChange(val),
                  )}
              ></en-number-field>
            `,
          )}

          ${keyed(
            `${formRevision}:${seedRevision}`,
            html`
              <en-number-field
                id="field-generation-seed"
                name="seed"
                label="Seed (Optional)"
                min="0"
                step="1"
                value=${draft.generation.seed}
                description="Leave blank for random seed, or lock a seed across bbox and palette iterations."
                decrement-label="Decrease seed"
                increment-label="Increase seed"
                @en-input=${(event: Event) =>
                  observeLiveDraftInput(event, (val) => callbacks.onSeedChange(val))}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) => callbacks.onSeedChange(val),
                  )}
              ></en-number-field>
            `,
          )}
        </div>

        <input type="hidden" name="magic_prompt_present" value="1" />
        ${keyed(
          formRevision,
          html`
            <en-checkbox
              id="field-generation-magic-prompt"
              name="magic_prompt"
              value="true"
              ?checked=${draft.generation.magicPrompt}
              @en-change=${(event: Event) =>
                observeAcceptedChange(
                  event,
                  (host: HTMLElement & { checked: boolean }) => host.checked,
                  (checked) => callbacks.onMagicPromptChange(checked),
                )}
            >
              <span slot="label">Enable Magic Prompt VLM Rewriter</span>
              <span slot="description">
                Keep <strong>unchecked (off)</strong> for structured JSON captions; enabling invokes a VLM rewriter that alters explicit <code>[y_min, x_min, y_max, x_max]</code> coordinates and <code>#RRGGBB</code> palettes.
              </span>
            </en-checkbox>
          `,
        )}
      </section>

      <en-accordion id="extended-api-accordion">
        <en-accordion-item value="extended-ideogram-api">
          <span slot="label">Extended Ideogram API Envelope Controls</span>
          <div class="accordion-body">
            <p class="helper-note">
              Serialized in the form transport payload for full Ideogram API expansion; automatically omitted from local DiffusionBear requests to prevent HTTP 422 unknown-field rejection.
            </p>
            ${keyed(
              formRevision,
              html`
                <div class="field-row-3 prop-grid-auto">
                  <en-select
                    id="field-rendering-speed"
                    name="rendering_speed"
                    label="Rendering Speed"
                    value=${draft.generation.renderingSpeed}
                    @en-change=${(event: Event) =>
                      observeAcceptedChange(
                        event,
                        (host: HTMLElement & { value: string }) => host.value,
                        (val) => callbacks.onExtendedFieldChange('renderingSpeed', val),
                      )}
                  >
                    <en-select-option value="DEFAULT">Default</en-select-option>
                    <en-select-option value="TURBO">Turbo</en-select-option>
                    <en-select-option value="QUALITY">Quality</en-select-option>
                  </en-select>

                  <en-select
                    id="field-api-style-type"
                    name="style_type"
                    label="Ideogram API Style Type"
                    value=${draft.generation.apiStyleType}
                    @en-change=${(event: Event) =>
                      observeAcceptedChange(
                        event,
                        (host: HTMLElement & { value: string }) => host.value,
                        (val) => callbacks.onExtendedFieldChange('apiStyleType', val),
                      )}
                  >
                    <en-select-option value="AUTO">Auto</en-select-option>
                    <en-select-option value="GENERAL">General</en-select-option>
                    <en-select-option value="REALISTIC">Realistic</en-select-option>
                    <en-select-option value="DESIGN">Design</en-select-option>
                    <en-select-option value="RENDER_3D">3D Render</en-select-option>
                    <en-select-option value="ANIME">Anime</en-select-option>
                  </en-select>

                  <en-number-field
                    id="field-generation-num-images"
                    name="num_images"
                    label="Candidate Count"
                    min="1"
                    max="8"
                    step="1"
                    value=${draft.generation.numImages}
                    decrement-label="Decrease candidate count"
                    increment-label="Increase candidate count"
                    @en-change=${(event: Event) =>
                      observeAcceptedChange(
                        event,
                        (host: HTMLElement & { value: string }) => host.value,
                        (val) => callbacks.onExtendedFieldChange('numImages', val),
                      )}
                  ></en-number-field>
                </div>

                <div class="field-row-2 prop-grid-auto">
                  <en-text-field
                    id="field-negative-prompt"
                    name="negative_prompt"
                    label="Negative Prompt (Ideogram Cloud Envelope)"
                    autocomplete="off"
                    placeholder="Optional negative terms for cloud endpoints…"
                    value=${draft.generation.negativePrompt}
                    description="Ideogram 4.6 Dev local DiT has supports_negative=false; express exclusions directly inside lighting and background."
                    @en-input=${(event: Event) =>
                      observeLiveDraftInput(event, (val) =>
                        callbacks.onExtendedFieldChange('negativePrompt', val),
                      )}
                    @en-change=${(event: Event) =>
                      observeAcceptedChange(
                        event,
                        (host: HTMLElement & { value: string }) => host.value,
                        (val) => callbacks.onExtendedFieldChange('negativePrompt', val),
                      )}
                  ></en-text-field>

                  <en-number-field
                    id="field-image-weight"
                    name="image_weight"
                    label="Remix Image Weight (1–100)"
                    min="1"
                    max="100"
                    step="1"
                    value=${draft.generation.imageWeight}
                    description="Used when operation is Image Remix."
                    decrement-label="Decrease image weight"
                    increment-label="Increase image weight"
                    @en-change=${(event: Event) =>
                      observeAcceptedChange(
                        event,
                        (host: HTMLElement & { value: string }) => host.value,
                        (val) => callbacks.onExtendedFieldChange('imageWeight', val),
                      )}
                  ></en-number-field>
                </div>
              `,
            )}
          </div>
        </en-accordion-item>
      </en-accordion>
    </div>
  `;

  if (bare) {
    return body;
  }

  return html`
    <en-card class="form-section-card">
      <div slot="header" class="section-card-header">
        <div>
          <h2 class="section-heading">Operation &amp; Generation Envelope</h2>
          <p class="section-subtitle">
            Request parameters stay strictly in the form envelope outside the serialized JSON caption.
          </p>
        </div>
        ${statusBadge}
      </div>
      ${body}
    </en-card>
  `;
}
