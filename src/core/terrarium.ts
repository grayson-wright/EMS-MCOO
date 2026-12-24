// Open elevation from Terrarium-encoded tiles (AWS Terrain Tiles, no key needed).
// elevation (m) = R * 256 + G + B / 256 - 32768

export const TERRARIUM_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";
export const TILE = 256;

/** Returns one tile's 256 x 256 elevations (row-major, north row first), or null if the tile is missing. */
export type TileFetcher = (z: number, x: number, y: number) => Promise<Float32Array | null>;

export function decodeTerrarium(rgba: ArrayLike<number>): Float32Array {
  const out = new Float32Array(TILE * TILE);
  for (let i = 0; i < out.length; i++) {
    out[i] = rgba[4 * i] * 256 + rgba[4 * i + 1] + rgba[4 * i + 2] / 256 - 32768;
  }
  return out;
}

/** Global pixel coordinates (Web Mercator) of lon/lat at zoom z. */
export function lonLatToPixel(lon: number, lat: number, z: number): [number, number] {
  const n = TILE * 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const s = Math.sin((Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180);
  const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n;
  return [x, y];
}

export function tileRange(west: number, south: number, east: number, north: number, z: number) {
  const [x0, y0] = lonLatToPixel(west, north, z);
  const [x1, y1] = lonLatToPixel(east, south, z);
  return {
    tx0: Math.floor(x0 / TILE),
    ty0: Math.floor(y0 / TILE),
    tx1: Math.floor(x1 / TILE),
    ty1: Math.floor(y1 / TILE),
  };
}

export function tileCount(west: number, south: number, east: number, north: number, z: number): number {
  const r = tileRange(west, south, east, north, z);
  return (r.tx1 - r.tx0 + 3) * (r.ty1 - r.ty0 + 3);
}

/** Coarsest zoom whose pixels are at most half a grid cell (finest 12), stepped down until it fits the tile budget. */
export function chooseZoom(cellM: number, west: number, south: number, east: number, north: number, maxTiles = 450): number {
  const lat = ((south + north) / 2) * (Math.PI / 180);
  let z = 5;
  while (z < 12 && (156543.034 * Math.cos(lat)) / 2 ** z > cellM / 2) z++;
  while (z > 5 && tileCount(west, south, east, north, z) > maxTiles) z--;
  return z;
}

export class TerrariumDem {
  readonly z: number;
  private tiles = new Map<string, Float32Array | null>();
  fetched = 0;
  missing = 0;

  constructor(
    private fetcher: TileFetcher,
    z: number,
  ) {
    this.z = z;
  }

  /** Load every tile the bounding box touches, plus a one-tile ring, `parallel` at a time. */
  async load(west: number, south: number, east: number, north: number, onProgress?: (done: number, total: number) => void, parallel = 8) {
    const r = tileRange(west, south, east, north, this.z);
    const n = 2 ** this.z;
    const jobs: [number, number][] = [];
    for (let ty = r.ty0 - 1; ty <= r.ty1 + 1; ty++) {
      if (ty < 0 || ty >= n) continue;
      for (let tx = r.tx0 - 1; tx <= r.tx1 + 1; tx++) jobs.push([((tx % n) + n) % n, ty]);
    }
    let done = 0;
    let next = 0;
    const worker = async () => {
      while (next < jobs.length) {
        const [tx, ty] = jobs[next++];
        const key = `${tx}/${ty}`;
        if (!this.tiles.has(key)) {
          let t: Float32Array | null = null;
          for (let attempt = 0; attempt < 3 && t === null; attempt++) {
            try {
              t = await this.fetcher(this.z, tx, ty);
              if (t === null) break;
            } catch (e) {
              if (attempt === 2) throw e;
            }
          }
          if (t) this.fetched++;
          else this.missing++;
          this.tiles.set(key, t);
        }
        onProgress?.(++done, jobs.length);
      }
    };
    await Promise.all(Array.from({ length: Math.min(parallel, jobs.length) }, worker));
  }

  private px(gx: number, gy: number): number {
    const n = 2 ** this.z;
    const tx = ((Math.floor(gx / TILE) % n) + n) % n;
    const ty = Math.min(n - 1, Math.max(0, Math.floor(gy / TILE)));
    const t = this.tiles.get(`${tx}/${ty}`);
    if (!t) return 0;
    const ix = ((Math.floor(gx) % TILE) + TILE) % TILE;
    const iy = ((Math.floor(gy) % TILE) + TILE) % TILE;
    return t[iy * TILE + ix];
  }

  /** Bilinear elevation (m) at lon/lat. Missing tiles read as 0 m (sea). */
  elev(lon: number, lat: number): number {
    const [x, y] = lonLatToPixel(lon, lat, this.z);
    const fx = x - 0.5;
    const fy = y - 0.5;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const ax = fx - x0;
    const ay = fy - y0;
    const a = this.px(x0, y0);
    const b = this.px(x0 + 1, y0);
    const c = this.px(x0, y0 + 1);
    const d = this.px(x0 + 1, y0 + 1);
    return (a * (1 - ax) + b * ax) * (1 - ay) + (c * (1 - ax) + d * ax) * ay;
  }
}
