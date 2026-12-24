// VHF and UHF line-of-sight link model and net coverage from the units the student places.
//
// Basic loss = max(free space, plane earth) + terrain diffraction in excess of the smooth-earth path, the same model the
// planning cell's earlier tool used:
//   free space    ITU-R P.525   L = 32.44 + 20 log d(km) + 20 log f(MHz)
//   plane earth   two-ray       L = 40 log d(m) - 20 log h1 - 20 log h2, with h the antenna's height above the average
//                 terrain along the path (never less than the antenna itself), so a radio on a hill gets its height
//   knife edge    ITU-R P.526   J(v) = 6.9 + 20 log(sqrt((v - 0.1)^2 + 1) + v - 0.1) for v > -0.78, principal edge
//   noise         ITU-R P.372   man-made noise Fam = c - d log f(MHz), rural c = 67.2, d = 27.7
// A ridge between two radios raises v and so the loss: a net can't talk over it until a retrans or a unit sits where
// both sides can reach it.

import type { Grid } from "./grid";
import { EARTH_R } from "./viewshed";

export type Side = "friendly" | "enemy";

export interface RadioProfile {
  id: string;
  side: Side | "both";
  name: string;
  band: "VHF" | "UHF";
  freqMHz: number;
  powerW: number;
  gainDbi: number;
  antennaM: number;
  channelKHz: number;
  snrReqDb: number;
  fadeMarginDb: number;
  nfDb: number;
  maxRangeKm: number;
  source: string;
}

const PLANNER = "Planning cell ems_mcoo preset (planner value; replace with EDL or CEOI values)";
const ODIN_I12 = "ODIN WEG card via planning cell I12 ODIN Enemy Frequency Bands, pulled 28 OCT 26";

/** Built-in profiles. Friendly values are generic planner presets; enemy values are from public ODIN cards. */
export const RADIOS: RadioProfile[] = [
  { id: "vhf-manpack", side: "friendly", name: "VHF manpack, 5 W, whip at 2 m", band: "VHF", freqMHz: 50, powerW: 5, gainDbi: 0, antennaM: 2, channelKHz: 25, snrReqDb: 10, fadeMarginDb: 6, nfDb: 10, maxRangeKm: 40, source: PLANNER },
  { id: "vhf-vehicle", side: "friendly", name: "VHF vehicle, 50 W, whip at 3 m", band: "VHF", freqMHz: 50, powerW: 50, gainDbi: 0, antennaM: 3, channelKHz: 25, snrReqDb: 10, fadeMarginDb: 6, nfDb: 10, maxRangeKm: 40, source: PLANNER },
  { id: "vhf-mast", side: "friendly", name: "VHF CP or retrans, 50 W, OE-254 class mast at 10 m", band: "VHF", freqMHz: 50, powerW: 50, gainDbi: 2, antennaM: 10, channelKHz: 25, snrReqDb: 10, fadeMarginDb: 6, nfDb: 10, maxRangeKm: 40, source: PLANNER },
  { id: "r168-5un", side: "enemy", name: "R-168-5UN(1)E VHF manpack, 8 W, 30–88 MHz", band: "VHF", freqMHz: 50, powerW: 8, gainDbi: 0, antennaM: 2, channelKHz: 25, snrReqDb: 10, fadeMarginDb: 6, nfDb: 10, maxRangeKm: 40, source: `${ODIN_I12}: 1–8 W, 30–87.975 MHz, 10–12 km` },
  { id: "r168-25ue", side: "enemy", name: "R-168-25UE VHF vehicle, 40 W, 30–108 MHz", band: "VHF", freqMHz: 50, powerW: 40, gainDbi: 0, antennaM: 3, channelKHz: 25, snrReqDb: 10, fadeMarginDb: 6, nfDb: 10, maxRangeKm: 40, source: `${ODIN_I12}: up to 40 W, 30–107.975 MHz, 20–40 km` },
  { id: "r168-25ue-mast", side: "enemy", name: "R-168-25UE on a 10 m mast (CP or retrans), 40 W", band: "VHF", freqMHz: 50, powerW: 40, gainDbi: 2, antennaM: 10, channelKHz: 25, snrReqDb: 10, fadeMarginDb: 6, nfDb: 10, maxRangeKm: 40, source: `${ODIN_I12} (retrans capable); mast height is a planner value` },
];

