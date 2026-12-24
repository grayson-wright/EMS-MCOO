// A square analysis grid in UTM metres over the AO plus a margin.

import type { Ao } from "./ao";
import { fromUtm, pointInPolygon, toUtm, type LonLat, type UtmFrame } from "./geo";

export class Grid {
  /** Row-major, row 0 = southernmost row, column 0 = westernmost. */
  readonly Z: Float32Array;
  constructor(
    readonly frame: UtmFrame,
    readonly x0: number,
    readonly y0: number,
    readonly nx: number,
    readonly ny: number,
    readonly cell: number,
    Z?: Float32Array,
  ) {
    this.Z = Z ?? new Float32Array(nx * ny);
  }

  get cellKm2() {
    return (this.cell * this.cell) / 1e6;
  }
  x(j: number) {
    return this.x0 + j * this.cell;
  }
  y(i: number) {
    return this.y0 + i * this.cell;
  }
  /** Nearest cell (row, column) to UTM x, y, clamped to the grid. */
  index(x: number, y: number): [number, number] {
    const j = Math.min(this.nx - 1, Math.max(0, Math.round((x - this.x0) / this.cell)));
    const i = Math.min(this.ny - 1, Math.max(0, Math.round((y - this.y0) / this.cell)));
    return [i, j];
  }
  /** Bilinear elevation at UTM x, y (edge-clamped). */
  sample(x: number, y: number): number {
    let fx = (x - this.x0) / this.cell;
    let fy = (y - this.y0) / this.cell;
    fx = Math.min(this.nx - 1, Math.max(0, fx));
    fy = Math.min(this.ny - 1, Math.max(0, fy));
    const j0 = Math.min(this.nx - 2, Math.floor(fx));
    const i0 = Math.min(this.ny - 2, Math.floor(fy));
    const ax = fx - j0;
    const ay = fy - i0;
    const Z = this.Z;
    const r0 = i0 * this.nx;
    const r1 = r0 + this.nx;
    return (Z[r0 + j0] * (1 - ax) + Z[r0 + j0 + 1] * ax) * (1 - ay) + (Z[r1 + j0] * (1 - ax) + Z[r1 + j0 + 1] * ax) * ay;
  }
  lonLat(i: number, j: number): LonLat {
    return fromUtm(this.x(j), this.y(i), this.frame);
  }
  /** Lon/lat of the grid's outer corners (cell edges): NW, NE, SE, SW. */
  cornersLonLat(): [LonLat, LonLat, LonLat, LonLat] {
    const h = this.cell / 2;
    const xw = this.x0 - h;
    const xe = this.x(this.nx - 1) + h;
    const ys = this.y0 - h;
    const yn = this.y(this.ny - 1) + h;
    return [fromUtm(xw, yn, this.frame), fromUtm(xe, yn, this.frame), fromUtm(xe, ys, this.frame), fromUtm(xw, ys, this.frame)];
  }
}

/** Empty grid covering the AO's boundary plus `marginKm`, snapped to whole cells. */
export function gridForAo(ao: Ao, marginKm: number): Grid {
  const pts = ao.ring.map(([lon, lat]) => toUtm(lon, lat, ao.frame));
  // Include edge midpoints so a long parallel's curve in UTM is covered.
  for (let k = 0; k < ao.ring.length; k++) {
    const a = ao.ring[k];
    const b = ao.ring[(k + 1) % ao.ring.length];
    for (let t = 0.25; t < 1; t += 0.25) pts.push(toUtm(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, ao.frame));
  }
  const m = marginKm * 1000;
  const c = ao.cellM;
  const xmin = Math.floor((Math.min(...pts.map((p) => p[0])) - m) / c) * c + c / 2;
  const ymin = Math.floor((Math.min(...pts.map((p) => p[1])) - m) / c) * c + c / 2;
  const xmax = Math.max(...pts.map((p) => p[0])) + m;
  const ymax = Math.max(...pts.map((p) => p[1])) + m;
  const nx = Math.ceil((xmax - xmin) / c) + 1;
  const ny = Math.ceil((ymax - ymin) / c) + 1;
  return new Grid(ao.frame, xmin, ymin, nx, ny, c);
}

