import { html, nothing, type TemplateResult } from 'lit';
import { keyed } from 'lit/directives/keyed.js';
import type { IdeogramFormDraft, StyleBranch } from '../../schema/ideogram-types.js';
import { observeAcceptedChange, observeLiveDraftInput } from '../change-events.js';
import type { PaletteExtractorApplyDetail } from '../ideogram-palette-extractor.js';
import { renderPaletteControls } from './palette-controls.js';

export interface StyleSectionCallbacks {
  readonly onCaptionFieldChange: (
    field: 'highLevelDescription' | 'aesthetics' | 'lighting' | 'photo' | 'medium' | 'artStyle',
    value: string,
  ) => void;
  readonly onStyleEnabledChange: (enabled: boolean) => void;
  readonly onStyleBranchChange: (branch: StyleBranch) => void;
  readonly onStyleColorChange: (index: number, hex: string) => void;
  readonly onAddStyleColor: () => void;
  readonly onRemoveStyleColor: (index: number, focusFallbackId: string) => void;
  readonly onApplyExtractedPalette?: (detail: PaletteExtractorApplyDetail) => void;
}

export function renderNarrativeAndStyleSection(
  draft: IdeogramFormDraft,
  formRevision: number,
  callbacks: StyleSectionCallbacks,
): TemplateResult {
  const isArtBranch = draft.caption.styleBranch === 'art_style';

  return html`
    <en-card class="form-section-card">
      <div slot="header" class="section-card-header">
        <div>
          <h2 class="section-heading">High-Level Narrative &amp; Camera</h2>
          <p class="section-subtitle">
            First key in Ideogram 4.6 Dev’s grammar: lock one physical 3D camera angle, setting, subjects, exact hero prop counts, and action.
          </p>
        </div>
        <en-badge variant="neutral">1 · high_level_description</en-badge>
      </div>

      ${keyed(
        formRevision,
        html`
          <en-textarea
            id="field-high-level-description"
            name="high_level_description"
            label="High-Level Description"
            required
            placeholder="Three-quarter angle 35mm documentary photograph of…"
            value=${draft.caption.highLevelDescription}
            description="1–2 sentences. Use oblique three-quarter angles along counters or tables so dividing planes stay physically consistent."
            @en-input=${(event: Event) =>
              observeLiveDraftInput(event, (val) =>
                callbacks.onCaptionFieldChange('highLevelDescription', val),
              )}
            @en-change=${(event: Event) =>
              observeAcceptedChange(
                event,
                (host: HTMLElement & { value: string }) => host.value,
                (val) => callbacks.onCaptionFieldChange('highLevelDescription', val),
              )}
          ></en-textarea>
        `,
      )}
    </en-card>

    <en-card class="form-section-card">
      <div slot="header" class="section-card-header">
        <div>
          <h2 class="section-heading">Style &amp; Global Palette</h2>
          <p class="section-subtitle">
            Second key: choose either the Photograph branch or the Art &amp; Design branch (mutually exclusive).
          </p>
        </div>
        <en-badge variant="neutral">2 · style_description</en-badge>
      </div>

      <div class="section-grid">
        <input type="hidden" name="style_enabled_present" value="1" />
        ${keyed(
          formRevision,
          html`
            <en-checkbox
              id="field-style-enabled"
              name="style_enabled"
              value="true"
              ?checked=${draft.caption.styleEnabled}
              @en-change=${(event: Event) =>
                observeAcceptedChange(
                  event,
                  (host: HTMLElement & { checked: boolean }) => host.checked,
                  (checked) => callbacks.onStyleEnabledChange(checked),
                )}
            >
              <span slot="label">Include <code>style_description</code> Block</span>
              <span slot="description">
                Controls film/art medium, directional lighting constraints, and up to 16 global hex anchors.
              </span>
            </en-checkbox>
          `,
        )}

        ${
          draft.caption.styleEnabled
            ? html`
              ${keyed(
                formRevision,
                html`
                  <en-segmented-control
                    id="field-style-branch"
                    name="style_branch"
                    label="Style Grammar Branch"
                    value=${draft.caption.styleBranch}
                    @en-change=${(event: Event) =>
                      observeAcceptedChange(
                        event,
                        (host: HTMLElement & { value: string }) => host.value,
                        (val) => callbacks.onStyleBranchChange(val as StyleBranch),
                      )}
                  >
                    <en-segmented-item value="photo">
                      Photograph (photo → medium)
                    </en-segmented-item>
                    <en-segmented-item value="art_style">
                      Art &amp; Design (medium → art_style)
                    </en-segmented-item>
                  </en-segmented-control>

                  <en-text-field
                    id="field-style-aesthetics"
                    name="style_aesthetics"
                    label="Aesthetics"
                    autocomplete="off"
                    placeholder="Mood, era, tactile surface finish, film or paper grain…"
                    value=${draft.caption.aesthetics}
                    @en-input=${(event: Event) =>
                      observeLiveDraftInput(event, (val) =>
                        callbacks.onCaptionFieldChange('aesthetics', val),
                      )}
                    @en-change=${(event: Event) =>
                      observeAcceptedChange(
                        event,
                        (host: HTMLElement & { value: string }) => host.value,
                        (val) => callbacks.onCaptionFieldChange('aesthetics', val),
                      )}
                  ></en-text-field>

                  <en-textarea
                    id="field-style-lighting"
                    name="style_lighting"
                    label="Lighting"
                    placeholder="Named light sources, direction, contrast ratio, shadow depth…"
                    value=${draft.caption.lighting}
                    description="For moody or dim scenes, explicitly state 'low-key lighting, deep shadows, high contrast, no bright studio fill light'."
                    @en-input=${(event: Event) =>
                      observeLiveDraftInput(event, (val) =>
                        callbacks.onCaptionFieldChange('lighting', val),
                      )}
                    @en-change=${(event: Event) =>
                      observeAcceptedChange(
                        event,
                        (host: HTMLElement & { value: string }) => host.value,
                        (val) => callbacks.onCaptionFieldChange('lighting', val),
                      )}
                  ></en-textarea>
                `,
              )}

              ${
                isArtBranch
                  ? keyed(
                      `art:${formRevision}`,
                      html`
                      <en-text-field
                        id="field-style-medium"
                        name="style_medium"
                        label="Medium (Serialized Before art_style)"
                        autocomplete="off"
                        placeholder="risograph print poster, vector illustration, oil painting…"
                        value=${draft.caption.medium}
                        description="Use a concrete physical or graphic medium; avoid vague 'digital art'."
                        @en-input=${(event: Event) =>
                          observeLiveDraftInput(event, (val) =>
                            callbacks.onCaptionFieldChange('medium', val),
                          )}
                        @en-change=${(event: Event) =>
                          observeAcceptedChange(
                            event,
                            (host: HTMLElement & { value: string }) => host.value,
                            (val) => callbacks.onCaptionFieldChange('medium', val),
                          )}
                      ></en-text-field>

                      <en-textarea
                        id="field-style-art-style"
                        name="style_art_style"
                        label="Art Style"
                        placeholder="Movement, line weight, print registration, shading technique…"
                        value=${draft.caption.artStyle}
                        @en-input=${(event: Event) =>
                          observeLiveDraftInput(event, (val) =>
                            callbacks.onCaptionFieldChange('artStyle', val),
                          )}
                        @en-change=${(event: Event) =>
                          observeAcceptedChange(
                            event,
                            (host: HTMLElement & { value: string }) => host.value,
                            (val) => callbacks.onCaptionFieldChange('artStyle', val),
                          )}
                      ></en-textarea>
                    `,
                    )
                  : keyed(
                      `photo:${formRevision}`,
                      html`
                      <en-textarea
                        id="field-style-photo"
                        name="style_photo"
                        label="Photo Optics &amp; Stock"
                        placeholder="35mm tungsten film, 50mm f/1.4 lens, shallow depth of field…"
                        value=${draft.caption.photo}
                        description="Specify film stock/sensor, focal length, aperture, focus plane, and bokeh quality."
                        @en-input=${(event: Event) =>
                          observeLiveDraftInput(event, (val) =>
                            callbacks.onCaptionFieldChange('photo', val),
                          )}
                        @en-change=${(event: Event) =>
                          observeAcceptedChange(
                            event,
                            (host: HTMLElement & { value: string }) => host.value,
                            (val) => callbacks.onCaptionFieldChange('photo', val),
                          )}
                      ></en-textarea>

                      <en-text-field
                        id="field-style-medium"
                        name="style_medium"
                        label="Medium (Serialized After photo)"
                        autocomplete="off"
                        placeholder="photograph, 35mm film still, polaroid…"
                        value=${draft.caption.medium}
                        @en-input=${(event: Event) =>
                          observeLiveDraftInput(event, (val) =>
                            callbacks.onCaptionFieldChange('medium', val),
                          )}
                        @en-change=${(event: Event) =>
                          observeAcceptedChange(
                            event,
                            (host: HTMLElement & { value: string }) => host.value,
                            (val) => callbacks.onCaptionFieldChange('medium', val),
                          )}
                      ></en-text-field>
                    `,
                    )
              }

              ${
                callbacks.onApplyExtractedPalette
                  ? html`
                    <ideogram-palette-extractor
                      @ideogram-palette-apply=${(ev: CustomEvent<PaletteExtractorApplyDetail>) =>
                        callbacks.onApplyExtractedPalette?.(ev.detail)}
                    ></ideogram-palette-extractor>
                  `
                  : nothing
              }

              ${renderPaletteControls({
                idPrefix: 'field-style-palette',
                fieldNamePrefix: 'style_color_palette',
                legend: 'Global Color Palette (1–16 #RRGGBB Hex Anchors)',
                description:
                  'Include dark shadow-floor hexes (e.g. #0E0907), midtones, highlights, and key accents.',
                colors: draft.caption.colorPalette,
                maxColors: 16,
                onColorChange: callbacks.onStyleColorChange,
                onAddColor: callbacks.onAddStyleColor,
                onRemoveColor: callbacks.onRemoveStyleColor,
              })}
            `
            : nothing
        }
      </div>
    </en-card>
  `;
}
