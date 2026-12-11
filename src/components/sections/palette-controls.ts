import { html, nothing, type TemplateResult } from 'lit';
import { normalizeHexColor } from '../../schema/ideogram-validator.js';
import { acceptColorFieldChange } from '../change-events.js';

export interface PaletteControlsProps {
  readonly idPrefix: string;
  readonly fieldNamePrefix: string;
  readonly legend: string;
  readonly description: string;
  readonly colors: readonly string[];
  readonly maxColors: number;
  readonly onColorChange: (index: number, hex: string) => void;
  readonly onAddColor: () => void;
  readonly onRemoveColor: (index: number, focusFallbackId: string) => void;
}

export function renderPaletteControls(props: PaletteControlsProps): TemplateResult {
  const canAdd = props.colors.length < props.maxColors;

  return html`
    <fieldset class="palette-fieldset" id=${props.idPrefix}>
      <div class="palette-header">
        <div>
          <legend class="palette-legend">${props.legend}</legend>
          <p class="palette-description">${props.description}</p>
        </div>
        <div class="palette-header-actions">
          <span class="palette-count" aria-live="off">
            ${props.colors.length} / ${props.maxColors}
          </span>
          <en-button
            id=${`${props.idPrefix}-add`}
            variant="secondary"
            size="small"
            ?disabled=${!canAdd}
            @click=${props.onAddColor}
          >
            <en-icon slot="prefix" name="plus" size="inherit"></en-icon>
            Add Color
          </en-button>
        </div>
      </div>

      ${
        props.colors.length === 0
          ? html`<p class="palette-empty">
            No hex anchors set. Add shadow-floor and accent colors to steer local exposure and tone.
          </p>`
          : html`
            <div class="palette-grid" role="list" aria-label=${props.legend}>
              ${props.colors.map((rawHex, index) => {
                const hex = normalizeHexColor(rawHex);
                const swatchId = `${props.idPrefix}-swatch-${index}`;
                const colorFieldId = `${props.idPrefix}-${index}`;
                const removeBtnId = `${props.idPrefix}-remove-${index}`;
                const fallbackId =
                  props.colors.length <= 1
                    ? `${props.idPrefix}-add`
                    : index + 1 < props.colors.length
                      ? `${props.idPrefix}-remove-${index}`
                      : `${props.idPrefix}-remove-${index - 1}`;

                return html`
                  <div class="palette-slot" role="listitem">
                    <en-swatch
                      id=${swatchId}
                      color=${hex.toLowerCase()}
                      label=${`Pick color ${index + 1} (${hex})`}
                    ></en-swatch>
                    <en-color-field
                      id=${colorFieldId}
                      for=${swatchId}
                      name=${`${props.fieldNamePrefix}[${index}]`}
                      label=${`Color ${index + 1} (${hex})`}
                      value=${hex.toLowerCase()}
                      @en-change=${(event: Event) =>
                        acceptColorFieldChange(event, (accepted) =>
                          props.onColorChange(index, accepted),
                        )}
                    ></en-color-field>
                    <en-button
                      id=${removeBtnId}
                      variant="ghost"
                      size="small"
                      icon-only
                      @click=${() => props.onRemoveColor(index, fallbackId)}
                    >
                      <en-icon slot="prefix" name="close" size="inherit"></en-icon>
                      <span slot="label">Remove color ${index + 1} (${hex})</span>
                    </en-button>
                  </div>
                `;
              })}
            </div>
          `
      }
      ${props.colors.length === 0 ? nothing : nothing}
    </fieldset>
  `;
}
