// Step 1: the area of operations from its northwest and southeast corners.

import { haversineM, polygonAreaKm2, rectAreaKm2, utmZoneFor, type LonLat, type UtmFrame } from "./geo";

export interface Ao {
  nw: LonLat;
  se: LonLat;
  west: number;
  east: number;
  north: number;
  south: number;
  /** Closed boundary used for masks: the rectangle, or a polygon if the scenario gives one. */
  ring: LonLat[];
  isRectangle: boolean;
  areaKm2: number;
  widthKm: number;
  heightKm: number;
  frame: UtmFrame;
  /** Grid spacing the analysis will use (m). */
  cellM: number;
}

const CELL_STEPS = [90, 100, 120, 150, 200, 250, 300, 400, 500, 600, 800, 1000];

/** Pick a grid spacing that keeps the analysis grid under `maxCells` (AO plus margin). */
export function autoCell(widthKm: number, heightKm: number, marginKm: number, maxCells = 600_000): number {
  const areaM2 = (widthKm + 2 * marginKm) * (heightKm + 2 * marginKm) * 1e6;
  const need = Math.sqrt(areaM2 / maxCells);
  return CELL_STEPS.find((c) => c >= need) ?? CELL_STEPS[CELL_STEPS.length - 1];
}

export function defineAo(nw: LonLat, se: LonLat, opts: { polygon?: LonLat[]; cellM?: number; marginKm?: number } = {}): Ao {
  const [w, n] = nw;
  const [e, s] = se;
  if (!(n > s)) throw new Error("The northwest corner must be north of the southeast corner.");
  if (!(e > w)) throw new Error("The northwest corner must be west of the southeast corner.");
  if (e - w > 20 || n - s > 20) throw new Error("This AO is more than 20 degrees across. Check the corner grids.");
  const midLat = (n + s) / 2;
  const widthKm = haversineM([w, midLat], [e, midLat]) / 1000;
  const heightKm = haversineM([w, s], [w, n]) / 1000;
  const rect: LonLat[] = [
    [w, n],
    [e, n],
    [e, s],
    [w, s],
  ];
  const ring = opts.polygon && opts.polygon.length >= 3 ? opts.polygon : rect;
  const areaKm2 = opts.polygon && opts.polygon.length >= 3 ? polygonAreaKm2(ring) : rectAreaKm2(w, s, e, n);
  const frame: UtmFrame = { zone: utmZoneFor((w + e) / 2), north: midLat >= 0 };
  const marginKm = opts.marginKm ?? 5;
  const cellM = opts.cellM ?? autoCell(widthKm, heightKm, marginKm);
  return { nw, se, west: w, east: e, north: n, south: s, ring, isRectangle: ring === rect, areaKm2, widthKm, heightKm, frame, cellM };
}
