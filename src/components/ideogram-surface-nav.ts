/**
 * Shared 4-surface navigation segmented pill control (`<ideogram-surface-nav>`).
 * Provides consistent, accessible navigation across Form (`/`), Canvas (`/canvas`),
 * Boards (`/boards`), and Elements (`/elements`) on all four studio pages.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';

export type StudioNavSurface = 'form' | 'canvas' | 'boards' | 'elements';

const NAV_ITEMS: readonly {
  readonly id: StudioNavSurface;
  readonly label: string;
  readonly href: string;
}[] = [
  { id: 'form', label: 'Form', href: '/' },
  { id: 'canvas', label: 'Canvas', href: '/canvas' },
  { id: 'boards', label: 'Boards', href: '/boards' },
  { id: 'elements', label: 'Elements', href: '/elements' },
];

export class IdeogramSurfaceNav extends LitElement {
  static override properties = {
    active: { type: String },
  };

  declare active: StudioNavSurface;

  constructor() {
    super();
    this.active = 'form';
  }

  static override styles = css`
    :host {
      display: inline-flex;
      flex: 0 0 auto;
      align-items: center;
      font-family: var(--en-font-family-sans, system-ui, sans-serif);
    }

    .surface-nav {
      display: inline-flex;
      align-items: center;
      gap: 0.125rem;
      padding: 0.15rem;
      block-size: 2rem;
      box-sizing: border-box;
      border-radius: var(--en-radius-control, 0.3125rem);
      background: var(--en-color-surface-subtle);
      border: 1px solid var(--en-color-line);
    }

    .surface-link {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      block-size: 100%;
      padding: 0 0.55rem;
      border-radius: calc(var(--en-radius-control, 0.3125rem) - 1px);
      font-size: 0.75rem;
      font-weight: 600;
      line-height: 1;
      color: var(--en-color-text-muted);
      text-decoration: none;
      white-space: nowrap;
      transition: background-color 120ms ease, color 120ms ease;
    }

    .surface-link:hover {
      color: var(--en-color-text);
      background: color-mix(in srgb, var(--en-color-text) 6%, transparent);
    }

    .surface-link:focus-visible {
      outline: 2px solid var(--en-color-action);
      outline-offset: 1px;
    }

    .surface-link[aria-current='page'] {
      color: var(--en-color-text);
      background: var(--en-color-surface-raised);
      box-shadow: 0 1px 2px color-mix(in srgb, #000 14%, transparent);
    }

    @media (max-width: 900px) {
      .surface-link {
        padding: 0 0.4rem;
        font-size: 0.7rem;
      }
    }

    @media (max-width: 560px) {
      .surface-nav {
        padding: 0.1rem;
        gap: 0.0625rem;
      }

      .surface-link {
        padding: 0 0.3rem;
        font-size: 0.66rem;
      }
    }
  `;

  protected override render(): TemplateResult {
    return html`
      <nav class="surface-nav" aria-label="Studio surfaces">
        ${NAV_ITEMS.map(
          (item) => html`
            <a
              class="surface-link"
              href=${item.href}
              data-surface=${item.id}
              aria-current=${this.active === item.id ? 'page' : nothing}
            >
              ${item.label}
            </a>
          `,
        )}
      </nav>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-surface-nav': IdeogramSurfaceNav;
  }
}
