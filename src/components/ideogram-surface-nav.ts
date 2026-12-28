/**
 * Shared 4-surface navigation segmented pill control (`<ideogram-surface-nav>`).
 * Provides consistent, accessible navigation across Form (`/`), Canvas (`/canvas`),
 * Boards (`/boards`), and Elements (`/elements`) on all four studio pages.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';

export type StudioNavSurface =
  | 'form'
  | 'canvas'
  | 'boards'
  | 'elements'
  | 'harvest'
  | 'canvas-pro'
  | 'boards-pro';

const API_NAV_ITEMS: readonly {
  readonly id: StudioNavSurface;
  readonly label: string;
  readonly href: string;
}[] = [
  { id: 'form', label: 'Form', href: '/' },
  { id: 'canvas', label: 'Canvas', href: '/canvas' },
  { id: 'boards', label: 'Boards', href: '/boards' },
  { id: 'elements', label: 'Elements', href: '/elements' },
  { id: 'harvest', label: 'Harvest', href: '/harvest' },
];

const PRO_NAV_ITEMS: readonly {
  readonly id: StudioNavSurface;
  readonly label: string;
  readonly href: string;
}[] = [
  { id: 'canvas-pro', label: 'Canvas', href: '/canvas-pro' },
  { id: 'boards-pro', label: 'Boards', href: '/boards-pro' },
  { id: 'elements', label: 'Elements', href: '/elements' },
  { id: 'harvest', label: 'Harvest', href: '/harvest' },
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
      gap: 0.35rem;
      font-family: var(--en-font-ui-family, system-ui, sans-serif);
    }

    .surface-nav {
      display: inline-flex;
      align-items: center;
      gap: 0.125rem;
      padding: 0.15rem;
      block-size: 2rem;
      max-inline-size: 100%;
      overflow-x: auto;
      scrollbar-width: none;
      box-sizing: border-box;
      border-radius: var(--en-radius-control, 0.3125rem);
      background: var(--en-color-surface-subtle);
      border: 1px solid var(--en-color-line);
    }

    .surface-nav::-webkit-scrollbar {
      display: none;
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

    .lens-pill {
      display: inline-flex;
      align-items: center;
      gap: 0.125rem;
      padding: 0.15rem;
      block-size: 2rem;
      box-sizing: border-box;
      border-radius: var(--en-radius-control, 0.3125rem);
      background: color-mix(in srgb, var(--en-color-action, #2563eb) 8%, var(--en-color-surface-subtle));
      border: 1px solid color-mix(in srgb, var(--en-color-action, #2563eb) 22%, var(--en-color-line));
    }

    .lens-link {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      block-size: 100%;
      padding: 0 0.45rem;
      border-radius: calc(var(--en-radius-control, 0.3125rem) - 1px);
      font-size: 0.7rem;
      font-weight: 650;
      letter-spacing: 0.01em;
      line-height: 1;
      color: var(--en-color-text-muted);
      text-decoration: none;
      white-space: nowrap;
      transition: background-color 120ms ease, color 120ms ease;
    }

    .lens-link:hover {
      color: var(--en-color-text);
    }

    .lens-link[data-active='true'] {
      color: var(--en-color-action, #2563eb);
      background: var(--en-color-surface-raised);
      box-shadow: 0 1px 2px color-mix(in srgb, #000 12%, transparent);
    }

    .lens-link:focus-visible {
      outline: 2px solid var(--en-color-action);
      outline-offset: 1px;
    }

    @media (max-width: 900px) {
      .surface-link {
        padding: 0 0.4rem;
        font-size: 0.7rem;
      }
      .lens-link {
        padding: 0 0.35rem;
        font-size: 0.66rem;
      }
    }

    @media (max-width: 560px) {
      .surface-nav {
        padding: 0.1rem;
        gap: 0.0625rem;
      }

      .surface-link {
        padding: 0 0.28rem;
        font-size: 0.65rem;
      }

      .lens-pill {
        display: none;
      }
    }
  `;

  protected override render(): TemplateResult {
    const isPro = this.active === 'canvas-pro' || this.active === 'boards-pro';
    const items = isPro ? PRO_NAV_ITEMS : API_NAV_ITEMS;
    const proHref =
      this.active === 'boards' || this.active === 'boards-pro' ? '/boards-pro' : '/canvas-pro';
    const apiHref =
      this.active === 'boards-pro'
        ? '/boards'
        : this.active === 'canvas-pro'
          ? '/canvas'
          : '/canvas';

    return html`
      <nav class="surface-nav" aria-label="Studio surfaces">
        ${items.map(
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
      ${
        this.active === 'harvest'
          ? nothing
          : html`
            <div class="lens-pill" role="group" aria-label="Studio lens">
              <a
                class="lens-link"
                href=${proHref}
                data-studio-lens="pro"
                data-active=${isPro ? 'true' : 'false'}
                aria-current=${isPro ? 'true' : nothing}
                title="Canvas Pro & Boards Pro — artwork-first creative workspace"
              >
                Pro
              </a>
              <a
                class="lens-link"
                href=${apiHref}
                data-studio-lens="api"
                data-active=${!isPro ? 'true' : 'false'}
                aria-current=${!isPro ? 'true' : nothing}
                title="API Studio — direct Ideogram 4.6 Dev JSON & schema workspace"
              >
                API
              </a>
            </div>
          `
      }
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-surface-nav': IdeogramSurfaceNav;
  }
}
