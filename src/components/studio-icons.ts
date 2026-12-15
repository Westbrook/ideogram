/**
 * En Reve icon integration for Ideogram Canvas Studio:
 * - Uses `@en-reve/elements` `<en-icon>` directly wherever `<en-icon>`'s built-in set has a match (`plus`, etc.).
 * - Provides `<ideogram-studio-icon>` extending En Reve's public `EnElement` (`@en-reve/elements/element.js`)
 *   with `foundationStyles`, `iconHostStyles` (`@en-reve/styles/foundations.js`), and `iconStyles`
 *   (`@en-reve/styles/feedback.js`) for canvas-specific studio glyphs not in `<en-icon>`'s 27-icon built-in set.
 * - Encapsulates SVG rendering inside its own Shadow DOM so parent Lit SSR templates hydrate with zero
 *   SVG foreign-content marker offset.
 */
import { EnElement } from '@en-reve/elements/element.js';
import { iconStyles } from '@en-reve/styles/feedback.js';
import { foundationStyles, iconHostStyles } from '@en-reve/styles/foundations.js';
import { html, nothing, type TemplateResult } from 'lit';

export type StudioDomainIconName =
  | 'scene'
  | 'style'
  | 'background'
  | 'obj'
  | 'text'
  | 'pointer'
  | 'hand'
  | 'eyedropper'
  | 'layers'
  | 'sidebar-left'
  | 'dock-right'
  | 'dock-bottom'
  | 'sliders'
  | 'code-json'
  | 'bug'
  | 'minus'
  | 'image'
  | 'new-doc'
  | 'compare'
  | 'wand'
  | 'upload'
  | 'swatch'
  | 'tag'
  | 'align-left'
  | 'align-center'
  | 'align-right'
  | 'terminal'
  | 'boards'
  | 'gallery'
  | 'remix'
  | 'search'
  | 'copy'
  | 'grid';

export type StudioIconName = StudioDomainIconName | 'plus';

