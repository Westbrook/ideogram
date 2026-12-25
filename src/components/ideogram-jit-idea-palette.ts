/**
 * Just-in-Time Idea Palette (`<ideogram-jit-idea-palette>`).
 * Summoned instantaneously (`0ms` for keyboard `/` or `I`) or pinned as a translucent side sheet.
 * Pulls live from `/elements` (Ideas, Looks, Backdrops, Palettes) so creators can assemble
 * images from reusable ideas without permanent sidebar clutter.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import {
  canApplySeedKind,
  ELEMENT_KIND_REGISTRY,
  ELEMENT_SUPER_GROUP_REGISTRY,
  ELEMENT_SUPER_GROUPS,
  extractAssetDescriptorText,
  type OllamaAvailabilityGate,
  SHARED_PALETTE_KINDS,
} from '../schema/elements-registry.js';
import type { SharedPaletteItem } from '../state/workspace-storage.js';
import { observeAcceptedChange } from './change-events.js';

type IdeaFilterTab = string; // 'all' | 'group:<ElementSuperGroup>' | 'kind:<SharedPaletteKind>'

export class IdeogramJitIdeaPalette extends LitElement {
  static override properties = {
    open: { type: Boolean, reflect: true },
    pinned: { type: Boolean, reflect: true },
    items: { attribute: false },
    ollamaStatus: { attribute: false },
    activeTab: { state: true },
    query: { state: true },
    quickIdeaText: { state: true },
  };

  declare open: boolean;
  declare pinned: boolean;
  declare items: readonly SharedPaletteItem[];
  declare ollamaStatus: OllamaAvailabilityGate | null;
  declare activeTab: IdeaFilterTab;
  declare query: string;
  declare quickIdeaText: string;

  constructor() {
    super();
    this.open = false;
    this.pinned = false;
    this.items = [];
    this.ollamaStatus = null;
    this.activeTab = 'all';
    this.query = '';
    this.quickIdeaText = '';
  }

  static override styles = css`
    :host {
      display: none;
      position: fixed;
      inset-block-start: 3.35rem;
      inset-inline-start: 0.75rem;
      z-index: 40;
      inline-size: min(320px, calc(100vw - 1.5rem));
      max-block-size: calc(100dvh - 8.5rem);
      font-family: var(--en-font-family-sans, system-ui, sans-serif);
      color: var(--en-color-text);
    }

    :host([open]) {
      display: flex;
      flex-direction: column;
    }

    .sheet {
      display: flex;
      flex-direction: column;
      max-block-size: calc(100dvh - 8.5rem);
      border-radius: 0.85rem;
      background: color-mix(in srgb, var(--en-color-surface-raised) 86%, transparent);
      backdrop-filter: blur(20px) saturate(165%);
      -webkit-backdrop-filter: blur(20px) saturate(165%);
      border: 1px solid color-mix(in srgb, var(--en-color-text) 12%, var(--en-color-line));
      box-shadow: 0 14px 36px color-mix(in srgb, #000 26%, transparent);
      overflow: hidden;
    }

    @media (prefers-reduced-transparency: reduce) {
      .sheet {
        background: var(--en-color-surface-raised);
        backdrop-filter: none;
        -webkit-backdrop-filter: none;
      }
    }

    .head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.4rem;
      padding: 0.55rem 0.7rem;
      border-bottom: 1px solid var(--en-color-line);
    }

    .head-title {
      font-size: 0.76rem;
      font-weight: 700;
      letter-spacing: 0.02em;
    }

    .head-actions {
      display: flex;
      align-items: center;
      gap: 0.25rem;
    }

    .icon-btn {
      appearance: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 0.25rem 0.45rem;
      border-radius: var(--en-radius-control, 0.3125rem);
      border: 1px solid transparent;
      background: transparent;
      color: var(--en-color-text-muted);
      font: inherit;
      font-size: 0.72rem;
      font-weight: 600;
      cursor: pointer;
    }

    .icon-btn:hover {
      color: var(--en-color-text);
      background: color-mix(in srgb, var(--en-color-text) 7%, transparent);
    }

    .icon-btn[aria-pressed='true'] {
      color: var(--en-color-action, #2563eb);
      border-color: color-mix(in srgb, var(--en-color-action, #2563eb) 35%, transparent);
      background: color-mix(in srgb, var(--en-color-action, #2563eb) 10%, transparent);
    }

    .quick-create {
      display: flex;
      gap: 0.35rem;
      padding: 0.55rem 0.7rem 0.4rem;
    }

    .text-in {
      flex: 1 1 auto;
      min-inline-size: 0;
      padding: 0.32rem 0.5rem;
      border-radius: var(--en-radius-control, 0.375rem);
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      color: var(--en-color-text);
      font: inherit;
      font-size: 0.78rem;
    }

    .text-in:focus-visible {
      outline: 2px solid var(--en-color-action, #2563eb);
      outline-offset: 1px;
    }

    .tabs {
      display: flex;
      gap: 0.2rem;
      padding: 0.25rem 0.7rem 0.45rem;
      border-bottom: 1px solid var(--en-color-line);
      overflow-x: auto;
    }

    .tab-pill {
      appearance: none;
      padding: 0.2rem 0.48rem;
      border-radius: 999px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--en-color-text-muted);
      font: inherit;
      font-size: 0.7rem;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
    }

    .tab-pill[aria-pressed='true'] {
      color: var(--en-color-text);
      background: var(--en-color-surface-subtle);
      border-color: var(--en-color-line);
    }

    .list {
      flex: 1 1 auto;
      overflow-y: auto;
      padding: 0.5rem 0.65rem 0.65rem;
      display: flex;
      flex-direction: column;
      gap: 0.35rem;
    }

    .item-card {
      appearance: none;
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      padding: 0.45rem 0.55rem;
      border-radius: var(--en-radius-control, 0.45rem);
      border: 1px solid var(--en-color-line);
      background: color-mix(in srgb, var(--en-color-surface) 88%, transparent);
      color: var(--en-color-text);
      text-align: start;
      cursor: pointer;
      transition: transform 120ms cubic-bezier(0.23, 1, 0.32, 1), border-color 120ms ease;
    }

    .item-card:hover {
      border-color: var(--en-color-action, #2563eb);
    }

    .item-card:active {
      transform: scale(0.98);
    }

    .item-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.35rem;
    }

    .item-name {
      font-size: 0.77rem;
      font-weight: 650;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .item-kind {
      font-size: 0.65rem;
      font-weight: 650;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      color: var(--en-color-text-muted);
      flex: 0 0 auto;
    }

    .item-desc {
      font-size: 0.71rem;
      color: var(--en-color-text-muted);
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }

    .empty {
      font-size: 0.76rem;
      color: var(--en-color-text-muted);
      text-align: center;
      padding: 1.1rem 0.5rem;
    }
  `;

  #emit(name: string, detail?: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  #submitQuickIdea(): void {
    const raw = this.quickIdeaText.trim();
    if (!raw) return;
    const isQuoted =
      (raw.startsWith('"') && raw.endsWith('"') && raw.length > 2) ||
      (raw.startsWith("'") && raw.endsWith("'") && raw.length > 2);
    const kind = isQuoted ? 'copy' : 'subject';
    const text = isQuoted ? raw.slice(1, -1).trim() : raw;
    this.#emit('create-quick-idea', { kind, text });
    this.quickIdeaText = '';
    if (!this.pinned) {
      this.#emit('close-palette');
    }
  }

  #applyItem(item: SharedPaletteItem, mode: 'element' | 'modifier' = 'element'): void {
    this.#emit('apply-palette-item', { item, mode });
    if (!this.pinned) {
      this.#emit('close-palette');
    }
  }

  #matchesTab(item: SharedPaletteItem): boolean {
    const f = this.activeTab || 'all';
    if (f === 'all') return true;
    if (f.startsWith('group:')) {
      return ELEMENT_KIND_REGISTRY[item.kind].superGroup === f.slice('group:'.length);
    }
    if (f.startsWith('kind:')) {
      return item.kind === f.slice('kind:'.length);
    }
    return item.kind === f;
  }

  #filteredItems(): readonly SharedPaletteItem[] {
    const q = this.query.trim().toLowerCase();
    return this.items.filter((item) => {
      if (!this.#matchesTab(item)) return false;
      if (!q) return true;
      const haystack = [
        item.name,
        item.kind,
        ELEMENT_KIND_REGISTRY[item.kind].label,
        ...item.tags,
        extractAssetDescriptorText(item),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }

  protected override render(): TemplateResult {
    const filtered = this.#filteredItems();
    const countByKind = new Map<string, number>();
    const countByGroup = new Map<string, number>();
    for (const item of this.items) {
      countByKind.set(item.kind, (countByKind.get(item.kind) ?? 0) + 1);
      const g = ELEMENT_KIND_REGISTRY[item.kind].superGroup;
      countByGroup.set(g, (countByGroup.get(g) ?? 0) + 1);
    }

    const normalizedFilterValue =
      this.activeTab === 'all' ||
      this.activeTab.startsWith('group:') ||
      this.activeTab.startsWith('kind:')
        ? this.activeTab
        : `kind:${this.activeTab}`;

    return html`
      <aside class="sheet" role="dialog" aria-label="Idea Shelf">
        <div class="head">
          <span class="head-title">Idea Shelf</span>
          <div class="head-actions">
            <button
              type="button"
              class="icon-btn"
              data-pin-palette
              aria-pressed=${this.pinned ? 'true' : 'false'}
              @click=${() => this.#emit('toggle-pin-palette')}
            >
              ${this.pinned ? 'Pinned' : 'Pin'}
            </button>
            <button
              type="button"
              class="icon-btn"
              aria-label="Close Idea Shelf"
              @click=${() => this.#emit('close-palette')}
            >
              <en-icon name="x" size="inherit"></en-icon>
            </button>
          </div>
        </div>

        <div class="quick-create">
          <input
            type="text"
            class="text-in"
            data-quick-idea-input
            aria-label="Add new subject or quoted headline"
            placeholder='Add idea (or "Quoted Copy")…'
            .value=${this.quickIdeaText}
            @input=${(e: Event) => {
              this.quickIdeaText = (e.target as HTMLInputElement).value;
            }}
            @keydown=${(e: KeyboardEvent) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                this.#submitQuickIdea();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                this.#emit('close-palette');
              }
            }}
          />
          <en-button size="small" variant="primary" @click=${this.#submitQuickIdea}>Add</en-button>
        </div>

        <div class="quick-create" style="padding-top:0;">
          <input
            type="search"
            class="text-in"
            aria-label="Filter saved elements"
            placeholder="Filter /elements library…"
            .value=${this.query}
            @input=${(e: Event) => {
              this.query = (e.target as HTMLInputElement).value;
            }}
          />
        </div>

        <div class="quick-create" style="padding-top:0;">
          <en-select
            size="small"
            label="Filter by element type"
            style="width:100%;"
            .value=${normalizedFilterValue}
            @en-change=${(e: Event) => {
              observeAcceptedChange<HTMLElement & { value?: string }, string>(
                e,
                (host) => host.value ?? '',
                (proposed) => {
                  this.activeTab = proposed || 'all';
                },
              );
            }}
          >
            <en-select-option value="all">All kinds (${this.items.length})</en-select-option>
            ${ELEMENT_SUPER_GROUPS.map(
              (g) => html`
                <en-select-option value=${`group:${g}`}>
                  ${ELEMENT_SUPER_GROUP_REGISTRY[g].label} (${countByGroup.get(g) ?? 0})
                </en-select-option>
              `,
            )}
            ${SHARED_PALETTE_KINDS.map(
              (k) => html`
                <en-select-option value=${`kind:${k}`}>
                  — ${ELEMENT_KIND_REGISTRY[k].pluralLabel} (${countByKind.get(k) ?? 0})
                </en-select-option>
              `,
            )}
          </en-select>
        </div>

        <div class="list">
          ${
            filtered.length === 0
              ? html`<div class="empty">No matching items in /elements yet. Add a quick idea above or save items from any frame.</div>`
              : filtered.slice(0, 40).map((item) => {
                  const descriptor = ELEMENT_KIND_REGISTRY[item.kind];
                  const isDualCostume = item.kind === 'costume';
                  const isLlmOnly =
                    descriptor.applyModes.length === 1 && descriptor.applyModes[0] === 'llm-merge';
                  const detGate = canApplySeedKind(item.kind, 'deterministic', this.ollamaStatus);
                  const llmGate = canApplySeedKind(item.kind, 'llm-merge', this.ollamaStatus);
                  const primaryAllowed = isLlmOnly ? llmGate.allowed : detGate.allowed;
                  const primaryMode: 'element' | 'modifier' = isLlmOnly ? 'modifier' : 'element';
                  const primaryReason = isLlmOnly ? llmGate.reason : detGate.reason;
                  const kindLabel =
                    item.kind === 'element'
                      ? item.element.type === 'text'
                        ? 'Copy'
                        : 'Subject'
                      : descriptor.shortLabel;
                  const desc =
                    item.kind === 'color-palette' ? '' : extractAssetDescriptorText(item);
                  return html`
                    <article
                      class="item-card"
                      data-palette-item-id=${item.id}
                      data-palette-kind=${item.kind}
                      role="listitem"
                    >
                      <span class="item-top">
                        <span class="item-name">${item.name}</span>
                        <span class="item-kind">
                          ${item.forkedFrom ? `${kindLabel} · Forked` : kindLabel}
                        </span>
                      </span>
                      ${desc ? html`<span class="item-desc">${desc}</span>` : nothing}
                      ${
                        item.kind === 'color-palette'
                          ? html`
                              <ideogram-color-strip
                                size="thin"
                                label=${item.name}
                                .colors=${item.colors}
                              ></ideogram-color-strip>
                            `
                          : item.kind === 'location' && item.palette && item.palette.length > 0
                            ? html`
                                <ideogram-color-strip
                                  size="thin"
                                  label=${item.name}
                                  .colors=${item.palette}
                                ></ideogram-color-strip>
                              `
                            : nothing
                      }
                      ${
                        !primaryAllowed && primaryReason
                          ? html`<span class="item-desc">${primaryReason}</span>`
                          : isDualCostume && !llmGate.allowed && llmGate.reason
                            ? html`<span class="item-desc">${llmGate.reason}</span>`
                            : nothing
                      }
                      <div style="display:flex;flex-wrap:wrap;gap:0.25rem;margin-top:0.2rem;">
                        ${
                          isDualCostume
                            ? html`
                                <en-button
                                  size="small"
                                  variant="secondary"
                                  @click=${() => this.#applyItem(item, 'element')}
                                >
                                  Add as element
                                </en-button>
                                <en-button
                                  size="small"
                                  variant="accent"
                                  ?disabled=${!llmGate.allowed}
                                  title=${llmGate.allowed ? `Apply "${item.name}" to character` : (llmGate.reason ?? 'Ollama offline')}
                                  @click=${() => {
                                    if (llmGate.allowed) this.#applyItem(item, 'modifier');
                                  }}
                                >
                                  Apply to character
                                </en-button>
                              `
                            : html`
                                <en-button
                                  size="small"
                                  variant=${isLlmOnly ? 'accent' : 'secondary'}
                                  ?disabled=${!primaryAllowed}
                                  title=${primaryAllowed ? `Apply "${item.name}"` : (primaryReason ?? 'Unavailable offline')}
                                  @click=${() => {
                                    if (primaryAllowed) this.#applyItem(item, primaryMode);
                                  }}
                                >
                                  ${isLlmOnly ? 'Merge modifier' : 'Apply'}
                                </en-button>
                              `
                        }
                      </div>
                    </article>
                  `;
                })
          }
        </div>
      </aside>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-jit-idea-palette': IdeogramJitIdeaPalette;
  }
}