/** 1 where the cell centre is inside the AO boundary. */
export function aoMask(grid: Grid, ao: Ao): Uint8Array {
  const ring = ao.ring.map(([lon, lat]) => toUtm(lon, lat, grid.frame));
  const out = new Uint8Array(grid.nx * grid.ny);
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  for (let i = 0; i < grid.ny; i++) {
    const y = grid.y(i);
    if (y < y0 || y > y1) continue;
    for (let j = 0; j < grid.nx; j++) {
      const x = grid.x(j);
      if (x < x0 || x > x1) continue;
      if (ao.isRectangle) {
        const [lon, lat] = fromUtm(x, y, grid.frame);
        if (lon >= ao.west && lon <= ao.east && lat >= ao.south && lat <= ao.north) out[i * grid.nx + j] = 1;
      } else if (pointInPolygon(x, y, ring)) out[i * grid.nx + j] = 1;
    }
  }
  return out;
}

/**
 * Fill grid elevations from a lon/lat elevation function. With `sub` > 1, each cell averages `sub` x `sub` samples
 * across its footprint (default 1: one bilinear sample at the cell centre, as the earlier tool did). Sea and
 * bathymetry are clamped to 0 m.
 */
export function fillElevation(grid: Grid, elev: (lon: number, lat: number) => number, sub = 1, onRow?: (i: number) => void) {
  const offs: number[] = [];
  for (let a = 0; a < sub; a++) offs.push(((a + 0.5) / sub - 0.5) * grid.cell);
  for (let i = 0; i < grid.ny; i++) {
    for (let j = 0; j < grid.nx; j++) {
      let sum = 0;
      for (const oy of offs) {
        for (const ox of offs) {
          const [lon, lat] = fromUtm(grid.x(j) + ox, grid.y(i) + oy, grid.frame);
          const z = elev(lon, lat);
          sum += Number.isFinite(z) && z > 0 ? z : 0;
        }
      }
      grid.Z[i * grid.nx + j] = sum / (sub * sub);
    }
    onRow?.(i);
  }
}

/**
 * Remove isolated spikes (Terrarium carries a few, such as bridges): a cell more than `thresholdM` above the median
 * of its neighbourhood (about 1.3 km across) is set to that median. Real ridges are wider and survive.
 */
export function despike(grid: Grid, thresholdM = 60): number {
  const w = Math.max(1, Math.round(650 / grid.cell));
  const { nx, ny, Z } = grid;
  const src = Z.slice();
  const buf: number[] = [];
  let n = 0;
  for (let i = 0; i < ny; i++) {
    for (let j = 0; j < nx; j++) {
      const z = src[i * nx + j];
      // Quick reject: a spike stands well above at least one of its four neighbours.
      const up = src[Math.min(ny - 1, i + 1) * nx + j];
      const dn = src[Math.max(0, i - 1) * nx + j];
      const lf = src[i * nx + Math.max(0, j - 1)];
      const rt = src[i * nx + Math.min(nx - 1, j + 1)];
      if (z - Math.min(up, dn, lf, rt) < thresholdM / 2) continue;
      buf.length = 0;
      for (let di = -w; di <= w; di++) {
        const ii = Math.min(ny - 1, Math.max(0, i + di));
        for (let dj = -w; dj <= w; dj++) buf.push(src[ii * nx + Math.min(nx - 1, Math.max(0, j + dj))]);
      }
      buf.sort((a, b) => a - b);
      const med = buf[buf.length >> 1];
      if (z - med > thresholdM) {
        Z[i * nx + j] = med;
        n++;
      }
    }
  }
  return n;
}
