// Tile fetcher for Node (tests and regression scripts). Not used in the browser build.

import { PNG } from "pngjs";
import { decodeTerrarium, TERRARIUM_URL, type TileFetcher } from "./terrarium";

export function nodeTerrariumFetcher(url = TERRARIUM_URL): TileFetcher {
  return async (z, x, y) => {
    const res = await fetch(url.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y)));
    if (res.status === 404 || res.status === 403) return null;
    if (!res.ok) throw new Error(`tile ${z}/${x}/${y}: HTTP ${res.status}`);
    const png = PNG.sync.read(Buffer.from(await res.arrayBuffer()));
    return decodeTerrarium(png.data);
  };
}
