// Runs Phase 1 of the analysis end to end: AO -> terrain grid -> terrain analysis and key terrain.
// Pure TypeScript, so it runs the same in a browser Web Worker and in Node (tests and regression scripts).

import { defineAo, type Ao } from "./ao";
import { parseGrid } from "./gridFinder";
import { aoMask, despike, fillElevation, gridForAo, type Grid } from "./grid";
import type { Scenario } from "./scenario";
import { chooseZoom, TerrariumDem, type TileFetcher } from "./terrarium";
import { analyzeTerrain, EXCLUDE_RADIUS_M, type PlannerSites, type TerrainResult } from "./terrainAnalysis";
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
  const terrain = analyzeTerrain(grid, mask, s.keyTerrain, (d, t) => progress?.("terrain", d, t), plannerSites(s, grid));
  return { ao, grid, mask, zoom, tilesFetched: dem.fetched, tilesMissing: dem.missing, despiked, terrain };
}

/** The planner's added and ruled-out key terrain, in the grid's UTM frame; unreadable grids are skipped. */
export function plannerSites(s: Scenario, grid: Grid): PlannerSites {
  const at = (g: string) => {
    try {
      const ll = parseGrid(g);
      const [x, y] = toUtm(ll[0], ll[1], grid.frame);
      return { x, y };
    } catch {
      return null;
    }
  };
  const ks = s.keyTerrainSites ?? { added: [], excluded: [] };
  return {
    added: ks.added.flatMap((a) => {
      const p = at(a.grid);
      return p ? [{ name: a.name || "Planner site", ...p }] : [];
    }),
    excluded: ks.excluded.flatMap((g) => {
      const p = at(g);
      return p ? [p] : [];
    }),
  };
}

export function pointLonLat(grid: Grid, x: number, y: number) {
  return fromUtm(x, y, grid.frame);
}

// ---------------------------------------------------------------------------------------------- comms (every band)

import { AIR_LINKS, HF_DAY, HF_NIGHT, analyzeNet, chainRetrans, radioById, radioForBand, setHfEnv, type NetResult, type NetStation, type RadioProfile, type RetransCandidate, type Side } from "./radio";
import { gnssSky, satcomMask } from "./sky";
import type { Band } from "./scenario";
import { toUtm } from "./geo";
import type { EwEntry, UnitEntry } from "./scenario";
import { bestSystem, ewById, ewEffect, nominateEnemySites, type EwAsset, type EwEffect, type Nomination } from "./ew";

function ewAssets(list: EwEntry[], side: Side, grid: Grid) {
  const assets: EwAsset[] = [];
  const placed: NonNullable<SideComms["ewPlaced"]> = [];
  list.forEach((e, index) => {
    let ll;
    try {
      ll = parseGrid(e.grid);
    } catch {
      return;
    }
    const [x, y] = toUtm(ll[0], ll[1], grid.frame);
    const system = ewById(e.system, side);
    const name = e.name || system.name.split(" (")[0];
    assets.push({ name, x, y, system });
    placed.push({ index, name, x, y, systemId: system.id });
  });
  return { assets, placed };
}

export interface SideComms {
  net: NetResult;
  /** Stations that could be placed (grid read); same order as the scenario's units with a readable grid. */
  placed: { index: number; name: string; x: number; y: number }[];
  retrans: (RetransCandidate & { step: number })[];
  band: Band;
  /** Field radio (ground bands) or terminal used, for the summary. */
  fieldName: string;
  /** SATCOM: look angle at the AO centre. GNSS: mean open sky. */
  sky?: { azDeg?: number; elDeg?: number; meanOpenPct?: number; satLon?: number | null };
  /** What the other side's jammers and DF do to this side's net. */
  ew?: EwEffect;
  /** The other side's EW sites that could be placed. */
  ewPlaced?: { index: number; name: string; x: number; y: number; systemId: string }[];
}

export interface CommsResult {
  friendly: SideComms;
  enemy: SideComms;
  /** Likely enemy CP, jammer and DF sites, when asked for. */
  nominations?: { list: Nomination[]; jammerId: string | null; dfId: string | null; note: string };
}

