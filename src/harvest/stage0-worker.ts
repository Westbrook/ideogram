/**
 * Single dedicated ES module Web Worker running Stage 0 pixel analysis, uncompressed PNG
 * metadata recovery, element palette measurement, raw-bbox crop slicing, and comparison
 * thumbnail labeling off the browser main thread.
 */
import type {
  HarvestCropRecipe,
  HarvestEmbeddedMeta,
  Stage0PixelReport,
} from '../schema/harvest-types.js';
import { renderBBoxCropBlob } from './crop-quality.js';
import { extractPngEmbeddedMeta } from './png-metadata.js';
import {
  measureElementPalettes,
  renderLabeledComparisonThumb,
  runStage0PixelPass,
  type Stage0PassOptions,
} from './stage0-pixel-pass.js';

export type Stage0WorkerRequest =
  | {
      readonly id: number;
      readonly op: 'runStage0';
      readonly bytes: ArrayBuffer;
      readonly mimeType: string;
      readonly options?: Stage0PassOptions;
    }
  | {
      readonly id: number;
      readonly op: 'measureElementPalettes';
      readonly bytes: ArrayBuffer;
      readonly mimeType: string;
      readonly boxes: readonly (readonly [number, number, number, number])[];
    }
  | {
      readonly id: number;
      readonly op: 'sliceCrop';
      readonly bytes: ArrayBuffer;
      readonly mimeType: string;
      readonly recipe: HarvestCropRecipe;
    }
  | {
      readonly id: number;
      readonly op: 'renderLabeledComparisonThumb';
      readonly bytes: ArrayBuffer;
      readonly mimeType: string;
      readonly label: string;
      readonly maxLongEdge?: number;
    };

export interface Stage0RunResult {
  readonly report: Stage0PixelReport;
  readonly mid1024Blob: Blob | null;
  readonly thumb256Blob: Blob;
  readonly embeddedMeta: HarvestEmbeddedMeta | null;
}

export type Stage0WorkerResponse =
  | {
      readonly id: number;
      readonly ok: true;
      readonly op: 'runStage0';
      readonly result: Stage0RunResult;
    }
  | {
      readonly id: number;
      readonly ok: true;
      readonly op: 'measureElementPalettes';
      readonly result: readonly (readonly string[])[];
    }
  | { readonly id: number; readonly ok: true; readonly op: 'sliceCrop'; readonly result: Blob }
  | {
      readonly id: number;
      readonly ok: true;
      readonly op: 'renderLabeledComparisonThumb';
      readonly result: Blob;
    }
  | { readonly id: number; readonly ok: false; readonly error: string };

interface MinimalWorkerScope {
  onmessage: ((event: MessageEvent<Stage0WorkerRequest>) => void) | null;
  postMessage(message: Stage0WorkerResponse): void;
}

const workerScope = globalThis as unknown as MinimalWorkerScope;

workerScope.onmessage = (event: MessageEvent<Stage0WorkerRequest>) => {
  const req = event.data;
  void (async () => {
    try {
      const blob = new Blob([req.bytes], { type: req.mimeType });
      if (req.op === 'runStage0') {
        const embeddedMeta = req.options?.skipMidProxy
          ? null
          : extractPngEmbeddedMeta(new Uint8Array(req.bytes));
        const output = await runStage0PixelPass(blob, req.options);
        workerScope.postMessage({
          id: req.id,
          ok: true,
          op: 'runStage0',
          result: {
            report: output.report,
            mid1024Blob: output.mid1024Blob,
            thumb256Blob: output.thumb256Blob,
            embeddedMeta,
          },
        });
        return;
      }
      if (req.op === 'measureElementPalettes') {
        const result = await measureElementPalettes(blob, req.boxes);
        workerScope.postMessage({ id: req.id, ok: true, op: 'measureElementPalettes', result });
        return;
      }
      if (req.op === 'sliceCrop') {
        const result = await renderBBoxCropBlob(blob, req.recipe);
        workerScope.postMessage({ id: req.id, ok: true, op: 'sliceCrop', result });
        return;
      }
      const result = await renderLabeledComparisonThumb(blob, req.label, req.maxLongEdge);
      workerScope.postMessage({ id: req.id, ok: true, op: 'renderLabeledComparisonThumb', result });
    } catch (err) {
      workerScope.postMessage({
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  })();
};
