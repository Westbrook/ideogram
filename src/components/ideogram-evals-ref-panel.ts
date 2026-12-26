/**
 * Pure SSR-safe Lit `TemplateResult` helpers for the `/evals` Phase 4A
 * **Reference Fidelity** (`reference-fidelity-v1`) shootout panel.
 *
 * Mirrors `ideogram-evals-harvest-panel.ts` so no `define-evals.ts` edit is required.
 */
import { html, nothing, type TemplateResult } from 'lit';
import type { ReferenceFidelityManifestCase } from '../schema/harvest-types.js';
import type { ComfyUiCapabilityStatus } from '../schema/ideogram-types.js';
import type { EvalRunRecord, EvalTrialRecord } from '../state/eval-metrics.js';
import {
  REFERENCE_FIDELITY_ARMS,
  REFERENCE_FIDELITY_SUITE_ID,
  type ReferenceFidelityArmId,
} from '../state/reference-fidelity-eval-suite.js';

function formatNoul(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(3) : '—';
}

function formatLift(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return `${value >= 0 ? '+' : ''}${value.toFixed(3)}`;
}

export function renderReferenceFidelityPreflightBanner(params: {
  readonly comfyCapabilities: ComfyUiCapabilityStatus | null | undefined;
  readonly manifestCases: readonly ReferenceFidelityManifestCase[];
  readonly activeRun: EvalRunRecord | null;
  readonly running: boolean;
  readonly retryingTrialId?: string | null;
  readonly onRescoreRun: () => void;
  readonly onRefreshManifest: () => void;
  readonly onRetryFailed?: () => void;
}): TemplateResult {
  const {
    comfyCapabilities,
    manifestCases,
    activeRun,
    running,
    retryingTrialId = null,
    onRescoreRun,
    onRefreshManifest,
    onRetryFailed,
  } = params;

  const hasBiRefNet = Boolean(comfyCapabilities?.hasBiRefNetNode);
  const biRefNetLabel = hasBiRefNet
    ? `${comfyCapabilities?.biRefNetNodeClass ?? 'BiRefNet'}${comfyCapabilities?.biRefNetModelName ? ` (${comfyCapabilities.biRefNetModelName})` : ''}`
    : 'Not detected';
  const biRefNetDiagnostic =
    comfyCapabilities?.biRefNetDiagnostic ??
    'Install Comfy-Org/BiRefNet (models/background_removal/birefnet.safetensors), configure COMFYUI_BIREFNET_NODE / COMFYUI_BIREFNET_MODEL, or install ComfyUI-RMBG / BiRefNetUltraV2. Cutout trials will be marked skipped.';

  const availableCount = manifestCases.filter((c) => c.availableOnDisk).length;
  const charCount = manifestCases.filter((c) => c.entityKind === 'character').length;
  const costumeCount = manifestCases.filter((c) => c.entityKind === 'costume').length;
  const failedCount = activeRun?.suiteIds.includes(REFERENCE_FIDELITY_SUITE_ID)
    ? activeRun.trials.filter(
        (t) => t.status === 'infra_error' || t.status === 'cancelled' || t.status === 'error',
      ).length
    : 0;
  const isBusy = running || Boolean(retryingTrialId);
  const canRescore = Boolean(
    activeRun &&
      !isBusy &&
      activeRun.suiteIds.includes(REFERENCE_FIDELITY_SUITE_ID) &&
      activeRun.trials.some(
        (t) =>
          t.status !== 'skipped' &&
          t.referenceFidelityAudit?.sourceCacheKey &&
          t.referenceFidelityAudit?.renderFileName,
      ),
  );

  return html`
    <section
      id="evals-ref-fidelity-preflight"
      aria-label="Reference Fidelity preflight status"
      style="display:flex;flex-direction:column;gap:0.65rem;"
    >
      <en-alert
        id="evals-birefnet-status-alert"
        variant=${hasBiRefNet ? 'success' : 'warning'}
      >
        <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:0.75rem;">
          <div>
            <strong>
              ${hasBiRefNet ? `BiRefNet Ready: ${biRefNetLabel}` : 'BiRefNet Unavailable — Cutout Arm Will Skip'}
            </strong>
            <div style="margin-block-start:0.2rem;font-size:0.82rem;opacity:0.9;">
              ${
                hasBiRefNet
                  ? `5-wave VRAM-batched shootout ready (${manifestCases.length} manifest cases: ${charCount} character, ${costumeCount} garment-only costume; ${availableCount}/${manifestCases.length} source image(s) on disk).`
                  : biRefNetDiagnostic
              }
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;">
            <en-badge variant=${availableCount === manifestCases.length && manifestCases.length > 0 ? 'success' : 'neutral'} size="small">
              ${availableCount}/${manifestCases.length} fixtures on disk
            </en-badge>
            <en-button
              id="evals-ref-refresh-manifest-btn"
              size="small"
              variant="secondary"
              ?disabled=${isBusy}
              @click=${() => onRefreshManifest()}
            >
              Refresh Manifest
            </en-button>
            ${
              failedCount > 0 && onRetryFailed
                ? html`
                    <en-button
                      id="evals-ref-retry-failed-btn"
                      size="small"
                      variant="secondary"
                      ?loading=${Boolean(retryingTrialId)}
                      ?disabled=${running}
                      @click=${() => onRetryFailed()}
                    >
                      Retry ${failedCount} error${failedCount === 1 ? '' : 's'}
                    </en-button>
                  `
                : nothing
            }
            <en-button
              id="evals-ref-rescore-btn"
              size="small"
              variant="secondary"
              ?disabled=${!canRescore}
              @click=${() => onRescoreRun()}
            >
              Re-score run
            </en-button>
          </div>
        </div>
      </en-alert>
    </section>
  `;
}

