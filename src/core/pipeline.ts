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

// ---------------------------------------------------------------------------------------------- comms (VHF)

import { analyzeNet, radioById, chainRetrans, type NetResult, type NetStation, type RetransCandidate, type Side } from "./radio";
import { toUtm } from "./geo";
import type { UnitEntry } from "./scenario";

export interface SideComms {
  net: NetResult;
  /** Stations that could be placed (grid read); same order as the scenario's units with a readable grid. */
  placed: { index: number; name: string; x: number; y: number }[];
  retrans: (RetransCandidate & { step: number })[];
}

export interface CommsResult {
  friendly: SideComms;
  enemy: SideComms;
}

function stationsFor(units: UnitEntry[], side: Side, grid: Grid) {
  const placed: SideComms["placed"] = [];
  const stations: NetStation[] = [];
  units.forEach((u, index) => {
    let ll;
    try {
      ll = parseGrid(u.grid);
    } catch {
      return;
    }
    const [x, y] = toUtm(ll[0], ll[1], grid.frame);
    placed.push({ index, name: u.name || `Unit ${index + 1}`, x, y });
    stations.push({ name: u.name || `Unit ${index + 1}`, x, y, radio: radioById(u.radio, side), retrans: !!u.retrans });
  });
  return { placed, stations };
}

export function runComms(s: Scenario, p1: Pick<Phase1Result, "grid" | "mask" | "terrain">, progress?: (side: Side, d: number, t: number) => void): CommsResult {
  const k = s.keyTerrain.k;
  // Every screened hilltop, plus the highest points, so a chain can find a relay site that isn't top-ranked on its own.
  const candidates = p1.terrain.screened.map((c) => ({ x: c.x, y: c.y, z: c.z, id: c.id }));
  p1.terrain.highPoints.forEach((h, n) => {
    if (!candidates.some((c) => Math.hypot(c.x - h.x, c.y - h.y) < 2000)) candidates.push({ x: h.x, y: h.y, z: h.z, id: `H${n + 1}` });
  });
  const one = (side: Side): SideComms => {
    const units = side === "friendly" ? s.friendlyUnits : s.enemyUnits;
    const { placed, stations } = stationsFor(units, side, p1.grid);
    const field = radioById(side === "friendly" ? s.comms.friendlyField : s.comms.enemyField, side);
    const net = analyzeNet(p1.grid, p1.mask, side, stations, field, k, (d, t) => progress?.(side, d, t));
    const rtx = radioById(side === "friendly" ? "vhf-mast" : "r168-25ue-mast", side);
    const retrans = stations.length ? chainRetrans(p1.grid, p1.mask, net, stations, candidates, rtx, field, k) : [];
    return { net, placed, retrans };
  };
  return { friendly: one("friendly"), enemy: one("enemy") };
}