export function radioById(id: string | undefined, side: Side): RadioProfile {
  return RADIOS.find((r) => r.id === id) ?? RADIOS.find((r) => r.side === side && r.antennaM === 2)!;
}

export function fsplDb(dM: number, fMHz: number) {
  return 32.44 + 20 * Math.log10(Math.max(dM, 1) / 1000) + 20 * Math.log10(fMHz);
}
export function planeEarthDb(dM: number, h1: number, h2: number) {
  return 40 * Math.log10(Math.max(dM, 1)) - 20 * Math.log10(Math.max(h1, 0.5)) - 20 * Math.log10(Math.max(h2, 0.5));
}
export function knifeEdgeDb(v: number) {
  return v > -0.78 ? 6.9 + 20 * Math.log10(Math.sqrt((v - 0.1) ** 2 + 1) + v - 0.1) : 0;
}
export function noiseDbm(fMHz: number, bwHz: number, nfDb: number) {
  const fa = 67.2 - 27.7 * Math.log10(Math.min(Math.max(fMHz, 0.3), 250));
  return -174 + 10 * Math.log10(bwHz) + 10 * Math.log10(10 ** (fa / 10) + 10 ** (nfDb / 10) - 1);
}
export function eirpDbm(powerW: number, gainDbi: number) {
  return 10 * Math.log10(powerW * 1000) + gainDbi;
}

/** Margin (dB) a two-way link has over the loss it can tolerate. Both ends must hear each other, so the weaker end sets it. */
export function linkBudgetDb(a: RadioProfile, b: RadioProfile): number {
  const eirp = Math.min(eirpDbm(a.powerW, a.gainDbi) + b.gainDbi, eirpDbm(b.powerW, b.gainDbi) + a.gainDbi);
  const need = noiseDbm(a.freqMHz, a.channelKHz * 1000, Math.max(a.nfDb, b.nfDb)) + Math.max(a.snrReqDb, b.snrReqDb) + Math.max(a.fadeMarginDb, b.fadeMarginDb);
  return eirp - need;
}

export function basicLossDb(dM: number, fMHz: number, ht: number, hr: number, u: number, us: number) {
  const sl = Math.sqrt(299792458 / (fMHz * 1e6));
  const diff = Math.max(knifeEdgeDb(u / sl) - knifeEdgeDb(us / sl), 0);
  return Math.max(fsplDb(dM, fMHz), planeEarthDb(dM, ht, hr)) + diff;
}

export interface MarginWindow {
  /** Link margin (dB) per cell in the window; NaN beyond range. */
  m: Float32Array;
  i0: number;
  j0: number;
  ni: number;
  nj: number;
}

/**
 * Margin from a station at (cx, cy) to a radio at `hr` m in every cell within `rmax`, given the allowed loss `budgetDb`.
 * Rays are cast every cell width; on each ray the principal-edge parameter u is found for every target distance.
 */
