// Step 2 and 3: terrain analysis and EMS key terrain.
// High points and low points, dead zones, and key terrain ranked by how much of the AO a mast there can see.

import type { Grid } from "./grid";
import { SEEN, seenKm2, viewshed } from "./viewshed";

export interface TerrainPoint {
  x: number;
  y: number;
  z: number;
  /** Height above (peak) or depth below (low) the lowest / highest point within the window (m). */
  reliefM: number;
}

/** Square sliding-window max or min, half-width w cells, by two separable passes. */
export function windowExtreme(src: Float32Array, nx: number, ny: number, w: number, mode: "max" | "min", fill: number): Float32Array {
  const pick = mode === "max" ? Math.max : Math.min;
  const tmp = new Float32Array(nx * ny);
  const out = new Float32Array(nx * ny);
  for (let i = 0; i < ny; i++) {
    const r = i * nx;
    for (let j = 0; j < nx; j++) {
      let v = fill;
      const a = Math.max(0, j - w);
      const b = Math.min(nx - 1, j + w);
      for (let k = a; k <= b; k++) v = pick(v, src[r + k]);
      tmp[r + j] = v;
    }
  }
  for (let j = 0; j < nx; j++) {
    for (let i = 0; i < ny; i++) {
      let v = fill;
      const a = Math.max(0, i - w);
      const b = Math.min(ny - 1, i + w);
      for (let k = a; k <= b; k++) v = pick(v, tmp[k * nx + j]);
      out[i * nx + j] = v;
    }
  }
  return out;
}

/**
 * Local high points: the highest cell within `windowM`, standing at least `minReliefM` above the lowest cell there,
 * inside `mask`, at least `minSepM` apart; highest first. The relief test drops flat ground.
 */
export function localPeaks(grid: Grid, mask: Uint8Array, windowM = 2500, pool = 25, minSepM = 4000, minReliefM = 30): TerrainPoint[] {
  const { nx, ny, Z } = grid;
  const w = Math.max(1, Math.round(windowM / grid.cell));
  const Zm = new Float32Array(Z.length);
  for (let k = 0; k < Z.length; k++) Zm[k] = mask[k] ? Z[k] : -1e9;
  const mx = windowExtreme(Zm, nx, ny, w, "max", -1e9);
  const mn = windowExtreme(Z, nx, ny, w, "min", 1e9);
  const idx: number[] = [];
  for (let k = 0; k < Z.length; k++) if (mask[k] && Zm[k] >= mx[k] && Z[k] - mn[k] >= minReliefM) idx.push(k);
  idx.sort((a, b) => Z[b] - Z[a]);
  return pickSpaced(grid, idx, pool, minSepM, (k) => Z[k] - mn[k]);
}

/** Local low points (valleys, basins) on land: the mirror of localPeaks. Water at 0 m is left out. */
export function localLows(grid: Grid, mask: Uint8Array, windowM = 2500, pool = 15, minSepM = 4000, minReliefM = 30): TerrainPoint[] {
  const { nx, ny, Z } = grid;
  const w = Math.max(1, Math.round(windowM / grid.cell));
  const Zm = new Float32Array(Z.length);
  for (let k = 0; k < Z.length; k++) Zm[k] = mask[k] && Z[k] > 0.5 ? Z[k] : 1e9;
  const mn = windowExtreme(Zm, nx, ny, w, "min", 1e9);
  const mx = windowExtreme(Z, nx, ny, w, "max", -1e9);
  const idx: number[] = [];
  for (let k = 0; k < Z.length; k++) if (Zm[k] < 1e9 && Zm[k] <= mn[k] && mx[k] - Z[k] >= minReliefM) idx.push(k);
  idx.sort((a, b) => mx[b] - Z[b] - (mx[a] - Z[a]));
  return pickSpaced(grid, idx, pool, minSepM, (k) => mx[k] - Z[k]);
}

function pickSpaced(grid: Grid, idx: number[], pool: number, minSepM: number, relief: (k: number) => number): TerrainPoint[] {
  const out: TerrainPoint[] = [];
  for (const k of idx) {
    const i = Math.floor(k / grid.nx);
    const j = k % grid.nx;
    const x = grid.x(j);
    const y = grid.y(i);
    if (out.every((p) => Math.hypot(x - p.x, y - p.y) >= minSepM)) out.push({ x, y, z: grid.Z[k], reliefM: relief(k) });
    if (out.length >= pool) break;
  }
  return out;
}

/**
 * Dead zones: masked ground, such as draws, valleys and the foot of steep slopes, where a radio at `hrM` has its
 * horizon raised above `angleDeg` in at least `fraction` of `dirs` directions within `radiusM`. A radio there can only
 * talk out along the few low-horizon directions left. Flat open ground and hilltops are never masked.
 */
export function maskedGround(grid: Grid, hrM = 2, radiusM = 5000, dirs = 16, angleDeg = 1.0, fraction = 0.75, k = 4 / 3): Uint8Array {
  const { nx, ny, Z } = grid;
  const steps = Math.max(2, Math.round(radiusM / grid.cell));
  const tanLim = Math.tan((angleDeg * Math.PI) / 180);
  const kR2 = 2 * k * 6371000;
  const need = Math.ceil(fraction * dirs);
  const sx: number[] = [];
  const sy: number[] = [];
  for (let d = 0; d < dirs; d++) {
    sx.push(Math.sin((2 * Math.PI * d) / dirs));
    sy.push(Math.cos((2 * Math.PI * d) / dirs));
  }
  const out = new Uint8Array(nx * ny);
  for (let i = 0; i < ny; i++) {
    for (let j = 0; j < nx; j++) {
      const z0 = Z[i * nx + j] + hrM;
      let blocked = 0;
      for (let d = 0; d < dirs && blocked + (dirs - d) >= need; d++) {
        for (let s = 1; s <= steps; s++) {
          const r = s * grid.cell;
          const jj = Math.round(j + sx[d] * s);
          const ii = Math.round(i + sy[d] * s);
          if (ii < 0 || jj < 0 || ii >= ny || jj >= nx) break;
          if ((Z[ii * nx + jj] - (r * r) / kR2 - z0) / r > tanLim) {
            blocked++;
            break;
          }
        }
      }
      if (blocked >= need) out[i * nx + j] = 1;
    }
  }
  return out;
}

