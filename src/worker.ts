// Web Worker: runs the analysis off the page's main thread so the map stays responsive.
// It keeps the last terrain grid, so moving or adding units re-runs only the comms step.

import type { Ao } from "./core/ao";
import { runComms, runPhase1, type CommsResult, type Phase1Result, type Stage } from "./core/pipeline";
import type { Scenario } from "./core/scenario";
import { decodeTerrarium, TERRARIUM_URL, TILE, type TileFetcher } from "./core/terrarium";
import type { TerrainResult } from "./core/terrainAnalysis";

export interface WorkerRequest {
  scenario: Scenario;
  /** "comms" re-uses the cached terrain when the AO and terrain settings are unchanged. */
  kind: "all" | "comms";
  /** Also nominate likely enemy CP, jammer and DF sites. */
  nominate?: boolean;
}

export type WorkerStage = Stage | "friendly" | "enemy";

export type WorkerMessage =
  | { type: "progress"; stage: WorkerStage; done: number; total: number }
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
  comms: CommsResult;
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

let cache: { key: string; p1: Phase1Result } | null = null;
const terrainKey = (s: Scenario) => JSON.stringify([s.ao, s.terrain, s.keyTerrain]);

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const post = (m: WorkerMessage) => (self as unknown as Worker).postMessage(m);
  try {
    const s = e.data.scenario;
    let lastPost = 0;
    const progress = (stage: WorkerStage, done: number, total: number) => {
      const now = performance.now();
      if (done === total || now - lastPost > 100) {
        lastPost = now;
        post({ type: "progress", stage, done, total });
      }
    };
    const key = terrainKey(s);
    if (e.data.kind === "all" || !cache || cache.key !== key) {
      cache = { key, p1: await runPhase1(s, browserFetcher, progress) };
    }
    const r = cache.p1;
    const comms = runComms(s, r, (side, d, t) => progress(side, d, t), { nominate: e.data.nominate });
    const g = r.grid;
    // Copies, so the cached grid stays usable for the next comms run.
    const result: SerializedResult = {
      ao: r.ao,
      grid: { zone: g.frame.zone, north: g.frame.north, x0: g.x0, y0: g.y0, nx: g.nx, ny: g.ny, cell: g.cell },
      Z: g.Z.slice(),
      mask: r.mask.slice(),
      zoom: r.zoom,
      tilesFetched: r.tilesFetched,
      tilesMissing: r.tilesMissing,
      despiked: r.despiked,
      terrain: r.terrain,
      comms,
    };
    post({ type: "done", result });
  } catch (err) {
    post({ type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};