export function coverage(grid: Grid, cx: number, cy: number, ht: number, hr: number, fMHz: number, budgetDb: number, rmax: number, k = 4 / 3): MarginWindow {
  const step = grid.cell;
  const n = Math.floor(rmax / step) + 2;
  const nr = Math.min(4096, Math.max(72, Math.ceil((2 * Math.PI * rmax) / step)));
  const kR2 = 2 * k * EARTH_R;
  const z0 = grid.sample(cx, cy);
  const zt = z0 + ht;
  // Smooth-earth u for each target distance (antenna heights over a bald curved earth).
  const us = new Float64Array(n).fill(-Infinity);
  for (let s = 2; s < n; s++) {
    const D = s * step;
    let best = -Infinity;
    for (let i = 1; i < s; i++) {
      const d = i * step;
      const h = (d * (D - d)) / kR2 - (ht + ((hr - ht) * d) / D);
      const u = h * Math.sqrt((2 * D) / (d * (D - d)));
      if (u > best) best = u;
    }
    us[s] = best;
  }
  const rays = new Float32Array(nr * n);
  const zr = new Float64Array(n);
  for (let r = 0; r < nr; r++) {
    const a = (r * 2 * Math.PI) / nr;
    const sa = Math.sin(a);
    const ca = Math.cos(a);
    for (let s = 0; s < n; s++) zr[s] = s === 0 ? z0 : grid.sample(cx + sa * s * step, cy + ca * s * step);
    rays[r * n] = budgetDb - basicLossDb(1, fMHz, ht, hr, -Infinity, -Infinity);
    let zsum = z0;
    for (let s = 1; s < n; s++) {
      const D = s * step;
      const ze = zr[s] + hr;
      zsum += zr[s];
      const zavg = zsum / (s + 1);
      let u = -Infinity;
      // Beyond 100 samples, test every other (or every third...) intermediate point: the principal edge is a ridge
      // wider than that spacing, and it keeps long rays affordable.
      const stride = Math.max(1, Math.floor(s / 100));
      for (let i = 1; i < s; i += stride) {
        const d = i * step;
        const h = zr[i] + (d * (D - d)) / kR2 - (zt + ((ze - zt) * d) / D);
        const uu = h * Math.sqrt((2 * D) / (d * (D - d)));
        if (uu > u) u = uu;
      }
      rays[r * n + s] = budgetDb - basicLossDb(D, fMHz, Math.max(ht, zt - zavg), Math.max(hr, ze - zavg), u, us[s]);
    }
  }
  const [ic, jc] = grid.index(cx, cy);
  const w = Math.ceil(rmax / step) + 1;
  const i0 = Math.max(0, ic - w);
  const j0 = Math.max(0, jc - w);
  const i1 = Math.min(grid.ny - 1, ic + w);
  const j1 = Math.min(grid.nx - 1, jc + w);
  const ni = i1 - i0 + 1;
  const nj = j1 - j0 + 1;
  const m = new Float32Array(ni * nj).fill(NaN);
  const dA = (2 * Math.PI) / nr;
  for (let i = i0; i <= i1; i++) {
    const dy = grid.y(i) - cy;
    for (let j = j0; j <= j1; j++) {
      const dx = grid.x(j) - cx;
      const R = Math.hypot(dx, dy);
      if (R > rmax) continue;
      let th = Math.atan2(dx, dy);
      if (th < 0) th += 2 * Math.PI;
      const sj = Math.round(R / step);
      if (sj >= n) continue;
      m[(i - i0) * nj + (j - j0)] = rays[(Math.round(th / dA) % nr) * n + sj];
    }
  }
  return { m, i0, j0, ni, nj };
}

/** Margin (dB) of the point-to-point link a -> b over the terrain profile between them. */
export function linkMarginDb(grid: Grid, a: { x: number; y: number }, ha: number, b: { x: number; y: number }, hb: number, fMHz: number, budgetDb: number, k = 4 / 3): number {
  const D = Math.hypot(b.x - a.x, b.y - a.y);
  if (D < 1) return budgetDb - basicLossDb(1, fMHz, ha, hb, -Infinity, -Infinity);
  const kR2 = 2 * k * EARTH_R;
  const zt = grid.sample(a.x, a.y) + ha;
  const ze = grid.sample(b.x, b.y) + hb;
  const n = Math.max(2, Math.ceil(D / (grid.cell / 2)));
  let u = -Infinity;
  let us = -Infinity;
  let zsum = zt - ha + (ze - hb);
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const d = t * D;
    const bulge = (d * (D - d)) / kR2;
    const sc = Math.sqrt((2 * D) / (d * (D - d)));
    const zg = grid.sample(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
    zsum += zg;
    u = Math.max(u, (zg + bulge - (zt + (ze - zt) * t)) * sc);
    us = Math.max(us, (bulge - (ha + (hb - ha) * t)) * sc);
  }
  const zavg = zsum / (n + 1);
  return budgetDb - basicLossDb(D, fMHz, Math.max(ha, zt - zavg), Math.max(hb, ze - zavg), u, us);
}

