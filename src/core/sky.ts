// Terrain masking of the sky: SATCOM look angle to a geostationary satellite, and open sky for GNSS (GPS and others).
//
// SATCOM  A terminal at a cell can use the satellite when the satellite is at least `minElevDeg` above the horizontal
//         and the terrain horizon in the satellite's azimuth sits at least `clearanceDeg` below it. GEO look angles by
//         standard spherical geometry (geostationary radius 42,164 km), as in the planning cell's tool.
// GNSS    Satellites are spread over the sky above a 10° elevation mask, so the share of that sky a cell can see is a
//         fair stand-in for how many satellites it will track and how good the fix (DOP) is. The horizon is found in
//         16 directions out to 5 km; each direction's open sky is weighted by solid angle (1 - sin elevation).

import type { Grid } from "./grid";

const R_E = 6371000;
const R_GEO = 42164000;

export function geoLook(latDeg: number, lonDeg: number, satLonDeg: number): { azDeg: number; elDeg: number } {
  const phi = (latDeg * Math.PI) / 180;
  const dl = ((satLonDeg - lonDeg) * Math.PI) / 180;
  const cg = Math.cos(phi) * Math.cos(dl);
  const sg = Math.sqrt(Math.max(1 - cg * cg, 1e-12));
  const el = (Math.atan2(cg - R_E / R_GEO, sg) * 180) / Math.PI;
  const az = ((Math.atan2(Math.sin(dl), -Math.sin(phi) * Math.cos(dl)) * 180) / Math.PI + 360) % 360;
  return { azDeg: az, elDeg: el };
}

/** Highest terrain elevation angle (degrees) seen from cell (i, j) toward azimuth `azDeg`, out to `rangeM`. */
function horizonDeg(grid: Grid, i: number, j: number, hM: number, azDeg: number, rangeM: number, k: number): number {
  const { nx, ny, Z, cell } = grid;
  const z0 = Z[i * nx + j] + hM;
  const a = (azDeg * Math.PI) / 180;
  const sx = Math.sin(a);
  const sy = Math.cos(a);
  const kR2 = 2 * k * R_E;
  const steps = Math.max(2, Math.round(rangeM / cell));
  let best = -90;
  let bestTan = -Infinity;
  // Every cell for the first 10, then every other cell: far terrain must be big to matter.
  for (let s = 1; s <= steps; s += s < 10 ? 1 : 2) {
    const ii = Math.round(i + sy * s);
    const jj = Math.round(j + sx * s);
    if (ii < 0 || jj < 0 || ii >= ny || jj >= nx) break;
    const r = s * cell;
    const t = (Z[ii * nx + jj] - (r * r) / kR2 - z0) / r;
    if (t > bestTan) bestTan = t;
  }
  if (bestTan > -Infinity) best = (Math.atan(bestTan) * 180) / Math.PI;
  return best;
}

export interface SkyResult {
  /** Per cell: a value >= 0 where the cell is usable (higher is better), NaN where it is not. */
  margin: Float32Array;
  usableKm2: number;
  usablePct: number;
  maskedKm2: number;
  maskedPct: number;
}

function summarize(grid: Grid, ao: Uint8Array, margin: Float32Array): SkyResult {
  let n = 0;
  let ok = 0;
  for (let kk = 0; kk < margin.length; kk++) {
    if (!ao[kk]) continue;
    n++;
    if (margin[kk] >= 0) ok++;
  }
  const c = grid.cellKm2;
  return { margin, usableKm2: ok * c, usablePct: n ? (100 * ok) / n : 0, maskedKm2: (n - ok) * c, maskedPct: n ? (100 * (n - ok)) / n : 0 };
}

/**
 * Where a SATCOM terminal at `antennaM` can see a geostationary satellite at `satLonDeg`. Margin is the clearance
 * (degrees) of the look angle over the terrain horizon, capped at 30.
 */
export function satcomMask(grid: Grid, ao: Uint8Array, centre: { lat: number; lon: number }, satLonDeg: number, opts: { antennaM?: number; minElevDeg?: number; clearanceDeg?: number; rangeM?: number; k?: number } = {}) {
  const { antennaM = 1.5, minElevDeg = 5, clearanceDeg = 1, rangeM = 15000, k = 4 / 3 } = opts;
  const look = geoLook(centre.lat, centre.lon, satLonDeg);
  const margin = new Float32Array(grid.nx * grid.ny).fill(NaN);
  if (look.elDeg >= minElevDeg) {
    // Terrain that matters is low on the horizon; past the range where it could rise above the look angle, stop.
    const reach = Math.min(rangeM, (grid.Z.reduce((m, z) => Math.max(m, z), -1e9) - grid.Z.reduce((m, z) => Math.min(m, z), 1e9)) / Math.max(Math.tan((look.elDeg * Math.PI) / 180), 0.02) + grid.cell);
    for (let i = 0; i < grid.ny; i++) {
      for (let j = 0; j < grid.nx; j++) {
        const kk = i * grid.nx + j;
        const h = horizonDeg(grid, i, j, antennaM, look.azDeg, reach, k);
        const clear = look.elDeg - Math.max(h, 0) - clearanceDeg;
        if (clear >= 0) margin[kk] = Math.min(clear, 30);
      }
    }
  }
  return { ...summarize(grid, ao, margin), azDeg: look.azDeg, elDeg: look.elDeg };
}

/** Open-sky share above a `maskDeg` elevation mask, per cell. Margin = open share in percent minus `minOpenPct`. */
export function gnssSky(grid: Grid, ao: Uint8Array, opts: { antennaM?: number; maskDeg?: number; minOpenPct?: number; rangeM?: number; dirs?: number; k?: number } = {}) {
  const { antennaM = 2, maskDeg = 10, minOpenPct = 80, rangeM = 5000, dirs = 16, k = 4 / 3 } = opts;
  const margin = new Float32Array(grid.nx * grid.ny).fill(NaN);
  const open = new Float32Array(grid.nx * grid.ny);
  const s0 = Math.sin((maskDeg * Math.PI) / 180);
  for (let i = 0; i < grid.ny; i++) {
    for (let j = 0; j < grid.nx; j++) {
      const kk = i * grid.nx + j;
      if (!ao[kk]) continue;
      let sum = 0;
      for (let d = 0; d < dirs; d++) {
        const h = Math.max(maskDeg, horizonDeg(grid, i, j, antennaM, (360 * d) / dirs, rangeM, k));
        sum += Math.max(0, 1 - Math.sin((Math.min(h, 90) * Math.PI) / 180)) / (1 - s0);
      }
      const pct = (100 * sum) / dirs;
      open[kk] = pct;
      if (pct >= minOpenPct) margin[kk] = pct - minOpenPct;
    }
  }
  let sumOpen = 0;
  let n = 0;
  for (let kk = 0; kk < open.length; kk++) if (ao[kk]) [sumOpen, n] = [sumOpen + open[kk], n + 1];
  return { ...summarize(grid, ao, margin), meanOpenPct: n ? sumOpen / n : 0 };
}
