/**
 * SSR-safe Lit templates for Suite 14 (`harvest-clustering-v1`):
 * - Preflight banner summarizing loaded sets, fixture disk availability & validation issues
 * - 3-column comparison matrix grouped by `setId` (`harvest-default`, `batch-n6`, `confirm-prune`)
 * - Trial Inspector section showing aligned clusters, member previews, d1-omni:2b confidence,
 *   false merges, and false splits
 *
 * Uses En Reve controls and zero inline styles.
 */
import { css, html, nothing, type TemplateResult } from 'lit';
import type { EvalTrialRecord } from '../state/eval-metrics.js';
import {
  HARVEST_CLUSTERING_ARMS,
  type HarvestClusteringArmId,
  type HarvestClusteringManifestSet,
  type HarvestClusteringValidationIssue,
} from '../state/harvest-clustering-eval-suite.js';

export const clusteringPanelStyles = css`
  .hc-banner {
    display: flex;
    flex-direction: column;
    gap: var(--en-space-2, 0.5rem);
    padding: var(--en-space-3, 0.75rem) var(--en-space-4, 1rem);
    border: 1px solid var(--en-color-border-subtle, #2a2f36);
    border-radius: var(--en-radius-md, 0.5rem);
    background: var(--en-color-surface-raised, #16191e);
  }

  .hc-banner-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--en-space-2, 0.5rem);
  }

  .hc-banner-title {
    font-weight: 600;
    font-size: var(--en-font-size-sm, 0.875rem);
    color: var(--en-color-text-primary, #f0f2f5);
  }

  .hc-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--en-space-2, 0.5rem);
    font-size: var(--en-font-size-xs, 0.75rem);
    color: var(--en-color-text-secondary, #9aa4b2);
  }

  .hc-section {
    display: flex;
    flex-direction: column;
    gap: var(--en-space-3, 0.75rem);
  }

  .hc-set-group {
    display: grid;
    grid-template-columns: minmax(12rem, 15rem) repeat(3, minmax(0, 1fr));
    gap: var(--en-space-3, 0.75rem);
    padding: var(--en-space-3, 0.75rem);
    border: 1px solid var(--en-color-border-subtle, #2a2f36);
    border-radius: var(--en-radius-md, 0.5rem);
    background: var(--en-color-surface-raised, #16191e);
  }

  .hc-set-col {
    display: flex;
    flex-direction: column;
    gap: var(--en-space-2, 0.5rem);
  }

  .hc-set-title {
    font-size: var(--en-font-size-xs, 0.75rem);
    font-weight: 600;
    color: var(--en-color-text-primary, #f0f2f5);
  }

  .hc-arm-cell {
    display: flex;
    flex-direction: column;
    gap: var(--en-space-2, 0.5rem);
    padding: var(--en-space-2, 0.5rem);
    border: 1px solid var(--en-color-border-subtle, #2a2f36);
    border-radius: var(--en-radius-sm, 0.375rem);
    background: var(--en-color-surface-base, #0f1216);
  }

  .hc-arm-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--en-space-2, 0.5rem);
    font-size: var(--en-font-size-xs, 0.75rem);
  }

  .hc-arm-label {
    font-weight: 600;
    color: var(--en-color-text-primary, #f0f2f5);
  }

  .hc-badges {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
  }

  .hc-cluster-list {
    display: flex;
    flex-direction: column;
    gap: var(--en-space-2, 0.5rem);
  }

  .hc-cluster-card {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    padding: var(--en-space-2, 0.5rem);
    border: 1px solid var(--en-color-border-subtle, #2a2f36);
    border-radius: var(--en-radius-sm, 0.375rem);
    background: var(--en-color-surface-raised, #16191e);
    font-size: var(--en-font-size-xs, 0.75rem);
  }

  .hc-member-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
    align-items: center;
  }

  .hc-thumb {
    width: 2.25rem;
    height: 2.25rem;
    object-fit: cover;
    border-radius: 0.25rem;
    border: 1px solid var(--en-color-border-subtle, #2a2f36);
  }

  .hc-table-wrap {
    overflow-x: auto;
  }

  .hc-error-note {
    font-size: var(--en-font-size-xs, 0.75rem);
    color: var(--en-color-danger, #f87171);
  }

  @media (max-width: 980px) {
    .hc-set-group {
      grid-template-columns: 1fr;
    }
  }
`;

function fmtPct(value: number): string {
  return `${(value * 100).toFixed(0)}%`;
}

