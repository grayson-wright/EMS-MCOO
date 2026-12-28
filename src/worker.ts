// Web Worker: runs the analysis off the page's main thread so the map stays responsive.
// It keeps the last terrain grid, so moving or adding units re-runs only the comms step.

import type { Ao } from "./core/ao";
import { runComms, runPhase1, type CommsResult, type Phase1Result, type Stage } from "./core/pipeline";
import type { Scenario } from "./core/scenario";
import { decodeTerrarium, TERRARIUM_URL, TILE, type TileFetcher } from "./core/terrarium";
import type { TerrainResult } from "./core/terrainAnalysis";

export interface WorkerRequest {
  /** Comes back on every message about this run, so the page can ignore a run it has dropped. */
  id: number;
  scenario: Scenario;
  /** "comms" re-uses the cached terrain when the AO and terrain settings are unchanged. */
  kind: "all" | "comms";
  /** Also nominate likely enemy CP, jammer and DF sites. */
  nominate?: boolean;
}

/** Save the elevation tiles this session has used, or load a saved terrain pack. */
export type PackRequest = { pack: "get" } | { pack: "put"; tiles: [string, ArrayBuffer | null][] };

export type WorkerStage = Stage | "friendly" | "enemy";

export type WorkerMessage =
  | { type: "progress"; id: number; stage: WorkerStage; done: number; total: number }
  | { type: "error"; id: number; message: string }
  | { type: "done"; id: number; result: SerializedResult }
  | { type: "pack"; tiles: [string, ArrayBuffer | null][]; loaded?: number };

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

/** Elevation tiles used this session (PNG bytes, or null where none exists), and any loaded from a terrain pack. */
const tiles = new Map<string, ArrayBuffer | null>();

const browserFetcher: TileFetcher = async (z, x, y) => {
  const key = `${z}/${x}/${y}`;
  let buf = tiles.get(key);
  if (buf === undefined) {
    let res: Response;
    try {
      res = await fetch(TERRARIUM_URL.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y)));
    } catch {
      throw new Error(`Elevation tile ${key} could not be downloaded. Offline? Open a terrain pack saved for this AO (Scenario file).`);
    }
    if (res.status === 404 || res.status === 403) {
      tiles.set(key, null);
      return null;
    }
    if (!res.ok) throw new Error(`Elevation tile ${key} failed (HTTP ${res.status}).`);
    buf = await res.arrayBuffer();
    tiles.set(key, buf);
  }
  if (buf === null) return null;
  const bmp = await createImageBitmap(new Blob([buf], { type: "image/png" }), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  const canvas = new OffscreenCanvas(TILE, TILE);
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  return decodeTerrarium(ctx.getImageData(0, 0, TILE, TILE).data);
};

let cache: { key: string; p1: Phase1Result } | null = null;
/** The newest run asked for. An older one still going stops once its terrain is done. */
let latest = 0;
const terrainKey = (s: Scenario) => JSON.stringify([s.ao, s.terrain, s.keyTerrain, s.keyTerrainSites]);

self.onmessage = async (e: MessageEvent<WorkerRequest | PackRequest>) => {
  const post = (m: WorkerMessage) => (self as unknown as Worker).postMessage(m);
  if ("pack" in e.data) {
    if (e.data.pack === "put") for (const [k, v] of e.data.tiles) tiles.set(k, v);
    post({ type: "pack", tiles: e.data.pack === "get" ? [...tiles] : [], loaded: e.data.pack === "put" ? e.data.tiles.length : undefined });
    return;
  }
  const id = e.data.id;
  latest = id;
  try {
    const s = e.data.scenario;
    let lastPost = 0;
    const progress = (stage: WorkerStage, done: number, total: number) => {
      const now = performance.now();
      if (done === total || now - lastPost > 100) {
        lastPost = now;
        post({ type: "progress", id, stage, done, total });
      }
    };
    const key = terrainKey(s);
    if (e.data.kind === "all" || !cache || cache.key !== key) {
      cache = { key, p1: await runPhase1(s, browserFetcher, progress) };
    }
    if (id !== latest) return;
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
    post({ type: "done", id, result });
  } catch (err) {
    post({ type: "error", id, message: err instanceof Error ? err.message : String(err) });
  }
};
