// Line of sight from one antenna to every grid cell, over terrain on an effective earth of radius k * 6371 km.
//
// Rays are cast every `cell` metres around the antenna. On each ray, a target at distance D with antenna height hr is
// in sight when no intermediate point rises above the straight line between the two antennas once earth bulge is
// added. Subtracting the curvature drop d^2 / 2kR from every height turns that into a running maximum of elevation
// slope, so each ray costs one pass. This is the same geometric test the earlier planning-cell tool used (u <= 0).

import type { Grid } from "./grid";

export const EARTH_R = 6371000;
export const HIDDEN = 0;
export const SEEN = 1;
export const OUT_OF_RANGE = 255;

export interface ViewshedWindow {
  /** Visibility per cell inside the window: SEEN, HIDDEN or OUT_OF_RANGE. */
  vis: Uint8Array;
  i0: number;
  j0: number;
  ni: number;
  nj: number;
}

export function viewshed(grid: Grid, cx: number, cy: number, ht: number, hr: number, rmax: number, k = 4 / 3): ViewshedWindow {
  const step = grid.cell;
  const n = Math.floor(rmax / step) + 2;
  const nr = Math.min(4096, Math.max(72, Math.ceil((2 * Math.PI * rmax) / step)));
  const zt = grid.sample(cx, cy) + ht;
  const kR2 = 2 * k * EARTH_R;
  const rays = new Uint8Array(nr * n);
  for (let r = 0; r < nr; r++) {
    const a = (r * 2 * Math.PI) / nr;
    const sa = Math.sin(a);
    const ca = Math.cos(a);
    let maxSlope = -Infinity;
    rays[r * n] = SEEN;
    for (let s = 1; s < n; s++) {
      const d = s * step;
      const zg = grid.sample(cx + sa * d, cy + ca * d) - (d * d) / kR2;
      const slopeTarget = (zg + hr - zt) / d;
      rays[r * n + s] = slopeTarget >= maxSlope ? SEEN : HIDDEN;
      const slopeGround = (zg - zt) / d;
      if (slopeGround > maxSlope) maxSlope = slopeGround;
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
  const vis = new Uint8Array(ni * nj).fill(OUT_OF_RANGE);
  const dA = (2 * Math.PI) / nr;
  for (let i = i0; i <= i1; i++) {
    const dy = grid.y(i) - cy;
    for (let j = j0; j <= j1; j++) {
      const dx = grid.x(j) - cx;
      const R = Math.hypot(dx, dy);
      if (R > rmax) continue;
      const o = (i - i0) * nj + (j - j0);
      if (R < step / 2) {
        vis[o] = SEEN;
        continue;
      }
      let th = Math.atan2(dx, dy);
      if (th < 0) th += 2 * Math.PI;
      const ri = Math.round(th / dA) % nr;
      const sj = Math.round(R / step);
      if (sj >= n) continue;
      vis[o] = rays[ri * n + sj];
    }
  }
  return { vis, i0, j0, ni, nj };
}

/** Area (km²) of cells that are SEEN and, if given, inside `mask`. */
export function seenKm2(grid: Grid, v: ViewshedWindow, mask?: Uint8Array): number {
  let c = 0;
  for (let a = 0; a < v.ni; a++) {
    for (let b = 0; b < v.nj; b++) {
      if (v.vis[a * v.nj + b] !== SEEN) continue;
      if (mask && !mask[(v.i0 + a) * grid.nx + (v.j0 + b)]) continue;
      c++;
    }
  }
  return c * grid.cellKm2;
}