export function renderClusteringPreflightBanner(params: {
  readonly sets: readonly HarvestClusteringManifestSet[];
  readonly validationIssues?: readonly HarvestClusteringValidationIssue[];
}): TemplateResult {
  const { sets, validationIssues = [] } = params;
  const readyCount = sets.filter((s) => s.availableOnDisk !== false).length;
  const totalFixtures = sets.reduce((acc, s) => acc + s.fixtureIds.length, 0);
  const totalRecurring = sets.reduce(
    (acc, s) => acc + (s.groundTruthClusters?.filter((c) => c.recurring).length ?? 0),
    0,
  );
  const totalSingletons = sets.reduce(
    (acc, s) => acc + (s.groundTruthClusters?.filter((c) => !c.recurring).length ?? 0),
    0,
  );

  return html`
    <section class="hc-banner" aria-label="Ontology clustering preflight">
      <div class="hc-banner-row">
        <span class="hc-banner-title">
          Phase 4B Multi-Image Ontology Clustering (Suite 14 · 3 arms)
        </span>
        <div class="hc-badges">
          <en-badge variant=${validationIssues.length === 0 ? 'success' : 'warning'} size="small">
            ${validationIssues.length === 0 ? 'Manifest valid' : `${validationIssues.length} issue(s)`}
          </en-badge>
          <en-badge variant="neutral" size="small">
            ${readyCount}/${sets.length} set(s) on disk
          </en-badge>
        </div>
      </div>
      <div class="hc-meta">
        <span>${totalFixtures} fixtures</span>
        <span>${totalRecurring} recurring clusters</span>
        <span>${totalSingletons} singleton decoys</span>
        <span>Arms: Harvest Default (N=4, Flag) · Batch N=6 (Flag) · Confirm Prune (N=4, Prune)</span>
      </div>
      ${
        validationIssues.length > 0
          ? html`<div class="hc-error-note">
            ${validationIssues.map((i) => `${i.setId}: ${i.message}`).join(' · ')}
          </div>`
          : nothing
      }
    </section>
  `;
}

