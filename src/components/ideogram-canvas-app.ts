import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { css, html, LitElement, nothing } from 'lit';
import type {
  DiffusionBearModelsStatus,
  GenerationJobStatusResponse,
  IdeogramBBox,
  IdeogramIntrospectionPackage,
} from '../schema/ideogram-types.js';
import type {
  OllamaServiceStatus,
  PromptNormalizationResult,
  PromptSimilarityDecision,
} from '../server/ollama-client.js';
import {
  type CanvasDeconstructionMode,
  type CanvasSelectionTarget,
  type CanvasToolId,
  type IdeogramCanvasInitialBootstrap,
  type IdeogramCanvasSnapshot,
  IdeogramCanvasStore,
} from '../state/ideogram-canvas-store.js';
import { IDEOGRAM_STARTER_PRESETS } from '../state/ideogram-presets.js';
import { parseElementBBox, summarizeElementLabel } from '../state/prompt-coherency.js';
import {
  archiveGenerationToStorage,
  deleteSavedPromptFromStorage,
  deleteStoredGenerationFromStorage,
  listSavedPrompts,
  listStoredGenerations,
  loadCanvasUiPreferences,
  saveCanvasUiPreferences,
  savePromptToStorage,
  subscribeWorkspaceStorageChanges,
} from '../state/workspace-storage.js';
import { applyStudioAppearanceInBrowser } from '../theme/studio-theme.js';
import type { NormalizeRequestDetail } from './ideogram-coherency-panel.js';
import type { IdeogramJitInspector, SampleRegionRequestDetail } from './ideogram-jit-inspector.js';
import type { IdeogramFormSubmitDetail } from './ideogram-prompt-form.js';
import type { CanvasContextPointDetail, IdeogramWebGpuCanvas } from './ideogram-webgpu-canvas.js';

interface GenerateAsyncAcceptedResponse {
  readonly status: 'accepted' | 'done' | 'compiled';
  readonly jobId?: string;
  readonly model: string;
  readonly width: number;
  readonly height: number;
  readonly steps: number;
  readonly result?: IdeogramIntrospectionPackage;
  readonly error?: string;
}

type EnContextMenuElement = HTMLElement & {
  showFor: (target: HTMLElement, point?: { readonly x: number; readonly y: number }) => void;
};

type EnDrawerElement = HTMLElement & {
  open: boolean;
};

export class IdeogramCanvasApp extends LitElement {
  static override properties = {
    bootstrap: { attribute: false },
    contextPoint: { state: true },
    gpuBackendLabel: { state: true },
    savePromptTitleDraft: { state: true },
  };