// ---------------------------------------------------------------------------------------------- nets

export interface NetStation {
  name: string;
  x: number;
  y: number;
  radio: RadioProfile;
  retrans: boolean;
}

export interface StationResult {
  name: string;
  radioId: string;
  retrans: boolean;
  /** True when a chain of links reaches net control (station 0). */
  onNet: boolean;
  /** Name of the station it links through toward net control ("" for net control itself). */
  via: string;
  /** Margin of that link (dB); NaN for net control or when off the net. */
  linkDb: number;
  hops: number;
  /** AO area (km²) a radio in the field can talk to this station from. */
  coverKm2: number;
}

export interface NetResult {
  side: Side;
  /** Best margin (dB) per cell from any station on the net; NaN where none reaches. */
  margin: Float32Array;
  /** 1 where an off-net station alone reaches (it can talk locally but not to net control). */
  isolated: Uint8Array;
  stations: StationResult[];
  talkKm2: number;
  talkPct: number;
  deadKm2: number;
  deadPct: number;
  fieldRadioId: string;
}

export function stationCoverage(grid: Grid, st: NetStation, field: RadioProfile, k: number): MarginWindow {
  const budget = linkBudgetDb(st.radio, field);
  return coverage(grid, st.x, st.y, st.radio.antennaM, field.antennaM, st.radio.freqMHz, budget, Math.min(st.radio.maxRangeKm, field.maxRangeKm) * 1000, k);
}

/**
 * Net coverage. Station 0 is net control. Stations join the net when a chain of links with margin >= 0 reaches net
 * control (a retrans relays like any station). A field radio at `field.antennaM` in a cell can talk on the net if any
 * on-net station reaches that cell with margin >= 0.
 */
