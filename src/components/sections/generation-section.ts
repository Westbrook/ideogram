import { html, nothing, type TemplateResult } from 'lit';
import { keyed } from 'lit/directives/keyed.js';
import type {
  AspectRatioPreset,
  DiffusionBearModelsStatus,
  IdeogramFormDraft,
  IdeogramOperation,
  MegapixelTier,
} from '../../schema/ideogram-types.js';
import {
  ASPECT_RATIO_PRESETS,
  COMFYUI_SUPPORTED_OPERATIONS,
  DEFAULT_IDEOGRAM_OPERATION,
  IDEOGRAM_OPERATIONS,
} from '../../schema/ideogram-types.js';
import { observeAcceptedChange, observeLiveDraftInput } from '../change-events.js';

export interface GenerationSectionCallbacks {
  readonly onOperationChange: (op: IdeogramOperation) => void;
  readonly onModelChange: (model: string) => void;
  readonly onAspectPresetChange: (preset: AspectRatioPreset) => void;
  readonly onMegapixelTierChange?: (tier: MegapixelTier) => void;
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
  const isComfyBackend = modelsStatus.activeBackend !== 'diffusionbear';

  const modelChoices =
    modelsStatus.models.length > 0
      ? modelsStatus.models
      : [
          {
            id: isComfyBackend ? 'ideogram_4.6_int8_convrot.safetensors' : 'ideogram-4.6-dev-fp8',
            label: isComfyBackend
              ? 'Ideogram 4.6 Dev (ComfyUI int8 convrot)'
              : 'Ideogram 4.6 Dev Q4 8.7B',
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

  const runsLive =
    (isComfyBackend
      ? currentOp.localComfyUiSupport === 'full'
      : currentOp.localDiffusionBearSupport === 'full') ||
    Boolean(modelsStatus.ideogramApiConfigured);

  const statusBadge = html`
    <en-badge variant=${runsLive ? 'success' : 'accent'}>
      ${runsLive ? (isComfyBackend ? 'ComfyUI local' : 'Direct generation') : 'Export only'}
    </en-badge>
  `;

  const parsedSteps = Number.parseInt(draft.generation.steps, 10);
  const qualityPresetValue =
    parsedSteps === 8 ? '8' : parsedSteps === 12 ? '12' : parsedSteps === 24 ? '24' : '';
  const activeTier: MegapixelTier = draft.generation.megapixelTier ?? '1mp';
  const hasLockedComposition = draft.generation.seed.trim().length > 0;

  const body = html`
    <div class="section-grid">
      <section class=${bare ? 'prop-group' : 'section-Plain'} aria-label="Target mode and model">
        ${
          bare
            ? html`
              <div class="prop-group-header">
                <h3 class="prop-group-title">Mode &amp; Model</h3>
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
                label="Workflow Mode"
                value=${draft.operation}
                description="ComfyUI Ideogram 4.6 runs Create, Precise Edit (Snapback), and Multi-Ref Compose locally."
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) => callbacks.onOperationChange(val as IdeogramOperation),
                  )}
              >
                ${COMFYUI_SUPPORTED_OPERATIONS.map(
                  (op) => html`
                    <en-select-option value=${op.id}>${op.label}</en-select-option>
                  `,
                )}
              </en-select>

              <en-select
                id="field-generation-model"
                name="model"
                label="Image Model"
                value=${draft.generation.model}
                description="Choose which installed Ideogram 4.6 checkpoint renders your image."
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
        ${
          !runsLive
            ? html`
              <p class="helper-note" data-testid="export-only-mode-hint">
                Export only — connect an Ideogram account key in settings to run this directly.
              </p>
            `
            : nothing
        }
      </section>

      <section class=${bare ? 'prop-group' : 'section-Plain'} aria-label="Output size">
        ${bare ? html`<h3 class="prop-group-title">Output Size</h3>` : nothing}
        ${keyed(
          formRevision,
          html`
            <div class="field-row-3 prop-grid-dimensions">
              <en-select
                id="field-aspect-preset"
                name="aspect_preset"
                label="Aspect Ratio"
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

              ${
                draft.generation.aspectPreset === 'custom'
                  ? html`
                    <en-number-field
                      id="field-generation-width"
                      name="width"
                      label="Width (px)"
                      min="256"
                      max="4096"
                      step="32"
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
                      max="4096"
                      step="32"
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
                  `
                  : html`
                    <input type="hidden" name="width" value=${draft.generation.width} />
                    <input type="hidden" name="height" value=${draft.generation.height} />
                    <input type="hidden" name="megapixel_tier" value=${activeTier} />
                    ${
                      callbacks.onMegapixelTierChange
                        ? html`
                          <en-toggle-group
                            id="field-megapixel-tier"
                            joined
                            size="small"
                            label="Resolution Tier"
                            .allowEmpty=${false}
                            .items=${[
                              { value: '1mp', label: '1 MP Fast' },
                              { value: '2mp', label: '2 MP Crisp Type' },
                              { value: '4mp', label: '4 MP Ultra' },
                            ]}
                            .value=${[activeTier]}
                            @en-change=${(
                              event: CustomEvent<{ readonly proposed?: readonly string[] }>,
                            ) => {
                              const next = event.detail?.proposed?.[0] as MegapixelTier | undefined;
                              if (next) callbacks.onMegapixelTierChange?.(next);
                            }}
                          ></en-toggle-group>
                        `
                        : nothing
                    }
                  `
              }
            </div>
          `,
        )}
      </section>

      <section class=${bare ? 'prop-group' : 'section-Plain'} aria-label="Quality and repeatability">
        ${bare ? html`<h3 class="prop-group-title">Quality &amp; Consistency</h3>` : nothing}
        ${keyed(
          `${formRevision}:${qualityPresetValue}`,
          html`
            <en-toggle-group
              id="field-quality-preset"
              joined
              size="small"
              label="Image Quality"
              .allowEmpty=${false}
              .items=${[
                { value: '8', label: 'Fast Draft' },
                { value: '12', label: 'Balanced' },
                { value: '24', label: 'High Detail' },
              ]}
              .value=${qualityPresetValue ? [qualityPresetValue] : []}
              @en-change=${(event: CustomEvent<{ readonly proposed?: readonly string[] }>) => {
                const next = event.detail?.proposed?.[0];
                if (next) callbacks.onStepsChange(next);
              }}
            ></en-toggle-group>
          `,
        )}
        ${
          !qualityPresetValue && draft.generation.steps
            ? html`<p class="helper-note">Custom quality: ${draft.generation.steps} steps (adjust in Advanced below).</p>`
            : nothing
        }

        ${keyed(
          `${formRevision}:${seedRevision}:${hasLockedComposition}`,
          html`
            <en-switch
              id="field-keep-composition-switch"
              size="small"
              ?checked=${hasLockedComposition}
              @en-change=${(event: Event) =>
                observeAcceptedChange(
                  event,
                  (host: HTMLElement & { checked: boolean }) => host.checked,
                  (checked) => {
                    if (checked) {
                      const nextSeed =
                        draft.generation.seed.trim() ||
                        String(Math.floor(100000 + Math.random() * 900000));
                      callbacks.onSeedChange(nextSeed);
                    } else {
                      callbacks.onSeedChange('');
                    }
                  },
                )}
            >
              <span slot="label">Keep same composition</span>
              <span slot="description">
                ${
                  hasLockedComposition
                    ? `Keeping layout consistent (#${draft.generation.seed.trim()}) while you tweak details.`
                    : 'New variation each time you generate.'
                }
              </span>
            </en-switch>
          `,
        )}

        <en-accordion id="advanced-quality-accordion">
          <en-accordion-item value="advanced-quality-seed">
            <span slot="label">Advanced (Steps &amp; Seed)</span>
            <div class="accordion-body">
              <div class="field-row-2 prop-grid-numbers">
                ${keyed(
                  formRevision,
                  html`
                    <en-number-field
                      id="field-generation-steps"
                      name="steps"
                      label="Custom Steps (1–48)"
                      min="1"
                      max="48"
                      step="1"
                      required
                      value=${draft.generation.steps}
                      description="Fine-tune detail steps between 1 and 48."
                      decrement-label="Decrease detail steps"
                      increment-label="Increase detail steps"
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
                      description="Leave blank for a new variation each time, or enter a number to reproduce a composition."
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
            </div>
          </en-accordion-item>
        </en-accordion>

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
              <span slot="label">Allow Automatic Prompt Rewriting (Magic Prompt)</span>
              <span slot="description">
                Keep <strong>unchecked</strong> so your exact canvas layout, text wording, and colors are followed faithfully.
              </span>
            </en-checkbox>
          `,
        )}
      </section>

      <en-accordion id="extended-api-accordion">
        <en-accordion-item value="extended-ideogram-api">
          <span slot="label">Additional Render &amp; Remix Options</span>
          <div class="accordion-body">
            <p class="helper-note">
              Used for cloud Edit, Remix, Reframe, and Upscale renders or exported requests.
            </p>
            ${keyed(
              formRevision,
              html`
                <div class="field-row-3 prop-grid-auto">
                  <en-select
                    id="field-rendering-speed"
                    name="rendering_speed"
                    label="Render Speed"
                    value=${draft.generation.renderingSpeed}
                    @en-change=${(event: Event) =>
                      observeAcceptedChange(
                        event,
                        (host: HTMLElement & { value: string }) => host.value,
                        (val) => callbacks.onExtendedFieldChange('renderingSpeed', val),
                      )}
                  >
                    <en-select-option value="DEFAULT">Balanced</en-select-option>
                    <en-select-option value="TURBO">Fast (Turbo)</en-select-option>
                    <en-select-option value="QUALITY">Highest Quality</en-select-option>
                  </en-select>

                  <en-select
                    id="field-api-style-type"
                    name="style_type"
                    label="Style Preset"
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
                    label="Variations"
                    min="1"
                    max="8"
                    step="1"
                    value=${draft.generation.numImages}
                    decrement-label="Decrease variations"
                    increment-label="Increase variations"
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
                    label="Things to Avoid (Optional)"
                    autocomplete="off"
                    placeholder="Optional terms to exclude when supported…"
                    value=${draft.generation.negativePrompt}
                    description="For best results on all models, also describe exclusions directly in Lighting and Background."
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
                    label="Source Image Influence (1–100)"
                    min="1"
                    max="100"
                    step="1"
                    value=${draft.generation.imageWeight}
                    description="Controls how closely Remix follows the original image."
                    decrement-label="Decrease source influence"
                    increment-label="Increase source influence"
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
          <h2 class="section-heading">Render &amp; Mode Settings</h2>
          <p class="section-subtitle">
            Choose what you want to create, output dimensions, quality, and seed.
          </p>
        </div>
        ${statusBadge}
      </div>
      ${body}
    </en-card>
  `;
}
