/**
 * In-place Compare Loupe (`<ideogram-compare-loupe>`) for Boards Pro (`/boards-pro`).
 * Compares 2–4 selected frames side-by-side (or 2-up `clip-path` curtain wipe) with
 * delta-only plain-language Recipe Diffs, `★ Winner` curation, and 1-click Harvest to `/elements`.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import { diffAbstractScenes, draftToAbstractScene } from '../state/abstract-scene-adapter.js';
import type { BoardArtboardRecord } from '../state/workspace-storage.js';

export class IdeogramCompareLoupe extends LitElement {
  static override properties = {
    open: { type: Boolean, reflect: true },
    artboards: { attribute: false },
    wipeMode: { state: true },
    wipePct: { state: true },
  };

  declare open: boolean;
  declare artboards: readonly BoardArtboardRecord[];
  declare wipeMode: boolean;
  declare wipePct: number;

  constructor() {
    super();
    this.open = false;
    this.artboards = [];
    this.wipeMode = false;
    this.wipePct = 50;
  }

  static override styles = css`
    :host {
      display: none;
      position: fixed;
      inset: 0;
      z-index: 80;
      font-family: var(--en-font-ui-family, system-ui, sans-serif);
      color: var(--en-color-text);
    }

    :host([open]) {
      display: flex;
      flex-direction: column;
    }

    .backdrop {
      position: absolute;
      inset: 0;
      background: color-mix(in srgb, #0b0c0e 82%, transparent);
      backdrop-filter: blur(18px);
      -webkit-backdrop-filter: blur(18px);
    }

    .shell {
      position: relative;
      z-index: 1;
      display: flex;
      flex-direction: column;
      inline-size: 100%;
      block-size: 100%;
      padding: 1rem 1.25rem 1.25rem;
      box-sizing: border-box;
      gap: 0.9rem;
    }

    .bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
    }

    .bar-title {
      font-size: 0.9rem;
      font-weight: 700;
      color: #f5f6f8;
    }

    .bar-actions {
      display: flex;
      align-items: center;
      gap: 0.45rem;
    }

    .grid {
      flex: 1 1 auto;
      min-block-size: 0;
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
      gap: 0.9rem;
      align-items: stretch;
    }

    .col {
      display: flex;
      flex-direction: column;
      gap: 0.55rem;
      background: color-mix(in srgb, var(--en-color-surface-raised) 92%, transparent);
      border: 1px solid var(--en-color-line);
      border-radius: 0.75rem;
      padding: 0.65rem;
      min-block-size: 0;
    }

    .col-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.4rem;
    }

    .col-title {
      font-size: 0.82rem;
      font-weight: 650;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .col-media {
      flex: 1 1 auto;
      min-block-size: 180px;
      border-radius: 0.5rem;
      overflow: hidden;
      background: var(--en-color-surface-subtle);
      display: grid;
      place-items: center;
    }

    .col-media img {
      inline-size: 100%;
      block-size: 100%;
      object-fit: contain;
    }

    .diff-pills {
      display: flex;
      flex-wrap: wrap;
      gap: 0.3rem;
    }

    .diff-pill {
      padding: 0.18rem 0.48rem;
      border-radius: 999px;
      background: var(--en-color-surface-subtle);
      border: 1px solid var(--en-color-line);
      font-size: 0.7rem;
      color: var(--en-color-text);
    }

    .diff-pill strong {
      color: var(--en-color-text-muted);
      margin-inline-end: 0.2rem;
    }

    .col-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.4rem;
      flex-wrap: wrap;
    }

    .wipe-stage {
      flex: 1 1 auto;
      min-block-size: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 0.75rem;
    }

    .wipe-frame {
      position: relative;
      inline-size: min(620px, 85vw);
      block-size: min(620px, 68vh);
      border-radius: 0.75rem;
      overflow: hidden;
      background: var(--en-color-surface-subtle);
      border: 1px solid var(--en-color-line);
    }

    .wipe-frame img {
      position: absolute;
      inset: 0;
      inline-size: 100%;
      block-size: 100%;
      object-fit: contain;
    }

    .wipe-line {
      position: absolute;
      inset-block: 0;
      inline-size: 2px;
      background: #fff;
      box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.35);
      pointer-events: none;
    }

    .wipe-slider {
      inline-size: min(420px, 80vw);
    }
  `;

  #emit(name: string, detail?: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  protected override render(): TemplateResult {
    const items = this.artboards.slice(0, 4);
    if (!this.open || items.length < 2) return html``;

    const baselineScene = draftToAbstractScene(items[0]!.draft, items[0]!.abstractMeta);
    const canWipe =
      items.length === 2 && Boolean(items[0]?.latestImageUrl) && Boolean(items[1]?.latestImageUrl);

    return html`
      <div class="backdrop" @click=${() => this.#emit('close-compare')}></div>
      <div class="shell" role="dialog" aria-modal="true" aria-label="Compare frames">
        <div class="bar">
          <span class="bar-title">Compare ${items.length} Frames</span>
          <div class="bar-actions">
            ${
              canWipe
                ? html`
                    <en-button
                      size="small"
                      variant=${this.wipeMode ? 'primary' : 'secondary'}
                      @click=${() => {
                        this.wipeMode = !this.wipeMode;
                      }}
                    >
                      ${this.wipeMode ? 'Side-by-Side' : 'Curtain Wipe'}
                    </en-button>
                  `
                : nothing
            }
            <en-button size="small" variant="secondary" @click=${() => this.#emit('close-compare')}>
              Done (Esc)
            </en-button>
          </div>
        </div>

        ${
          this.wipeMode && canWipe
            ? html`
                <div class="wipe-stage">
                  <div class="wipe-frame">
                    <img src=${items[1]!.latestImageUrl!} alt=${items[1]!.title} />
                    <img
                      src=${items[0]!.latestImageUrl!}
                      alt=${items[0]!.title}
                      style=${`clip-path:inset(0 ${100 - this.wipePct}% 0 0);`}
                    />
                    <div class="wipe-line" style=${`inset-inline-start:${this.wipePct}%;`}></div>
                  </div>
                  <input
                    type="range"
                    class="wipe-slider"
                    min="0"
                    max="100"
                    aria-label="Curtain wipe comparison position"
                    .value=${String(this.wipePct)}
                    @input=${(e: Event) => {
                      this.wipePct = Number((e.target as HTMLInputElement).value);
                    }}
                  />
                </div>
              `
            : html`
                <div class="grid">
                  ${items.map((ab, idx) => {
                    const scene = draftToAbstractScene(ab.draft, ab.abstractMeta);
                    const diffs = idx === 0 ? [] : diffAbstractScenes(baselineScene, scene);
                    const starred = ab.abstractMeta?.rating === 'starred';
                    return html`
                      <article class="col" data-compare-col=${ab.id}>
                        <div class="col-head">
                          <span class="col-title">${ab.title}</span>
                          <en-badge variant=${idx === 0 ? 'accent' : 'neutral'}>
                            ${idx === 0 ? 'Baseline' : `Delta`}
                          </en-badge>
                        </div>

                        <div class="col-media">
                          ${
                            ab.latestImageUrl
                              ? html`<img src=${ab.latestImageUrl} alt=${ab.title} />`
                              : html`<span style="font-size:0.78rem;color:var(--en-color-text-muted);">Unrendered frame</span>`
                          }
                        </div>

                        <div class="diff-pills" data-compare-diffs=${ab.id}>
                          ${
                            idx === 0
                              ? html`
                                  <span class="diff-pill"><strong>Look</strong>${scene.look.name}</span>
                                  <span class="diff-pill"><strong>Format</strong>${scene.format}</span>
                                `
                              : diffs.length === 0
                                ? html`<span class="diff-pill">Same recipe as baseline</span>`
                                : diffs.map(
                                    (d) => html`
                                      <span class="diff-pill">
                                        <strong>${d.label}</strong>${d.summary}
                                      </span>
                                    `,
                                  )
                          }
                        </div>

                        <div class="col-foot">
                          <en-button
                            size="small"
                            variant=${starred ? 'primary' : 'secondary'}
                            data-compare-star=${ab.id}
                            @click=${() => this.#emit('toggle-star-frame', { artboardId: ab.id })}
                          >
                            ${starred ? '★ Winner' : '☆ Star'}
                          </en-button>
                          <en-button
                            size="small"
                            variant="secondary"
                            data-compare-harvest=${ab.id}
                            @click=${() => this.#emit('harvest-frame-look', { artboardId: ab.id })}
                          >
                            Harvest Look
                          </en-button>
                        </div>
                      </article>
                    `;
                  })}
                </div>
              `
        }
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-compare-loupe': IdeogramCompareLoupe;
  }
}
