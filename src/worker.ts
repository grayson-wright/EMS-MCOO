// Web Worker: runs the analysis off the page's main thread so the map stays responsive.

import type { Ao } from "./core/ao";
import { runPhase1, type Stage } from "./core/pipeline";
import type { TerrainResult } from "./core/terrainAnalysis";
import type { Scenario } from "./core/scenario";
import { decodeTerrarium, TERRARIUM_URL, TILE, type TileFetcher } from "./core/terrarium";

export interface WorkerRequest {
  scenario: Scenario;
}

export type WorkerMessage =
  | { type: "progress"; stage: Stage; done: number; total: number }
  | { type: "error"; message: string }
  | { type: "done"; result: SerializedResult };

export interface SerializedResult {
  ao: Ao;
  grid: { zone: number; north: boolean; x0: number; y0: number; nx: number; ny: number; cell: number };
  Z: Float32Array;
  mask: Uint8Array;
  zoom: number;
  tilesFetched: number;
  tilesMissing: number;
  despiked: number;
  terrain: TerrainResult;
}

const browserFetcher: TileFetcher = async (z, x, y) => {
  const res = await fetch(TERRARIUM_URL.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y)));
  if (res.status === 404 || res.status === 403) return null;
  if (!res.ok) throw new Error(`Elevation tile ${z}/${x}/${y} failed (HTTP ${res.status}).`);
  const bmp = await createImageBitmap(await res.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  const canvas = new OffscreenCanvas(TILE, TILE);
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  return decodeTerrarium(ctx.getImageData(0, 0, TILE, TILE).data);
};

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const post = (m: WorkerMessage, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);
  try {
    let lastPost = 0;
    const r = await runPhase1(e.data.scenario, browserFetcher, (stage, done, total) => {
      const now = performance.now();
      if (done === total || now - lastPost > 100) {
        lastPost = now;
        post({ type: "progress", stage, done, total });
      }
    });
    const g = r.grid;
    const result: SerializedResult = {
      ao: r.ao,
      grid: { zone: g.frame.zone, north: g.frame.north, x0: g.x0, y0: g.y0, nx: g.nx, ny: g.ny, cell: g.cell },
      Z: g.Z,
      mask: r.mask,
      zoom: r.zoom,
      tilesFetched: r.tilesFetched,
      tilesMissing: r.tilesMissing,
      despiked: r.despiked,
      terrain: r.terrain,
    };
    post({ type: "done", result }, [g.Z.buffer, r.mask.buffer, r.terrain.coverage.buffer, r.terrain.dead.buffer]);
  } catch (err) {
    post({ type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};
