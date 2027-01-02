/**
 * SSR-safe Lit templates for Suite 13 (`reference-multi-fidelity-v1`):
 * - Preflight banner summarizing manifest hygiene & disjoint slot pairs
 * - 3-column comparison matrix grouped by `bindingMode` (`same-subject` | `cross-subject`)
 * - Multi-box SVG overlay showing both `image 1` (character) and `image 2` (costume) target bboxes
 * - Trial Inspector section exposing prompt-application, fidelity, bleed, cross-bleed & probe telemetry
 *
 * Uses En Reve controls and zero inline styles.
 */
import { css, html, nothing, type TemplateResult } from 'lit';
import type {
  MultiRefArmId,
  MultiRefBindingMode,
  MultiRefManifestCase,
  MultiRefSlotAudit,
} from '../schema/harvest-types.js';
import type { EvalTrialRecord } from '../state/eval-metrics.js';
import {
  MULTI_REF_ARMS,
  validateMultiRefManifest,
} from '../state/reference-multi-fidelity-eval-suite.js';

export const multiRefPanelStyles = css`
  .mrf-banner {
    display: flex;
    flex-direction: column;
    gap: var(--en-space-2, 0.5rem);
    padding: var(--en-space-3, 0.75rem) var(--en-space-4, 1rem);
    border: 1px solid var(--en-color-border-subtle, #2a2f36);
    border-radius: var(--en-radius-md, 0.5rem);
    background: var(--en-color-surface-raised, #16191e);
  }

  .mrf-banner-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--en-space-2, 0.5rem);
  }

  .mrf-banner-title {
    font-weight: 600;
    font-size: var(--en-font-size-sm, 0.875rem);
    color: var(--en-color-text-primary, #f0f2f5);
  }

  .mrf-banner-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--en-space-2, 0.5rem);
    font-size: var(--en-font-size-xs, 0.75rem);
    color: var(--en-color-text-secondary, #9aa4b2);
  }

  .mrf-section {
    display: flex;
    flex-direction: column;
    gap: var(--en-space-4, 1rem);
  }

  .mrf-mode-heading {
    margin: 0;
    font-size: var(--en-font-size-sm, 0.875rem);
    font-weight: 600;
    color: var(--en-color-text-primary, #f0f2f5);
    display: flex;
    align-items: center;
    gap: var(--en-space-2, 0.5rem);
  }

  .mrf-case-group {
    display: grid;
    grid-template-columns: minmax(14rem, 18rem) repeat(3, minmax(0, 1fr));
    gap: var(--en-space-3, 0.75rem);
    padding: var(--en-space-3, 0.75rem);
    border: 1px solid var(--en-color-border-subtle, #2a2f36);
    border-radius: var(--en-radius-md, 0.5rem);
    background: var(--en-color-surface-raised, #16191e);
  }

  .mrf-source-col {
    display: flex;
    flex-direction: column;
    gap: var(--en-space-2, 0.5rem);
  }

  .mrf-case-title {
    font-size: var(--en-font-size-xs, 0.75rem);
    font-weight: 600;
    color: var(--en-color-text-primary, #f0f2f5);
  }

  .mrf-source-pair {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--en-space-2, 0.5rem);
  }

  .mrf-plate-card {
    display: flex;
    flex-direction: column;
    gap: var(--en-space-1, 0.25rem);
    font-size: 0.7rem;
    color: var(--en-color-text-secondary, #9aa4b2);
  }

  .mrf-arm-cell {
    display: flex;
    flex-direction: column;
    gap: var(--en-space-2, 0.5rem);
    padding: var(--en-space-2, 0.5rem);
    border: 1px solid var(--en-color-border-subtle, #2a2f36);
    border-radius: var(--en-radius-sm, 0.375rem);
    background: var(--en-color-surface-base, #0f1216);
  }

  .mrf-arm-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--en-space-2, 0.5rem);
    font-size: var(--en-font-size-xs, 0.75rem);
  }

  .mrf-arm-label {
    font-weight: 600;
    color: var(--en-color-text-primary, #f0f2f5);
  }

  .mrf-badges {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
  }

  .mrf-stage {
    position: relative;
    display: block;
    width: 100%;
    border-radius: var(--en-radius-sm, 0.375rem);
    overflow: hidden;
  }

  .mrf-overlay-svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
  }

  .mrf-bbox-slot-1 {
    fill: rgba(56, 189, 248, 0.08);
    stroke: #38bdf8;
    stroke-width: 6;
  }

  .mrf-bbox-slot-2 {
    fill: rgba(251, 191, 36, 0.08);
    stroke: #fbbf24;
    stroke-width: 6;
    stroke-dasharray: 18 10;
  }

  .mrf-bbox-label-1 {
    fill: #38bdf8;
    font-size: 36px;
    font-weight: 700;
  }

  .mrf-bbox-label-2 {
    fill: #fbbf24;
    font-size: 36px;
    font-weight: 700;
  }

  .mrf-inspect-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
    gap: var(--en-space-2, 0.5rem);
    margin-block-start: var(--en-space-2, 0.5rem);
  }

  .mrf-metric-kv {
    display: flex;
    justify-content: space-between;
    font-size: var(--en-font-size-xs, 0.75rem);
    padding: 0.25rem 0.5rem;
    border-radius: var(--en-radius-sm, 0.25rem);
    background: var(--en-color-surface-raised, #16191e);
    color: var(--en-color-text-secondary, #9aa4b2);
  }

  .mrf-metric-kv strong {
    color: var(--en-color-text-primary, #f0f2f5);
    font-variant-numeric: tabular-nums;
  }

  .mrf-error-note {
    font-size: var(--en-font-size-xs, 0.75rem);
    color: var(--en-color-danger, #f87171);
  }

  @media (max-width: 980px) {
    .mrf-case-group {
      grid-template-columns: 1fr;
    }
  }
`;

