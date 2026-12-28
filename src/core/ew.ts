// Electronic warfare: jammers and direction-finding (DF) sites on both sides, and where they deny or hear the other
// side's nets on the band being analysed.
//
// Jamming  A radio in a cell is jammed when the jammer's power there, J, beats the wanted signal, S, by the receiver's
//          tolerance: J - S >= J/S required. J = jammer ERP - basic loss (same terrain model as the band, from the
//          jammer's antenna to the radio), only inside the jammer's stated range and frequency span. S is the signal
//          from the best station on the net (signal = link margin + the level the receiver needs).
//          GNSS: J above the receiver's tolerance over the -130 dBm GPS signal. SATCOM: J, less the terminal's
//          off-axis rejection, above the satellite downlink.
// DF       A DF site hears a radio in a cell when that radio's transmission arrives above the site's sensitivity,
//          inside its stated range and span: where a student's radio would give itself away.
// Line of sight  Above HF, jamming and DF act only where the EW antenna has line of sight to the radio (the same
//          terrain test as key terrain): a ridge between them blocks both. On HF the sky wave reaches past ridges, so
//          no line-of-sight test is applied there.
//
// Enemy systems use ODIN WEG values (frequency span, stated range) via the planning cell's I12 library. Their power is
// not on the cards, so ERP is a planner value, labelled. Friendly systems are generic planner presets: Marine EW
// systems have no ODIN card.

import type { Grid } from "./grid";
import { coverage, eirpDbm, noiseDbm, type NetResult, type RadioProfile, type Side } from "./radio";
import { SEEN, viewshed } from "./viewshed";

export interface EwSystem {
  id: string;
  side: Side;
  name: string;
  jam: [number, number] | null;
  df: [number, number] | null;
  /** Also jams GNSS L1 / L2. */
  gnss: boolean;
  erpW: number;
  antennaM: number;
  /** Stated range (km): jamming and DF stop there. */
  rangeKm: number;
  dfSensDbm: number;
  source: string;
}

const ODIN_I12 = "ODIN Worldwide Equipment Guide (odin.t2com.army.mil, Distribution A), as compiled in the planning cell library";
const PLANNER = "Planner preset (generic; no public card). Replace only with publicly releasable values; nothing classified or CUI goes in this tool";

export const EW_SYSTEMS: EwSystem[] = [
  { id: "leer2", side: "enemy", name: "Leer-2 (85YA6 Tigr-M) jam and DF, 20 MHz–2.7 GHz", jam: [20, 2700], df: [20, 2700], gnss: false, erpW: 100, antennaM: 10, rangeKm: 40, dfSensDbm: -110, source: `${ODIN_I12}: 20 MHz–2.7 GHz, antenna range 6–40 km. DF over the same span, ERP 100 W and DF sensitivity are planner values` },
  { id: "r330zh", side: "enemy", name: "R-330Zh Zhitel, 100–2,000 MHz incl. GPS L1/L2", jam: [100, 2000], df: [100, 2000], gnss: true, erpW: 500, antennaM: 6, rangeKm: 25, dfSensDbm: -110, source: `${ODIN_I12}: jams GPS L1 and L2 and 1.5–1.9 GHz, 25 km. The 100–2,000 MHz span is an open-source estimate; ERP 500 W is a planner value` },
  { id: "jn1105a", side: "enemy", name: "JN-1105A portable intercept, DF and jam, 1.6–500 MHz", jam: [1.6, 500], df: [1.6, 500], gnss: false, erpW: 50, antennaM: 3, rangeKm: 20, dfSensDbm: -105, source: `${ODIN_I12}: 1.6–500 MHz intercept, DF and jam; range INA, so 20 km and 50 W are planner values` },
  { id: "jn1601", side: "enemy", name: "JN-1601 HF intercept and jam, 3–30 MHz", jam: [3, 30], df: [3, 30], gnss: false, erpW: 500, antennaM: 6, rangeKm: 150, dfSensDbm: -110, source: `${ODIN_I12}: 3–30 MHz intercept and jam; range INA, so 150 km and 500 W are planner values` },
  { id: "f-ground-jam", side: "friendly", name: "Ground comms jammer (generic), 20–500 MHz, 200 W", jam: [20, 500], df: null, gnss: false, erpW: 200, antennaM: 10, rangeKm: 30, dfSensDbm: -110, source: PLANNER },
  { id: "f-air-jam", side: "friendly", name: "Airborne comms jammer (generic), 20 MHz–2.5 GHz, 1 kW at 3,000 m", jam: [20, 2500], df: [20, 2500], gnss: false, erpW: 1000, antennaM: 3000, rangeKm: 200, dfSensDbm: -115, source: PLANNER },
  { id: "f-df", side: "friendly", name: "Ground intercept and DF team (generic), 2–2,000 MHz", jam: null, df: [2, 2000], gnss: false, erpW: 0, antennaM: 5, rangeKm: 30, dfSensDbm: -110, source: PLANNER },
];