  static override styles = css`
    :host {
      position: fixed;
      inset: 0;
      display: flex;
      flex-direction: column;
      inline-size: 100%;
      block-size: 100%;
      min-block-size: 100dvh;
      overflow: hidden;
      font-family: var(--en-font-ui-family, system-ui, -apple-system, sans-serif);
      color: var(--en-color-text, CanvasText);
      background: var(--en-color-canvas, Canvas);
      -webkit-font-smoothing: antialiased;
    }

    [hidden] {
      display: none !important;
    }

    .skip-link {
      position: absolute;
      inset-block-start: 0.35rem;
      inset-inline-start: 0.75rem;
      z-index: 80;
      padding: 0.4rem 0.7rem;
      border-radius: var(--en-radius-control, 6px);
      background: var(--en-color-surface-raised, Canvas);
      border: 2px solid var(--en-color-focus, Highlight);
      color: var(--en-color-text, CanvasText);
      font-size: 0.8125rem;
      font-weight: 600;
      text-decoration: none;
      transform: translateY(-240%);
      transition: transform 150ms cubic-bezier(0.23, 1, 0.32, 1);
    }

    .skip-link:focus-visible {
      transform: translateY(0);
    }

    /* Top application bar: Document identity, history, coherency, view chrome, & primary Generate */
    .topbar {
      flex: none;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      min-block-size: 2.75rem;
      padding: 0.25rem 0.625rem;
      border-block-end: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.2));
      background: var(--en-color-surface, Canvas);
      min-inline-size: 0;
    }

    .topbar-left,
    .topbar-right {
      display: flex;
      align-items: center;
      gap: 0.375rem;
      min-inline-size: 0;
    }

    .topbar-right {
      flex-shrink: 0;
    }

    .topbar en-button,
    .topbar en-toggle-button,
    .action-cluster {
      flex: none;
      white-space: nowrap;
    }

    .action-cluster {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
    }

    .bar-sep {
      flex: none;
      inline-size: 1px;
      block-size: 1.15rem;
      margin-inline: 0.125rem;
      background: var(--en-color-line, oklch(0.5 0 0 / 0.22));
    }

    .app-heading {
      margin: 0;
      font-size: 0.875rem;
      font-weight: 700;
      letter-spacing: -0.02em;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .compare-link {
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      gap: 0.2rem;
      min-block-size: 1.75rem;
      padding: 0.125rem 0.5rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.24));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.05));
      color: var(--en-color-text-muted, CanvasText);
      font-size: 0.75rem;
      font-weight: 600;
      text-decoration: none;
      white-space: nowrap;
      flex: none;
      transition:
        background-color 140ms cubic-bezier(0.23, 1, 0.32, 1),
        color 140ms cubic-bezier(0.23, 1, 0.32, 1);
    }

    @media (hover: hover) and (pointer: fine) {
      .compare-link:hover {
        background: var(--en-color-surface-raised, oklch(0.5 0 0 / 0.1));
        color: var(--en-color-text, CanvasText);
      }
    }

    .compare-link:focus-visible {
      outline: 2px solid var(--en-color-focus, Highlight);
      outline-offset: 2px;
    }

    /* Full-height resizable workspace */
    .workspace {
      flex: 1 1 auto;
      min-block-size: 0;
      min-inline-size: 0;
      inline-size: 100%;
      block-size: 100%;
      overflow: hidden;
      display: grid;
      grid-template-columns:
        minmax(10.75rem, calc(var(--left-split-pct, 16%) - 3px))
        6px
        minmax(0, 1fr);
    }

    .workspace[data-left-mode='rail'] {
      grid-template-columns: 2.625rem minmax(0, 1fr);
    }

    /* Standalone EnSplitter sashes */
    .pane-splitter {
      position: relative;
      z-index: 14;
      background: var(--en-color-surface, Canvas);
    }

    .pane-splitter[orientation='vertical'] {
      inline-size: 6px;
      block-size: 100%;
      border-inline: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.18));
    }

    .pane-splitter[orientation='horizontal'] {
      inline-size: 100%;
      block-size: 6px;
      border-block: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.18));
    }

    /* Ensure >= 24px accessible pointer grab target without adding visual dead space */
    .pane-splitter[orientation='vertical']::after {
      content: '';
      position: absolute;
      inset-block: 0;
      inset-inline: -9px;
    }

    .pane-splitter[orientation='horizontal']::after {
      content: '';
      position: absolute;
      inset-inline: 0;
      inset-block: -9px;
    }

    @media (hover: hover) and (pointer: fine) {
      .pane-splitter:hover {
        background: color-mix(in oklch, var(--en-color-action, #3b82f6) 28%, var(--en-color-surface, Canvas));
      }
    }

    .pane-splitter:focus-visible {
      outline: 2px solid var(--en-color-focus, Highlight);
      outline-offset: -1px;
      background: color-mix(in oklch, var(--en-color-action, #3b82f6) 35%, var(--en-color-surface, Canvas));
    }

    /* Compact 42px Icon Rail (stateful minimal mode: zero scrolling, 75% narrower) */
    .compact-icon-rail {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: space-between;
      block-size: 100%;
      min-block-size: 0;
      padding: 0.375rem 0.25rem;
      border-inline-end: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.2));
      background: var(--en-color-surface, Canvas);
    }

    .rail-icon-stack {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.25rem;
      inline-size: 100%;
    }

    .rail-icon-btn {
      box-sizing: border-box;
      position: relative;
      display: inline-grid;
      place-items: center;
      inline-size: 2rem;
      block-size: 2rem;
      padding: 0;
      border: 1px solid transparent;
      border-radius: var(--en-radius-control, 6px);
      background: transparent;
      color: var(--en-color-text-muted, CanvasText);
      font: inherit;
      font-size: 0.71875rem;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      cursor: pointer;
      transition:
        background-color 130ms cubic-bezier(0.23, 1, 0.32, 1),
        color 130ms cubic-bezier(0.23, 1, 0.32, 1);
    }

    @media (hover: hover) and (pointer: fine) {
      .rail-icon-btn:hover {
        background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.1));
        color: var(--en-color-text, CanvasText);
      }
    }

    .rail-icon-btn[aria-current='true'] {
      background: color-mix(in oklch, var(--en-color-action, #3b82f6) 16%, transparent);
      border-color: color-mix(in oklch, var(--en-color-action, #3b82f6) 45%, transparent);
      color: var(--en-color-action-text, var(--en-color-action, #3b82f6));
    }

    .rail-icon-btn:focus-visible {
      outline: 2px solid var(--en-color-focus, Highlight);
      outline-offset: 2px;
    }

    /* Expanded progressive-disclosure Left Outline Panel */
    .layer-panel {
      display: flex;
      flex-direction: column;
      block-size: 100%;
      min-block-size: 0;
      min-inline-size: 0;
      overflow: hidden;
      background: var(--en-color-surface, Canvas);
    }

    .layer-panel-header {
      flex: none;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.25rem;
      min-block-size: 2.375rem;
      padding: 0.25rem 0.5rem;
      border-block-end: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.18));
    }

    .layer-panel-title {
      margin: 0;
      font-size: 0.75rem;
      font-weight: 650;
      color: var(--en-color-text-muted, CanvasText);
      white-space: nowrap;
    }

    .layer-header-actions {
      display: inline-flex;
      align-items: center;
      gap: 0.2rem;
    }

    .micro-btn {
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 0.2rem;
      min-block-size: 1.65rem;
      min-inline-size: 1.65rem;
      padding: 0.125rem 0.425rem;
      border-radius: var(--en-radius-choice, 5px);
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.22));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.05));
      color: var(--en-color-text, CanvasText);
      font: inherit;
      font-size: 0.6875rem;
      font-weight: 600;
      white-space: nowrap;
      cursor: pointer;
      transition:
        background-color 130ms cubic-bezier(0.23, 1, 0.32, 1),
        transform 120ms cubic-bezier(0.23, 1, 0.32, 1);
    }

    .micro-btn:active {
      transform: scale(0.96);
    }

    @media (hover: hover) and (pointer: fine) {
      .micro-btn:hover {
        background: var(--en-color-surface-raised, oklch(0.5 0 0 / 0.1));
      }
    }

    .micro-btn:focus-visible {
      outline: 2px solid var(--en-color-focus, Highlight);
      outline-offset: 2px;
    }

    .layer-accordion-scroll {
      flex: 1 1 auto;
      min-block-size: 0;
      min-inline-size: 0;
      overflow-y: auto;
      overscroll-behavior: contain;
      padding: 0.25rem 0.375rem;
    }

    .disclosure-stack {
      display: grid;
      gap: 0.15rem;
      padding-block: 0.125rem;
    }

    .rail-item {
      box-sizing: border-box;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.35rem;
      inline-size: 100%;
      min-block-size: 1.75rem;
      padding: 0.15rem 0.45rem;
      border: 1px solid transparent;
      border-radius: var(--en-radius-choice, 5px);
      background: transparent;
      color: var(--en-color-text, CanvasText);
      font: inherit;
      font-size: 0.75rem;
      font-weight: 550;
      text-align: left;
      cursor: pointer;
      transition: background-color 130ms cubic-bezier(0.23, 1, 0.32, 1);
    }

    @media (hover: hover) and (pointer: fine) {
      .rail-item:hover {
        background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.08));
      }
    }

    .rail-item[aria-current='true'] {
      background: color-mix(in oklch, var(--en-color-action, #3b82f6) 15%, transparent);
      border-color: color-mix(in oklch, var(--en-color-action, #3b82f6) 42%, transparent);
      color: var(--en-color-text, CanvasText);
      font-weight: 650;
    }

    .rail-item:focus-visible {
      outline: 2px solid var(--en-color-focus, Highlight);
      outline-offset: 2px;
    }

    .rail-item-label {
      display: flex;
      align-items: center;
      gap: 0.35rem;
      min-inline-size: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .rail-item-tag {
      flex: none;
      font-size: 0.625rem;
      font-weight: 600;
      color: var(--en-color-text-muted, CanvasText);
      font-variant-numeric: tabular-nums;
    }

    .rail-dot {
      inline-size: 0.45rem;
      block-size: 0.45rem;
      border-radius: 999px;
      flex: none;
    }

    /* Pinned 2-column compact footer for Envelope & JSON so they never scroll off or bloat the list */
    .layer-panel-footer {
      flex: none;
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 0.25rem;
      padding: 0.35rem;
      border-block-start: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.18));
      background: var(--en-color-surface, Canvas);
    }

    .layer-panel-footer .rail-item {
      justify-content: center;
      text-align: center;
      padding-inline: 0.25rem;
    }

    /* Compact mobile disclosure bar (hidden on desktop) */
    .mobile-layer-bar {
      display: none;
    }

    /* Inner Stage + Resizable Inspector container (supports BOTH right horizontal and bottom vertical dock) */
    .stage-and-inspector {
      display: grid;
      inline-size: 100%;
      block-size: 100%;
      min-inline-size: 0;
      min-block-size: 0;
      overflow: hidden;
      grid-template-columns:
        minmax(15rem, calc(var(--inspector-right-pct, 72%) - 3px))
        6px
        minmax(15.5rem, 1fr);
    }

    .stage-and-inspector[data-dock='bottom'] {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows:
        minmax(10rem, calc(var(--inspector-bottom-pct, 60%) - 3px))
        6px
        minmax(9.5rem, 1fr);
    }

    .stage-and-inspector[data-collapsed='true'] {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: minmax(0, 1fr);
    }

    /* Center Stage Column: Anchored Canvas Toolbar + WebGPU Stage + Toggled Debug Telemetry Bar */
    .stage-column {
      position: relative;
      display: flex;
      flex-direction: column;
      inline-size: 100%;
      block-size: 100%;
      min-block-size: 0;
      min-inline-size: 0;
      overflow: hidden;
      background: var(--en-color-canvas, Canvas);
    }

    .canvas-subbar {
      flex: none;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.45rem;
      min-block-size: 2.375rem;
      padding: 0.2rem 0.5rem;
      border-block-end: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.18));
      background: var(--en-color-surface, Canvas);
      overflow-x: auto;
      overscroll-behavior-x: contain;
      scrollbar-width: thin;
    }

    .canvas-subbar-start,
    .canvas-subbar-end {
      display: inline-flex;
      align-items: center;
      gap: 0.35rem;
      flex: none;
    }

    .tool-group {
      display: inline-flex;
      align-items: center;
      gap: 0.15rem;
      padding: 0.125rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.2));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));
    }

    .tool-btn {
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 0.25rem;
      min-block-size: 1.65rem;
      min-inline-size: 1.85rem;
      padding: 0.125rem 0.475rem;
      border: 1px solid transparent;
      border-radius: var(--en-radius-choice, 5px);
      background: transparent;
      color: var(--en-color-text-muted, CanvasText);
      font: inherit;
      font-size: 0.735rem;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      cursor: pointer;
      white-space: nowrap;
      transition:
        background-color 130ms cubic-bezier(0.23, 1, 0.32, 1),
        color 130ms cubic-bezier(0.23, 1, 0.32, 1),
        transform 120ms cubic-bezier(0.23, 1, 0.32, 1);
    }

    .tool-btn:active {
      transform: scale(0.96);
    }

    @media (hover: hover) and (pointer: fine) {
      .tool-btn:hover {
        color: var(--en-color-text, CanvasText);
        background: color-mix(in oklch, var(--en-color-surface-raised, Canvas) 60%, transparent);
      }
    }

    .tool-btn[aria-pressed='true'] {
      background: var(--en-color-surface-raised, var(--en-color-surface, Canvas));
      border-color: var(--en-color-boundary, oklch(0.5 0 0 / 0.28));
      color: var(--en-color-action-text, var(--en-color-action, #2563eb));
      box-shadow: 0 1px 2px oklch(0 0 0 / 0.08);
    }

    .tool-btn:focus-visible {
      outline: 2px solid var(--en-color-focus, Highlight);
      outline-offset: 2px;
    }

    /* Toggled Debug Telemetry Footer Bar (hidden by default when debugUiEnabled=false) */
    .debug-telemetry-bar {
      flex: none;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      min-block-size: 1.75rem;
      padding: 0.2rem 0.625rem;
      border-block-start: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.2));
      background: var(--en-color-surface, Canvas);
      color: var(--en-color-text-muted, CanvasText);
      font-family: var(--en-font-data-family, ui-monospace, SFMono-Regular, monospace);
      font-size: 0.6875rem;
      font-variant-numeric: tabular-nums;
    }

    .debug-metrics {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.45rem;
    }

    .debug-dot-sep {
      opacity: 0.5;
    }

    .run-toast {
      position: absolute;
      inset-block-start: 3rem;
      inset-inline-start: 50%;
      transform: translateX(-50%);
      display: flex;
      align-items: center;
      gap: 0.625rem;
      padding: 0.375rem 0.75rem;
      border-radius: var(--en-radius-control, 6px);
      background: var(--en-color-surface-raised, var(--en-color-surface, Canvas));
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.28));
      box-shadow: 0 8px 24px oklch(0 0 0 / 0.2);
      font-size: 0.78125rem;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      z-index: 25;
    }

    /* Inspector Column */
    .inspector-column {
      inline-size: 100%;
      block-size: 100%;
      min-block-size: 0;
      min-inline-size: 0;
      overflow: hidden;
      background: var(--en-color-surface, Canvas);
    }

    .hidden-file-input {
      display: none;
    }

    .popover-inner {
      inline-size: min(24rem, 88vw);
      max-block-size: min(26rem, 70dvh);
      overflow-y: auto;
      padding: 0.25rem;
    }

    .menu-divider {
      block-size: 1px;
      margin: 0.25rem 0;
      background: var(--en-color-line, oklch(0.5 0 0 / 0.2));
    }

    /* Drawer contents: Saved JSON Prompts & Shared Generations Archive */
    .drawer-stack {
      display: grid;
      gap: 0.875rem;
      padding-block: 0.25rem;
    }

    .drawer-section-title {
      margin: 0 0 0.35rem;
      font-size: 0.75rem;
      font-weight: 650;
      color: var(--en-color-text-muted, CanvasText);
    }

    .save-prompt-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 0.5rem;
      align-items: end;
    }

    .library-list {
      display: grid;
      gap: 0.5rem;
    }

    .library-item {
      display: grid;
      gap: 0.4rem;
      padding: 0.625rem;
      border-radius: var(--en-radius-container, 8px);
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.22));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));
    }

    .library-item[data-active='true'] {
      border-color: var(--en-color-action, #3b82f6);
    }

    .library-item-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 0.5rem;
    }

    .library-item-title {
      margin: 0;
      font-size: 0.8125rem;
      font-weight: 650;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .library-item-meta {
      margin: 0;
      font-size: 0.6875rem;
      color: var(--en-color-text-muted, CanvasText);
      font-variant-numeric: tabular-nums;
    }

    .library-item-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.35rem;
    }

    .generation-card {
      display: grid;
      grid-template-columns: 4.5rem minmax(0, 1fr);
      gap: 0.625rem;
      padding: 0.55rem;
      border-radius: var(--en-radius-container, 8px);
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.22));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));
      align-items: start;
    }

    .generation-thumb {
      inline-size: 4.5rem;
      block-size: 4.5rem;
      object-fit: cover;
      border-radius: var(--en-radius-control, 6px);
      background: var(--en-color-canvas, Canvas);
      outline: 1px solid oklch(0 0 0 / 0.12);
    }

    .empty-note {
      margin: 0;
      padding: 0.75rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px dashed var(--en-color-line, oklch(0.5 0 0 / 0.25));
      color: var(--en-color-text-muted, CanvasText);
      font-size: 0.78125rem;
    }

    .sr-status {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
      border: 0;
    }

    /* Medium-wide desktop: collapse secondary view shortcuts before topbar crowds */
    @media (max-width: 1360px) {
      .wide-only-chrome {
        display: none;
      }
    }

    @media (max-width: 1100px) {
      .medium-only-chrome {
        display: none;
      }
    }

    /* Tablet & Mobile (<= 900px): compact disclosure bar (zero horizontal scroll strip!) + vertical resizable stage/inspector */
    @media (max-width: 900px) {
      .desktop-only-chrome {
        display: none;
      }

      .workspace,
      .workspace[data-left-mode='rail'] {
        grid-template-columns: minmax(0, 1fr);
        grid-template-rows: auto minmax(0, 1fr);
      }

      .layer-panel,
      .compact-icon-rail,
      #left-panel-splitter {
        display: none !important;
      }

      .mobile-layer-bar {
        flex: none;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.35rem;
        padding: 0.25rem 0.5rem;
        border-block-end: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.2));
        background: var(--en-color-surface, Canvas);
        min-inline-size: 0;
        overflow: hidden;
      }

      .mobile-layer-bar-start {
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
        min-inline-size: 0;
        flex: 1 1 auto;
      }

      .mobile-layer-bar-end {
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
        flex: none;
      }

      .mobile-layer-pill {
        box-sizing: border-box;
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
        min-inline-size: 0;
        max-inline-size: 11rem;
        min-block-size: 1.75rem;
        padding: 0.125rem 0.5rem;
        border-radius: var(--en-radius-control, 6px);
        border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.28));
        background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.06));
        color: var(--en-color-text, CanvasText);
        font: inherit;
        font-size: 0.75rem;
        font-weight: 600;
        cursor: pointer;
      }

      .mobile-layer-pill-text {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        min-inline-size: 0;
      }

      .stage-and-inspector,
      .stage-and-inspector[data-dock='right'] {
        grid-template-columns: minmax(0, 1fr);
        grid-template-rows:
          minmax(10rem, calc(var(--inspector-bottom-pct, 52%) - 3px))
          6px
          minmax(9rem, 1fr);
      }

      .stage-and-inspector[data-collapsed='true'] {
        grid-template-rows: minmax(0, 1fr);
      }
    }

    @media (max-width: 640px) {
      .canvas-subbar {
        flex-wrap: wrap;
        overflow-x: hidden;
        row-gap: 0.25rem;
      }

      .canvas-subbar-start,
      .canvas-subbar-end {
        flex: 0 1 auto;
        min-inline-size: 0;
        flex-wrap: wrap;
      }
    }

    @media (max-width: 560px) {
      .topbar {
        gap: 0.25rem;
        padding: 0.25rem 0.45rem;
      }

      .topbar-left,
      .topbar-right {
        gap: 0.25rem;
      }

      .app-heading {
        font-size: 0.8125rem;
      }

      .compare-studio-word,
      .mobile-hide-chrome {
        display: none;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .skip-link,
      .compare-link,
      .tool-btn,
      .micro-btn,
      .rail-item,
      .rail-icon-btn {
        transition: none;
      }
    }
  `;

