import { css, html, LitElement } from 'lit';
import type { PromptBudgetStats } from '../schema/ideogram-types.js';

export class IdeogramBudgetMeter extends LitElement {
  static override properties = {
    compactChars: { type: Number, attribute: 'compact-chars' },
    estimatedTokens: { type: Number, attribute: 'estimated-tokens' },
    safeCharLimit: { type: Number, attribute: 'safe-char-limit' },
    tokenLimit: { type: Number, attribute: 'token-limit' },
    elementsCount: { type: Number, attribute: 'elements-count' },
    valid: { type: Boolean },
    errorCount: { type: Number, attribute: 'error-count' },
  };

  static override styles = css`
    :host {
      display: block;
      font-family: var(--en-font-family-sans, system-ui, -apple-system, sans-serif);
      color: var(--en-color-text, CanvasText);
    }

    .meter-stack {
      display: grid;
      gap: 0.75rem;
    }

    .meter-top {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
    }

    .meter-title {
      margin: 0;
      font-size: 1rem;
      font-weight: 600;
      letter-spacing: -0.01em;
    }

    .stats-row {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 0.625rem;
    }

    .stat-cell {
      display: flex;
      flex-direction: column;
      gap: 0.125rem;
      padding: 0.5rem 0.625rem;
      border-radius: calc(var(--en-surface-radius, 12px) - 4px);
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.06));
      min-inline-size: 0;
    }

    .stat-label {
      font-size: 0.75rem;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
    }

    .stat-value {
      font-size: 0.875rem;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    @media (max-width: 520px) {
      .stats-row {
        grid-template-columns: 1fr;
      }
    }
  `;

  declare compactChars: number;
  declare estimatedTokens: number;
  declare safeCharLimit: number;
  declare tokenLimit: number;
  declare elementsCount: number;
  declare valid: boolean;
  declare errorCount: number;

  constructor() {
    super();
    this.compactChars = 0;
    this.estimatedTokens = 0;
    this.safeCharLimit = 6200;
    this.tokenLimit = 2048;
    this.elementsCount = 0;
    this.valid = true;
    this.errorCount = 0;
  }

  applyStats(stats: PromptBudgetStats, valid: boolean, errorCount: number): void {
    this.compactChars = stats.compactChars;
    this.estimatedTokens = stats.estimatedTokens;
    this.safeCharLimit = stats.safeCharLimit;
    this.tokenLimit = stats.tokenLimit;
    this.elementsCount = stats.elements;
    this.valid = valid;
    this.errorCount = errorCount;
  }

  protected override render() {
    const isOverTokenCap = this.estimatedTokens > this.tokenLimit;
    const isNearCap = !isOverTokenCap && this.compactChars > this.safeCharLimit;
    const badgeVariant =
      !this.valid || isOverTokenCap ? 'danger' : isNearCap ? 'warning' : 'success';
    const badgeLabel = !this.valid
      ? `${this.errorCount} Schema Issue${this.errorCount === 1 ? '' : 's'}`
      : isOverTokenCap
        ? 'Exceeds 2,048 Token Cap'
        : isNearCap
          ? 'Near Token Ceiling'
          : 'Valid Sequential Grammar';

    const pct = Math.min(
      100,
      Math.round((this.estimatedTokens / Math.max(1, this.tokenLimit)) * 100),
    );

    return html`
      <en-card aria-label="Prompt token and character budget">
        <div slot="header" class="meter-top">
          <h2 class="meter-title">Encoder Budget &amp; Grammar Telemetry</h2>
          <en-badge variant=${badgeVariant}>${badgeLabel}</en-badge>
        </div>

        <div class="meter-stack">
          <en-progress-bar
            .value=${pct}
            .max=${100}
            label=${`Encoder token budget: approximately ${this.estimatedTokens} of ${this.tokenLimit} tokens`}
          ></en-progress-bar>

          <div class="stats-row">
            <div class="stat-cell">
              <span class="stat-label">Compact Chars</span>
              <span class="stat-value">
                ${this.compactChars.toLocaleString('en-US')} / ${this.safeCharLimit.toLocaleString('en-US')}
              </span>
            </div>
            <div class="stat-cell">
              <span class="stat-label">Est. Tokens</span>
              <span class="stat-value">
                ~${this.estimatedTokens.toLocaleString('en-US')} / ${this.tokenLimit.toLocaleString('en-US')}
              </span>
            </div>
            <div class="stat-cell">
              <span class="stat-label">Elements</span>
              <span class="stat-value">${this.elementsCount}</span>
            </div>
          </div>
        </div>
      </en-card>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-budget-meter': IdeogramBudgetMeter;
  }
}