export function ewById(id: string | undefined, side: Side): EwSystem {
  return EW_SYSTEMS.find((s) => s.id === id) ?? EW_SYSTEMS.find((s) => s.side === side)!;
}

/** Receiver tolerances and satellite levels (planner values, shown in the app). */
export const EW_LIMITS = {
  /** J/S at which a single-channel voice or data link is lost (dB). */
  jsReqDb: 0,
  /** GPS L1 C/A level at the ground (dBm) and a receiver's J/S tolerance (dB). */
  gnssSignalDbm: -130,
  gnssTolDb: 30,
  gnssMHz: 1575.42,
  /** UHF SATCOM downlink level at a manpack terminal (dBm) and its off-axis rejection (dB). */
  satDownDbm: -125,
  satOffAxisDb: 10,
  satDownMHz: { friendly: 255, enemy: 4000 },
};

export interface EwAsset {
  name: string;
  x: number;
  y: number;
  system: EwSystem;
}

export interface EwEffect {
  /** 1 where this side's radios are jammed (where they would otherwise work). */
  jammed: Uint8Array;
  /** 1 where this side's field radio would be heard by an opposing DF site. */
  heard: Uint8Array;
  jammedKm2: number;
  jammedPctOfTalk: number;
  heardKm2: number;
  /** Per station of the victim net: names of jammers that deny it at its own location, and DF sites that hear it. */
  stations: { name: string; jammedBy: string[]; heardBy: string[] }[];
  /** Systems that were in place but can't touch this band. */
  outOfBand: string[];
}

/** The frequency the victim uses on this band. */
export function bandFreq(band: string, side: Side, field: RadioProfile | null): number {
  if (band === "GNSS") return EW_LIMITS.gnssMHz;
  if (band === "SATCOM") return EW_LIMITS.satDownMHz[side];
  return field?.freqMHz ?? 50;
}

const inSpan = (span: [number, number] | null, f: number) => !!span && f >= span[0] && f <= span[1];

/**
 * What the opposing side's EW does to `net` (the victim side's coverage on this band).
 * `field` is the victim's field radio (null for SATCOM and GNSS, where the receiver is a terminal at 1.5–2 m).
 */