export function renderClusteringMatrix(
  trials: readonly EvalTrialRecord[],
  options?: { readonly onInspect?: (trial: EvalTrialRecord) => void },
): TemplateResult {
  const hcTrials = trials.filter((t) => Boolean(t.clusteringAudit));
  if (hcTrials.length === 0) {
    return html`<p class="hc-meta">No ontology clustering trials recorded yet.</p>`;
  }

  const bySet = new Map<string, EvalTrialRecord[]>();
  for (const t of hcTrials) {
    const audit = t.clusteringAudit;
    if (!audit) continue;
    const list = bySet.get(audit.setId) ?? [];
    list.push(t);
    bySet.set(audit.setId, list);
  }

  return html`
    <section class="hc-section" aria-label="Ontology Clustering Comparison Matrix">
      ${[...bySet.entries()].map(([setId, setTrials]) => {
        const firstAudit = setTrials[0]?.clusteringAudit;
        return html`
          <div class="hc-set-group" data-hc-set-id=${setId}>
            <div class="hc-set-col">
              <div class="hc-set-title">${setId}</div>
              <div class="hc-meta">
                <span>${firstAudit?.compareBatchCount ?? 0} compare batch(es)</span>
              </div>
            </div>
            ${HARVEST_CLUSTERING_ARMS.map((arm) => {
              const trial = setTrials.find((t) => t.clusteringAudit?.armId === arm.id);
              const audit = trial?.clusteringAudit;
              if (!trial || !audit) {
                return html`
                  <div class="hc-arm-cell">
                    <div class="hc-arm-header">
                      <span class="hc-arm-label">${arm.label}</span>
                    </div>
                    <span class="hc-meta">Not run</span>
                  </div>
                `;
              }
              return html`
                <div class="hc-arm-cell" data-hc-arm=${arm.id as HarvestClusteringArmId}>
                  <div class="hc-arm-header">
                    <span class="hc-arm-label">${arm.label}</span>
                    <en-badge
                      variant=${trial.status === 'passed' ? 'success' : 'warning'}
                      size="small"
                    >
                      ${trial.compositeScore.toFixed(1)}
                    </en-badge>
                  </div>
                  <div class="hc-badges">
                    <en-badge variant="neutral" size="small">P ${fmtPct(audit.microPrecision)}</en-badge>
                    <en-badge variant="neutral" size="small">R ${fmtPct(audit.microRecall)}</en-badge>
                    <en-badge variant="neutral" size="small">F1 ${fmtPct(audit.microF1)}</en-badge>
                    <en-badge variant="neutral" size="small">
                      Decoy ${fmtPct(audit.singletonDecoyResistance)}
                    </en-badge>
                  </div>
                  <div class="hc-badges">
                    ${audit.byKind.map(
                      (k) => html`
                        <en-badge variant="neutral" size="small">
                          ${k.kind}: ${fmtPct(k.f1)}
                        </en-badge>
                      `,
                    )}
                  </div>
                  <div class="hc-meta">
                    <span>${audit.falseMerges.length} false merge(s)</span>
                    <span>${audit.falseSplits.length} false split(s)</span>
                    <span>${audit.prunedMemberCount} pruned</span>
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
    </section>
  `;
}

export function renderClusteringTrialInspectSection(
  trial: EvalTrialRecord,
  options?: { readonly getFixturePreview?: (fixtureId: string) => string | undefined },
): TemplateResult | typeof nothing {
  const audit = trial.clusteringAudit;
  if (!audit) return nothing;

  return html`
    <div class="hc-section" aria-label="Ontology Clustering Audit Inspector">
      <div class="hc-badges">
        <en-badge variant="neutral" size="small">${audit.setId}</en-badge>
        <en-badge variant="neutral" size="small">N=${audit.batchSize}</en-badge>
        <en-badge variant="neutral" size="small">
          ${audit.pruneConflicts ? 'prune conflicts' : 'flag only'}
        </en-badge>
        <en-badge variant="neutral" size="small">
          batches: ${audit.compareBatchCount}
        </en-badge>
        <en-badge variant="neutral" size="small">
          cross-batch splits: ${audit.crossBatchSplitCount}
        </en-badge>
        <en-badge variant="neutral" size="small">
          flags: ${audit.conflictFlagCount} · pruned: ${audit.prunedMemberCount}
        </en-badge>
        ${
          audit.truncatedConfirmProbes > 0
            ? html`
              <en-badge variant="warning" size="small">
                truncated probes: ${audit.truncatedConfirmProbes}
              </en-badge>
            `
            : nothing
        }
      </div>

      ${
        audit.predictedClusters.length > 0
          ? html`
            <div class="hc-cluster-list">
              <span class="hc-set-title">
                Predicted Clusters (${audit.predictedClusters.length})
              </span>
              ${audit.predictedClusters.map(
                (cluster) => html`
                  <div class="hc-cluster-card">
                    <div class="hc-banner-row">
                      <span>
                        <strong>${cluster.canonicalName}</strong>
                        (${cluster.kind})
                      </span>
                      <div class="hc-badges">
                        <en-badge
                          variant=${cluster.matchedGroundTruthEntityId ? 'success' : 'warning'}
                          size="small"
                        >
                          ${
                            cluster.matchedGroundTruthEntityId
                              ? `GT: ${cluster.matchedGroundTruthEntityId} (J=${cluster.jaccardToMatchedGt.toFixed(2)})`
                              : 'Unmatched'
                          }
                        </en-badge>
                        ${
                          cluster.conflictCount > 0
                            ? html`
                              <en-badge variant="warning" size="small">
                                ${cluster.conflictCount} flag(s)
                              </en-badge>
                            `
                            : nothing
                        }
                      </div>
                    </div>
                    <div class="hc-member-row">
                      ${cluster.memberFixtureIds.map((fxId) => {
                        const url = options?.getFixturePreview?.(fxId);
                        const conf = cluster.memberConfirmConfidence[fxId];
                        return html`
                          <span class="hc-meta">
                            ${url ? html`<img class="hc-thumb" src=${url} alt=${fxId} />` : nothing}
                            ${fxId}
                            ${typeof conf === 'number' ? `(${conf.toFixed(2)})` : ''}
                          </span>
                        `;
                      })}
                    </div>
                  </div>
                `,
              )}
            </div>
          `
          : nothing
      }

      ${
        audit.falseMerges.length > 0
          ? html`
            <div class="hc-table-wrap">
              <span class="hc-set-title">False Merges (${audit.falseMerges.length})</span>
              <en-table>
                <table>
                  <thead>
                    <tr>
                      <th>Kind</th>
                      <th>Pair</th>
                      <th>Predicted Cluster</th>
                      <th>Min Confirm</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${audit.falseMerges.map(
                      (fm) => html`
                        <tr>
                          <td>${fm.kind}</td>
                          <td>${fm.fixtureA} ↔ ${fm.fixtureB}</td>
                          <td>${fm.predictedClusterLabel}</td>
                          <td>
                            ${
                              typeof fm.minConfirmConfidence === 'number'
                                ? fm.minConfirmConfidence.toFixed(2)
                                : '—'
                            }
                          </td>
                        </tr>
                      `,
                    )}
                  </tbody>
                </table>
              </en-table>
            </div>
          `
          : nothing
      }

      ${
        audit.falseSplits.length > 0
          ? html`
            <div class="hc-table-wrap">
              <span class="hc-set-title">False Splits (${audit.falseSplits.length})</span>
              <en-table>
                <table>
                  <thead>
                    <tr>
                      <th>Kind</th>
                      <th>Pair</th>
                      <th>GT Entity</th>
                      <th>Split Labels</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${audit.falseSplits.map(
                      (fs) => html`
                        <tr>
                          <td>${fs.kind}</td>
                          <td>${fs.fixtureA} ↔ ${fs.fixtureB}</td>
                          <td>${fs.groundTruthEntityId}</td>
                          <td>${fs.splitClusterLabels.join(' | ') || '—'}</td>
                        </tr>
                      `,
                    )}
                  </tbody>
                </table>
              </en-table>
            </div>
          `
          : nothing
      }
    </div>
  `;
}