interface RefMatrixRowGroup {
  readonly key: string;
  readonly caseId: string;
  readonly entityLabel: string;
  readonly entityKind: 'character' | 'costume';
  readonly targetSettingSummary: string;
  readonly trialIndex: number;
  readonly seed: number;
  readonly byArm: ReadonlyMap<ReferenceFidelityArmId, EvalTrialRecord>;
}

function groupTrialsForMatrix(trials: readonly EvalTrialRecord[]): RefMatrixRowGroup[] {
  const groups = new Map<
    string,
    {
      caseId: string;
      entityLabel: string;
      entityKind: 'character' | 'costume';
      targetSettingSummary: string;
      trialIndex: number;
      seed: number;
      byArm: Map<ReferenceFidelityArmId, EvalTrialRecord>;
    }
  >();

  for (const trial of trials) {
    const audit = trial.referenceFidelityAudit;
    if (!audit) continue;
    const key = `${trial.caseId}::${trial.trialIndex}::${trial.seed}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        caseId: trial.caseId,
        entityLabel: audit.entityLabel,
        entityKind: audit.entityKind,
        targetSettingSummary: audit.targetSettingSummary,
        trialIndex: trial.trialIndex,
        seed: trial.seed,
        byArm: new Map(),
      };
      groups.set(key, group);
    }
    group.byArm.set(audit.armId, trial);
  }

  return Array.from(groups.entries()).map(([key, value]) => ({ key, ...value }));
}

interface MatrixCellRetryOptions {
  readonly running?: boolean;
  readonly retryingTrialId?: string | null;
  readonly onRetryTrial?: (trialId: string) => void;
}

function renderMatrixCell(
  trial: EvalTrialRecord | undefined,
  options?: MatrixCellRetryOptions,
): TemplateResult {
  if (!trial || !trial.referenceFidelityAudit) {
    return html`<div style="font-size:0.78rem;opacity:0.6;">—</div>`;
  }
  const audit = trial.referenceFidelityAudit;

  if (trial.status === 'skipped') {
    return html`
      <div style="display:flex;flex-direction:column;gap:0.35rem;padding:0.4rem 0;">
        <en-badge variant="warning" size="small">Skipped</en-badge>
        <div style="font-size:0.75rem;opacity:0.85;line-height:1.3;">
          ${audit.skippedReason ?? trial.error ?? 'Skipped due to missing capability.'}
        </div>
      </div>
    `;
  }

  if (trial.status === 'infra_error' || trial.status === 'cancelled' || trial.status === 'error') {
    const isRetryingThis = options?.retryingTrialId === trial.id;
    const isDisabled =
      Boolean(options?.running) || (Boolean(options?.retryingTrialId) && !isRetryingThis);
    return html`
      <div style="display:flex;flex-direction:column;gap:0.4rem;padding:0.4rem 0;min-width:140px;">
        <en-badge variant="danger" size="small">${trial.status === 'cancelled' ? 'Cancelled' : 'Infra Error'}</en-badge>
        <div style="font-size:0.75rem;opacity:0.85;line-height:1.3;word-break:break-word;">
          ${trial.error ?? 'Render or derivation failed.'}
        </div>
        ${
          options?.onRetryTrial
            ? html`
                <div>
                  <en-button
                    data-testid="evals-ref-retry-cell-btn"
                    size="small"
                    variant="secondary"
                    ?loading=${isRetryingThis}
                    ?disabled=${isDisabled}
                    @click=${() => options.onRetryTrial?.(trial.id)}
                  >
                    Retry
                  </en-button>
                </div>
              `
            : nothing
        }
      </div>
    `;
  }

  const primaryScore =
    audit.entityKind === 'costume' ? audit.garmentFidelityNoul : audit.identityNoul;
  const primaryLabel = audit.entityKind === 'costume' ? 'Garment' : 'Identity';

  return html`
    <div style="display:flex;flex-direction:column;gap:0.45rem;min-width:155px;max-width:210px;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:0.35rem;">
        <en-badge
          variant=${trial.compositeScore >= 75 ? 'success' : trial.compositeScore >= 50 ? 'warning' : 'danger'}
          size="small"
        >
          ${trial.compositeScore.toFixed(1)}
        </en-badge>
        ${
          audit.armId !== 'no-ref' && typeof audit.identityLiftVsNoRef === 'number'
            ? html`
                <span style="font-size:0.72rem;font-variant-numeric:tabular-nums;opacity:0.88;">
                  Δ ${formatLift(audit.identityLiftVsNoRef)}
                </span>
              `
            : nothing
        }
      </div>

      <div style="display:grid;grid-template-columns:1fr;gap:0.35rem;">
        ${
          audit.sourceCropUrl
            ? html`
                <div>
                  <div style="font-size:0.68rem;text-transform:uppercase;letter-spacing:0.04em;opacity:0.65;margin-block-end:0.15rem;">Source Crop</div>
                  <ideogram-expandable-image
                    src=${audit.sourceCropUrl}
                    alt=${`Source crop for ${audit.entityLabel}`}
                  ></ideogram-expandable-image>
                </div>
              `
            : nothing
        }
        ${
          audit.derivedRefUrl
            ? html`
                <div>
                  <div style="font-size:0.68rem;text-transform:uppercase;letter-spacing:0.04em;opacity:0.65;margin-block-end:0.15rem;">Derived Plate (${audit.armId})</div>
                  <ideogram-expandable-image
                    src=${audit.derivedRefUrl}
                    alt=${`Derived ${audit.armId} plate for ${audit.entityLabel}`}
                  ></ideogram-expandable-image>
                </div>
              `
            : nothing
        }
        ${
          trial.imageUrl
            ? html`
                <div>
                  <div style="font-size:0.68rem;text-transform:uppercase;letter-spacing:0.04em;opacity:0.65;margin-block-end:0.15rem;">Target Render</div>
                  <ideogram-expandable-image
                    src=${trial.imageUrl}
                    alt=${`Target render for ${audit.entityLabel} using ${audit.armId}`}
                  ></ideogram-expandable-image>
                </div>
              `
            : nothing
        }
      </div>

      <div style="display:grid;grid-template-columns:auto 1fr;gap:0.12rem 0.45rem;font-size:0.73rem;font-variant-numeric:tabular-nums;">
        <span style="opacity:0.7;">${primaryLabel}</span><span>${formatNoul(primaryScore)}</span>
        ${
          audit.entityKind === 'costume' && audit.wearerCacheKey
            ? html`<span style="opacity:0.7;">Face bleed</span><span>${formatNoul(audit.wearerFaceBleedNoul)}</span>`
            : nothing
        }
        <span style="opacity:0.7;">BG bleed</span><span>${formatNoul(audit.backgroundBleedNoul)}</span>
        <span style="opacity:0.7;">Frame bleed</span><span>${formatNoul(audit.framingBleedNoul)}</span>
        <span style="opacity:0.7;">OKLab Δc</span><span>${audit.oklabChromaDrift !== null && audit.oklabChromaDrift !== undefined ? audit.oklabChromaDrift.toFixed(3) : '—'}</span>
      </div>

      <details style="font-size:0.71rem;opacity:0.8;">
        <summary style="cursor:pointer;">Lineage</summary>
        <div style="display:flex;flex-direction:column;gap:0.2rem;margin-block-start:0.25rem;word-break:break-word;">
          ${
            audit.workflowKind
              ? html`<div>Graph: ${audit.workflowKind} (${audit.referenceImageCount ?? 0} ref)</div>`
              : nothing
          }
          ${audit.promptSchemaKind ? html`<div>Prompt: ${audit.promptSchemaKind}</div>` : nothing}
          ${audit.resolvedBiRefNetNode ? html`<div>Node: ${audit.resolvedBiRefNetNode}</div>` : nothing}
          ${audit.resolvedBiRefNetModel ? html`<div>Model: ${audit.resolvedBiRefNetModel}</div>` : nothing}
          ${
            audit.phaseDurationsMs
              ? html`<div>Timing: derive ${audit.phaseDurationsMs.deriveMs ?? 0}ms · render ${audit.phaseDurationsMs.renderMs ?? 0}ms · probe ${audit.phaseDurationsMs.probeMs ?? 0}ms</div>`
              : nothing
          }
          ${
            audit.qwen4StandalonePrompt
              ? html`<div style="max-height:5rem;overflow:auto;font-family:monospace;font-size:0.66rem;">${audit.qwen4StandalonePrompt}</div>`
              : nothing
          }
        </div>
      </details>
    </div>
  `;
}

export function renderReferenceFidelityMatrix(
  trials: readonly EvalTrialRecord[],
  options?: MatrixCellRetryOptions,
): TemplateResult | typeof nothing {
  const groups = groupTrialsForMatrix(trials);
  if (groups.length === 0) return nothing;

  return html`
    <section
      id="evals-ref-fidelity-matrix"
      aria-label="5-Column ReferenceMultiLatent Comparison Matrix"
      style="margin-block-start:1.25rem;display:flex;flex-direction:column;gap:0.65rem;"
    >
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.5rem;">
        <h3 style="margin:0;font-size:1rem;">5-Column ReferenceMultiLatent Comparison Matrix</h3>
        <span style="font-size:0.78rem;opacity:0.78;">
          Stacked per cell: Source Crop · Derived RGB Plate (#808080 matte) · Target Render (instruction_caption "image 1" vs T2I Control)
        </span>
      </div>
      <div style="overflow-x:auto;">
        <en-table>
          <table>
            <thead>
              <tr>
                <th scope="col">Asset / Target / Seed</th>
                ${REFERENCE_FIDELITY_ARMS.map((arm) => html`<th scope="col">${arm.label}</th>`)}
              </tr>
            </thead>
            <tbody>
              ${groups.map(
                (group) => html`
                  <tr data-ref-case-id=${group.caseId}>
                    <th scope="row" style="vertical-align:top;min-width:170px;text-align:left;font-weight:500;">
                      <div style="display:flex;flex-direction:column;gap:0.25rem;">
                        <strong>${group.caseId}</strong>
                        <div>
                          <en-badge variant=${group.entityKind === 'costume' ? 'accent' : 'neutral'} size="small">
                            ${group.entityKind}
                          </en-badge>
                        </div>
                        <span style="font-size:0.78rem;opacity:0.88;">${group.entityLabel}</span>
                        <span style="font-size:0.73rem;opacity:0.7;">→ ${group.targetSettingSummary}</span>
                        <span style="font-size:0.71rem;opacity:0.65;font-variant-numeric:tabular-nums;">
                          Trial #${group.trialIndex + 1} · Seed ${group.seed}
                        </span>
                      </div>
                    </th>
                    ${REFERENCE_FIDELITY_ARMS.map(
                      (arm) => html`
                        <td style="vertical-align:top;">
                          ${renderMatrixCell(group.byArm.get(arm.id), options)}
                        </td>
                      `,
                    )}
                  </tr>
                `,
              )}
            </tbody>
          </table>
        </en-table>
      </div>
    </section>
  `;
}

function renderSwatchChips(hexes: readonly string[] | undefined): TemplateResult | typeof nothing {
  if (!hexes || hexes.length === 0) return nothing;
  return html`
    <div style="display:flex;align-items:center;gap:0.25rem;flex-wrap:wrap;">
      ${hexes.map(
        (hex) => html`
          <span
            title=${hex}
            style=${`display:inline-flex;align-items:center;gap:0.2rem;padding:0.08rem 0.35rem;border-radius:4px;border:1px solid var(--en-color-line, oklch(0.5 0 0 / 0.2));font-size:0.68rem;font-family:monospace;`}
          >
            <span
              aria-hidden="true"
              style=${`inline-size:0.65rem;block-size:0.65rem;border-radius:2px;background:${hex};border:1px solid oklch(0.5 0 0 / 0.25);`}
            ></span>
            ${hex}
          </span>
        `,
      )}
    </div>
  `;
}

/**
 * Rich Inspector drawer section for Phase 4A (`reference-fidelity-v1`) trials,
 * mirroring the 5-column Comparison Matrix assets, probe metrics, OKLab swatches,
 * System 1 image counts, and graph/BiRefNet/Qwen4 lineage.
 */
export function renderReferenceFidelityTrialInspectSection(
  trial: EvalTrialRecord,
): TemplateResult | typeof nothing {
  const audit = trial.referenceFidelityAudit;
  if (!audit) return nothing;

  const primaryScore =
    audit.entityKind === 'costume' ? audit.garmentFidelityNoul : audit.identityNoul;
  const primaryLabel = audit.entityKind === 'costume' ? 'Garment Fidelity' : 'Visual Identity';
  const hasImages = Boolean(audit.sourceCropUrl || audit.derivedRefUrl || trial.imageUrl);

  return html`
    <section
      data-testid="evals-ref-inspect-section"
      aria-label="Reference Fidelity Comparison Details"
      style="display:flex;flex-direction:column;gap:0.65rem;padding:0.65rem;border:1px solid var(--en-color-line, oklch(0.5 0 0 / 0.2));border-radius:var(--en-radius-control, 6px);background:var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));"
    >
      <div style="display:flex;align-items:center;gap:0.35rem;flex-wrap:wrap;">
        <en-badge variant=${audit.entityKind === 'costume' ? 'accent' : 'neutral'} size="small">
          ${audit.entityKind}
        </en-badge>
        <en-badge variant="neutral" size="small">${audit.armId}</en-badge>
        ${
          audit.workflowKind
            ? html`
                <en-badge
                  variant=${audit.workflowKind === 'ReferenceMultiLatent' ? 'success' : 'neutral'}
                  size="small"
                >
                  ${audit.workflowKind} (${audit.referenceImageCount ?? 0} ref)
                </en-badge>
              `
            : nothing
        }
        ${
          audit.promptSchemaKind
            ? html`<en-badge variant="neutral" size="small">${audit.promptSchemaKind}</en-badge>`
            : nothing
        }
        ${
          audit.backdropHex
            ? html`<en-badge variant="neutral" size="small">matte ${audit.backdropHex}</en-badge>`
            : nothing
        }
      </div>

      <div style="display:grid;gap:0.2rem;font-size:0.78rem;line-height:1.35;">
        <div><strong>Entity:</strong> ${audit.entityLabel} <span class="muted">(${audit.fixtureId})</span></div>
        <div><strong>Source setting:</strong> <span class="muted">${audit.sourceSettingSummary}</span></div>
        <div><strong>Target setting:</strong> <span class="muted">${audit.targetSettingSummary}</span></div>
        <div>
          <strong>Target BBox:</strong>
          <code style="font-size:0.73rem;">[${audit.targetBBox.join(', ')}]</code>
        </div>
      </div>

      ${
        hasImages
          ? html`
              <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(140px, 1fr));gap:0.5rem;">
                ${
                  audit.sourceCropUrl
                    ? html`
                        <div class="compare-pane">
                          <span class="compare-label">Source Crop</span>
                          <ideogram-expandable-image
                            class="compare-img"
                            src=${audit.sourceCropUrl}
                            alt=${`Source crop for ${audit.entityLabel}`}
                            caption=${`Source Crop · ${audit.entityLabel}`}
                          ></ideogram-expandable-image>
                        </div>
                      `
                    : nothing
                }
                ${
                  audit.derivedRefUrl
                    ? html`
                        <div class="compare-pane">
                          <span class="compare-label">Derived Plate (${audit.armId})</span>
                          <ideogram-expandable-image
                            class="compare-img"
                            src=${audit.derivedRefUrl}
                            alt=${`Derived ${audit.armId} plate for ${audit.entityLabel}`}
                            caption=${`Derived Plate (${audit.armId}) · ${audit.entityLabel}`}
                          ></ideogram-expandable-image>
                        </div>
                      `
                    : nothing
                }
                ${
                  trial.imageUrl
                    ? html`
                        <div class="compare-pane">
                          <span class="compare-label">Target Render</span>
                          <ideogram-expandable-image
                            class="compare-img"
                            src=${trial.imageUrl}
                            alt=${`Target render for ${audit.entityLabel} using ${audit.armId}`}
                            caption=${`Target Render (${audit.armId}) · Seed ${trial.seed}`}
                          ></ideogram-expandable-image>
                        </div>
                      `
                    : nothing
                }
              </div>
            `
          : nothing
      }

      <div
        style="display:grid;grid-template-columns:repeat(auto-fit, minmax(125px, 1fr));gap:0.35rem 0.65rem;font-size:0.76rem;font-variant-numeric:tabular-nums;"
      >
        <div><strong>${primaryLabel}:</strong> ${formatNoul(primaryScore)}</div>
        ${
          audit.armId !== 'no-ref' && typeof audit.identityLiftVsNoRef === 'number'
            ? html`<div><strong>Lift vs no-ref:</strong> ${formatLift(audit.identityLiftVsNoRef)}</div>`
            : nothing
        }
        ${
          audit.entityKind === 'costume' && audit.wearerCacheKey
            ? html`<div><strong>Wearer face bleed:</strong> ${formatNoul(audit.wearerFaceBleedNoul)}</div>`
            : nothing
        }
        <div><strong>BG bleed:</strong> ${formatNoul(audit.backgroundBleedNoul)}</div>
        <div><strong>Frame bleed:</strong> ${formatNoul(audit.framingBleedNoul)}</div>
        <div>
          <strong>OKLab Δc / ΔE:</strong>
          ${typeof audit.oklabChromaDrift === 'number' ? audit.oklabChromaDrift.toFixed(3) : '—'}
          /
          ${typeof audit.oklabFullDeltaE === 'number' ? audit.oklabFullDeltaE.toFixed(3) : '—'}
        </div>
      </div>

      ${
        audit.sourceSwatches?.length || audit.targetSwatches?.length
          ? html`
              <div style="display:grid;gap:0.3rem;font-size:0.73rem;">
                ${
                  audit.sourceSwatches?.length
                    ? html`<div><strong>Source palette:</strong> ${renderSwatchChips(audit.sourceSwatches)}</div>`
                    : nothing
                }
                ${
                  audit.targetSwatches?.length
                    ? html`<div><strong>Target palette:</strong> ${renderSwatchChips(audit.targetSwatches)}</div>`
                    : nothing
                }
              </div>
            `
          : nothing
      }

      <div style="display:flex;flex-direction:column;gap:0.2rem;font-size:0.73rem;opacity:0.86;word-break:break-word;">
        ${
          audit.imagesSentToJudge
            ? html`
                <div>
                  <strong>System 1 images sent:</strong>
                  identity=${audit.imagesSentToJudge.identity} (source crop + target crop) ·
                  wearerFaceBleed=${audit.imagesSentToJudge.wearerFaceBleed} ·
                  bleed=${audit.imagesSentToJudge.bleed} (full render only, no source image)
                </div>
              `
            : nothing
        }
        ${
          audit.phaseDurationsMs
            ? html`
                <div>
                  <strong>Timing:</strong>
                  derive ${audit.phaseDurationsMs.deriveMs ?? 0}ms ·
                  render ${audit.phaseDurationsMs.renderMs ?? 0}ms ·
                  probe ${audit.phaseDurationsMs.probeMs ?? 0}ms
                </div>
              `
            : nothing
        }
        ${
          audit.resolvedBiRefNetNode || audit.resolvedBiRefNetModel
            ? html`
                <div>
                  <strong>BiRefNet:</strong>
                  ${audit.resolvedBiRefNetNode ?? '—'}
                  ${audit.resolvedBiRefNetModel ? ` (${audit.resolvedBiRefNetModel})` : ''}
                </div>
              `
            : nothing
        }
        ${
          audit.skippedReason
            ? html`<div><strong>Skipped reason:</strong> ${audit.skippedReason}</div>`
            : nothing
        }
      </div>

      ${
        audit.qwen4StandalonePrompt
          ? html`
              <details style="font-size:0.72rem;">
                <summary style="cursor:pointer;font-weight:600;">Qwen4 Standalone Isolation Prompt</summary>
                <pre
                  style="margin:0.35rem 0 0;padding:0.45rem;max-height:8rem;overflow:auto;font-family:monospace;font-size:0.69rem;white-space:pre-wrap;word-break:break-word;background:var(--en-color-surface, Canvas);border:1px solid var(--en-color-line, oklch(0.5 0 0 / 0.16));border-radius:4px;"
                >${audit.qwen4StandalonePrompt}</pre>
              </details>
            `
          : nothing
      }
    </section>
  `;
}