  #store = new IdeogramCanvasStore();
  #bootstrap?: IdeogramCanvasInitialBootstrap;
  #observer?: SignalController<ReturnType<IdeogramCanvasStore['snapshot']['get']>>;
  #unsubscribeStorage?: () => void;
  #activeRunToken = 0;
  #activeAbort?: AbortController;
  #similarityTimer?: ReturnType<typeof setTimeout>;
  #lastScoredKey = '';

  declare contextPoint: CanvasContextPointDetail | null;
  declare gpuBackendLabel: string;
  declare savePromptTitleDraft: string;

  constructor() {
    super();
    this.contextPoint = null;
    this.gpuBackendLabel = 'WebGPU';
    this.savePromptTitleDraft = '';
  }

  get store(): IdeogramCanvasStore {
    return this.#store;
  }

  get bootstrap(): IdeogramCanvasInitialBootstrap | undefined {
    return this.#bootstrap;
  }

  set bootstrap(value: IdeogramCanvasInitialBootstrap | undefined) {
    this.#bootstrap = value;
    if (!value) return;
    this.#store = new IdeogramCanvasStore(value);
    this.#attachObserver();
    this.requestUpdate();
  }

  override connectedCallback(): void {
    this.#attachObserver();
    super.connectedCallback();
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.#handleShortcuts);
      const prefs = loadCanvasUiPreferences();
      this.#store.hydrateUiPreferences(prefs);
      applyStudioAppearanceInBrowser(prefs.appearance);
      void this.#refreshWorkspaceStorage(true);
      this.#unsubscribeStorage = subscribeWorkspaceStorageChanges((topic) => {
        if (topic === 'prompts' || topic === 'generations') {
          void this.#refreshWorkspaceStorage(false);
        }
      });
    }
  }

  override disconnectedCallback(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.#handleShortcuts);
    }
    this.#unsubscribeStorage?.();
    this.#unsubscribeStorage = undefined;
    if (this.#similarityTimer) clearTimeout(this.#similarityTimer);
    this.#cancelActiveRun(false);
    this.#observer?.dispose();
    this.#observer = undefined;
    super.disconnectedCallback();
  }

  #attachObserver(): void {
    this.#observer?.dispose();
    this.#observer = new SignalController(this, () => this.#store.snapshot.get());
  }

  #persistPrefs(): void {
    const prefs = this.#store.getUiPreferences();
    saveCanvasUiPreferences(prefs);
    applyStudioAppearanceInBrowser(prefs.appearance);
  }

  async #refreshWorkspaceStorage(autoActivateMatchingGeneration: boolean): Promise<void> {
    const [prompts, generations] = await Promise.all([listSavedPrompts(), listStoredGenerations()]);
    this.#store.setSavedPrompts(prompts);
    this.#store.hydrateStoredGenerations(generations, autoActivateMatchingGeneration);
  }

  protected override updated(): void {
    if (typeof window === 'undefined') return;
    this.#scheduleSystemOneSimilarityCheck();
  }

  async refreshServiceStatuses(): Promise<void> {
    if (typeof fetch === 'undefined') return;
    await Promise.all([
      (async () => {
        try {
          const res = await fetch('/api/models', { headers: { Accept: 'application/json' } });
          if (res.ok) {
            const status = (await res.json()) as DiffusionBearModelsStatus;
            this.#store.studioStore.setModelsStatus(status);
          }
        } catch {
          // Offline DiffusionBear handled cleanly
        }
      })(),
      (async () => {
        try {
          const res = await fetch('/api/ollama/status', {
            headers: { Accept: 'application/json' },
          });
          if (res.ok) {
            const status = (await res.json()) as OllamaServiceStatus;
            this.#store.setOllamaStatus(status);
          }
        } catch {
          // Offline Ollama handled cleanly
        }
      })(),
    ]);
  }

  #scheduleSystemOneSimilarityCheck(): void {
    const snap = this.#store.snapshot.get();
    const frame = snap.deconstruction.frame;
    if (!frame) return;
    const compactPrompt = snap.studio.validation.compactPrompt;
    const key = `${frame.id}::${compactPrompt}`;
    if (key === this.#lastScoredKey) return;
    this.#lastScoredKey = key;

    if (this.#similarityTimer) clearTimeout(this.#similarityTimer);
    this.#similarityTimer = setTimeout(async () => {
      try {
        const res = await fetch('/api/ollama/similarity', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            previousDraft: frame.draftAtCapture,
            candidateDraft: this.#store.studioStore.draft.get(),
          }),
        });
        if (!res.ok) return;
        const decision = (await res.json()) as PromptSimilarityDecision;
        this.#store.recordRemoteSimilarityDecision(frame.id, compactPrompt, decision);
      } catch {
        // Local structural heuristic already active
      }
    }, 320);
  }

  readonly #handleShortcuts = (event: KeyboardEvent): void => {
    const path = event.composedPath();
    const typing = path.some((node) => {
      if (!(node instanceof HTMLElement)) return false;
      const tag = node.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || node.isContentEditable;
    });

    const key = event.key.toLowerCase();
    const mod = event.metaKey || event.ctrlKey;

    if (mod && key === 's') {
      event.preventDefault();
      void this.#handleQuickSavePrompt();
      return;
    }

    if (!typing && mod && key === 'z') {
      event.preventDefault();
      if (event.shiftKey) {
        this.#store.redo();
      } else {
        this.#store.undo();
      }
      return;
    }

    if (!typing && mod && key === 'y') {
      event.preventDefault();
      this.#store.redo();
      return;
    }

    if (!typing && event.altKey && !mod && key === 'd') {
      event.preventDefault();
      this.#store.toggleDebugUi();
      this.#persistPrefs();
      return;
    }

    if (typing || mod || event.altKey) return;

    if (key === 'v') this.#store.setActiveTool('select');
    else if (key === 'o') this.#store.setActiveTool('draw-obj');
    else if (key === 't') this.#store.setActiveTool('draw-text');
    else if (key === 'i') this.#store.setActiveTool('eyedropper');
    else if (key === 'h') this.#store.setActiveTool('pan');
    else if (event.key === '[') {
      this.#store.toggleLeftPanelMode();
      this.#persistPrefs();
    } else if (event.key === '\\') {
      this.#store.toggleInspectorCollapsed();
      this.#persistPrefs();
    }
  };

  async #commitCompletedGeneration(
    pkg: IdeogramIntrospectionPackage,
    draftSnapshot: IdeogramCanvasSnapshot['studio']['draft'],
  ): Promise<void> {
    this.#store.recordGenerationPackage(pkg, draftSnapshot);
    const archived = await archiveGenerationToStorage(pkg, draftSnapshot, 'canvas');
    if (archived.imageDataUrl) {
      this.#store.recordGenerationPackage(pkg, draftSnapshot, archived.imageDataUrl);
    }
    const allGenerations = await listStoredGenerations();
    this.#store.hydrateStoredGenerations(allGenerations, false);
  }

  readonly #handleQuickSavePrompt = async (): Promise<void> => {
    const snap = this.#store.snapshot.get();
    const existing = snap.activeSavedPromptId
      ? snap.savedPrompts.find((p) => p.id === snap.activeSavedPromptId)
      : undefined;
    const defaultTitle =
      this.savePromptTitleDraft.trim() ||
      existing?.title ||
      this.#derivePromptTitle(snap.studio.draft.caption.highLevelDescription);

    const saved = await savePromptToStorage({
      id: existing?.id,
      title: defaultTitle,
      draft: snap.studio.draft,
      compactPrompt: snap.studio.validation.compactPrompt,
      prettyPrompt: snap.studio.validation.prettyPrompt,
      compactChars: snap.studio.validation.stats.compactChars,
      estimatedTokens: snap.studio.validation.stats.estimatedTokens,
    });
    this.savePromptTitleDraft = saved.title;
    const all = await listSavedPrompts();
    this.#store.setSavedPrompts(all);
    this.#store.setActiveSavedPromptId(saved.id);
    this.#store.studioStore.setRunState(
      this.#store.studioStore.snapshot.get().runState,
      `Saved JSON prompt "${saved.title}" to browser storage.`,
    );
  };

  readonly #handleSaveAsNewPrompt = async (): Promise<void> => {
    const snap = this.#store.snapshot.get();
    const title =
      this.savePromptTitleDraft.trim() ||
      this.#derivePromptTitle(snap.studio.draft.caption.highLevelDescription);

    const saved = await savePromptToStorage({
      title,
      draft: snap.studio.draft,
      compactPrompt: snap.studio.validation.compactPrompt,
      prettyPrompt: snap.studio.validation.prettyPrompt,
      compactChars: snap.studio.validation.stats.compactChars,
      estimatedTokens: snap.studio.validation.stats.estimatedTokens,
    });
    this.savePromptTitleDraft = '';
    const all = await listSavedPrompts();
    this.#store.setSavedPrompts(all);
    this.#store.setActiveSavedPromptId(saved.id);
    this.#store.studioStore.setRunState(
      this.#store.studioStore.snapshot.get().runState,
      `Saved JSON prompt "${saved.title}" to IndexedDB library.`,
    );
  };

  #derivePromptTitle(narrative: string): string {
    const trimmed = narrative.trim();
    if (!trimmed) return 'Untitled Ideogram Prompt';
    return trimmed.length > 42 ? `${trimmed.slice(0, 42).trim()}…` : trimmed;
  }

  #downloadTextFile(filename: string, content: string): void {
    if (typeof document === 'undefined') return;
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  }

  #closeDrawer(id: string): void {
    const drawer = this.renderRoot.querySelector<EnDrawerElement>(`#${id}`);
    if (drawer) {
      drawer.open = false;
    }
  }

  #cancelActiveRun(announce = false): void {
    this.#activeRunToken += 1;
    this.#activeAbort?.abort();
    this.#activeAbort = undefined;
    if (announce) {
      this.#store.studioStore.setRunState(
        { phase: 'idle', jobId: null, progress: null, errorMessage: null },
        'Stopped waiting for generation job.',
      );
    }
  }

  readonly #handleFormSubmit = async (
    event: CustomEvent<IdeogramFormSubmitDetail>,
  ): Promise<void> => {
    this.#cancelActiveRun(false);
    const runToken = ++this.#activeRunToken;
    const abortController = new AbortController();
    this.#activeAbort = abortController;

    const formData = event.detail.formData;
    formData.set('wait', 'false');

    const draftSnapshot = structuredClone(this.#store.studioStore.draft.get());
    const validationSnapshot = this.#store.studioStore.validation.get();

    this.#store.studioStore.setRunState(
      { phase: 'submitting', jobId: null, progress: null, errorMessage: null },
      'Submitting form payload to generation server…',
    );

    try {
      const response = await fetch('/api/generate', {
        method: 'POST',
        body: formData,
        headers: { Accept: 'application/json' },
        signal: abortController.signal,
      });

      if (runToken !== this.#activeRunToken) return;

      const payload = (await response.json()) as GenerateAsyncAcceptedResponse & {
        readonly errors?: readonly { message: string }[];
      };

      if (!response.ok) {
        const message =
          payload.error ??
          payload.errors?.map((e) => e.message).join(' ') ??
          `Generation request failed with HTTP ${response.status}.`;
        this.#store.studioStore.setRunState(
          { phase: 'failed', jobId: null, progress: null, errorMessage: message },
          message,
        );
        return;
      }

      if (payload.status === 'compiled') {
        this.#store.studioStore.setRunState(
          { phase: 'compiled', jobId: null, progress: null, errorMessage: null },
          'Compiled and validated structured Ideogram API form payload.',
        );
        this.#store.select({ kind: 'json' });
        return;
      }

      if (payload.status === 'done' && payload.result) {
        await this.#commitCompletedGeneration(payload.result, draftSnapshot);
        return;
      }

      const jobId = payload.jobId;
      if (!jobId) {
        this.#store.studioStore.setRunState({
          phase: 'failed',
          jobId: null,
          progress: null,
          errorMessage: 'Server did not return a DiffusionBear job ID.',
        });
        return;
      }

      this.#store.studioStore.setRunState(
        { phase: 'polling', jobId, progress: null, errorMessage: null },
        `DiffusionBear job ${jobId} started.`,
      );

      while (runToken === this.#activeRunToken && !abortController.signal.aborted) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 1500);
          abortController.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });

        if (runToken !== this.#activeRunToken || abortController.signal.aborted) return;

        const pollResp = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, {
          headers: { Accept: 'application/json' },
          signal: abortController.signal,
        });
        const jobStatus = (await pollResp.json()) as GenerationJobStatusResponse;

        if (runToken !== this.#activeRunToken) return;

        if (!pollResp.ok || jobStatus.status === 'error' || jobStatus.status === 'cancelled') {
          const rawErr = jobStatus.error ?? `Job ${jobId} ended with status ${jobStatus.status}.`;
          this.#store.studioStore.setRunState(
            { phase: 'failed', jobId, progress: null, errorMessage: rawErr },
            rawErr,
          );
          return;
        }

        if (jobStatus.status === 'done' && jobStatus.imageId) {
          const pkg: IdeogramIntrospectionPackage = {
            jobId,
            imageId: jobStatus.imageId,
            imageUrl:
              jobStatus.imageUrl ?? `/api/images/${encodeURIComponent(jobStatus.imageId)}/file`,
            promptDownloadFilename: `ideogram-${jobStatus.imageId}.prompt.json`,
            model: payload.model,
            seed: jobStatus.seed,
            width: payload.width,
            height: payload.height,
            steps: payload.steps,
            operation: draftSnapshot.operation,
            styleBranch:
              draftSnapshot.operation === 'generate'
                ? draftSnapshot.caption.styleBranch
                : undefined,
            stats: validationSnapshot.stats,
            prettyPrompt: validationSnapshot.prettyPrompt,
            compactPrompt: validationSnapshot.compactPrompt,
            caption: validationSnapshot.caption,
            warnings: validationSnapshot.warnings,
            completedAt: new Date().toISOString(),
          };
          await this.#commitCompletedGeneration(pkg, draftSnapshot);
          return;
        }

        this.#store.studioStore.setRunState({
          phase: 'polling',
          jobId,
          progress: jobStatus.progress,
          errorMessage: null,
        });
      }
    } catch (error) {
      if (runToken !== this.#activeRunToken || abortController.signal.aborted) return;
      const message =
        error instanceof Error
          ? `Could not reach generation server: ${error.message}`
          : 'Unexpected network failure while submitting generation form.';
      this.#store.studioStore.setRunState(
        { phase: 'failed', jobId: null, progress: null, errorMessage: message },
        message,
      );
    }
  };

  readonly #handleNormalizeRequest = async (
    event: CustomEvent<NormalizeRequestDetail>,
  ): Promise<void> => {
    const snap = this.#store.snapshot.get();
    this.#store.setNormalizationPhase('normalizing');

    try {
      const response = await fetch('/api/ollama/normalize', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          draft: snap.studio.draft,
          advisories: snap.coherencyAdvisories,
          removedElements: snap.ledger.removedElements,
          focusAdvisoryId: event.detail.focusAdvisoryId,
          allowFallback: true,
        }),
      });

      const payload = (await response.json()) as PromptNormalizationResult & {
        readonly error?: string;
      };

      if (!response.ok) {
        this.#store.setNormalizationPhase(
          'failed',
          payload.error ?? `Ollama normalization failed (HTTP ${response.status}).`,
        );
        return;
      }

      this.#store.applyNormalizationResult(payload);
    } catch (error) {
      this.#store.setNormalizationPhase(
        'failed',
        error instanceof Error
          ? `Could not reach normalization endpoint: ${error.message}`
          : 'Normalization request failed.',
      );
    }
  };

  readonly #handleCanvasContext = async (
    event: CustomEvent<CanvasContextPointDetail>,
  ): Promise<void> => {
    this.contextPoint = event.detail;
    await this.updateComplete;
    const menu = this.renderRoot.querySelector<EnContextMenuElement>('#canvas-context-menu');
    const fallbackBtn = this.renderRoot.querySelector<HTMLElement>('#canvas-actions-menu-button');
    if (menu && fallbackBtn) {
      menu.showFor(fallbackBtn, {
        x: event.detail.clientX,
        y: event.detail.clientY,
      });
    }
  };

  readonly #handleMenuAction = (event: Event): void => {
    const detail = (event as CustomEvent<{ readonly action: string }>).detail;
    if (!detail?.action) return;
    const action = detail.action;
    const pt = this.contextPoint ?? {
      clientX: 0,
      clientY: 0,
      anchorElement: this,
      zone: 'artboard' as const,
      elementId: null,
      overlappingElementIds: [],
      normY: 500,
      normX: 500,
      sampledHex: null,
    };

    const makeBoxCenteredAtPoint = (halfH: number, halfW: number): IdeogramBBox => {
      const y0 = Math.max(0, Math.min(1000 - halfH * 2, pt.normY - halfH));
      const x0 = Math.max(0, Math.min(1000 - halfW * 2, pt.normX - halfW));
      return [y0, x0, Math.min(1000, y0 + halfH * 2), Math.min(1000, x0 + halfW * 2)];
    };

    if (action === 'undo-edit') {
      this.#store.undo();
    } else if (action === 'redo-edit') {
      this.#store.redo();
    } else if (action === 'add-obj-at-point') {
      this.#store.addElementAtBBox('obj', makeBoxCenteredAtPoint(140, 140), {
        desc: 'Foreground scene prop positioned at clicked canvas coordinates.',
      });
    } else if (action === 'add-text-at-point') {
      this.#store.addElementAtBBox('text', makeBoxCenteredAtPoint(75, 220), {
        text: 'HEADLINE',
        desc: 'Crisp uppercase display typography aligned inside bounding box.',
      });
    } else if (action === 'sample-pixel-color' && pt.sampledHex) {
      this.#store.sampleColorIntoSelection(pt.sampledHex);
    } else if (action === 'edit-background') {
      this.#store.select({ kind: 'background' });
    } else if (action === 'edit-scene') {
      this.#store.select({ kind: 'scene' });
    } else if (action === 'edit-style') {
      this.#store.select({ kind: 'style' });
    } else if (action === 'inspect-json') {
      this.#store.select({ kind: 'json' });
    } else if (action === 'toggle-debug-ui') {
      this.#store.toggleDebugUi();
      this.#persistPrefs();
    } else if (action === 'reset-viewport') {
      this.#store.resetViewport();
    } else if (action === 'normalize-qwen4') {
      void this.#handleNormalizeRequest(
        new CustomEvent<NormalizeRequestDetail>('ideogram-normalize-request', { detail: {} }),
      );
    } else if (action.startsWith('select-overlap:')) {
      const targetId = action.slice('select-overlap:'.length);
      this.#store.select({ kind: 'element', elementId: targetId });
    } else if (pt.elementId) {
      const elements = this.#store.studioStore.draft.get().caption.elements;
      const idx = elements.findIndex((e) => e.id === pt.elementId);
      const el = idx >= 0 ? elements[idx] : undefined;
      if (idx < 0 || !el) return;

      if (action === 'duplicate-element') {
        this.#store.duplicateElement(el.id);
      } else if (action === 'promote-hero') {
        this.#store.promoteElementToHero(el.id);
      } else if (action === 'toggle-element-kind') {
        this.#store.studioStore.updateElement(idx, {
          type: el.type === 'text' ? 'obj' : 'text',
          text: el.type === 'text' ? '' : el.text || 'SIGNAGE',
        });
      } else if (action === 'sample-element-region') {
        this.#sampleRegionIntoPalette({ target: 'element', elementIndex: idx });
      } else if (action === 'add-bokeh-cue') {
        this.#store.studioStore.updateElement(idx, {
          desc: `${el.desc.trim().replace(/\.$/, '')}, softly blurred in shallow depth-of-field bokeh.`,
        });
      } else if (action === 'unbox-element') {
        this.#store.studioStore.updateElement(idx, { bboxEnabled: false });
      } else if (action === 'delete-element') {
        this.#store.removeElementWithTracking(el.id);
      }
    }
  };

  readonly #handleSampleRegionEvent = (event: CustomEvent<SampleRegionRequestDetail>): void => {
    this.#sampleRegionIntoPalette(event.detail);
  };

  #sampleRegionIntoPalette(detail: SampleRegionRequestDetail): void {
    const canvasEl = this.renderRoot.querySelector<IdeogramWebGpuCanvas>('ideogram-webgpu-canvas');
    if (!canvasEl) return;

    if (detail.target === 'element' && detail.elementIndex !== undefined) {
      const el = this.#store.studioStore.draft.get().caption.elements[detail.elementIndex];
      const bbox = el ? parseElementBBox(el) : null;
      if (!el || !bbox) return;
      const colors = canvasEl.renderer.sampleRegionPalette(bbox, 3);
      if (colors.length > 0) {
        this.#store.studioStore.updateElement(detail.elementIndex, { colorPalette: colors });
      }
      return;
    }

    const globalColors = canvasEl.renderer.sampleRegionPalette([0, 0, 1000, 1000], 6);
    globalColors.forEach((hex, idx) => {
      if (idx < this.#store.studioStore.draft.get().caption.colorPalette.length) {
        this.#store.studioStore.setStyleColor(idx, hex);
      } else {
        this.#store.studioStore.addStyleColor(hex);
      }
    });
  }

  readonly #handleLoadSamplePlaceholder = (): void => {
    const snap = this.#store.snapshot.get();
    if (snap.studio.presetId !== 'ceramics-studio') {
      this.#store.loadPreset('ceramics-studio');
    }
    const baseDraft = this.#store.studioStore.draft.get();
    this.#store.registerPlaceholderFrame({
      id: 'sample-ceramics-workbench',
      label: 'Ceramics Reference Generation (1024×1024)',
      imageUrl: '/samples/ceramics-studio-reference.jpg',
      width: 1024,
      height: 1024,
      draftAtCapture: baseDraft,
      introspection: null,
      isSyntheticDemo: true,
    });
  };

  readonly #handleUploadPlaceholderFile = (event: Event): void => {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const objectUrl = URL.createObjectURL(file);
    const curDraft = this.#store.studioStore.draft.get();
    this.#store.registerPlaceholderFrame({
      id: `upload-${Date.now()}`,
      label: file.name,
      imageUrl: objectUrl,
      width: Number.parseInt(curDraft.generation.width, 10) || 1024,
      height: Number.parseInt(curDraft.generation.height, 10) || 1024,
      draftAtCapture: curDraft,
      introspection: null,
      isSyntheticDemo: false,
    });
    input.value = '';
  };

  #describeActiveSelection(snap: IdeogramCanvasSnapshot): string {
    const { selection, selectedElement, selectedElementIndex } = snap;
    switch (selection.kind) {
      case 'scene':
        return '1 · Scene & Camera';
      case 'style':
        return '2 · Style & Palette';
      case 'background':
        return '3a · Background';
      case 'element':
        return selectedElement
          ? `#${selectedElementIndex + 1} ${summarizeElementLabel(selectedElement, selectedElementIndex)}`
          : '3b · Element';
      case 'envelope':
        return 'Envelope & Files';
      case 'json':
        return 'JSON & Telemetry';
    }
  }

  #renderCompactIconRail(snap: IdeogramCanvasSnapshot) {
    const { selection, studio } = snap;
    const elements = studio.draft.caption.elements;
    const firstEl = elements[0];

    return html`
      <nav class="compact-icon-rail" aria-label="Prompt layers compact rail">
        <div class="rail-icon-stack">
          <button
            type="button"
            id="expand-left-rail-button"
            class="rail-icon-btn"
            aria-label="» Expand layers outline panel ([)"
            @click=${() => {
              this.#store.setLeftPanelMode('expanded');
              this.#persistPrefs();
            }}
          >
            »
          </button>
          <en-tooltip for="expand-left-rail-button">Expand Outline ([)</en-tooltip>

          <button
            type="button"
            id="rail-icon-scene"
            class="rail-icon-btn"
            aria-current=${selection.kind === 'scene' ? 'true' : 'false'}
            aria-label="1 · Scene and Camera"
            @click=${() => this.#store.select({ kind: 'scene' })}
          >
            1
          </button>
          <en-tooltip for="rail-icon-scene">1 · Scene &amp; Camera</en-tooltip>

          <button
            type="button"
            id="rail-icon-style"
            class="rail-icon-btn"
            aria-current=${selection.kind === 'style' ? 'true' : 'false'}
            aria-label="2 · Style and Palette"
            @click=${() => this.#store.select({ kind: 'style' })}
          >
            2
          </button>
          <en-tooltip for="rail-icon-style">2 · Style &amp; Palette</en-tooltip>

          <button
            type="button"
            id="rail-icon-background"
            class="rail-icon-btn"
            aria-current=${selection.kind === 'background' ? 'true' : 'false'}
            aria-label="3a · Background"
            @click=${() => this.#store.select({ kind: 'background' })}
          >
            3a
          </button>
          <en-tooltip for="rail-icon-background">3a · Background</en-tooltip>

          <button
            type="button"
            id="rail-icon-elements"
            class="rail-icon-btn"
            aria-current=${selection.kind === 'element' ? 'true' : 'false'}
            aria-label=${`${elements.length} · Scene Elements (click to expand)`}
            @click=${() => {
              if (firstEl && selection.kind !== 'element') {
                this.#store.select({ kind: 'element', elementId: firstEl.id });
              } else {
                this.#store.setLeftPanelMode('expanded');
                this.#persistPrefs();
              }
            }}
          >
            ${elements.length}
          </button>
          <en-tooltip for="rail-icon-elements">Elements (${elements.length})</en-tooltip>

          <button
            type="button"
            id="rail-icon-add-obj"
            class="rail-icon-btn"
            aria-label="+ Add object box"
            @click=${() =>
              this.#store.addElementAtBBox('obj', [260, 260, 740, 740], {
                desc: 'Foreground hero object with specific material and lighting cues.',
              })}
          >
            +
          </button>
          <en-tooltip for="rail-icon-add-obj">Add Object Box</en-tooltip>
        </div>

        <div class="rail-icon-stack">
          <button
            type="button"
            id="rail-icon-envelope"
            class="rail-icon-btn"
            aria-current=${selection.kind === 'envelope' ? 'true' : 'false'}
            aria-label="API · Operation and Envelope"
            @click=${() => this.#store.select({ kind: 'envelope' })}
          >
            API
          </button>
          <en-tooltip for="rail-icon-envelope">Operation &amp; Envelope</en-tooltip>

          <button
            type="button"
            id="rail-icon-json"
            class="rail-icon-btn"
            aria-current=${selection.kind === 'json' ? 'true' : 'false'}
            aria-label="{} · JSON and Telemetry"
            @click=${() => this.#store.select({ kind: 'json' })}
          >
            {}
          </button>
          <en-tooltip for="rail-icon-json">JSON &amp; Telemetry</en-tooltip>
        </div>
      </nav>
    `;
  }

  #renderExpandedLayerPanel(snap: IdeogramCanvasSnapshot) {
    const { selection, studio, leftOpenSections } = snap;
    const elements = studio.draft.caption.elements;

    return html`
      <nav
        id="layers-outline-pane"
        class="layer-panel"
        aria-label="Prompt layers and scene elements"
      >
        <div class="layer-panel-header">
          <h2 class="layer-panel-title">Outline</h2>
          <div class="layer-header-actions">
            <button
              type="button"
              id="rail-add-obj-button"
              class="micro-btn"
              @click=${() =>
                this.#store.addElementAtBBox('obj', [260, 260, 740, 740], {
                  desc: 'Foreground hero object with specific material and lighting cues.',
                })}
            >
              + Obj
            </button>
            <button
              type="button"
              id="rail-add-text-button"
              class="micro-btn"
              @click=${() =>
                this.#store.addElementAtBBox('text', [120, 200, 260, 800], {
                  text: 'TITLE',
                  desc: 'Centered bold uppercase display typography.',
                })}
            >
              + Text
            </button>
            <button
              type="button"
              id="collapse-left-rail-button"
              class="micro-btn"
              aria-label="« Collapse outline to compact icon rail ([)"
              title="Collapse to compact icon rail ([)"
              @click=${() => {
                this.#store.setLeftPanelMode('rail');
                this.#persistPrefs();
              }}
            >
              «
            </button>
          </div>
        </div>

        <div class="layer-accordion-scroll">
          <en-accordion
            id="layers-disclosure-accordion"
            multiple
            size="small"
            .value=${leftOpenSections}
            @en-change=${(ev: CustomEvent<{ readonly proposed: readonly string[] }>) => {
              this.#store.setLeftOpenSections(ev.detail.proposed);
              this.#persistPrefs();
            }}
          >
            <en-accordion-item
              value="grammar"
              label="Prompt Grammar"
              size="small"
              ?open=${leftOpenSections.includes('grammar')}
            >
              <div class="disclosure-stack">
                <button
                  type="button"
                  id="layer-btn-scene"
                  class="rail-item"
                  aria-current=${selection.kind === 'scene' ? 'true' : 'false'}
                  @click=${() => this.#store.select({ kind: 'scene' })}
                >
                  <span class="rail-item-label">1 · Scene &amp; Camera</span>
                </button>
                <button
                  type="button"
                  id="layer-btn-style"
                  class="rail-item"
                  aria-current=${selection.kind === 'style' ? 'true' : 'false'}
                  @click=${() => this.#store.select({ kind: 'style' })}
                >
                  <span class="rail-item-label">2 · Style &amp; Palette</span>
                  <span class="rail-item-tag">
                    ${studio.draft.caption.styleBranch === 'photo' ? 'Photo' : 'Art'}
                  </span>
                </button>
                <button
                  type="button"
                  id="layer-btn-background"
                  class="rail-item"
                  aria-current=${selection.kind === 'background' ? 'true' : 'false'}
                  @click=${() => this.#store.select({ kind: 'background' })}
                >
                  <span class="rail-item-label">3a · Background</span>
                </button>
              </div>
            </en-accordion-item>

            <en-accordion-item
              value="elements"
              label=${`3b · Elements (${elements.length})`}
              size="small"
              ?open=${leftOpenSections.includes('elements')}
            >
              <div class="disclosure-stack">
                ${elements.map((el, idx) => {
                  const isSel = selection.kind === 'element' && selection.elementId === el.id;
                  const dotColor =
                    el.colorPalette[0] ?? (el.type === 'text' ? '#0ea5e9' : '#3b82f6');
                  return html`
                    <button
                      type="button"
                      id=${`layer-btn-element-${idx}`}
                      class="rail-item"
                      aria-current=${isSel ? 'true' : 'false'}
                      @click=${() => this.#store.select({ kind: 'element', elementId: el.id })}
                    >
                      <span class="rail-item-label">
                        <span class="rail-dot" style=${`background:${dotColor}`}></span>
                        <span>#${idx + 1} ${summarizeElementLabel(el, idx)}</span>
                      </span>
                      <span class="rail-item-tag">${el.type === 'text' ? 'txt' : 'obj'}</span>
                    </button>
                  `;
                })}
              </div>
            </en-accordion-item>
          </en-accordion>
        </div>

        <div class="layer-panel-footer">
          <button
            type="button"
            id="layer-btn-envelope"
            class="rail-item"
            aria-current=${selection.kind === 'envelope' ? 'true' : 'false'}
            @click=${() => this.#store.select({ kind: 'envelope' })}
          >
            <span class="rail-item-label">Envelope</span>
          </button>
          <button
            type="button"
            id="layer-btn-json"
            class="rail-item"
            aria-current=${selection.kind === 'json' ? 'true' : 'false'}
            @click=${() => this.#store.select({ kind: 'json' })}
          >
            <span class="rail-item-label">JSON</span>
          </button>
        </div>
      </nav>
    `;
  }

  #renderPromptsDrawer(snap: IdeogramCanvasSnapshot) {
    const { studio, savedPrompts, activeSavedPromptId } = snap;

    return html`
      <en-drawer
        id="prompts-drawer"
        for="prompts-drawer-trigger"
        placement="start"
        presentation="responsive"
        label="Prompt Presets &amp; Saved Library"
      >
        <div class="drawer-stack">
          <section aria-label="Save current JSON prompt">
            <h3 class="drawer-section-title">Save Current JSON Prompt (IndexedDB)</h3>
            <div class="save-prompt-row">
              <en-text-field
                id="save-prompt-title-input"
                label="Prompt Title"
                size="small"
                placeholder="Ceramics workbench hero…"
                value=${this.savePromptTitleDraft}
                @en-input=${(ev: Event) => {
                  const target = ev.currentTarget as HTMLElement & { value?: string };
                  const detail = (ev as CustomEvent<{ value?: string }>).detail;
                  this.savePromptTitleDraft = detail?.value ?? target.value ?? '';
                }}
              ></en-text-field>
              <en-button
                id="save-prompt-confirm-button"
                variant="primary"
                size="small"
                @click=${() => void this.#handleSaveAsNewPrompt()}
              >
                Save Copy
              </en-button>
            </div>
          </section>

          <section aria-label="Saved browser prompts">
            <h3 class="drawer-section-title">
              Saved Prompts (${savedPrompts.length})
            </h3>
            ${
              savedPrompts.length === 0
                ? html`
                  <p class="empty-note">
                    No saved JSON prompts yet. Save a prompt above or press Ctrl/Cmd+S to store it locally in IndexedDB.
                  </p>
                `
                : html`
                  <div class="library-list" data-testid="saved-prompts-list">
                    ${savedPrompts.map(
                      (rec) => html`
                        <div
                          class="library-item"
                          data-active=${activeSavedPromptId === rec.id ? 'true' : 'false'}
                        >
                          <div class="library-item-head">
                            <p class="library-item-title">${rec.title}</p>
                            <p class="library-item-meta">
                              ${rec.compactChars.toLocaleString('en-US')}c · ~${rec.estimatedTokens}t
                            </p>
                          </div>
                          <div class="library-item-actions">
                            <en-button
                              variant="secondary"
                              size="small"
                              @click=${() => {
                                this.#store.loadSavedPromptRecord(rec);
                                this.#closeDrawer('prompts-drawer');
                              }}
                            >
                              Load
                            </en-button>
                            <en-button
                              variant="ghost"
                              size="small"
                              @click=${() =>
                                this.#downloadTextFile(`${rec.id}.prompt.json`, rec.prettyPrompt)}
                            >
                              Export .json
                            </en-button>
                            <en-button
                              variant="ghost"
                              size="small"
                              @click=${async () => {
                                await deleteSavedPromptFromStorage(rec.id);
                                this.#store.setSavedPrompts(await listSavedPrompts());
                              }}
                            >
                              Delete
                            </en-button>
                          </div>
                        </div>
                      `,
                    )}
                  </div>
                `
            }
          </section>

          <section aria-label="Starter presets">
            <h3 class="drawer-section-title">Starter Presets</h3>
            <div class="library-list">
              ${IDEOGRAM_STARTER_PRESETS.map(
                (preset) => html`
                  <div
                    class="library-item"
                    data-active=${studio.presetId === preset.id && !activeSavedPromptId ? 'true' : 'false'}
                  >
                    <div class="library-item-head">
                      <p class="library-item-title">${preset.label}</p>
                    </div>
                    <div class="library-item-actions">
                      <en-button
                        variant=${studio.presetId === preset.id ? 'primary' : 'secondary'}
                        size="small"
                        @click=${() => {
                          this.#store.loadPreset(preset.id);
                          this.#closeDrawer('prompts-drawer');
                        }}
                      >
                        Load Preset
                      </en-button>
                    </div>
                  </div>
                `,
              )}
            </div>
          </section>
        </div>
      </en-drawer>
    `;
  }

  #renderGenerationsDrawer(snap: IdeogramCanvasSnapshot) {
    const { storedGenerations, activeFrameId } = snap;

    return html`
      <en-drawer
        id="generations-drawer"
        for="generations-drawer-trigger"
        placement="end"
        presentation="responsive"
        label="Shared Generations Archive"
      >
        <div class="drawer-stack">
          <p class="library-item-meta">
            Generations created in either Form Studio (/) or Canvas Studio (/canvas) are archived automatically in browser IndexedDB.
          </p>

          ${
            storedGenerations.length === 0
              ? html`
                <p class="empty-note">
                  No archived generations yet. Click Generate to render via DiffusionBear, or load the sample plate on the canvas toolbar.
                </p>
              `
              : html`
                <div class="library-list" data-testid="stored-generations-list">
                  ${storedGenerations.map((rec) => {
                    const thumbSrc = rec.imageDataUrl ?? rec.introspection.imageUrl;
                    const isActive = activeFrameId === rec.id;
                    return html`
                      <div class="generation-card" data-active=${isActive ? 'true' : 'false'}>
                        <img
                          class="generation-thumb"
                          src=${thumbSrc}
                          width="72"
                          height="72"
                          loading="lazy"
                          alt=${`Generation ${rec.id}`}
                        />
                        <div style="display:grid;gap:0.35rem;min-inline-size:0;">
                          <div class="library-item-head">
                            <p class="library-item-title">${rec.introspection.imageId}</p>
                            <en-badge variant=${rec.sourceSurface === 'canvas' ? 'accent' : 'neutral'}>
                              ${rec.sourceSurface === 'canvas' ? 'Canvas' : 'Form'}
                            </en-badge>
                          </div>
                          <p class="library-item-meta">
                            ${rec.introspection.width}×${rec.introspection.height}
                            ${rec.introspection.seed !== undefined ? ` · Seed ${rec.introspection.seed}` : ''}
                          </p>
                          <div class="library-item-actions">
                            <en-button
                              variant=${isActive ? 'primary' : 'secondary'}
                              size="small"
                              @click=${() => {
                                this.#store.activateStoredGeneration(rec, { restorePrompt: false });
                                this.#closeDrawer('generations-drawer');
                              }}
                            >
                              Place on Canvas
                            </en-button>
                            <en-button
                              variant="secondary"
                              size="small"
                              @click=${() => {
                                this.#store.activateStoredGeneration(rec, { restorePrompt: true });
                                this.#closeDrawer('generations-drawer');
                              }}
                            >
                              Restore All
                            </en-button>
                            <en-button
                              variant="ghost"
                              size="small"
                              @click=${async () => {
                                await deleteStoredGenerationFromStorage(rec.id);
                                this.#store.hydrateStoredGenerations(
                                  await listStoredGenerations(),
                                  false,
                                );
                              }}
                            >
                              Delete
                            </en-button>
                          </div>
                        </div>
                      </div>
                    `;
                  })}
                </div>
              `
          }
        </div>
      </en-drawer>
    `;
  }

  #renderMobileLayersDrawer(snap: IdeogramCanvasSnapshot) {
    const { selection, studio } = snap;
    const elements = studio.draft.caption.elements;
    const choose = (target: CanvasSelectionTarget): void => {
      this.#store.select(target);
      this.#closeDrawer('mobile-layers-drawer');
    };

    return html`
      <en-drawer
        id="mobile-layers-drawer"
        for="mobile-layers-drawer-trigger"
        placement="start"
        presentation="responsive"
        label="Prompt Layers &amp; Scene Elements"
      >
        <div class="drawer-stack">
          <div>
            <h3 class="drawer-section-title">Prompt Grammar</h3>
            <div class="disclosure-stack">
              <button
                type="button"
                class="rail-item"
                aria-current=${selection.kind === 'scene' ? 'true' : 'false'}
                @click=${() => choose({ kind: 'scene' })}
              >
                <span class="rail-item-label">1 · Scene &amp; Camera</span>
              </button>
              <button
                type="button"
                class="rail-item"
                aria-current=${selection.kind === 'style' ? 'true' : 'false'}
                @click=${() => choose({ kind: 'style' })}
              >
                <span class="rail-item-label">2 · Style &amp; Palette</span>
              </button>
              <button
                type="button"
                class="rail-item"
                aria-current=${selection.kind === 'background' ? 'true' : 'false'}
                @click=${() => choose({ kind: 'background' })}
              >
                <span class="rail-item-label">3a · Background</span>
              </button>
            </div>
          </div>

          <div>
            <h3 class="drawer-section-title">3b · Elements (${elements.length})</h3>
            <div class="disclosure-stack">
              ${elements.map((el, idx) => {
                const isSel = selection.kind === 'element' && selection.elementId === el.id;
                const dotColor = el.colorPalette[0] ?? '#3b82f6';
                return html`
                  <button
                    type="button"
                    class="rail-item"
                    aria-current=${isSel ? 'true' : 'false'}
                    @click=${() => choose({ kind: 'element', elementId: el.id })}
                  >
                    <span class="rail-item-label">
                      <span class="rail-dot" style=${`background:${dotColor}`}></span>
                      <span>#${idx + 1} ${summarizeElementLabel(el, idx)}</span>
                    </span>
                  </button>
                `;
              })}
            </div>
          </div>

          <div>
            <h3 class="drawer-section-title">Delivery &amp; Diagnostics</h3>
            <div class="disclosure-stack">
              <button
                type="button"
                class="rail-item"
                aria-current=${selection.kind === 'envelope' ? 'true' : 'false'}
                @click=${() => choose({ kind: 'envelope' })}
              >
                <span class="rail-item-label">Operation &amp; API Envelope</span>
              </button>
              <button
                type="button"
                class="rail-item"
                aria-current=${selection.kind === 'json' ? 'true' : 'false'}
                @click=${() => choose({ kind: 'json' })}
              >
                <span class="rail-item-label">JSON &amp; Telemetry</span>
              </button>
            </div>
          </div>
        </div>
      </en-drawer>
    `;
  }

  #renderContextMenuItems() {
    const snap = this.#store.snapshot.get();
    const pt = this.contextPoint;
    const zone = pt?.zone ?? 'artboard';
    const coordsLabel = pt ? `[${pt.normY}, ${pt.normX}]` : '[500, 500]';
    const elements = snap.studio.draft.caption.elements;
    const activeEl = pt?.elementId ? (elements.find((e) => e.id === pt.elementId) ?? null) : null;
    const activeIdx = activeEl ? elements.indexOf(activeEl) : -1;

    if (zone === 'element' && activeEl) {
      const otherOverlaps = (pt?.overlappingElementIds ?? []).filter((id) => id !== activeEl.id);
      return html`
        <en-menu-item action="promote-hero" ?disabled=${activeIdx <= 0}>
          Promote #${activeIdx + 1} to Hero Priority (#1)
        </en-menu-item>
        <en-menu-item action="duplicate-element">
          Duplicate Element Offset
          <span slot="shortcut">Alt+Drag</span>
        </en-menu-item>
        <en-menu-item action="toggle-element-kind">
          ${activeEl.type === 'text' ? 'Convert to Object (obj)' : 'Convert to Typography (text)'}
        </en-menu-item>
        ${
          snap.deconstruction.placeholderVisible
            ? html`
              <en-menu-item action="sample-element-region">
                Sample Region Colors into Element Palette
              </en-menu-item>
            `
            : nothing
        }
        <en-menu-item action="add-bokeh-cue">
          Add Shallow Bokeh Blur Cue to Description
        </en-menu-item>
        <en-menu-item action="unbox-element">
          Unbox Element (Model Auto-Placement)
        </en-menu-item>
        ${otherOverlaps.map((ovId) => {
          const ovIdx = elements.findIndex((e) => e.id === ovId);
          const ovEl = ovIdx >= 0 ? elements[ovIdx] : undefined;
          return ovEl
            ? html`
              <en-menu-item action=${`select-overlap:${ovId}`}>
                Select Overlapping #${ovIdx + 1} (${summarizeElementLabel(ovEl, ovIdx)})
              </en-menu-item>
            `
            : nothing;
        })}
        <div class="menu-divider" role="separator"></div>
        <en-menu-item action="add-obj-at-point">
          Add New Object Here ${coordsLabel}
        </en-menu-item>
        <en-menu-item action="delete-element" ?disabled=${elements.length <= 1}>
          Delete Element &amp; Check Prompt Coherency
          <span slot="shortcut">Del</span>
        </en-menu-item>
      `;
    }

    if (zone === 'pasteboard') {
      return html`
        <en-menu-item action="reset-viewport">Fit Artboard to Window (100%)</en-menu-item>
        <en-menu-item action="undo-edit" ?disabled=${!snap.canUndo}>
          Undo ${snap.undoLabel ?? ''}
          <span slot="shortcut">⌘Z</span>
        </en-menu-item>
        <en-menu-item action="redo-edit" ?disabled=${!snap.canRedo}>
          Redo ${snap.redoLabel ?? ''}
          <span slot="shortcut">⇧⌘Z</span>
        </en-menu-item>
        <div class="menu-divider" role="separator"></div>
        <en-menu-item action="edit-scene">Edit Camera &amp; Scene Narrative</en-menu-item>
        <en-menu-item action="edit-style">Edit Style &amp; Global Palette</en-menu-item>
        <en-menu-item action="toggle-debug-ui">
          ${snap.debugUiEnabled ? 'Hide Debug Telemetry' : 'Show Debug Telemetry'}
          <span slot="shortcut">⌥D</span>
        </en-menu-item>
      `;
    }

    return html`
      <en-menu-item action="add-obj-at-point">
        Create Object Box Here ${coordsLabel}
        <span slot="shortcut">O</span>
      </en-menu-item>
      <en-menu-item action="add-text-at-point">
        Create Typography Box Here ${coordsLabel}
        <span slot="shortcut">T</span>
      </en-menu-item>
      ${
        pt?.sampledHex
          ? html`
            <en-menu-item action="sample-pixel-color">
              Sample Pixel ${pt.sampledHex} into Palette
            </en-menu-item>
          `
          : nothing
      }
      <div class="menu-divider" role="separator"></div>
      <en-menu-item action="edit-background">Edit Background &amp; Spanning Surfaces</en-menu-item>
      <en-menu-item action="edit-scene">Edit Camera &amp; High-Level Narrative</en-menu-item>
      <en-menu-item action="edit-style">Edit Style, Lighting &amp; Global Palette</en-menu-item>
      ${
        snap.coherencyAdvisories.length > 0
          ? html`
            <div class="menu-divider" role="separator"></div>
            <en-menu-item action="normalize-qwen4">
              Normalize ${snap.coherencyAdvisories.length} Linked Field${
                snap.coherencyAdvisories.length === 1 ? '' : 's'
              } via qwen4:latest
            </en-menu-item>
          `
          : nothing
      }
    `;
  }

  protected override render() {
    const snap = this.#store.snapshot.get();
    const {
      studio,
      selection,
      activeTool,
      deconstructionMode,
      deconstruction,
      coherencyAdvisories,
      inspectorCollapsed,
      inspectorDock,
      leftPanelMode,
      leftSplitPct,
      inspectorRightSplitPct,
      inspectorBottomSplitPct,
      debugUiEnabled,
      appearance,
      canUndo,
      canRedo,
      undoLabel,
      redoLabel,
      savedPrompts,
      storedGenerations,
      cursorNormCoords,
      zoom,
    } = snap;
    const isBusy = studio.runState.phase === 'submitting' || studio.runState.phase === 'polling';
    const elements = studio.draft.caption.elements;

    const navigationTools: readonly { id: CanvasToolId; label: string; key: string }[] = [
      { id: 'select', label: 'Select', key: 'V' },
      { id: 'pan', label: 'Pan', key: 'H' },
    ];

    const creationTools: readonly { id: CanvasToolId; label: string; key: string }[] = [
      { id: 'draw-obj', label: '+ Box', key: 'O' },
      { id: 'draw-text', label: '+ Text', key: 'T' },
    ];

    const modes: readonly { id: CanvasDeconstructionMode; label: string }[] = [
      { id: 'ghost-deconstruct', label: 'Deconstruct' },
      { id: 'split-compare', label: 'Split' },
      { id: 'raw-placeholder', label: 'Actual' },
      { id: 'wireframe-only', label: 'Wireframe' },
    ];

    const gpuLabel = this.gpuBackendLabel;
    const inspectorSplitValue =
      inspectorDock === 'bottom' ? inspectorBottomSplitPct : inspectorRightSplitPct;

    return html`
      <header class="topbar">
        <button
          type="button"
          class="skip-link"
          @click=${() => this.renderRoot.querySelector<HTMLElement>('#canvas-stage-main')?.focus()}
        >
          Skip to design canvas
        </button>

        <div class="topbar-left">
          <h1 class="app-heading">Ideogram Canvas</h1>
          <a id="compare-form-studio-link" class="compare-link" href="/">
            <span>Form<span class="compare-studio-word"> Studio</span> ↗</span>
          </a>

          <span class="bar-sep desktop-only-chrome" aria-hidden="true"></span>

          <div
            class="action-cluster desktop-only-chrome"
            role="group"
            aria-label="Prompt presets and saved library"
          >
            <en-button id="prompts-drawer-trigger" variant="secondary" size="small">
              <en-icon slot="prefix" name="file" size="inherit"></en-icon>
              <span slot="label">
                Prompts${savedPrompts.length > 0 ? ` (${savedPrompts.length})` : ''}
              </span>
            </en-button>

            <en-button
              id="quick-save-prompt-button"
              class="wide-only-chrome"
              variant="ghost"
              size="small"
              @click=${() => void this.#handleQuickSavePrompt()}
            >
              Save
            </en-button>
          </div>

          <span class="bar-sep mobile-hide-chrome" aria-hidden="true"></span>

          <div class="action-cluster mobile-hide-chrome" role="group" aria-label="Edit history">
            <en-button
              id="undo-button"
              variant="ghost"
              size="small"
              icon-only
              ?disabled=${!canUndo}
              @click=${() => this.#store.undo()}
            >
              <en-icon slot="prefix" name="undo" size="inherit"></en-icon>
              <span slot="label">${undoLabel ? `Undo: ${undoLabel}` : 'Undo'}</span>
            </en-button>
            <en-tooltip for="undo-button">
              ${undoLabel ? `Undo: ${undoLabel} (⌘Z)` : 'Undo (⌘Z)'}
            </en-tooltip>

            <en-button
              id="redo-button"
              variant="ghost"
              size="small"
              icon-only
              ?disabled=${!canRedo}
              @click=${() => this.#store.redo()}
            >
              <en-icon slot="prefix" name="redo" size="inherit"></en-icon>
              <span slot="label">${redoLabel ? `Redo: ${redoLabel}` : 'Redo'}</span>
            </en-button>
            <en-tooltip for="redo-button">
              ${redoLabel ? `Redo: ${redoLabel} (⇧⌘Z)` : 'Redo (⇧⌘Z)'}
            </en-tooltip>
          </div>
        </div>

        <div class="topbar-right">
          <en-button
            id="coherency-popover-trigger"
            variant=${coherencyAdvisories.length > 0 ? 'secondary' : 'ghost'}
            size="small"
          >
            <en-icon slot="prefix" name="sparkles" size="inherit"></en-icon>
            <span slot="label">
              ${
                coherencyAdvisories.length > 0
                  ? `${coherencyAdvisories.length} Sync${coherencyAdvisories.length === 1 ? '' : 's'}`
                  : 'Synced'
              }
            </span>
          </en-button>

          <en-popover
            id="coherency-popover"
            for="coherency-popover-trigger"
            label="Prompt Coherency &amp; Qwen4 Normalization"
            arrow
          >
            <div class="popover-inner">
              <ideogram-coherency-panel
                id-prefix="popover"
                .store=${this.#store}
                @ideogram-normalize-request=${this.#handleNormalizeRequest}
              ></ideogram-coherency-panel>
            </div>
          </en-popover>

          <en-button
            id="generations-drawer-trigger"
            class="medium-only-chrome"
            variant="ghost"
            size="small"
          >
            Generations${storedGenerations.length > 0 ? ` (${storedGenerations.length})` : ''}
          </en-button>

          <span class="bar-sep desktop-only-chrome" aria-hidden="true"></span>

          <div
            class="action-cluster desktop-only-chrome"
            role="group"
            aria-label="Workspace panels and diagnostics"
          >
            <en-toggle-button
              id="toggle-debug-ui-button"
              variant="ghost"
              size="small"
              .pressed=${debugUiEnabled}
              @en-change=${() => {
                this.#store.toggleDebugUi();
                this.#persistPrefs();
              }}
            >
              Debug
            </en-toggle-button>

            <en-button
              id="toggle-inspector-dock-button"
              class="wide-only-chrome"
              variant="ghost"
              size="small"
              @click=${() => {
                this.#store.toggleInspectorDock();
                this.#persistPrefs();
              }}
            >
              Dock: ${inspectorDock === 'bottom' ? 'Bottom' : 'Right'}
            </en-button>

            <en-toggle-button
              id="toggle-inspector-button"
              class="medium-only-chrome"
              variant="ghost"
              size="small"
              .pressed=${!inspectorCollapsed}
              @en-change=${() => {
                this.#store.toggleInspectorCollapsed();
                this.#persistPrefs();
              }}
            >
              Inspector
            </en-toggle-button>

            <en-button
              id="toggle-appearance-button"
              class="wide-only-chrome"
              variant="ghost"
              size="small"
              @click=${() => {
                this.#store.cycleAppearance();
                this.#persistPrefs();
              }}
            >
              Theme: ${appearance === 'auto' ? 'Auto' : appearance === 'dark' ? 'Dark' : 'Light'}
            </en-button>
          </div>

          <en-button
            id="canvas-generate-button"
            variant="primary"
            size="small"
            ?loading=${isBusy}
            @click=${() => {
              const inspector =
                this.renderRoot.querySelector<IdeogramJitInspector>('ideogram-jit-inspector');
              void inspector?.requestFormSubmit();
            }}
          >
            <en-icon slot="prefix" name="sparkles" size="inherit"></en-icon>
            <span slot="label">${isBusy ? 'Generating…' : 'Generate'}</span>
          </en-button>
        </div>
      </header>

      <main
        id="canvas-stage-main"
        class="workspace"
        data-left-mode=${leftPanelMode}
        style=${`--left-split-pct:${leftSplitPct}%;--inspector-right-pct:${inspectorRightSplitPct}%;--inspector-bottom-pct:${inspectorBottomSplitPct}%;`}
        tabindex="-1"
        @ideogram-normalize-request=${this.#handleNormalizeRequest}
        @ideogram-sample-region=${this.#handleSampleRegionEvent}
      >
        <div class="mobile-layer-bar" role="region" aria-label="Compact layer and workspace bar">
          <div class="mobile-layer-bar-start">
            <button
              type="button"
              id="mobile-layers-drawer-trigger"
              class="mobile-layer-pill"
              aria-haspopup="dialog"
            >
              <span class="mobile-layer-pill-text">${this.#describeActiveSelection(snap)}</span>
              <span aria-hidden="true">▾</span>
            </button>
            <button
              type="button"
              class="micro-btn"
              @click=${() =>
                this.#store.addElementAtBBox('obj', [260, 260, 740, 740], {
                  desc: 'Foreground hero object with specific material and lighting cues.',
                })}
            >
              + Obj
            </button>
          </div>

          <div class="mobile-layer-bar-end">
            <button
              type="button"
              class="micro-btn"
              ?disabled=${!canUndo}
              aria-label="↺ Undo"
              @click=${() => this.#store.undo()}
            >
              ↺
            </button>
            <button
              type="button"
              class="micro-btn"
              ?disabled=${!canRedo}
              aria-label="↻ Redo"
              @click=${() => this.#store.redo()}
            >
              ↻
            </button>
            <button
              type="button"
              class="micro-btn"
              aria-pressed=${debugUiEnabled ? 'true' : 'false'}
              @click=${() => {
                this.#store.toggleDebugUi();
                this.#persistPrefs();
              }}
            >
              Debug
            </button>
          </div>
        </div>

        ${
          leftPanelMode === 'rail'
            ? this.#renderCompactIconRail(snap)
            : this.#renderExpandedLayerPanel(snap)
        }

        ${
          leftPanelMode === 'expanded'
            ? html`
              <en-splitter
                id="left-panel-splitter"
                class="pane-splitter"
                orientation="vertical"
                aria-controls="layers-outline-pane"
                label="Resize layers panel width"
                .min=${12}
                .max=${34}
                .step=${1}
                .value=${leftSplitPct}
                @en-change=${(ev: CustomEvent<{ readonly proposed: number }>) => {
                  this.#store.setLeftSplitPct(ev.detail.proposed);
                  this.#persistPrefs();
                }}
              ></en-splitter>
            `
            : nothing
        }

        <div
          class="stage-and-inspector"
          data-dock=${inspectorDock}
          data-collapsed=${inspectorCollapsed ? 'true' : 'false'}
        >
          <section
            id="canvas-stage-pane"
            class="stage-column"
            aria-label="Interactive WebGPU composition canvas"
          >
            <div class="canvas-subbar" role="toolbar" aria-label="Canvas tools and viewport modes">
              <div class="canvas-subbar-start">
                <div class="tool-group" role="group" aria-label="Pointer and pan navigation">
                  ${navigationTools.map(
                    (t) => html`
                      <button
                        type="button"
                        id=${`tool-${t.id}`}
                        class="tool-btn"
                        aria-pressed=${activeTool === t.id ? 'true' : 'false'}
                        title=${`${t.label} (${t.key})`}
                        @click=${() => this.#store.setActiveTool(t.id)}
                      >
                        <span>${t.label}</span>
                      </button>
                    `,
                  )}
                </div>

                <div class="tool-group" role="group" aria-label="Draw bounding box regions">
                  ${creationTools.map(
                    (t) => html`
                      <button
                        type="button"
                        id=${`tool-${t.id}`}
                        class="tool-btn"
                        aria-pressed=${activeTool === t.id ? 'true' : 'false'}
                        title=${`${t.label} (${t.key})`}
                        @click=${() => this.#store.setActiveTool(t.id)}
                      >
                        <span>${t.label}</span>
                      </button>
                    `,
                  )}
                </div>

                <div class="tool-group" role="group" aria-label="Color sampling and context menu">
                  <button
                    type="button"
                    id="tool-eyedropper"
                    class="tool-btn"
                    aria-pressed=${activeTool === 'eyedropper' ? 'true' : 'false'}
                    title="Sample color from canvas (I)"
                    @click=${() => this.#store.setActiveTool('eyedropper')}
                  >
                    <span>Sample</span>
                  </button>
                  <button
                    type="button"
                    id="canvas-actions-menu-button"
                    class="tool-btn"
                    aria-haspopup="menu"
                    @click=${(ev: MouseEvent) => {
                      const btn = ev.currentTarget as HTMLElement;
                      const rect = btn.getBoundingClientRect();
                      const selEl =
                        selection.kind === 'element'
                          ? (elements.find((e) => e.id === selection.elementId) ?? null)
                          : null;
                      const bbox = selEl ? parseElementBBox(selEl) : null;
                      void this.#handleCanvasContext(
                        new CustomEvent<CanvasContextPointDetail>('ideogram-canvas-context', {
                          detail: {
                            clientX: Math.round(rect.left),
                            clientY: Math.round(rect.bottom + 6),
                            anchorElement: btn,
                            zone: selEl ? 'element' : 'artboard',
                            elementId: selEl?.id ?? null,
                            overlappingElementIds: selEl ? [selEl.id] : [],
                            normY: bbox ? Math.round((bbox[0] + bbox[2]) / 2) : 500,
                            normX: bbox ? Math.round((bbox[1] + bbox[3]) / 2) : 500,
                            sampledHex: null,
                          },
                        }),
                      );
                    }}
                  >
                    <span>Actions ▾</span>
                  </button>
                </div>
              </div>

              <div class="canvas-subbar-end">
                ${
                  deconstruction.hasPlaceholderImage
                    ? html`
                      <div
                        class="tool-group"
                        role="group"
                        aria-label="Placeholder deconstruction view"
                        data-testid="placeholder-hud"
                      >
                        ${
                          deconstruction.placeholderDetachedReason
                            ? html`
                              <button
                                type="button"
                                class="tool-btn"
                                aria-pressed="false"
                                @click=${() => this.#store.setPlaceholderOverride('force-show')}
                              >
                                Re-attach Image
                              </button>
                            `
                            : modes.map(
                                (m) => html`
                                  <button
                                    type="button"
                                    class="tool-btn"
                                    aria-pressed=${deconstructionMode === m.id ? 'true' : 'false'}
                                    @click=${() => this.#store.setDeconstructionMode(m.id)}
                                  >
                                    ${m.label}
                                  </button>
                                `,
                              )
                        }
                      </div>
                    `
                    : html`
                      <div class="tool-group" role="group" aria-label="Reference plate actions">
                        <button
                          type="button"
                          id="load-sample-generation-button"
                          class="tool-btn"
                          @click=${this.#handleLoadSamplePlaceholder}
                        >
                          Sample Plate
                        </button>
                        <button
                          type="button"
                          id="upload-reference-plate-button"
                          class="tool-btn"
                          @click=${() =>
                            this.renderRoot
                              .querySelector<HTMLInputElement>('#placeholder-upload-input')
                              ?.click()}
                        >
                          Import…
                        </button>
                        <input
                          id="placeholder-upload-input"
                          class="hidden-file-input"
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          aria-label="Import reference image as canvas placeholder"
                          @change=${this.#handleUploadPlaceholderFile}
                        />
                      </div>
                    `
                }

                <div class="tool-group" role="group" aria-label="Zoom controls">
                  <button
                    type="button"
                    class="tool-btn"
                    aria-label="− Zoom out"
                    @click=${() => this.#store.setZoom(zoom - 0.15)}
                  >
                    −
                  </button>
                  <button
                    type="button"
                    class="tool-btn"
                    aria-label=${`${Math.round(zoom * 100)}% — Reset zoom to fit`}
                    @click=${() => this.#store.resetViewport()}
                  >
                    ${Math.round(zoom * 100)}%
                  </button>
                  <button
                    type="button"
                    class="tool-btn"
                    aria-label="+ Zoom in"
                    @click=${() => this.#store.setZoom(zoom + 0.15)}
                  >
                    +
                  </button>
                </div>
              </div>
            </div>

            ${
              isBusy
                ? html`
                  <div class="run-toast" role="status" aria-live="polite">
                    <span>
                      ${
                        studio.runState.progress
                          ? `Sampling ${studio.runState.progress.step}/${studio.runState.progress.steps}…`
                          : 'Submitting form data to DiffusionBear…'
                      }
                    </span>
                    <en-button
                      variant="ghost"
                      size="small"
                      @click=${() => this.#cancelActiveRun(true)}
                    >
                      Stop
                    </en-button>
                  </div>
                `
                : nothing
            }

            <ideogram-webgpu-canvas
              .store=${this.#store}
              @ideogram-canvas-context=${this.#handleCanvasContext}
              @ideogram-gpu-status=${(ev: CustomEvent<{ readonly backend: string }>) => {
                this.gpuBackendLabel = ev.detail.backend === 'webgpu' ? 'WebGPU' : 'Canvas 2D';
              }}
            ></ideogram-webgpu-canvas>

            ${
              debugUiEnabled
                ? html`
                  <div
                    class="debug-telemetry-bar"
                    data-testid="debug-telemetry-bar"
                    role="region"
                    aria-label="Canvas debug telemetry"
                  >
                    <div class="debug-metrics">
                      <span>GPU: ${gpuLabel}</span>
                      <span class="debug-dot-sep">·</span>
                      <span>
                        Frame: ${studio.draft.generation.width}×${studio.draft.generation.height}
                      </span>
                      <span class="debug-dot-sep">·</span>
                      <span>
                        Cursor:
                        ${
                          cursorNormCoords
                            ? `[y:${cursorNormCoords.y}, x:${cursorNormCoords.x}]`
                            : '[y:—, x:—]'
                        }
                      </span>
                      <span class="debug-dot-sep">·</span>
                      <span>
                        Budget: ${studio.validation.stats.compactChars.toLocaleString('en-US')}/6,200c
                        (~${studio.validation.stats.estimatedTokens}/2,048t)
                      </span>
                      ${
                        deconstruction.similarity
                          ? html`
                            <span class="debug-dot-sep">·</span>
                            <span>
                              System 1 (${deconstruction.similarity.model}):
                              ${Math.round(deconstruction.similarity.sameSceneProbability * 100)}%
                            </span>
                          `
                          : nothing
                      }
                    </div>
                    <div class="action-cluster">
                      <button
                        type="button"
                        class="micro-btn"
                        @click=${() => this.#store.select({ kind: 'json' })}
                      >
                        JSON
                      </button>
                      <button
                        type="button"
                        class="micro-btn"
                        aria-label="× Close debug telemetry"
                        @click=${() => {
                          this.#store.setDebugUiEnabled(false);
                          this.#persistPrefs();
                        }}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                `
                : nothing
            }
          </section>

          <en-splitter
            id="inspector-panel-splitter"
            class="pane-splitter"
            ?hidden=${inspectorCollapsed}
            .orientation=${inspectorDock === 'bottom' ? 'horizontal' : 'vertical'}
            aria-controls="canvas-stage-pane"
            .label=${
              inspectorDock === 'bottom'
                ? 'Resize inspector panel height'
                : 'Resize inspector panel width'
            }
            .min=${inspectorDock === 'bottom' ? 28 : 42}
            .max=${inspectorDock === 'bottom' ? 82 : 84}
            .step=${1}
            .value=${inspectorSplitValue}
            @en-change=${(ev: CustomEvent<{ readonly proposed: number }>) => {
              this.#store.setInspectorSplitPct(ev.detail.proposed);
              this.#persistPrefs();
            }}
          ></en-splitter>

          <aside
            id="inspector-pane"
            class="inspector-column"
            ?hidden=${inspectorCollapsed}
            aria-label="Contextual prompt inspector"
          >
            <ideogram-jit-inspector
              .store=${this.#store}
              @ideogram-form-submit=${this.#handleFormSubmit}
              @ideogram-inspector-dock-toggle=${() => {
                this.#store.toggleInspectorDock();
                this.#persistPrefs();
              }}
              @ideogram-inspector-collapse=${() => {
                this.#store.setInspectorCollapsed(true);
                this.#persistPrefs();
              }}
            ></ideogram-jit-inspector>
          </aside>
        </div>

        <en-context-menu
          id="canvas-context-menu"
          for="canvas-actions-menu-button"
          label="Point-of-interaction canvas commands"
          @en-action=${this.#handleMenuAction}
        >
          ${this.#renderContextMenuItems()}
        </en-context-menu>

        ${this.#renderPromptsDrawer(snap)}
        ${this.#renderGenerationsDrawer(snap)}
        ${this.#renderMobileLayersDrawer(snap)}
      </main>

      <p class="sr-status" role="status" aria-live="polite" aria-atomic="true">
        ${studio.announcement}
      </p>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-canvas-app': IdeogramCanvasApp;
  }
}