export function ewEffect(grid: Grid, ao: Uint8Array, band: string, victim: Side, net: NetResult, field: RadioProfile | null, stations: { name: string; x: number; y: number }[], opposing: EwAsset[], k = 4 / 3, coarse = 1): EwEffect {
  const N = grid.nx * grid.ny;
  const jammed = new Uint8Array(N);
  const heard = new Uint8Array(N);
  const f = bandFreq(band, victim, field);
  const rxH = field?.antennaM ?? (band === "SATCOM" ? 1.5 : 2);
  const rxG = field?.gainDbi ?? 0;
  const need = field ? noiseDbm(field.freqMHz, field.channelKHz * 1000, field.nfDb) + field.snrReqDb + field.fadeMarginDb : 0;
  const span = Math.hypot(grid.nx, grid.ny) * grid.cell;
  const outOfBand: string[] = [];
  // Each station's own link margin: to the station it joins through, or for net control its best link from another.
  const ns = net.stations;
  const linkOf = (n: number): number | null => {
    const r = ns[n];
    if (!r) return null;
    if (n > 0) return r.onNet && Number.isFinite(r.linkDb) ? r.linkDb : null;
    const ins = ns.filter((o, m) => m > 0 && o.onNet && o.via === r.name && Number.isFinite(o.linkDb)).map((o) => o.linkDb);
    return ins.length ? Math.max(...ins) : null;
  };
  const st = stations.map((s, n) => ({ name: s.name, jammedBy: [] as string[], heardBy: [] as string[], linkDb: linkOf(n), k: (() => { const [i, j] = grid.index(s.x, s.y); return i * grid.nx + j; })() }));
  for (const a of opposing) {
    const sys = a.system;
    const canJam = sys.jam && (inSpan(sys.jam, f) || (band === "GNSS" && sys.gnss));
    const canDf = band !== "GNSS" && inSpan(sys.df, f);
    if (!canJam && !canDf) {
      outOfBand.push(a.name);
      continue;
    }
    const rmax = Math.min(sys.rangeKm * 1000, span);
    // Above HF, a cell counts only if the EW antenna can see a radio there over the terrain.
    const los = f >= 30 ? viewshed(grid, a.x, a.y, sys.antennaM, rxH, rmax, k) : null;
    const inSight = (kk: number) => {
      if (!los) return true;
      const ii = Math.floor(kk / grid.nx) - los.i0;
      const jj = (kk % grid.nx) - los.j0;
      return ii >= 0 && jj >= 0 && ii < los.ni && jj < los.nj && los.vis[ii * los.nj + jj] === SEEN;
    };
    if (canJam) {
      const w = coverage(grid, a.x, a.y, sys.antennaM, rxH, f, eirpDbm(sys.erpW, 0) + rxG, rmax, k, coarse);
      for (let ii = 0; ii < w.ni; ii++) {
        for (let jj = 0; jj < w.nj; jj++) {
          const J = w.m[ii * w.nj + jj];
          if (!Number.isFinite(J)) continue;
          const kk = (w.i0 + ii) * grid.nx + (w.j0 + jj);
          const m = net.margin[kk];
          if (!ao[kk] || !(m >= 0)) continue; // nothing to jam where the net doesn't reach
          if (!inSight(kk)) continue;
          let hit: boolean;
          if (band === "GNSS") hit = J >= EW_LIMITS.gnssSignalDbm + EW_LIMITS.gnssTolDb;
          else if (band === "SATCOM") hit = J - EW_LIMITS.satOffAxisDb - EW_LIMITS.satDownDbm >= EW_LIMITS.jsReqDb;
          else hit = J - (m + need) >= EW_LIMITS.jsReqDb;
          if (hit) jammed[kk] = 1;
        }
      }
      // A station hears the net over its own link, not from its own transmitter: compare J there with that link.
      for (const s of st) {
        if (s.jammedBy.includes(a.name) || !inSight(s.k)) continue;
        const [i, j] = [Math.floor(s.k / grid.nx), s.k % grid.nx];
        const ii = i - w.i0;
        const jj = j - w.j0;
        if (ii < 0 || jj < 0 || ii >= w.ni || jj >= w.nj) continue;
        const J = w.m[ii * w.nj + jj];
        if (!Number.isFinite(J)) continue;
        let hit: boolean;
        if (band === "GNSS") hit = J >= EW_LIMITS.gnssSignalDbm + EW_LIMITS.gnssTolDb;
        else if (band === "SATCOM") hit = J - EW_LIMITS.satOffAxisDb - EW_LIMITS.satDownDbm >= EW_LIMITS.jsReqDb;
        else hit = s.linkDb !== null && J - (s.linkDb + need) >= EW_LIMITS.jsReqDb;
        if (hit) s.jammedBy.push(a.name);
      }
    }
    if (canDf && field) {
      // Reciprocal path: the victim's field radio transmitting from each cell, heard at the DF antenna.
      const w = coverage(grid, a.x, a.y, sys.antennaM, rxH, f, eirpDbm(field.powerW, field.gainDbi) - sys.dfSensDbm, rmax, k, coarse);
      for (let ii = 0; ii < w.ni; ii++) {
        for (let jj = 0; jj < w.nj; jj++) {
          const kk = (w.i0 + ii) * grid.nx + (w.j0 + jj);
          if (ao[kk] && w.m[ii * w.nj + jj] >= 0 && inSight(kk)) heard[kk] = 1;
        }
      }
      for (const s of st) {
        const ii = Math.floor(s.k / grid.nx) - w.i0;
        const jj = (s.k % grid.nx) - w.j0;
        if (ii >= 0 && jj >= 0 && ii < w.ni && jj < w.nj && w.m[ii * w.nj + jj] >= 0 && inSight(s.k) && !s.heardBy.includes(a.name)) s.heardBy.push(a.name);
      }
    }
  }
  let nj = 0;
  let nh = 0;
  let talk = 0;
  for (let kk = 0; kk < N; kk++) {
    if (!ao[kk]) continue;
    if (net.margin[kk] >= 0) talk++;
    if (jammed[kk]) nj++;
    if (heard[kk]) nh++;
  }
  const c = grid.cellKm2;
  return {
    jammed,
    heard,
    jammedKm2: nj * c,
    jammedPctOfTalk: talk ? (100 * nj) / talk : 0,
    heardKm2: nh * c,
    stations: st.map(({ name, jammedBy, heardBy }) => ({ name, jammedBy, heardBy })),
    outOfBand,
  };
}

