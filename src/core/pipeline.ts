// Runs Phase 1 of the analysis end to end: AO -> terrain grid -> terrain analysis and key terrain.
// Pure TypeScript, so it runs the same in a browser Web Worker and in Node (tests and regression scripts).

import { defineAo, type Ao } from "./ao";
import { parseGrid } from "./gridFinder";
import { aoMask, despike, fillElevation, gridForAo, type Grid } from "./grid";
import type { Scenario } from "./scenario";
import { chooseZoom, TerrariumDem, type TileFetcher } from "./terrarium";
import { analyzeTerrain, type TerrainResult } from "./terrainAnalysis";
import { fromUtm } from "./geo";

export type Stage = "ao" | "tiles" | "grid" | "terrain";
export type Progress = (stage: Stage, done: number, total: number) => void;

export interface Phase1Result {
  ao: Ao;
  grid: Grid;
  mask: Uint8Array;
  zoom: number;
  tilesFetched: number;
  tilesMissing: number;
  despiked: number;
  terrain: TerrainResult;
}

export function aoFromScenario(s: Scenario): Ao {
  const nw = parseGrid(s.ao.nw);
  const se = parseGrid(s.ao.se);
  const polygon = s.ao.polygon?.filter((g) => g.trim()).map(parseGrid);
  return defineAo(nw, se, {
    polygon: polygon && polygon.length >= 3 ? polygon : undefined,
    cellM: s.terrain.cellM === "auto" ? undefined : s.terrain.cellM,
    marginKm: s.terrain.marginKm,
  });
}

export async function runPhase1(s: Scenario, fetcher: TileFetcher, progress?: Progress): Promise<Phase1Result> {
  const ao = aoFromScenario(s);
  progress?.("ao", 1, 1);
  const grid = gridForAo(ao, s.terrain.marginKm);
  // Lon/lat box of the whole grid (its UTM rectangle is slightly rotated against meridians).
  const corners = grid.cornersLonLat();
  const west = Math.min(...corners.map((c) => c[0]));
  const east = Math.max(...corners.map((c) => c[0]));
  const south = Math.min(...corners.map((c) => c[1]));
  const north = Math.max(...corners.map((c) => c[1]));
  const zoom = chooseZoom(ao.cellM, west, south, east, north);
  const dem = new TerrariumDem(fetcher, zoom);
  await dem.load(west, south, east, north, (d, t) => progress?.("tiles", d, t));
  fillElevation(grid, (lon, lat) => dem.elev(lon, lat), 1, (i) => progress?.("grid", i + 1, grid.ny));
  const despiked = despike(grid);
  const mask = aoMask(grid, ao);
  const terrain = analyzeTerrain(grid, mask, s.keyTerrain, (d, t) => progress?.("terrain", d, t));
  return { ao, grid, mask, zoom, tilesFetched: dem.fetched, tilesMissing: dem.missing, despiked, terrain };
}

export function pointLonLat(grid: Grid, x: number, y: number) {
  return fromUtm(x, y, grid.frame);
}