function renderDomainSvg(name: StudioDomainIconName, label: string): TemplateResult {
  const role = label ? 'img' : nothing;
  const ariaLabel = label || nothing;
  const ariaHidden = label ? nothing : 'true';

  switch (name) {
    case 'scene':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <rect x="3" y="6.5" width="18" height="12.5" rx="2.2"></rect>
          <circle cx="12" cy="12.75" r="3.1"></circle>
          <path d="M8.5 6.5 10 4.2h4l1.5 2.3"></path>
        </svg>
      `;
    case 'style':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <path d="M12 3a9 9 0 1 0 0 18 2.5 2.5 0 0 0 2.5-2.5c0-.6-.2-1.1-.6-1.5-.4-.4-.6-.9-.6-1.5A2.5 2.5 0 0 1 15.8 13H17a4 4 0 0 0 4-4c0-3.3-4-6-9-6Z"></path>
          <circle cx="8" cy="10.5" r="1" fill="currentColor" stroke="none"></circle>
          <circle cx="11.5" cy="7.5" r="1" fill="currentColor" stroke="none"></circle>
          <circle cx="15.5" cy="8.5" r="1" fill="currentColor" stroke="none"></circle>
          <circle cx="7.8" cy="14.5" r="1" fill="currentColor" stroke="none"></circle>
        </svg>
      `;
    case 'background':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <rect x="3" y="4.5" width="18" height="15" rx="2"></rect>
          <circle cx="8.25" cy="9.25" r="1.6"></circle>
          <path d="m3.5 16.5 5.2-4.4 4.1 3.5 3.2-2.7 4.5 3.6"></path>
        </svg>
      `;
    case 'obj':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <path d="M6.5 5h11M19 6.5v11M17.5 19h-11M5 17.5v-11" stroke-dasharray="2.6 2.4"></path>
          <rect x="3.25" y="3.25" width="3.25" height="3.25" rx="0.7"></rect>
          <rect x="17.5" y="3.25" width="3.25" height="3.25" rx="0.7"></rect>
          <rect x="3.25" y="17.5" width="3.25" height="3.25" rx="0.7"></rect>
          <rect x="17.5" y="17.5" width="3.25" height="3.25" rx="0.7"></rect>
        </svg>
      `;
    case 'text':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <rect x="3.5" y="3.5" width="17" height="17" rx="2" stroke-dasharray="3 2.5"></rect>
          <path d="M7.5 8h9M7.5 8v1.8M16.5 8v1.8M12 8v8.5M10 16.5h4"></path>
        </svg>
      `;
    case 'pointer':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <path d="m6 3.8 12 9-5.3 1.1-2.5 5.6L6 3.8Z"></path>
        </svg>
      `;
    case 'hand':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <path d="M9 11V6.2a1.4 1.4 0 0 1 2.8 0V10m0-4.5a1.4 1.4 0 0 1 2.8 0V10m0-3.2a1.4 1.4 0 0 1 2.8 0v6.7a5.8 5.8 0 0 1-5.8 5.8h-1.1a5.8 5.8 0 0 1-5-2.9l-2-3.5a1.4 1.4 0 0 1 2.4-1.4L9 14V11Z"></path>
        </svg>
      `;
    case 'eyedropper':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <path d="m14.2 6.3 3.5 3.5M4 20l4.3-1 9.5-9.5a2.4 2.4 0 0 0-3.4-3.4L4.9 15.6 4 20Z"></path>
        </svg>
      `;
    case 'layers':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <path d="m12 3.5 8.5 4.25L12 12 3.5 7.75 12 3.5ZM3.5 12.25 12 16.5l8.5-4.25M3.5 16.25 12 20.5l8.5-4.25"></path>
        </svg>
      `;
    case 'sidebar-left':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <rect x="3" y="4" width="18" height="16" rx="2"></rect>
          <path d="M9 4v16"></path>
        </svg>
      `;
    case 'dock-right':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <rect x="3" y="4" width="18" height="16" rx="2"></rect>
          <path d="M15 4v16"></path>
        </svg>
      `;
    case 'dock-bottom':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <rect x="3" y="4" width="18" height="16" rx="2"></rect>
          <path d="M3 14.5h18"></path>
        </svg>
      `;
    case 'sliders':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <path d="M4 7h9M17 7h3M13 5v4M4 12h4M12 12h8M8 10v4M4 17h11M19 17h1M15 15v4"></path>
        </svg>
      `;
    case 'code-json':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <path d="M8.5 4.5C7 4.5 6.3 5.2 6.3 6.5v3.2c0 1.2-.9 2.3-2.1 2.3 1.2 0 2.1 1.1 2.1 2.3v3.2c0 1.3.7 2 2.2 2M15.5 4.5c1.5 0 2.2.7 2.2 2v3.2c0 1.2.9 2.3 2.1 2.3-1.2 0-2.1 1.1-2.1 2.3v3.2c0 1.3-.7 2-2.2 2"></path>
        </svg>
      `;
    case 'bug':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <rect x="8" y="8" width="8" height="10" rx="4"></rect>
          <path d="M10 8V6.2a2 2 0 0 1 4 0V8M4.5 12H8m8 0h3.5M5.5 8l2.7 1.8m10.3-1.8-2.7 1.8M5.5 17l2.7-1.8m10.3 1.8-2.7-1.8"></path>
        </svg>
      `;
    case 'minus':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <path d="M5 12h14"></path>
        </svg>
      `;
    case 'image':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <rect x="3.5" y="4.5" width="17" height="15" rx="2"></rect>
          <circle cx="8.5" cy="9.5" r="1.5"></circle>
          <path d="m20.5 15.5-4.8-4.5L7 19.5"></path>
        </svg>
      `;
    case 'new-doc':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <path d="M14 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5L14 3.5Z"></path>
          <path d="M14 3.5v5h5M12 11.5v5M9.5 14h5"></path>
        </svg>
      `;
    case 'compare':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <rect x="3.5" y="4.5" width="17" height="15" rx="2"></rect>
          <path d="M12 3v18M8.8 10l-2 2 2 2M15.2 10l2 2-2 2"></path>
        </svg>
      `;
    case 'wand':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <path d="m4.5 19.5 10.8-10.8M14 6l4 4M18 3v2.5M16.75 4.25h2.5M7 4.5v2M6 5.5h2M18.5 14.5v2M17.5 15.5h2"></path>
        </svg>
      `;
    case 'upload':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <path d="M12 15.5V4.5M7.8 8.7 12 4.5l4.2 4.2M4.5 16.5v2a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-2"></path>
        </svg>
      `;
    case 'swatch':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <rect x="4" y="4" width="6.5" height="15.5" rx="2"></rect>
          <path d="m10.5 7.5 4.3-2.5a2 2 0 0 1 2.7.7l1.8 3.2a2 2 0 0 1-.7 2.7L10.5 16.3"></path>
          <path d="M12.5 17.5h6a1.5 1.5 0 0 1 1.5 1.5v.5H10.5"></path>
          <circle cx="7.25" cy="16.25" r="0.9" fill="currentColor" stroke="none"></circle>
        </svg>
      `;
    case 'tag':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <path d="M12.5 4H6a2 2 0 0 0-2 2v6.5l8.3 8.3a1.8 1.8 0 0 0 2.55 0l5.95-5.95a1.8 1.8 0 0 0 0-2.55L12.5 4Z"></path>
          <circle cx="8.5" cy="8.5" r="1.2" fill="currentColor" stroke="none"></circle>
        </svg>
      `;
    case 'align-left':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <path d="M4 6h16M4 12h11M4 18h14"></path>
        </svg>
      `;
    case 'align-center':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <path d="M4 6h16M6.5 12h11M5 18h14"></path>
        </svg>
      `;
    case 'align-right':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <path d="M4 6h16M9 12h11M6 18h14"></path>
        </svg>
      `;
    case 'terminal':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <rect x="3" y="4.5" width="18" height="15" rx="2"></rect>
          <path d="m7.5 10 3 2.5-3 2.5M12.5 15h4"></path>
        </svg>
      `;
    case 'boards':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <rect x="3" y="4" width="8" height="10" rx="1.5"></rect>
          <rect x="13" y="4" width="8" height="7" rx="1.5"></rect>
          <rect x="13" y="13" width="8" height="7" rx="1.5"></rect>
          <rect x="3" y="16" width="8" height="4" rx="1.2"></rect>
        </svg>
      `;
    case 'gallery':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <rect x="3" y="4" width="8" height="7" rx="1.5"></rect>
          <rect x="13" y="4" width="8" height="7" rx="1.5"></rect>
          <rect x="3" y="13" width="8" height="7" rx="1.5"></rect>
          <rect x="13" y="13" width="8" height="7" rx="1.5"></rect>
        </svg>
      `;
    case 'remix':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"></path>
        </svg>
      `;
    case 'search':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <circle cx="11" cy="11" r="6.5"></circle>
          <path d="m20 20-4.2-4.2"></path>
        </svg>
      `;
    case 'copy':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <rect x="9" y="9" width="11" height="11" rx="2"></rect>
          <path d="M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5"></path>
        </svg>
      `;
    case 'grid':
      return html`
        <svg class="en-icon" part="base" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false" role=${role} aria-label=${ariaLabel} aria-hidden=${ariaHidden}>
          <rect x="3.5" y="3.5" width="7" height="7" rx="1.2"></rect>
          <rect x="13.5" y="3.5" width="7" height="7" rx="1.2"></rect>
          <rect x="3.5" y="13.5" width="7" height="7" rx="1.2"></rect>
          <rect x="13.5" y="13.5" width="7" height="7" rx="1.2"></rect>
        </svg>
      `;
  }
}