function fmtNoul(val: number | null | undefined): string {
  return typeof val === 'number' && Number.isFinite(val) ? val.toFixed(2) : '—';
}

interface ParsedPromptElementOverlay {
  readonly index: number;
  readonly bbox: readonly [number, number, number, number];
  readonly desc: string;
  readonly refs: readonly number[];
}

function extractPromptElementOverlays(
  jsonStr: string | undefined,
): readonly ParsedPromptElementOverlay[] {
  if (!jsonStr) return [];
  try {
    const parsed = JSON.parse(jsonStr) as {
      compositional_deconstruction?: {
        elements?: { bbox?: unknown; desc?: unknown }[];
      };
    };
    const elements = parsed.compositional_deconstruction?.elements;
    if (!Array.isArray(elements)) return [];
    const out: ParsedPromptElementOverlay[] = [];
    for (let i = 0; i < elements.length; i += 1) {
      const el = elements[i];
      if (!el || !Array.isArray(el.bbox) || el.bbox.length !== 4) continue;
      const [yMin, xMin, yMax, xMax] = el.bbox.map(Number);
      if (
        !Number.isFinite(yMin) ||
        !Number.isFinite(xMin) ||
        !Number.isFinite(yMax) ||
        !Number.isFinite(xMax) ||
        yMin >= yMax ||
        xMin >= xMax
      ) {
        continue;
      }
      const desc = typeof el.desc === 'string' ? el.desc : '';
      const lower = desc.toLowerCase();
      const refs: number[] = [];
      if (lower.includes('image 1')) refs.push(1);
      if (lower.includes('image 2')) refs.push(2);
      out.push({
        index: i,
        bbox: [yMin, xMin, yMax, xMax],
        desc,
        refs,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function renderMultiBBoxOverlay(
  slots: readonly MultiRefSlotAudit[],
  promptJson?: string,
): TemplateResult | typeof nothing {
  const promptElements = extractPromptElementOverlays(promptJson);
  const items =
    promptElements.length > 0
      ? promptElements.map((el) => ({
          bbox: el.bbox,
          isFirst: el.refs.includes(1) || (!el.refs.includes(2) && el.index === 0),
          label:
            el.refs.length > 0
              ? `el ${el.index} · ${el.refs.map((r) => `img ${r}`).join(' + ')}`
              : `el ${el.index}`,
        }))
      : slots.map((slot) => ({
          bbox: slot.targetBBox,
          isFirst: slot.slotIndex === 1,
          label: `img ${slot.slotIndex} (${slot.role})`,
        }));

  if (items.length === 0) return nothing;

  return html`
    <svg
      slot="overlay"
      class="mrf-overlay-svg"
      viewBox="0 0 1000 1000"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      ${items.map((item) => {
        const [yMin, xMin, yMax, xMax] = item.bbox;
        const w = Math.max(1, xMax - xMin);
        const h = Math.max(1, yMax - yMin);
        return html`
          <rect
            class=${item.isFirst ? 'mrf-bbox-slot-1' : 'mrf-bbox-slot-2'}
            x=${xMin}
            y=${yMin}
            width=${w}
            height=${h}
          ></rect>
          <text
            class=${item.isFirst ? 'mrf-bbox-label-1' : 'mrf-bbox-label-2'}
            x=${xMin + 12}
            y=${Math.max(40, yMin + 40)}
          >
            ${item.label}
          </text>
        `;
      })}
    </svg>
  `;
}

export function renderMultiRefPreflightBanner(params: {
  readonly cases: readonly MultiRefManifestCase[];
}): TemplateResult {
  const { cases } = params;
  const issues = validateMultiRefManifest(cases);
  const readyCount = cases.filter((c) => c.availableOnDisk !== false).length;
  const sameCount = cases.filter((c) => c.bindingMode === 'same-subject').length;
  const crossCount = cases.filter((c) => c.bindingMode === 'cross-subject').length;

  return html`
    <section class="mrf-banner" aria-label="Multi-reference shootout preflight">
      <div class="mrf-banner-row">
        <span class="mrf-banner-title">
          Phase 4B Combined Multi-Reference Shootout (3 arms × 2 binding modes)
        </span>
        <div class="mrf-badges">
          <en-badge variant=${issues.length === 0 ? 'success' : 'warning'} size="small">
            ${issues.length === 0 ? 'Disjoint pairs valid' : `${issues.length} manifest issue(s)`}
          </en-badge>
          <en-badge variant="neutral" size="small">
            ${readyCount}/${cases.length} cases on disk
          </en-badge>
        </div>
      </div>
      <div class="mrf-banner-meta">
        <span>Same-subject: ${sameCount}</span>
        <span>Cross-subject: ${crossCount}</span>
        <span>Arms: No Ref · Raw BBox Crop (Qwen JSON) · BiRefNet Cutout (Qwen JSON)</span>
        <span>Judge: unified 3-image d1-omni:2b (/v1/systemone)</span>
      </div>
      ${
        issues.length > 0
          ? html`<div class="mrf-error-note">
            ${issues.map((i) => `${i.caseId}: ${i.message}`).join(' · ')}
          </div>`
          : nothing
      }
    </section>
  `;
}

export function renderMultiRefMatrix(
  trials: readonly EvalTrialRecord[],
  options?: { readonly onInspect?: (trial: EvalTrialRecord) => void },
): TemplateResult {
  const mrfTrials = trials.filter((t) => Boolean(t.multiRefAudit));
  if (mrfTrials.length === 0) {
    return html`<p class="mrf-banner-meta">No combined multi-reference trials recorded yet.</p>`;
  }

  const byMode = new Map<MultiRefBindingMode, Map<string, EvalTrialRecord[]>>([
    ['same-subject', new Map()],
    ['cross-subject', new Map()],
  ]);

  for (const t of mrfTrials) {
    const audit = t.multiRefAudit;
    if (!audit) continue;
    const modeMap = byMode.get(audit.bindingMode);
    if (!modeMap) continue;
    const list = modeMap.get(audit.caseId) ?? [];
    list.push(t);
    modeMap.set(audit.caseId, list);
  }

  const modes: readonly MultiRefBindingMode[] = ['same-subject', 'cross-subject'];

  return html`
    <section class="mrf-section" aria-label="Combined Multi-Reference Comparison Matrix">
      ${modes.map((mode) => {
        const casesMap = byMode.get(mode);
        if (!casesMap || casesMap.size === 0) return nothing;
        return html`
          <h4 class="mrf-mode-heading">
            <en-badge variant="neutral" size="small">${mode}</en-badge>
            <span>${casesMap.size} case(s)</span>
          </h4>
          ${[...casesMap.entries()].map(([caseId, caseTrials]) => {
            const firstAudit = caseTrials[0]?.multiRefAudit;
            const slots = firstAudit?.slots ?? [];
            return html`
              <div class="mrf-case-group" data-mrf-case-id=${caseId}>
                <div class="mrf-source-col">
                  <div class="mrf-case-title">${caseId}</div>
                  <div class="mrf-source-pair">
                    ${slots.map(
                      (slot) => html`
                        <div class="mrf-plate-card">
                          <span>img ${slot.slotIndex} · ${slot.role}</span>
                          ${
                            slot.sourceCropUrl
                              ? html`
                                <ideogram-expandable-image
                                  src=${slot.sourceCropUrl}
                                  alt=${`Source crop ${slot.slotIndex} ${slot.entityLabel}`}
                                ></ideogram-expandable-image>
                              `
                              : html`<span>${slot.fixtureId}</span>`
                          }
                        </div>
                      `,
                    )}
                  </div>
                </div>
                ${MULTI_REF_ARMS.map((arm) => {
                  const trial = caseTrials.find((t) => t.multiRefAudit?.armId === arm.id);
                  const audit = trial?.multiRefAudit;
                  if (!trial || !audit) {
                    return html`
                      <div class="mrf-arm-cell">
                        <div class="mrf-arm-header">
                          <span class="mrf-arm-label">${arm.label}</span>
                        </div>
                        <span class="mrf-banner-meta">Not run</span>
                      </div>
                    `;
                  }
                  const scores = audit.scores;
                  return html`
                    <div class="mrf-arm-cell" data-mrf-arm=${arm.id as MultiRefArmId}>
                      <div class="mrf-arm-header">
                        <span class="mrf-arm-label">${arm.label}</span>
                        <en-badge
                          variant=${trial.status === 'passed' ? 'success' : 'warning'}
                          size="small"
                        >
                          ${trial.compositeScore.toFixed(1)}
                        </en-badge>
                      </div>
                      ${
                        trial.imageUrl
                          ? html`
                            <div class="mrf-stage">
                              <ideogram-expandable-image
                                src=${trial.imageUrl}
                                alt=${`${caseId} ${arm.label} render`}
                              >
                                ${renderMultiBBoxOverlay(
                                  audit.slots,
                                  audit.expandedPromptJson ??
                                    trial.compiledPrompt ??
                                    audit.inputPromptJson,
                                )}
                              </ideogram-expandable-image>
                            </div>
                          `
                          : nothing
                      }
                      <div class="mrf-badges">
                        <en-badge variant="neutral" size="small">
                          id ${fmtNoul(scores?.characterIdentity)}
                        </en-badge>
                        <en-badge variant="neutral" size="small">
                          garment ${fmtNoul(scores?.garmentFidelity)}
                        </en-badge>
                        <en-badge variant="neutral" size="small">
                          bg ${fmtNoul(scores?.backgroundBleed)}
                        </en-badge>
                        <en-badge variant="neutral" size="small">
                          layout ${fmtNoul(scores?.layoutLeakage)}
                        </en-badge>
                        ${
                          mode === 'cross-subject'
                            ? html`
                              <en-badge variant="neutral" size="small">
                                c→char ${fmtNoul(scores?.costumeBleedOntoChar)}
                              </en-badge>
                              <en-badge variant="neutral" size="small">
                                f→wear ${fmtNoul(scores?.charFaceBleedOntoCostumeWearer)}
                              </en-badge>
                            `
                            : nothing
                        }
                        ${
                          typeof audit.bindingLiftVsNoRef === 'number'
                            ? html`
                              <en-badge
                                variant=${audit.bindingLiftVsNoRef >= 0 ? 'success' : 'warning'}
                                size="small"
                              >
                                lift ${audit.bindingLiftVsNoRef >= 0 ? '+' : ''}${audit.bindingLiftVsNoRef.toFixed(2)}
                              </en-badge>
                            `
                            : nothing
                        }
                      </div>
                      ${
                        options?.onInspect
                          ? html`
                            <en-button
                              size="small"
                              variant="secondary"
                              @click=${() => options.onInspect?.(trial)}
                            >
                              Inspect
                            </en-button>
                          `
                          : nothing
                      }
                    </div>
                  `;
                })}
              </div>
            `;
          })}
        `;
      })}
    </section>
  `;
}

export function renderMultiRefTrialInspectSection(
  trial: EvalTrialRecord,
): TemplateResult | typeof nothing {
  const audit = trial.multiRefAudit;
  if (!audit) return nothing;
  const s = audit.scores;

  return html`
    <div class="mrf-section" aria-label="Multi-Reference Audit Inspector">
      <div class="mrf-badges">
        <en-badge variant="neutral" size="small">${audit.bindingMode}</en-badge>
        <en-badge variant="neutral" size="small">${audit.workflowKind}</en-badge>
        <en-badge variant="neutral" size="small">${audit.referenceImageCount} ref(s)</en-badge>
        <en-badge variant="neutral" size="small">
          judge imgs: ${audit.imageCountSentToJudge ?? 0}
        </en-badge>
        <en-badge variant="neutral" size="small">
          est tokens: ${audit.estimatedPromptTokens ?? 0}
        </en-badge>
        <en-badge variant="neutral" size="small">
          probe: ${audit.phaseDurationsMs?.probeMs ?? 0}ms
        </en-badge>
      </div>
      <div class="mrf-inspect-grid">
        <div class="mrf-metric-kv">
          <span>Prompt img 1</span>
          <strong>${fmtNoul(s?.promptBoundImage1)}</strong>
        </div>
        <div class="mrf-metric-kv">
          <span>Prompt img 2</span>
          <strong>${fmtNoul(s?.promptBoundImage2)}</strong>
        </div>
        <div class="mrf-metric-kv">
          <span>Disambiguated</span>
          <strong>${fmtNoul(s?.promptDisambiguatedSlots)}</strong>
        </div>
        <div class="mrf-metric-kv">
          <span>Character Identity</span>
          <strong>${fmtNoul(s?.characterIdentity)}</strong>
        </div>
        <div class="mrf-metric-kv">
          <span>Garment Fidelity</span>
          <strong>${fmtNoul(s?.garmentFidelity)}</strong>
        </div>
        <div class="mrf-metric-kv">
          <span>Wearer Face Bleed</span>
          <strong>${fmtNoul(s?.wearerFaceBleed)}</strong>
        </div>
        <div class="mrf-metric-kv">
          <span>Background Bleed</span>
          <strong>${fmtNoul(s?.backgroundBleed)}</strong>
        </div>
        <div class="mrf-metric-kv">
          <span>Framing Bleed</span>
          <strong>${fmtNoul(s?.framingBleed)}</strong>
        </div>
        <div class="mrf-metric-kv">
          <span>Layout Leakage</span>
          <strong>${fmtNoul(s?.layoutLeakage)}</strong>
        </div>
        ${
          audit.bindingMode === 'cross-subject'
            ? html`
              <div class="mrf-metric-kv">
                <span>Costume → Char Bleed</span>
                <strong>${fmtNoul(s?.costumeBleedOntoChar)}</strong>
              </div>
              <div class="mrf-metric-kv">
                <span>Char Face → Wearer Bleed</span>
                <strong>${fmtNoul(s?.charFaceBleedOntoCostumeWearer)}</strong>
              </div>
            `
            : nothing
        }
      </div>
      ${
        audit.probeErrors && audit.probeErrors.length > 0
          ? html`<div class="mrf-error-note">
            Probe errors: ${audit.probeErrors.join(' · ')}
          </div>`
          : nothing
      }
      ${(() => {
        const promptJson =
          audit.expandedPromptJson ?? trial.compiledPrompt ?? audit.inputPromptJson;
        const elements = extractPromptElementOverlays(promptJson);
        if (elements.length === 0) return nothing;
        return html`
          <div class="mrf-section" aria-label="Prompt elements referencing images">
            <span class="mrf-case-title">Prompt Elements &amp; BBoxes</span>
            ${elements.map(
              (el) => html`
                <div class="mrf-metric-kv">
                  <span>
                    el ${el.index} [${el.bbox.join(', ')}]
                    ${el.refs.map(
                      (r) => html`
                        <en-badge variant="neutral" size="small">image ${r}</en-badge>
                      `,
                    )}
                    ${el.desc}
                  </span>
                </div>
              `,
            )}
          </div>
        `;
      })()}
      ${
        trial.imageUrl ||
        audit.slots.some((slot) => Boolean(slot.derivedRefUrl || slot.sourceCropUrl))
          ? html`
            <div class="mrf-source-pair">
              ${audit.slots.map((slot) => {
                const imgUrl = slot.derivedRefUrl ?? slot.sourceCropUrl;
                return imgUrl
                  ? html`
                      <div class="mrf-plate-card">
                        <span>img ${slot.slotIndex} · ${slot.role}</span>
                        <ideogram-expandable-image
                          src=${imgUrl}
                          alt=${`Input plate ${slot.slotIndex} ${slot.entityLabel}`}
                        ></ideogram-expandable-image>
                      </div>
                    `
                  : nothing;
              })}
              ${
                trial.imageUrl
                  ? html`
                    <div class="mrf-plate-card">
                      <span>Output render</span>
                      <div class="mrf-stage">
                        <ideogram-expandable-image
                          src=${trial.imageUrl}
                          alt=${`${audit.caseId} output render`}
                        >
                          ${renderMultiBBoxOverlay(
                            audit.slots,
                            audit.expandedPromptJson ?? trial.compiledPrompt,
                          )}
                        </ideogram-expandable-image>
                      </div>
                    </div>
                  `
                  : nothing
              }
            </div>
          `
          : nothing
      }
    </div>
  `;
}