export function analyzeNet(grid: Grid, ao: Uint8Array, side: Side, stations: NetStation[], field: RadioProfile, k = 4 / 3, onProgress?: (d: number, t: number) => void): NetResult {
  const N = stations.length;
  const { nx } = grid;
  const margin = new Float32Array(grid.nx * grid.ny).fill(NaN);
  const isolated = new Uint8Array(grid.nx * grid.ny);
  const res: StationResult[] = stations.map((s) => ({ name: s.name, radioId: s.radio.id, retrans: s.retrans, onNet: false, via: "", linkDb: NaN, hops: Infinity, coverKm2: 0 }));
  if (N === 0) return finish();
  // Links between every pair of stations.
  const L: number[][] = Array.from({ length: N }, () => new Array(N).fill(-Infinity));
  for (let a = 0; a < N; a++) {
    for (let b = a + 1; b < N; b++) {
      const A = stations[a];
      const B = stations[b];
      const m = linkMarginDb(grid, A, A.radio.antennaM, B, B.radio.antennaM, A.radio.freqMHz, linkBudgetDb(A.radio, B.radio), k);
      const inRange = Math.hypot(A.x - B.x, A.y - B.y) <= Math.min(A.radio.maxRangeKm, B.radio.maxRangeKm) * 1000;
      L[a][b] = L[b][a] = inRange ? m : -Infinity;
    }
  }
  // Fewest hops to net control, then the strongest link.
  res[0].onNet = true;
  res[0].hops = 0;
  const queue = [0];
  while (queue.length) {
    const a = queue.shift()!;
    for (let b = 0; b < N; b++) {
      if (b === a || L[a][b] < 0) continue;
      const better = res[b].hops > res[a].hops + 1 || (res[b].hops === res[a].hops + 1 && L[a][b] > res[b].linkDb);
      if (!res[b].onNet || better) {
        const first = !res[b].onNet;
        res[b].onNet = true;
        res[b].hops = res[a].hops + 1;
        res[b].via = stations[a].name;
        res[b].linkDb = L[a][b];
        if (first) queue.push(b);
      }
    }
  }
  stations.forEach((st, n) => {
    const w = stationCoverage(grid, st, field, k);
    let c = 0;
    for (let a = 0; a < w.ni; a++) {
      for (let b = 0; b < w.nj; b++) {
        const v = w.m[a * w.nj + b];
        if (!(v >= 0)) continue;
        const kk = (w.i0 + a) * nx + (w.j0 + b);
        if (ao[kk]) c++;
        if (res[n].onNet) {
          if (!(margin[kk] >= v)) margin[kk] = v;
        } else isolated[kk] = 1;
      }
    }
    res[n].coverKm2 = c * grid.cellKm2;
    onProgress?.(n + 1, N);
  });
  return finish();

  function finish(): NetResult {
    let talk = 0;
    let nAo = 0;
    for (let kk = 0; kk < margin.length; kk++) {
      if (!ao[kk]) continue;
      nAo++;
      if (margin[kk] >= 0) talk++;
    }
    for (let kk = 0; kk < margin.length; kk++) if (margin[kk] >= 0) isolated[kk] = 0;
    const cell = grid.cellKm2;
    return {
      side,
      margin,
      isolated,
      stations: res,
      talkKm2: talk * cell,
      talkPct: nAo ? (100 * talk) / nAo : 0,
      deadKm2: (nAo - talk) * cell,
      deadPct: nAo ? (100 * (nAo - talk)) / nAo : 0,
      fieldRadioId: field.id,
    };
  }
}

export interface RetransCandidate {
  x: number;
  y: number;
  z: number;
  siteId: string;
  /** New AO area (km²) the net could talk in with a retrans here. */
  gainKm2: number;
  /** Margin (dB) of its link to the best on-net station, and which one. */
  linkDb: number;
  linksTo: string;
}

/**
 * Rank candidate retrans sites (screened key terrain) by the AO area they add to the net. A candidate must close a
 * link with margin >= 0 to a station already on the net.
 */
export function recommendRetrans(grid: Grid, ao: Uint8Array, net: NetResult, stations: NetStation[], candidates: { x: number; y: number; z: number; id: string }[], rtx: RadioProfile, field: RadioProfile, k = 4 / 3, top = 3): RetransCandidate[] {
  const out: RetransCandidate[] = [];
  const onNet = stations.filter((_, n) => net.stations[n].onNet);
  for (const c of candidates) {
    let best = -Infinity;
    let to = "";
    for (const s of onNet) {
      const m = linkMarginDb(grid, c, rtx.antennaM, s, s.radio.antennaM, rtx.freqMHz, linkBudgetDb(rtx, s.radio), k);
      if (m > best && Math.hypot(c.x - s.x, c.y - s.y) <= Math.min(rtx.maxRangeKm, s.radio.maxRangeKm) * 1000) {
        best = m;
        to = s.name;
      }
    }
    if (!(best >= 0)) continue;
    const w = coverage(grid, c.x, c.y, rtx.antennaM, field.antennaM, rtx.freqMHz, linkBudgetDb(rtx, field), Math.min(rtx.maxRangeKm, field.maxRangeKm) * 1000, k);
    let gain = 0;
    for (let a = 0; a < w.ni; a++) {
      for (let b = 0; b < w.nj; b++) {
        if (!(w.m[a * w.nj + b] >= 0)) continue;
        const kk = (w.i0 + a) * grid.nx + (w.j0 + b);
        if (ao[kk] && !(net.margin[kk] >= 0)) gain++;
      }
    }
    if (gain > 0) out.push({ x: c.x, y: c.y, z: c.z, siteId: c.id, gainKm2: gain * grid.cellKm2, linkDb: best, linksTo: to });
  }
  return out.sort((a, b) => b.gainKm2 - a.gainKm2).slice(0, top);
}

