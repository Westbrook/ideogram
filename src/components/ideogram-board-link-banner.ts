/**
 * `<ideogram-board-link-banner>` — compact status strip shown in Form Studio and Canvas Studio when
 * the current prompt is a continuation of a Multi-Canvas board ("artboard"). Communicates that edits
 * cycle back to the board, the live sync state, and offers "Open board" + "Detach" actions.
 *
 * SSR-safe: renders purely from properties; no browser globals.
 */
import { css, html, LitElement } from 'lit';
import type { BoardLinkSyncState } from '../state/board-prompt-link.js';

const SYNC_COPY: Readonly<
  Record<BoardLinkSyncState, { label: string; variant: 'success' | 'neutral' | 'danger' }>
> = {
  synced: { label: 'Synced to board', variant: 'success' },
  saving: { label: 'Syncing…', variant: 'neutral' },
  error: { label: 'Sync failed', variant: 'danger' },
  missing: { label: 'Board not found', variant: 'danger' },
};

export class IdeogramBoardLinkBanner extends LitElement {
  static override properties = {
    canvasName: { attribute: 'canvas-name' },
    artboardTitle: { attribute: 'artboard-title' },
    href: {},
    syncState: { attribute: 'sync-state' },
  };

  declare canvasName: string;
  declare artboardTitle: string;
  declare href: string;
  declare syncState: BoardLinkSyncState;

  constructor() {
    super();
    this.canvasName = '';
    this.artboardTitle = '';
    this.href = '/boards';
    this.syncState = 'synced';
  }

  static override styles = css`
    :host {
      display: block;
      container-type: inline-size;
    }

    .banner {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      min-block-size: 2.25rem;
      padding: 0.3rem 0.65rem;
      box-sizing: border-box;
      border-block-end: 1px solid var(--en-color-line);
      background: color-mix(in srgb, var(--en-color-action) 8%, var(--en-color-surface));
      color: var(--en-color-text);
      font-size: 0.78rem;
      line-height: 1.35;
      min-inline-size: 0;
    }

    .copy {
      flex: 1 1 auto;
      min-inline-size: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .copy strong {
      font-weight: 650;
    }

    .actions {
      display: flex;
      align-items: center;
      gap: 0.35rem;
      flex: 0 0 auto;
    }

    a.open-board {
      color: var(--en-color-action-text, var(--en-color-action));
      font-weight: 600;
      text-decoration: none;
      white-space: nowrap;
    }

    a.open-board:hover {
      text-decoration: underline;
    }

    a.open-board:focus-visible {
      outline: 2px solid var(--en-color-focus, Highlight);
      outline-offset: 2px;
      border-radius: 2px;
    }

    @container (max-width: 560px) {
      .copy .detail {
        display: none;
      }
    }
  `;

  #detach(): void {
    this.dispatchEvent(new CustomEvent('ideogram-board-detach', { bubbles: true, composed: true }));
  }

  protected override render() {
    const sync = SYNC_COPY[this.syncState] ?? SYNC_COPY.synced;
    return html`
      <div class="banner" role="region" aria-label="Linked board prompt" data-testid="board-link-banner">
        <span class="copy">
          Editing board <strong>${this.artboardTitle}</strong>
          <span class="detail">on ${this.canvasName} · edits sync back to the board</span>
        </span>
        <div class="actions">
          <en-badge variant=${sync.variant} data-board-sync-state=${this.syncState} role="status">
            ${sync.label}
          </en-badge>
          <a class="open-board" href=${this.href}>Open board</a>
          <en-button
            size="small"
            variant="ghost"
            data-board-detach
            aria-label="Detach from board and keep editing as a new prompt"
            @click=${() => this.#detach()}
          >
            Detach
          </en-button>
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-board-link-banner': IdeogramBoardLinkBanner;
  }
}