/** Horizon angle above which a direction counts as blocked for dead zones (degrees). */
export const DEAD_ZONE_ANGLE_DEG = 1.5;

export interface KeyTerrainSettings {
  count: number;
  pool: number;
  mastM: number;
  rxM: number;
  rangeKm: number;
  k: number;
}

export const DEFAULT_KEY_TERRAIN: KeyTerrainSettings = { count: 8, pool: 25, mastM: 10, rxM: 2, rangeKm: 30, k: 4 / 3 };

export interface KeyTerrainSite extends TerrainPoint {
  id: string;
  seenKm2: number;
  seenPct: number;
  inAo: boolean;
}

export interface TerrainResult {
  zMin: number;
  zMax: number;
  zMeanAo: number;
  waterPctAo: number;
  aoCellsKm2: number;
  highPoints: TerrainPoint[];
  lowPoints: TerrainPoint[];
  keyTerrain: KeyTerrainSite[];
  /** Every screened peak, ranked, for students who want to look past the top sites. */
  screened: KeyTerrainSite[];
  /** Per cell: how many screened high points see it (capped at 255). */
  coverage: Uint8Array;
  /** AO area that no screened high point sees (km², % of AO). */
  uncoveredKm2: number;
  uncoveredPct: number;
  /** Per cell: 1 where the ground is masked (a dead zone), see maskedGround. */
  dead: Uint8Array;
  deadZoneKm2: number;
  deadZonePct: number;
}

/**
 * Screen the AO's high ground. Each candidate peak gets a viewshed from a mast of `mastM` to receivers at `rxM`
 * out to `rangeKm`; peaks are ranked by the AO area they see. Dead zones are AO cells no screened peak can see.
 */
export function analyzeTerrain(grid: Grid, ao: Uint8Array, s: KeyTerrainSettings, onProgress?: (done: number, total: number) => void): TerrainResult {
  const { nx, ny, Z } = grid;
  let zMin = Infinity;
  let zMax = -Infinity;
  let sum = 0;
  let nAo = 0;
  let water = 0;
  for (let k = 0; k < Z.length; k++) {
    if (Z[k] < zMin) zMin = Z[k];
    if (Z[k] > zMax) zMax = Z[k];
    if (ao[k]) {
      sum += Z[k];
      nAo++;
      if (Z[k] <= 0.5) water++;
    }
  }
  // Screen the whole grid except a 2 km strip at its edge, as the earlier tool did: high ground just outside the
  // AO boundary can still cover it.
  const e = Math.max(1, Math.floor(2000 / grid.cell));
  const inner = new Uint8Array(Z.length);
  for (let i = e; i < ny - e; i++) for (let j = e; j < nx - e; j++) inner[i * nx + j] = 1;
  const peaks = localPeaks(grid, inner, 2500, s.pool, 4000, 30);
  const coverage = new Uint8Array(Z.length);
  const screened: KeyTerrainSite[] = [];
  peaks.forEach((p, n) => {
    const v = viewshed(grid, p.x, p.y, s.mastM, s.rxM, s.rangeKm * 1000, s.k);
    for (let a = 0; a < v.ni; a++) {
      for (let b = 0; b < v.nj; b++) {
        if (v.vis[a * v.nj + b] !== SEEN) continue;
        const k = (v.i0 + a) * nx + (v.j0 + b);
        if (coverage[k] < 255) coverage[k]++;
      }
    }
    const km2 = seenKm2(grid, v, ao);
    const [i, j] = grid.index(p.x, p.y);
    screened.push({ ...p, id: "", seenKm2: km2, seenPct: (100 * km2) / Math.max(nAo * grid.cellKm2, 1e-9), inAo: ao[i * nx + j] === 1 });
    onProgress?.(n + 1, peaks.length);
  });
  screened.sort((a, b) => b.seenKm2 - a.seenKm2);
  screened.forEach((site, n) => (site.id = `K${n + 1}`));
  let uncovered = 0;
  for (let k = 0; k < Z.length; k++) if (ao[k] && coverage[k] === 0) uncovered++;
  const dead = maskedGround(grid, s.rxM, 5000, 16, DEAD_ZONE_ANGLE_DEG, 0.75, s.k);
  let nDead = 0;
  for (let k = 0; k < Z.length; k++) if (ao[k] && dead[k]) nDead++;
  const lows = localLows(grid, inner);
  const aoCellsKm2 = nAo * grid.cellKm2;
  return {
    zMin,
    zMax,
    zMeanAo: nAo ? sum / nAo : 0,
    waterPctAo: nAo ? (100 * water) / nAo : 0,
    aoCellsKm2,
    highPoints: [...peaks].sort((a, b) => b.z - a.z).slice(0, 10),
    lowPoints: lows.slice(0, 10),
    keyTerrain: screened.slice(0, s.count),
    screened,
    coverage,
    uncoveredKm2: uncovered * grid.cellKm2,
    uncoveredPct: nAo ? (100 * uncovered) / nAo : 0,
    dead,
    deadZoneKm2: nDead * grid.cellKm2,
    deadZonePct: nAo ? (100 * nDead) / nAo : 0,
  };
}