/**
 * A retrans plan of up to `maxSteps` sites, chosen one at a time: each step takes the candidate that links to the
 * net as it stands (including retrans already chosen) and adds the most AO coverage. Step 2 can link through step 1,
 * so a chain can carry the net over two ridges. Stops when no candidate links or adds at least `minGainKm2`.
 */
export function chainRetrans(grid: Grid, ao: Uint8Array, net: NetResult, stations: NetStation[], candidates: { x: number; y: number; z: number; id: string }[], rtx: RadioProfile, field: RadioProfile, k = 4 / 3, maxSteps = 3, minGainKm2 = 5): (RetransCandidate & { step: number })[] {
  const covered = new Uint8Array(grid.nx * grid.ny);
  for (let i = 0; i < covered.length; i++) covered[i] = ao[i] && net.margin[i] >= 0 ? 1 : 0;
  const linkable: { name: string; x: number; y: number; radio: RadioProfile }[] = stations.filter((_, n) => net.stations[n].onNet).map((s) => ({ name: s.name, x: s.x, y: s.y, radio: s.radio }));
  const windows = new Map<string, MarginWindow>();
  const used = new Set<string>();
  const out: (RetransCandidate & { step: number })[] = [];
  const rangeM = (a: RadioProfile, b: RadioProfile) => Math.min(a.maxRangeKm, b.maxRangeKm) * 1000;
  for (let step = 1; step <= maxSteps; step++) {
    let best: (RetransCandidate & { step: number }) | null = null;
    let bestWin: MarginWindow | null = null;
    for (const c of candidates) {
      if (used.has(c.id)) continue;
      let link = -Infinity;
      let to = "";
      for (const s of linkable) {
        if (Math.hypot(c.x - s.x, c.y - s.y) > rangeM(rtx, s.radio)) continue;
        const m = linkMarginDb(grid, c, rtx.antennaM, s, s.radio.antennaM, rtx.freqMHz, linkBudgetDb(rtx, s.radio), k);
        if (m > link) [link, to] = [m, s.name];
      }
      if (!(link >= 0)) continue;
      let w = windows.get(c.id);
      if (!w) {
        w = coverage(grid, c.x, c.y, rtx.antennaM, field.antennaM, rtx.freqMHz, linkBudgetDb(rtx, field), rangeM(rtx, field), k);
        windows.set(c.id, w);
      }
      let gain = 0;
      for (let a = 0; a < w.ni; a++) {
        const row = (w.i0 + a) * grid.nx + w.j0;
        for (let b = 0; b < w.nj; b++) if (w.m[a * w.nj + b] >= 0 && ao[row + b] && !covered[row + b]) gain++;
      }
      const km2 = gain * grid.cellKm2;
      if (km2 >= minGainKm2 && (!best || km2 > best.gainKm2)) {
        best = { x: c.x, y: c.y, z: c.z, siteId: c.id, gainKm2: km2, linkDb: link, linksTo: to, step };
        bestWin = w;
      }
    }
    if (!best || !bestWin) break;
    out.push(best);
    used.add(best.siteId);
    // Nearby candidates (same hilltop) would add nearly nothing now; the gain test drops them on its own.
    const w = bestWin;
    for (let a = 0; a < w.ni; a++) {
      const row = (w.i0 + a) * grid.nx + w.j0;
      for (let b = 0; b < w.nj; b++) if (w.m[a * w.nj + b] >= 0 && ao[row + b]) covered[row + b] = 1;
    }
    linkable.push({ name: `RTX at ${best.siteId}`, x: best.x, y: best.y, radio: rtx });
  }
  return out;
}
