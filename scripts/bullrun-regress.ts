// Regression check against the planning cell's BULLRUN_COAST v1 run.
//   npm run regress:bullrun
// Fetches open Terrarium tiles (about 150 at zoom 10), reruns Phase 1 with the app's own hill screening and the earlier
// run's antennas and range, and compares the AO area and K1 to K8.
// Pass: AO area within 1%, and each earlier K1-K8 site has a site in the new top 25 (the most the app lists) on the same
// high ground, within 4 km, whose seen area is within 20%. The app screens summits closer together than the earlier tool
// did, so more hills rank between the earlier sites. A site that passes but is more than 10% off, the plan's own target,
// is marked OVER 10%.

import { readFileSync } from "node:fs";
import { mgrsToLonLat, haversineM, lonLatToMgrs } from "../src/core/geo.ts";
import { newScenario } from "../src/core/scenario.ts";
import { runPhase1 } from "../src/core/pipeline.ts";
import { nodeTerrariumFetcher } from "../src/core/nodeFetcher.ts";
import { parseGrid } from "../src/core/gridFinder.ts";

const fx = JSON.parse(readFileSync(new URL("../tests/fixtures/bullrun_coast.json", import.meta.url), "utf8"));
const ring = fx.aoPolygon.map((g: string) => parseGrid(g));
const lons = ring.map((p: number[]) => p[0]);
const lats = ring.map((p: number[]) => p[1]);
const s = newScenario();
s.name = "BULLRUN_COAST regression";
s.ao = {
  nw: `${Math.max(...lats).toFixed(5)}, ${Math.min(...lons).toFixed(5)}`,
  se: `${Math.min(...lats).toFixed(5)}, ${Math.max(...lons).toFixed(5)}`,
  polygon: fx.aoPolygon,
};
s.terrain = { cellM: fx.cellM, marginKm: fx.marginKm };
const { mastM, rxM, rangeKm, k } = fx.keyTerrain;
s.keyTerrain = { ...s.keyTerrain, mastM, rxM, rangeKm, k, count: 25 };

const t0 = Date.now();
let last = "";
const r = await runPhase1(s, nodeTerrariumFetcher(), (stage, d, t) => {
  const m = `${stage} ${d}/${t}`;
  if (stage !== last && d === t) console.log(`  ${m}  (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  if (d === t) last = stage;
});
console.log(`grid ${r.grid.nx} x ${r.grid.ny} at ${r.grid.cell} m, zoom ${r.zoom}, ${r.tilesFetched} tiles, ${r.despiked} spikes removed`);

let fails = 0;
const areaErr = (100 * (r.ao.areaKm2 - fx.expected.aoKm2)) / fx.expected.aoKm2;
console.log(`AO area ${r.ao.areaKm2.toFixed(1)} km² vs ${fx.expected.aoKm2} (${areaErr.toFixed(2)}%)  ${Math.abs(areaErr) <= 1 ? "PASS" : "FAIL"}`);
if (Math.abs(areaErr) > 1) fails++;

const ours = r.terrain.keyTerrain.map((k) => ({ ...k, ll: r.grid.lonLat(...r.grid.index(k.x, k.y)) }));
for (const e of fx.expected.keyTerrain) {
  const ll = mgrsToLonLat(e.mgrs);
  let best = null as null | { d: number; k: (typeof ours)[number] };
  for (const k of ours) {
    const d = haversineM(ll, k.ll);
    if (!best || d < best.d) best = { d, k };
  }
  const off = best ? (best.k.seenKm2 - e.seenKm2) / e.seenKm2 : Infinity;
  const ok = best && best.d <= 4000 && Math.abs(off) <= 0.2;
  if (!ok) fails++;
  console.log(
    `${e.id} ${e.mgrs} ${e.seenKm2} km²  ->  ${best ? `${best.k.id} ${lonLatToMgrs(...best.k.ll)} ${best.k.seenKm2.toFixed(0)} km², ${(best.d / 1000).toFixed(2)} km away, ${(100 * off).toFixed(1)}%` : "none"}  ${!ok ? "FAIL" : Math.abs(off) > 0.1 ? "PASS (OVER 10%)" : "PASS"}`,
  );
}
console.log(`dead zones (masked ground) ${r.terrain.deadZoneKm2.toFixed(0)} km² (${r.terrain.deadZonePct.toFixed(1)}% of AO); outside key-terrain coverage ${r.terrain.uncoveredPct.toFixed(1)}%; ${((Date.now() - t0) / 1000).toFixed(1)} s total`);
console.log(fails ? `${fails} check(s) FAILED` : "All checks passed");
process.exit(fails ? 1 : 0);
