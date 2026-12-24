// Coordinate helpers: WGS84 <-> UTM (Krüger series, sub-millimetre inside a zone and a few metres
// one zone out), MGRS through the proj4js `mgrs` package, and ellipsoidal areas.

import * as mgrsLib from "mgrs";

export type LonLat = [number, number];

const A = 6378137.0;
const F = 1 / 298.257223563;
const K0 = 0.9996;
const N = F / (2 - F);
const A_RECT = (A / (1 + N)) * (1 + N ** 2 / 4 + N ** 4 / 64);
const ALPHA = [
  N / 2 - (2 / 3) * N ** 2 + (5 / 16) * N ** 3,
  (13 / 48) * N ** 2 - (3 / 5) * N ** 3,
  (61 / 240) * N ** 3,
];
const BETA = [
  N / 2 - (2 / 3) * N ** 2 + (37 / 96) * N ** 3,
  (1 / 48) * N ** 2 + (1 / 15) * N ** 3,
  (17 / 480) * N ** 3,
];
const DELTA = [
  2 * N - (2 / 3) * N ** 2 - 2 * N ** 3,
  (7 / 3) * N ** 2 - (8 / 5) * N ** 3,
  (56 / 15) * N ** 3,
];
const DEG = Math.PI / 180;

export interface UtmFrame {
  zone: number;
  north: boolean;
}

export function utmZoneFor(lon: number): number {
  return Math.min(60, Math.max(1, Math.floor((lon + 180) / 6) + 1));
}

/** WGS84 lon/lat (degrees) to UTM easting/northing (m) in the given zone, extended past its edges if needed. */
export function toUtm(lon: number, lat: number, f: UtmFrame): [number, number] {
  const lon0 = (f.zone - 1) * 6 - 180 + 3;
  const phi = lat * DEG;
  const lam = (lon - lon0) * DEG;
  const e = Math.sqrt(F * (2 - F));
  const t = Math.sinh(Math.atanh(Math.sin(phi)) - e * Math.atanh(e * Math.sin(phi)));
  const xi = Math.atan2(t, Math.cos(lam));
  const eta = Math.atanh(Math.sin(lam) / Math.sqrt(1 + t * t));
  let x = eta;
  let y = xi;
  for (let j = 1; j <= 3; j++) {
    x += ALPHA[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
    y += ALPHA[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
  }
  const E = 500000 + K0 * A_RECT * x;
  const Nn = K0 * A_RECT * y + (f.north ? 0 : 10000000);
  return [E, Nn];
}

/** UTM easting/northing (m) in the given zone back to WGS84 lon/lat (degrees). */
export function fromUtm(E: number, Nn: number, f: UtmFrame): LonLat {
  const lon0 = (f.zone - 1) * 6 - 180 + 3;
  const xi = (Nn - (f.north ? 0 : 10000000)) / (K0 * A_RECT);
  const eta = (E - 500000) / (K0 * A_RECT);
  let xp = xi;
  let ep = eta;
  for (let j = 1; j <= 3; j++) {
    xp -= BETA[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
    ep -= BETA[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
  }
  const chi = Math.asin(Math.sin(xp) / Math.cosh(ep));
  let phi = chi;
  for (let j = 1; j <= 3; j++) phi += DELTA[j - 1] * Math.sin(2 * j * chi);
  const lam = Math.atan2(Math.sinh(ep), Math.cos(xp));
  return [lon0 + lam / DEG, phi / DEG];
}

/** Parse an MGRS string (spaces allowed) to lon/lat at the centre of the stated precision. */
export function mgrsToLonLat(s: string): LonLat {
  const clean = s.replace(/\s+/g, "").toUpperCase();
  const p = mgrsLib.toPoint(clean);
  return [p[0], p[1]];
}

/** Format lon/lat as MGRS with `digits` per easting/northing (5 = 1 m), spaced "18S TJ 67624 08705". */
export function lonLatToMgrs(lon: number, lat: number, digits = 5): string {
  const raw = mgrsLib.forward([lon, lat], digits);
  const m = raw.match(/^(\d{1,2}[A-Z])([A-Z]{2})(\d*)$/);
  if (!m) return raw;
  const d = m[3];
  const h = d.length / 2;
  return `${m[1]} ${m[2]} ${d.slice(0, h)} ${d.slice(h)}`.trim();
}

// Authalic sphere radius for WGS84: areas on it match the ellipsoid to better than 0.01% for AO-sized shapes.
const R_AUTH = 6371007.181;

/** Area (km²) of a lon/lat rectangle bounded by meridians and parallels. */
export function rectAreaKm2(west: number, south: number, east: number, north: number): number {
  return (R_AUTH ** 2 * Math.abs((east - west) * DEG) * Math.abs(Math.sin(north * DEG) - Math.sin(south * DEG))) / 1e6;
}

/** Area (km²) of a simple lon/lat polygon (great-circle edges approximated by the trapezoid rule on the sphere). */
export function polygonAreaKm2(ring: LonLat[]): number {
  let s = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const [l1, p1] = ring[i];
    const [l2, p2] = ring[(i + 1) % n];
    s += (l2 - l1) * DEG * (2 + Math.sin(p1 * DEG) + Math.sin(p2 * DEG));
  }
  return Math.abs((s * R_AUTH ** 2) / 2) / 1e6;
}

/** Even-odd point-in-polygon test in any planar coordinates. */
export function pointInPolygon(x: number, y: number, ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Great-circle distance in metres. */
export function haversineM(a: LonLat, b: LonLat): number {
  const R = 6371008.8;
  const dp = (b[1] - a[1]) * DEG;
  const dl = (b[0] - a[0]) * DEG;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(a[1] * DEG) * Math.cos(b[1] * DEG) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