export class IdeogramStudioIcon extends EnElement {
  static override properties = {
    name: { type: String },
    label: { type: String },
  };

  static override styles = [foundationStyles, iconHostStyles, iconStyles];

  declare name: StudioDomainIconName;
  declare label: string;

  constructor() {
    super();
    this.name = 'scene';
    this.label = '';
  }

  protected override render(): TemplateResult {
    return renderDomainSvg(this.name, this.label);
  }
}

export function registerStudioIconComponent(): void {
  if (!customElements.get('ideogram-studio-icon')) {
    customElements.define('ideogram-studio-icon', IdeogramStudioIcon);
  }
}

export function renderStudioIcon(
  name: StudioIconName,
  options?: { readonly slot?: string; readonly label?: string },
): TemplateResult {
  const slotAttr = options?.slot ?? nothing;
  const labelAttr = options?.label ?? nothing;

  if (name === 'plus') {
    return html`<en-icon
      slot=${slotAttr}
      name="plus"
      label=${labelAttr}
      size="inherit"
    ></en-icon>`;
  }

  return html`<ideogram-studio-icon
    slot=${slotAttr}
    name=${name}
    label=${labelAttr}
    size="inherit"
  ></ideogram-studio-icon>`;
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-studio-icon': IdeogramStudioIcon;
  }
}
