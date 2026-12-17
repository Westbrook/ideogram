/**
 * Reusable `<ideogram-expandable-image>` web component for non-canvas generation surfaces
 * (`/elements`, `/evals` Trial Inspector, Form Studio "Generation Stage & Artifacts").
 *
 * Shows a subtle hover/focus-visible "Expand" icon button in the top-right corner that opens
 * the image in a full-window top-layer modal (`<dialog>`). Strictly SSR-safe.
 */
import { css, html, LitElement, nothing } from 'lit';

export class IdeogramExpandableImage extends LitElement {
  static override properties = {
    src: { type: String },
    alt: { type: String },
    caption: { type: String },
    modalOpen: { state: true },
  };

  declare src: string;
  declare alt: string;
  declare caption: string;
  declare modalOpen: boolean;

  constructor() {
    super();
    this.src = '';
    this.alt = '';
    this.caption = '';
    this.modalOpen = false;
  }

  static override styles = css`
    :host {
      display: block;
      position: relative;
      inline-size: 100%;
      block-size: 100%;
    }

    .frame {
      position: relative;
      display: block;
      inline-size: 100%;
      block-size: 100%;
      overflow: hidden;
      border-radius: inherit;
    }

    .preview-img {
      display: block;
      inline-size: 100%;
      block-size: 100%;
      object-fit: var(--ideogram-expandable-fit, cover);
      border-radius: inherit;
    }

    .expand-btn {
      position: absolute;
      inset-block-start: 0.45rem;
      inset-inline-end: 0.45rem;
      z-index: 3;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      inline-size: 1.9rem;
      block-size: 1.9rem;
      padding: 0;
      border-radius: 6px;
      border: 1px solid oklch(1 0 0 / 0.22);
      background: oklch(0.14 0.01 260 / 0.78);
      color: #ffffff;
      cursor: pointer;
      opacity: 0;
      transition: opacity 140ms ease, transform 140ms ease, background 140ms ease;
      backdrop-filter: blur(6px);
    }

    .frame:hover .expand-btn,
    .frame:focus-within .expand-btn,
    .expand-btn:focus-visible {
      opacity: 1;
    }

    .expand-btn:hover {
      background: oklch(0.18 0.01 260 / 0.92);
      transform: scale(1.05);
    }

    .expand-btn:focus-visible {
      outline: 2px solid var(--en-color-accent, #60a5fa);
      outline-offset: 2px;
    }

    dialog.lightbox {
      margin: 0;
      padding: 0;
      inset: 0;
      inline-size: 100vw;
      block-size: 100dvh;
      max-inline-size: 100vw;
      max-block-size: 100dvh;
      border: none;
      background: oklch(0.08 0.01 260 / 0.9);
      color: #ffffff;
      display: grid;
      place-items: center;
      backdrop-filter: blur(8px);
    }

    dialog.lightbox:not([open]) {
      display: none;
    }

    dialog.lightbox::backdrop {
      background: oklch(0.05 0.01 260 / 0.85);
    }

    .lightbox-inner {
      position: relative;
      inline-size: 96vw;
      block-size: 94dvh;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 0.6rem;
    }

    .lightbox-img {
      max-inline-size: 100%;
      max-block-size: calc(94dvh - 3rem);
      object-fit: contain;
      border-radius: 8px;
      box-shadow: 0 24px 64px oklch(0 0 0 / 0.55);
    }

    .lightbox-close {
      position: fixed;
      inset-block-start: 1rem;
      inset-inline-end: 1rem;
      z-index: 5;
      display: inline-flex;
      align-items: center;
      gap: 0.35rem;
      padding: 0.45rem 0.75rem;
      border-radius: 8px;
      border: 1px solid oklch(1 0 0 / 0.25);
      background: oklch(0.16 0.01 260 / 0.88);
      color: #ffffff;
      font-size: 0.82rem;
      font-weight: 600;
      cursor: pointer;
    }

    .lightbox-close:hover {
      background: oklch(0.24 0.01 260 / 0.96);
    }

    .lightbox-caption {
      margin: 0;
      font-size: 0.82rem;
      color: oklch(0.86 0 0);
      max-inline-size: 68ch;
      text-align: center;
    }
  `;

  #openLightbox(event: Event): void {
    event.stopPropagation();
    this.modalOpen = true;
    void this.updateComplete.then(() => {
      const dialog = this.renderRoot.querySelector('dialog.lightbox') as HTMLDialogElement | null;
      if (dialog && !dialog.open) {
        dialog.showModal();
      }
    });
  }

  #closeLightbox(): void {
    const dialog = this.renderRoot.querySelector('dialog.lightbox') as HTMLDialogElement | null;
    if (dialog?.open) {
      dialog.close();
    }
    this.modalOpen = false;
  }

  protected override render() {
    if (!this.src) return nothing;
    return html`
      <div class="frame">
        <img class="preview-img" src=${this.src} alt=${this.alt} loading="lazy" />
        <button
          type="button"
          class="expand-btn"
          title="Expand image to full window"
          aria-label="Expand image to full window"
          @click=${this.#openLightbox}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M2.5 6V2.5H6M10 2.5H13.5V6M13.5 10V13.5H10M6 13.5H2.5V10"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
              stroke-linejoin="round"
            ></path>
          </svg>
        </button>
      </div>
      <dialog
        class="lightbox"
        aria-label=${this.alt || 'Expanded image preview'}
        @cancel=${() => {
          this.modalOpen = false;
        }}
        @click=${(e: MouseEvent) => {
          if (e.target === e.currentTarget) {
            this.#closeLightbox();
          }
        }}
      >
        ${
          this.modalOpen
            ? html`
              <button
                type="button"
                class="lightbox-close"
                aria-label="Close expanded image"
                @click=${() => this.#closeLightbox()}
              >
                Close ✕
              </button>
              <div class="lightbox-inner">
                <img class="lightbox-img" src=${this.src} alt=${this.alt} />
                ${this.caption ? html`<p class="lightbox-caption">${this.caption}</p>` : nothing}
              </div>
            `
            : nothing
        }
      </dialog>
    `;
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('ideogram-expandable-image')) {
  customElements.define('ideogram-expandable-image', IdeogramExpandableImage);
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-expandable-image': IdeogramExpandableImage;
  }
}