function stationsFor(units: UnitEntry[], _side: Side, grid: Grid, radioOf: (u: UnitEntry) => RadioProfile) {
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
    stations.push({ name: u.name || `Unit ${index + 1}`, x, y, radio: radioOf(u), retrans: !!u.retrans });
  });
  return { placed, stations };
}

/** Default field radio for a ground band and side. */
export function defaultField(band: "VHF" | "UHF" | "HF", side: Side): string {
  return radioForBand(undefined, band, side).id;
}

export function runComms(s: Scenario, p1: Pick<Phase1Result, "grid" | "mask" | "terrain" | "ao">, progress?: (side: Side, d: number, t: number) => void, opts: { nominate?: boolean } = {}): CommsResult {
  const k = s.keyTerrain.k;
  const band: Band = s.comms.band ?? "VHF";
  const grid = p1.grid;
  // Every screened hilltop, plus the highest points, so a chain can find a relay site that isn't top-ranked on its own.
  // The planner's own sites always count; ground the planner ruled out never does.
  const ruled = plannerSites(s, grid).excluded;
  const ok = (p: { x: number; y: number }) => !ruled.some((e) => Math.hypot(e.x - p.x, e.y - p.y) < EXCLUDE_RADIUS_M);
  const named = p1.terrain.screened.filter((c) => c.name);
  const candidates = [...named, ...p1.terrain.screened.filter((c) => !c.name).slice(0, 12)].map((c) => ({ x: c.x, y: c.y, z: c.z, id: c.id }));
  p1.terrain.highPoints.forEach((h, n) => {
    if (ok(h) && !candidates.some((c) => Math.hypot(c.x - h.x, c.y - h.y) < 2000)) candidates.push({ x: h.x, y: h.y, z: h.z, id: `H${n + 1}` });
  });
  const centre = { lat: (p1.ao.north + p1.ao.south) / 2, lon: (p1.ao.east + p1.ao.west) / 2 };

  const victim: Record<Side, { field: RadioProfile | null; stations: NetStation[] }> = { friendly: { field: null, stations: [] }, enemy: { field: null, stations: [] } };
  const one = (side: Side): SideComms => {
    const units = side === "friendly" ? s.friendlyUnits : s.enemyUnits;

    if (band === "SATCOM" || band === "GNSS") {
      const { placed, stations } = stationsFor(units, side, grid, (u) => radioById(u.radio, side));
      victim[side] = { field: null, stations };
      const satLon = s.comms.satLon?.[side] ?? null;
      const r =
        band === "SATCOM"
          ? satLon === null
            ? null
            : satcomMask(grid, p1.mask, centre, satLon)
          : gnssSky(grid, p1.mask);
      const margin = r?.margin ?? new Float32Array(grid.nx * grid.ny).fill(NaN);
      const net: NetResult = {
        side,
        margin,
        isolated: new Uint8Array(grid.nx * grid.ny),
        stations: stations.map((st) => {
          const [i, j] = grid.index(st.x, st.y);
          const m = margin[i * grid.nx + j];
          return { name: st.name, radioId: st.radio.id, retrans: st.retrans, onNet: m >= 0, via: "", linkDb: m, hops: 0, coverKm2: 0 };
        }),
        talkKm2: r?.usableKm2 ?? 0,
        talkPct: r?.usablePct ?? 0,
        deadKm2: r?.maskedKm2 ?? 0,
        deadPct: r?.maskedPct ?? 0,
        fieldRadioId: band,
      };
      progress?.(side, 1, 1);
      const sky = r && "azDeg" in r ? { azDeg: r.azDeg, elDeg: r.elDeg, satLon } : r && "meanOpenPct" in r ? { meanOpenPct: r.meanOpenPct } : { satLon };
      return { net, placed, retrans: [], band, fieldName: band === "SATCOM" ? "SATCOM terminal, antenna at 1.5 m" : "GNSS receiver at 2 m", sky };
    }

    if (band === "AIR") {
      const link = AIR_LINKS.find((r) => r.id === s.comms.airLink) ?? AIR_LINKS[0];
      const alt = Math.max(10, s.comms.airAltM ?? 300);
      const { placed, stations } = stationsFor(units, side, grid, () => link);
      const aircraft: RadioProfile = { ...link, id: `${link.id}@${alt}`, antennaM: alt, name: `Aircraft or UAS at ${alt} m above ground` };
      const net = analyzeNet(grid, p1.mask, side, stations, aircraft, k, (d, t) => progress?.(side, d, t), { allOnNet: true });
      victim[side] = { field: aircraft, stations };
      return { net, placed, retrans: [], band, fieldName: `${link.name}; aircraft at ${alt} m above ground` };
    }

    // Ground bands: VHF, UHF, HF. Each station keeps its radio class (manpack, vehicle, mast) on the chosen band.
    setHfEnv(s.comms.hfPeriod === "night" ? HF_NIGHT : HF_DAY);
    const hfFreq = s.comms.hfFreqMHz;
    const tune = (r: RadioProfile) => (r.band === "HF" && hfFreq ? { ...r, freqMHz: hfFreq } : r);
    const { placed, stations } = stationsFor(units, side, grid, (u) => tune(radioForBand(u.radio, band, side)));
    const fieldId = band === "VHF" ? (side === "friendly" ? s.comms.friendlyField : s.comms.enemyField) : (s.comms.fieldByBand?.[band]?.[side] ?? defaultField(band, side));
    const fieldBase = radioById(fieldId, side);
    const field = tune(fieldBase.band === band ? fieldBase : radioForBand(undefined, band, side));
    const net = analyzeNet(grid, p1.mask, side, stations, field, k, (d, t) => progress?.(side, d, t));
    victim[side] = { field, stations };
    const rtx = radioForBand(side === "friendly" ? "vhf-mast" : "r168-25ue-mast", band, side);
    const retrans = stations.length && band !== "HF" ? chainRetrans(grid, p1.mask, net, stations, candidates, rtx, field, k) : [];
    return { net, placed, retrans, band, fieldName: field.name };
  };
  const out: CommsResult = { friendly: one("friendly"), enemy: one("enemy") };

  // EW: each side's jammers and DF against the other side's net on this band.
  const ew = s.ew ?? { show: true, friendly: [], enemy: [] };
  for (const side of ["friendly", "enemy"] as const) {
    const other: Side = side === "friendly" ? "enemy" : "friendly";
    const { assets, placed } = ewAssets(ew[other], other, grid);
    const c = out[side];
    c.ewPlaced = placed;
    if (!assets.length || !c.placed.length) continue;
    const v = victim[side];
    c.ew = ewEffect(grid, p1.mask, band, side, c.net, v.field, v.stations, assets, k);
  }

  if (opts.nominate) {
    const jam = bestSystem("enemy", band, victim.friendly.field, "jam");
    const df = bestSystem("enemy", band, victim.friendly.field, "df");
    const sites = p1.terrain.screened.slice(0, 25).map((c) => ({ x: c.x, y: c.y, z: c.z, id: c.id, seenKm2: c.seenKm2 }));
    p1.terrain.highPoints.forEach((h, n) => {
      if (!sites.some((c) => Math.hypot(c.x - h.x, c.y - h.y) < 2000)) sites.push({ x: h.x, y: h.y, z: h.z, id: `H${n + 1}`, seenKm2: 0 });
    });
    const fr = victim.friendly.stations;
    const en = victim.enemy.stations;
    let note = "";
    let list: Nomination[] = [];
    if (!fr.length || !en.length) note = "Enter at least one friendly and one enemy station first: his side of the line is the ground nearer his stations than ours.";
    else {
      list = nominateEnemySites(grid, p1.mask, sites, fr, en, out.friendly.net, victim.friendly.field, band, jam ?? ewById("leer2", "enemy"), df ?? ewById("leer2", "enemy"), 5, 3, k);
      if (!jam) list = list.filter((n) => n.role !== "jammer");
      if (!df) list = list.filter((n) => n.role !== "df");
      if (!list.length) note = "No high ground on his side of the line is within reach of our stations.";
    }
    out.nominations = { list, jammerId: jam?.id ?? null, dfId: df?.id ?? null, note };
  }
  return out;
}