// ---------------------------------------------------------------------------------------------- nomination

export interface Nomination {
  role: "cp" | "jammer" | "df";
  siteId: string;
  x: number;
  y: number;
  z: number;
  /** What the score means: AO km² denied (jammer), heard (DF) or seen from a 10 m mast (CP). */
  scoreKm2: number;
  nearestFriendlyKm: number;
  why: string;
}

/**
 * Likely enemy sites, templated on the terrain: high ground on the enemy's side of the line, no closer than
 * `standoffKm` to a friendly station, and for EW within the system's stated range of our stations. "His side" is the
 * ground nearer to an enemy station than to any friendly one, until the app has a drawn FLOT.
 */
export function nominateEnemySites(
  grid: Grid,
  ao: Uint8Array,
  candidates: { x: number; y: number; z: number; id: string; seenKm2?: number }[],
  friendly: { name: string; x: number; y: number }[],
  enemy: { name: string; x: number; y: number }[],
  friendlyNet: NetResult,
  friendlyField: RadioProfile | null,
  band: string,
  jammer: EwSystem,
  df: EwSystem,
  standoffKm = 5,
  top = 3,
  k = 4 / 3,
  coarse = 2,
): Nomination[] {
  if (!friendly.length || !enemy.length) return [];
  const d = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
  const near = (p: { x: number; y: number }, list: { x: number; y: number }[]) => Math.min(...list.map((q) => d(p, q)));
  const his = candidates.filter((c) => near(c, enemy) < near(c, friendly) && near(c, friendly) >= standoffKm * 1000);
  const out: Nomination[] = [];
  // CPs: the enemy side's best-seeing high ground.
  his
    .slice()
    .sort((a, b) => (b.seenKm2 ?? 0) - (a.seenKm2 ?? 0))
    .slice(0, top)
    .forEach((c) => out.push({ role: "cp", siteId: c.id, x: c.x, y: c.y, z: c.z, scoreKm2: c.seenKm2 ?? 0, nearestFriendlyKm: near(c, friendly) / 1000, why: "High ground on his side that sees the most of the AO" }));
  const rank = (sys: EwSystem, role: "jammer" | "df") => {
    const scored: Nomination[] = [];
    for (const c of his) {
      const nf = near(c, friendly);
      if (nf > sys.rangeKm * 1000) continue;
      const e = ewEffect(grid, ao, band, "friendly", friendlyNet, friendlyField, friendly, [{ name: c.id, x: c.x, y: c.y, system: sys }], k, coarse);
      const score = role === "jammer" ? e.jammedKm2 : e.heardKm2;
      if (score > 0) scored.push({ role, siteId: c.id, x: c.x, y: c.y, z: c.z, scoreKm2: score, nearestFriendlyKm: nf / 1000, why: role === "jammer" ? `Denies the most of our ${band} coverage from his side, within its ${sys.rangeKm} km range` : `Hears our ${band} radios over the most ground, within ${sys.rangeKm} km` });
    }
    return scored.sort((a, b) => b.scoreKm2 - a.scoreKm2).slice(0, top);
  };
  out.push(...rank(jammer, "jammer"), ...rank(df, "df"));
  return out;
}

/** The enemy system best suited to jam (or DF) this band: covers its frequency, longest stated range. */
export function bestSystem(side: Side, band: string, victimField: RadioProfile | null, role: "jam" | "df"): EwSystem | null {
  const f = bandFreq(band, side === "enemy" ? "friendly" : "enemy", victimField);
  const ok = EW_SYSTEMS.filter((s) => s.side === side && (role === "jam" ? s.jam && (inSpan(s.jam, f) || (band === "GNSS" && s.gnss)) : band !== "GNSS" && inSpan(s.df, f)));
  if (band === "GNSS" && role === "jam") ok.sort((a, b) => Number(b.gnss) - Number(a.gnss));
  else ok.sort((a, b) => b.rangeKm - a.rangeKm);
  return ok[0] ?? null;
}
