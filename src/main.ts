import "maplibre-gl/dist/maplibre-gl.css";
import "./style.css";
import maplibregl from "maplibre-gl";
import { defineAo, type Ao } from "./core/ao";
import { lonLatToMgrs, type LonLat } from "./core/geo";
import { findGrids, parseGrid, type GridHit } from "./core/gridFinder";
import { Grid } from "./core/grid";
import type { Stage } from "./core/pipeline";
import { BANNER, newScenario, readScenario, type Scenario } from "./core/scenario";
import { TERRARIUM_URL } from "./core/terrarium";
import { DEAD_ZONE_ANGLE_DEG, type KeyTerrainSite, type TerrainPoint } from "./core/terrainAnalysis";
import type { SerializedResult, WorkerMessage } from "./worker";

// ---------------------------------------------------------------- state
const STORE = "ems-mcoo.scenario.v1";
let scenario: Scenario = loadStored();
let hits: GridHit[] = [];
let result: SerializedResult | null = null;
let grid: Grid | null = null;
let running = false;
const layersOn = { dead: true, coverage: false, kt: true, highs: false, lows: false, units: true, hillshade: true };

function loadStored(): Scenario {
  try {
    const raw = localStorage.getItem(STORE);
    if (raw) return readScenario(JSON.parse(raw));
  } catch {
    /* start fresh */
  }
  return newScenario();
}
function store() {
  try {
    localStorage.setItem(STORE, JSON.stringify(scenario));
  } catch {
    /* storage full or blocked: the scenario still lives on the page */
  }
}

// ---------------------------------------------------------------- helpers
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const fmt = (n: number, d = 0) => n.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d });
const mgrsOf = (ll: LonLat) => lonLatToMgrs(ll[0], ll[1], 5);

function tryParse(s: string): LonLat | null {
  if (!s.trim()) return null;
  try {
    return parseGrid(s);
  } catch {
    return null;
  }
}

function currentAo(): { ao: Ao | null; error: string } {
  const nw = tryParse(scenario.ao.nw);
  const se = tryParse(scenario.ao.se);
  if (!scenario.ao.nw.trim() || !scenario.ao.se.trim()) return { ao: null, error: "" };
  if (!nw) return { ao: null, error: "The NW corner is not a grid I can read." };
  if (!se) return { ao: null, error: "The SE corner is not a grid I can read." };
  try {
    const cellM = scenario.terrain.cellM === "auto" ? undefined : scenario.terrain.cellM;
    const polygon = scenario.ao.polygon?.map(tryParse).filter((p): p is LonLat => !!p);
    return { ao: defineAo(nw, se, { cellM, marginKm: scenario.terrain.marginKm, polygon }), error: "" };
  } catch (e) {
    return { ao: null, error: (e as Error).message };
  }
}

function download(name: string, text: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const fileSafe = (s: string) => s.replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "") || "scenario";

// ---------------------------------------------------------------- panel (left)
function renderPanel() {
  const { ao, error } = currentAo();
  const k = scenario.keyTerrain;
  $("panel").innerHTML = `
  <div class="notice"><b>Exercise use only.</b> Enter only unclassified, fictional data. Everything runs in this browser; the only things it downloads are open map and elevation tiles.</div>

  <h2><span class="n">1</span>Orders</h2>
  <label for="f-name">Exercise or operation name</label>
  <input id="f-name" type="text" value="${esc(scenario.name)}">
  <label for="f-dtg">Date-time group (optional)</label>
  <input id="f-dtg" type="text" placeholder="241200Z DEC 26" value="${esc(scenario.dtg)}">
  <label for="f-orders">Paste the order text (optional)</label>
  <textarea id="f-orders" placeholder="Paste paragraphs 1 and 3 of the order. The grid finder pulls out every grid so you can assign it.">${esc(scenario.ordersText)}</textarea>
  <div class="row"><button id="b-find" type="button">Find grids in the text</button></div>
  <ul class="hits" id="hits">${renderHits()}</ul>

  <h2><span class="n">2</span>Area of operations</h2>
  <p class="note">Enter the AO's northwest and southeast corners as MGRS (18S TJ 6762 0870) or lat/long (38.9, -77.6). You can also click the map.</p>
  <label for="f-nw">Northwest corner</label>
  <input id="f-nw" type="text" value="${esc(scenario.ao.nw)}" class="${scenario.ao.nw && !tryParse(scenario.ao.nw) ? "bad" : ""}">
  <label for="f-se">Southeast corner</label>
  <input id="f-se" type="text" value="${esc(scenario.ao.se)}" class="${scenario.ao.se && !tryParse(scenario.ao.se) ? "bad" : ""}">
  ${error ? `<p class="hint bad">${esc(error)}</p>` : ""}
  ${ao ? `<div class="big">
      <div><b>${fmt(ao.areaKm2)}</b><span>km² ${ao.isRectangle ? "" : "(boundary polygon)"}</span></div>
      <div><b>${fmt(ao.widthKm)} × ${fmt(ao.heightKm)}</b><span>km, west–east × north–south</span></div>
      <div><b>${ao.frame.zone}${ao.frame.north ? "N" : "S"}</b><span>UTM zone used</span></div>
      <div><b>${fmt(ao.cellM)} m</b><span>analysis grid spacing</span></div>
    </div>` : ""}

  <h3>Friendly units</h3>
  <p class="note">Name and grid for each CP or radio site you know. Phase 2 uses these for coverage; for now they show on the map.</p>
  <div class="units" id="units">${scenario.friendlyUnits
    .map(
      (u, i) => `<div class="u"><input type="text" aria-label="Unit ${i + 1} name" data-u="${i}" data-f="name" value="${esc(u.name)}">
      <input type="text" aria-label="Unit ${i + 1} grid" data-u="${i}" data-f="grid" value="${esc(u.grid)}" class="${u.grid && !tryParse(u.grid) ? "bad" : ""}">
      <button type="button" class="small" data-del="${i}" aria-label="Remove unit ${i + 1}">✕</button></div>`,
    )
    .join("")}</div>
  <div class="row"><button type="button" id="b-addunit">Add a unit</button></div>

  <h3>Enemy situation</h3>
  <label for="f-enemy">Notes from paragraph 1b (used from Phase 3 on)</label>
  <textarea id="f-enemy" style="min-height:70px">${esc(scenario.enemyNotes)}</textarea>

  <details>
    <summary>Analysis settings</summary>
    <div class="two">
      <div><label for="s-cell">Grid spacing (m)</label><input id="s-cell" type="text" value="${scenario.terrain.cellM}"></div>
      <div><label for="s-margin">Margin outside AO (km)</label><input id="s-margin" type="number" min="0" max="50" value="${scenario.terrain.marginKm}"></div>
      <div><label for="s-mast">Key-terrain mast (m)</label><input id="s-mast" type="number" min="1" max="60" value="${k.mastM}"></div>
      <div><label for="s-rx">Receiving antenna (m)</label><input id="s-rx" type="number" min="0.5" max="30" step="0.5" value="${k.rxM}"></div>
      <div><label for="s-range">Screen range (km)</label><input id="s-range" type="number" min="5" max="100" value="${k.rangeKm}"></div>
      <div><label for="s-count">Key-terrain sites listed</label><input id="s-count" type="number" min="1" max="25" value="${k.count}"></div>
    </div>
    <p class="hint">"auto" spacing keeps the grid near 600,000 cells: about 90 m for a small AO, 400 m for 45,000 km².</p>
  </details>

  <h2><span class="n">3</span>Terrain and key terrain</h2>
  <div class="row"><button type="button" class="pri" id="b-run" ${!ao || running ? "disabled" : ""}>${running ? "Running…" : "Run terrain analysis"}</button></div>

  <h3>Scenario file</h3>
  <div class="row">
    <button type="button" id="b-save">Save scenario</button>
    <button type="button" id="b-load">Open scenario</button>
    <input type="file" id="f-file" accept=".json,application/json" hidden>
  </div>
  <div class="row"><button type="button" id="b-example">Load the example exercise</button><button type="button" id="b-new">Start over</button></div>`;
  wirePanel();
  drawAo();
  drawUnits();
}

function renderHits(): string {
  if (!hits.length) return "";
  return hits
    .map(
      (h, i) => `<li><code>${esc(h.text)}</code> <span class="note">${h.kind === "mgrs" ? "MGRS" : "lat/long"}${h.role !== "unknown" ? `, looks like the ${h.role.toUpperCase()} corner` : ""}</span>
      <span class="ctx">…${esc(h.before.slice(-50))}</span>
      <span class="row" style="margin-top:4px"><button type="button" class="small" data-hit="${i}" data-as="nw">Use as NW</button><button type="button" class="small" data-hit="${i}" data-as="se">Use as SE</button><button type="button" class="small" data-hit="${i}" data-as="unit">Add as unit</button><button type="button" class="small" data-hit="${i}" data-as="show">Show</button></span></li>`,
    )
    .join("");
}

function wirePanel() {
  const bind = (id: string, set: (v: string) => void, rerender = false) => {
    const el = $(id) as HTMLInputElement;
    el.addEventListener(rerender ? "change" : "input", () => {
      set(el.value);
      store();
      if (rerender) renderPanel();
    });
  };
  bind("f-name", (v) => (scenario.name = v));
  bind("f-dtg", (v) => (scenario.dtg = v));
  bind("f-orders", (v) => (scenario.ordersText = v));
  bind("f-enemy", (v) => (scenario.enemyNotes = v));
  bind("f-nw", (v) => (scenario.ao.nw = v.trim()), true);
  bind("f-se", (v) => (scenario.ao.se = v.trim()), true);
  bind("s-cell", (v) => {
    const n = Number(v);
    scenario.terrain.cellM = v.trim().toLowerCase() === "auto" || !Number.isFinite(n) || n < 30 ? "auto" : Math.round(n);
  }, true);
  bind("s-margin", (v) => (scenario.terrain.marginKm = clamp(Number(v), 0, 50, 5)), true);
  bind("s-mast", (v) => (scenario.keyTerrain.mastM = clamp(Number(v), 1, 60, 10)));
  bind("s-rx", (v) => (scenario.keyTerrain.rxM = clamp(Number(v), 0.5, 30, 2)));
  bind("s-range", (v) => (scenario.keyTerrain.rangeKm = clamp(Number(v), 5, 100, 30)));
  bind("s-count", (v) => (scenario.keyTerrain.count = Math.round(clamp(Number(v), 1, 25, 8))));

  $("b-find").onclick = () => {
    hits = findGrids(scenario.ordersText ?? "");
    if (!hits.length) setStatus("No grids found in that text. Check the format, or type the corners below.");
    else {
      setStatus(`Found ${hits.length} grid${hits.length > 1 ? "s" : ""}. Assign each one below.`);
      // Fill corners automatically when the words around them say so and the boxes are empty.
      const nw = hits.find((h) => h.role === "nw");
      const se = hits.find((h) => h.role === "se");
      if (nw && !scenario.ao.nw) scenario.ao.nw = nw.text;
      if (se && !scenario.ao.se) scenario.ao.se = se.text;
      store();
    }
    renderPanel();
  };
  document.querySelectorAll<HTMLButtonElement>("[data-hit]").forEach((b) => {
    b.onclick = () => {
      const h = hits[Number(b.dataset.hit)];
      if (b.dataset.as === "nw") scenario.ao.nw = h.text;
      else if (b.dataset.as === "se") scenario.ao.se = h.text;
      else if (b.dataset.as === "unit") scenario.friendlyUnits.push({ name: `Unit ${scenario.friendlyUnits.length + 1}`, grid: h.text });
      else {
        map.flyTo({ center: h.lonLat, zoom: 11 });
        return;
      }
      store();
      renderPanel();
    };
  });
  document.querySelectorAll<HTMLInputElement>("[data-u]").forEach((el) => {
    el.addEventListener("change", () => {
      const u = scenario.friendlyUnits[Number(el.dataset.u)];
      (u as unknown as Record<string, string>)[el.dataset.f!] = el.value.trim();
      store();
      renderPanel();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-del]").forEach((b) => {
    b.onclick = () => {
      scenario.friendlyUnits.splice(Number(b.dataset.del), 1);
      store();
      renderPanel();
    };
  });
  $("b-addunit").onclick = () => {
    scenario.friendlyUnits.push({ name: `Unit ${scenario.friendlyUnits.length + 1}`, grid: "" });
    store();
    renderPanel();
  };
  $("b-run").onclick = run;
  $("b-save").onclick = () => download(`${fileSafe(scenario.name)}.ems-mcoo.json`, JSON.stringify({ _banner: BANNER, ...scenario }, null, 2), "application/json");
  $("b-load").onclick = () => $("f-file").click();
  ($("f-file") as HTMLInputElement).onchange = async (e) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    try {
      scenario = readScenario(JSON.parse(await f.text()));
      hits = [];
      clearResult();
      store();
      renderPanel();
      fitAo();
      setStatus(`Opened "${scenario.name}".`);
    } catch (err) {
      setStatus((err as Error).message, true);
    }
  };
  $("b-example").onclick = async () => {
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}examples/blue-ridge-gap.ems-mcoo.json`);
      scenario = readScenario(await res.json());
      hits = [];
      clearResult();
      store();
      renderPanel();
      fitAo();
      setStatus(`Loaded the example exercise "${scenario.name}". Press Run terrain analysis.`);
    } catch {
      setStatus("The example did not load. Check the connection and try again.", true);
    }
  };
  $("b-new").onclick = () => {
    if (!confirmReset()) return;
    scenario = newScenario();
    hits = [];
    clearResult();
    store();
    renderPanel();
    setStatus("Started a new scenario.");
  };
}

function confirmReset(): boolean {
  const b = $("b-new");
  if (b.dataset.armed) return true;
  b.dataset.armed = "1";
  b.textContent = "Press again to clear everything";
  setTimeout(() => {
    if (document.body.contains(b)) {
      delete b.dataset.armed;
      b.textContent = "Start over";
    }
  }, 4000);
  return false;
}

function clamp(n: number, lo: number, hi: number, dflt: number) {
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
}

// ---------------------------------------------------------------- status bar
const STAGE_TEXT: Record<Stage, string> = {
  ao: "Building the AO",
  tiles: "Downloading open elevation tiles",
  grid: "Building the terrain grid",
  terrain: "Screening high ground for key terrain",
};
function setStatus(text: string, err = false, frac?: number) {
  const el = $("status");
  el.className = `status${err ? " err" : ""}`;
  el.innerHTML = `${esc(text)}${frac !== undefined ? `<div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(frac * 100)}"><i style="width:${(frac * 100).toFixed(0)}%"></i></div>` : ""}`;
}

// ---------------------------------------------------------------- run
let worker: Worker | null = null;
function run() {
  const { ao } = currentAo();
  if (!ao || running) return;
  running = true;
  clearResult();
  renderPanel();
  worker?.terminate();
  worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  const t0 = performance.now();
  const weights: Record<Stage, [number, number]> = { ao: [0, 0.02], tiles: [0.02, 0.4], grid: [0.42, 0.18], terrain: [0.6, 0.4] };
  worker.onmessage = (e: MessageEvent<WorkerMessage>) => {
    const m = e.data;
    if (m.type === "progress") {
      const [a, w] = weights[m.stage];
      setStatus(`${STAGE_TEXT[m.stage]} (${m.done} of ${m.total})`, false, a + (w * m.done) / Math.max(m.total, 1));
    } else if (m.type === "error") {
      running = false;
      setStatus(`The analysis stopped: ${m.message}`, true);
      renderPanel();
    } else {
      running = false;
      result = m.result;
      const g = m.result.grid;
      grid = new Grid({ zone: g.zone, north: g.north }, g.x0, g.y0, g.nx, g.ny, g.cell, m.result.Z);
      setStatus(`Done in ${((performance.now() - t0) / 1000).toFixed(1)} s: ${fmt(g.nx * g.ny)} cells at ${g.cell} m from ${m.result.tilesFetched} elevation tiles.`);
      renderPanel();
      renderResults();
      drawResult();
    }
  };
  worker.onerror = (e) => {
    running = false;
    setStatus(`The analysis stopped: ${e.message || "unknown error"}`, true);
    renderPanel();
  };
  worker.postMessage({ scenario: JSON.parse(JSON.stringify(scenario)) });
}

function clearResult() {
  result = null;
  grid = null;
  for (const id of ["dead", "coverage"]) {
    if (map.getLayer(id)) map.removeLayer(id);
    if (map.getSource(id)) map.removeSource(id);
  }
  clearMarkers("kt");
  clearMarkers("highs");
  clearMarkers("lows");
  renderResults();
}

// ---------------------------------------------------------------- results (right)
function ptLL(p: { x: number; y: number }): LonLat {
  return grid!.lonLat(...grid!.index(p.x, p.y));
}

function renderResults() {
  const el = $("results");
  if (!result || !grid) {
    el.innerHTML = `<h2>Results</h2>
    <p class="note">Enter the AO corners and press <b>Run terrain analysis</b>. This phase finds:</p>
    <ul class="note">
      <li><b>High and low points</b> across the AO.</li>
      <li><b>Dead zones</b>: draws and valleys where a radio's horizon is raised in most directions.</li>
      <li><b>EMS key terrain</b>: hilltops and ridgelines ranked by how much of the AO a mast there can see.</li>
    </ul>
    <p class="note">Friendly coverage (green), enemy positions and jamming (red) come in the next phases.</p>`;
    return;
  }
  const t = result.terrain;
  const k = scenario.keyTerrain;
  el.innerHTML = `<h2>Results</h2>
  <div class="big">
    <div><b>${fmt(result.ao.areaKm2)}</b><span>km² in the AO</span></div>
    <div><b>${fmt(t.zMin)}–${fmt(t.zMax)} m</b><span>elevation range on the grid</span></div>
    <div><b>${fmt(t.deadZoneKm2)}</b><span>km² of dead zones (${fmt(t.deadZonePct, 1)}% of the AO)</span></div>
    <div><b>${fmt(100 - t.uncoveredPct, 1)}%</b><span>of the AO seen from at least one screened hilltop</span></div>
  </div>
  <p class="note">Mean AO elevation ${fmt(t.zMeanAo)} m; ${fmt(t.waterPctAo, 1)}% of the AO is water or sea level.</p>

  <h3>Map layers</h3>
  <div class="layers">
    ${layerBox("dead", "Dead zones (masked ground)", "#3b2a5a")}
    ${layerBox("coverage", "Key-terrain coverage (darker = seen from more hilltops)", "#2166ac")}
    ${layerBox("kt", `EMS key terrain K1–K${t.keyTerrain.length}`, "#ffffff")}
    ${layerBox("highs", "High points", "#f4e3c1")}
    ${layerBox("lows", "Low points", "#1f78b4")}
    ${layerBox("units", "Friendly units", "#80b4ff")}
    ${layerBox("hillshade", "Hillshade", "#9a9a9a")}
  </div>

  <h3>EMS key terrain</h3>
  <p class="note">Ranked by AO area a ${k.mastM} m mast sees, to antennas at ${k.rxM} m, out to ${k.rangeKm} km. Click a row to fly there.</p>
  <div class="scroll"><table>
    <thead><tr><th>Site</th><th>Grid (MGRS)</th><th class="num">Elev (m)</th><th class="num">Sees (km²)</th><th class="num">% AO</th></tr></thead>
    <tbody>${t.keyTerrain.map((s) => `<tr class="pick" data-fly="${s.id}"><td><b>${s.id}</b>${s.inAo ? "" : " <span class='note'>(outside AO)</span>"}</td><td>${esc(mgrsOf(ptLL(s)))}</td><td class="num">${fmt(s.z)}</td><td class="num">${fmt(s.seenKm2)}</td><td class="num">${fmt(s.seenPct, 1)}</td></tr>`).join("")}</tbody>
  </table></div>
  <div class="row"><button type="button" id="b-csv">Download key terrain (CSV)</button></div>

  <h3>High points</h3>
  ${pointTable(t.highPoints, "Height above surroundings (m)")}
  <h3>Low points</h3>
  ${pointTable(t.lowPoints, "Depth below surroundings (m)")}

  <h3>Read before you brief</h3>
  <ul class="note">
    <li>Terrain is bare earth from open SRTM-derived tiles (AWS Terrain Tiles, zoom ${result.zoom}). Trees and buildings are not modelled, so line of sight reads optimistic.</li>
    <li>On a ${grid.cell} m grid, a summit's exact cell can shift by a cell or two; the hill it picks is stable.</li>
    <li>Dead zones: a ${k.rxM} m antenna's horizon is above ${DEAD_ZONE_ANGLE_DEG}° in at least 12 of 16 directions within 5 km. Finer grids show more small draws.</li>
    <li>Planning grade. Confirm sites with a map reconnaissance and a site survey.</li>
  </ul>`;
  el.querySelectorAll<HTMLInputElement>("[data-layer]").forEach((c) => {
    c.onchange = () => {
      (layersOn as Record<string, boolean>)[c.dataset.layer!] = c.checked;
      applyLayers();
    };
  });
  el.querySelectorAll<HTMLTableRowElement>("[data-fly]").forEach((r) => {
    r.onclick = () => {
      const s = t.keyTerrain.find((x) => x.id === r.dataset.fly)!;
      map.flyTo({ center: ptLL(s), zoom: 12 });
    };
  });
  $("b-csv").onclick = () => {
    const rows = [["# " + BANNER], ["site", "mgrs", "lon", "lat", "elev_m", "seen_km2", "seen_pct_ao", "in_ao"]];
    for (const s of t.keyTerrain) {
      const ll = ptLL(s);
      rows.push([s.id, mgrsOf(ll), ll[0].toFixed(6), ll[1].toFixed(6), s.z.toFixed(0), s.seenKm2.toFixed(1), s.seenPct.toFixed(2), String(s.inAo)]);
    }
    download(`${fileSafe(scenario.name)}_key_terrain.csv`, rows.map((r) => r.join(",")).join("\n"), "text/csv");
  };
}

function layerBox(id: keyof typeof layersOn, text: string, color: string) {
  return `<label><input type="checkbox" data-layer="${id}" ${layersOn[id] ? "checked" : ""}><span class="sw" style="background:${color}"></span>${esc(text)}</label>`;
}

function pointTable(pts: TerrainPoint[], reliefLabel: string) {
  if (!pts.length) return `<p class="note">None found.</p>`;
  return `<div class="scroll"><table><thead><tr><th>Grid (MGRS)</th><th class="num">Elev (m)</th><th class="num">${reliefLabel}</th></tr></thead><tbody>${pts
    .map((p) => `<tr><td>${esc(mgrsOf(ptLL(p)))}</td><td class="num">${fmt(p.z)}</td><td class="num">${fmt(p.reliefM)}</td></tr>`)
    .join("")}</tbody></table></div>`;
}

// ---------------------------------------------------------------- map
const map = new maplibregl.Map({
  container: "map",
  center: [-77.4, 38.6],
  zoom: 6,
  attributionControl: { compact: true },
  style: {
    version: 8,
    sources: {
      osm: {
        type: "raster",
        tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
        tileSize: 256,
        maxzoom: 19,
        attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      },
      dem: {
        type: "raster-dem",
        tiles: [TERRARIUM_URL],
        tileSize: 256,
        encoding: "terrarium",
        maxzoom: 15,
        attribution: 'Elevation: <a href="https://registry.opendata.aws/terrain-tiles/">AWS Terrain Tiles</a>',
      },
    },
    layers: [
      { id: "osm", type: "raster", source: "osm", paint: { "raster-saturation": -0.7, "raster-opacity": 0.85 } },
      { id: "hillshade", type: "hillshade", source: "dem", paint: { "hillshade-exaggeration": 0.45, "hillshade-shadow-color": "#3d3d3d" } },
    ],
  },
});
map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), "top-right");
map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-right");

let mapReady = false;
function initMap() {
  if (mapReady) return;
  mapReady = true;
  map.addSource("ao", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({ id: "ao-line", type: "line", source: "ao", paint: { "line-color": "#111", "line-width": 2.5, "line-dasharray": [3, 1.5] } });
  drawAo();
  drawUnits();
  if (result) drawResult();
  fitAo();
}
// "load" waits for every first tile, so a blocked basemap host would hold it back; the style is enough.
map.on("style.load", initMap);
map.on("load", initMap);
if (map.isStyleLoaded()) initMap();

map.on("click", (e) => {
  const ll: LonLat = [e.lngLat.lng, e.lngLat.lat];
  const g = mgrsOf(ll);
  const div = document.createElement("div");
  div.innerHTML = `<b>${esc(g)}</b><br><span style="color:#555">${ll[1].toFixed(5)}, ${ll[0].toFixed(5)}</span>
    <div class="row" style="margin-top:6px"><button type="button" class="small" data-c="nw">Set NW corner</button><button type="button" class="small" data-c="se">Set SE corner</button><button type="button" class="small" data-c="unit">Add unit here</button></div>`;
  const pop = new maplibregl.Popup({ closeButton: true, maxWidth: "320px" }).setLngLat(e.lngLat).setDOMContent(div).addTo(map);
  div.querySelectorAll<HTMLButtonElement>("[data-c]").forEach((b) => {
    b.onclick = () => {
      if (b.dataset.c === "nw") scenario.ao.nw = g;
      else if (b.dataset.c === "se") scenario.ao.se = g;
      else scenario.friendlyUnits.push({ name: `Unit ${scenario.friendlyUnits.length + 1}`, grid: g });
      store();
      renderPanel();
      pop.remove();
    };
  });
});

function drawAo() {
  if (!mapReady) return;
  const { ao } = currentAo();
  const src = map.getSource("ao") as maplibregl.GeoJSONSource | undefined;
  src?.setData({
    type: "FeatureCollection",
    features: ao ? [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [...ao.ring, ao.ring[0]] } }] : [],
  });
}

function fitAo() {
  const { ao } = currentAo();
  if (ao && mapReady) map.fitBounds([ao.west, ao.south, ao.east, ao.north], { padding: 40, duration: 600 });
}

const markers: Record<string, maplibregl.Marker[]> = {};
function clearMarkers(group: string) {
  (markers[group] ?? []).forEach((m) => m.remove());
  markers[group] = [];
}
function addMarker(group: string, ll: LonLat, cls: string, label: string, popupHtml: string) {
  const el = document.createElement("div");
  el.className = `mk ${cls}`;
  el.textContent = label;
  el.setAttribute("role", "img");
  el.setAttribute("aria-label", popupHtml.replace(/<[^>]+>/g, " "));
  const m = new maplibregl.Marker({ element: el }).setLngLat(ll).setPopup(new maplibregl.Popup({ offset: 14 }).setHTML(popupHtml));
  (markers[group] ??= []).push(m);
  if ((layersOn as Record<string, boolean>)[group]) m.addTo(map);
}

function drawUnits() {
  clearMarkers("units");
  for (const u of scenario.friendlyUnits) {
    const ll = tryParse(u.grid);
    if (ll) addMarker("units", ll, "mk-unit", "", `<b>${esc(u.name)}</b><br>${esc(mgrsOf(ll))}`);
  }
}

/** Paint a per-cell array into an image laid over the grid's footprint. */
function rasterLayer(id: string, color: (k: number) => [number, number, number, number] | null, opacity: number) {
  if (!grid) return;
  const { nx, ny } = grid;
  const canvas = document.createElement("canvas");
  canvas.width = nx;
  canvas.height = ny;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(nx, ny);
  for (let i = 0; i < ny; i++) {
    const row = ny - 1 - i; // canvas row 0 is north
    for (let j = 0; j < nx; j++) {
      const c = color(i * nx + j);
      if (!c) continue;
      img.data.set(c, (row * nx + j) * 4);
    }
  }
  ctx.putImageData(img, 0, 0);
  const coords = grid.cornersLonLat();
  if (map.getLayer(id)) map.removeLayer(id);
  if (map.getSource(id)) map.removeSource(id);
  map.addSource(id, { type: "image", url: canvas.toDataURL("image/png"), coordinates: coords });
  map.addLayer({ id, type: "raster", source: id, paint: { "raster-opacity": opacity, "raster-resampling": "nearest", "raster-fade-duration": 0 } }, "ao-line");
}

function drawResult() {
  if (!mapReady || !result || !grid) return;
  const t = result.terrain;
  const mask = result.mask;
  rasterLayer("coverage", (k) => {
    if (!mask[k] || !t.coverage[k]) return null;
    const a = Math.min(230, 70 + 40 * t.coverage[k]);
    return [33, 102, 172, a];
  }, 0.75);
  rasterLayer("dead", (k) => (mask[k] && t.dead[k] ? [59, 42, 90, 210] : null), 0.8);
  clearMarkers("kt");
  clearMarkers("highs");
  clearMarkers("lows");
  t.keyTerrain.forEach((s: KeyTerrainSite) => {
    const ll = ptLL(s);
    addMarker("kt", ll, "mk-kt", s.id.slice(1), `<b>${s.id}: EMS key terrain</b><br>${esc(mgrsOf(ll))}<br>${fmt(s.z)} m; a ${scenario.keyTerrain.mastM} m mast sees ${fmt(s.seenKm2)} km² (${fmt(s.seenPct, 1)}% of the AO)`);
  });
  t.highPoints.forEach((p) => {
    const ll = ptLL(p);
    addMarker("highs", ll, "mk-hi", "", `<b>High point</b><br>${esc(mgrsOf(ll))}<br>${fmt(p.z)} m, ${fmt(p.reliefM)} m above its surroundings`);
  });
  t.lowPoints.forEach((p) => {
    const ll = ptLL(p);
    addMarker("lows", ll, "mk-lo", "", `<b>Low point</b><br>${esc(mgrsOf(ll))}<br>${fmt(p.z)} m, ${fmt(p.reliefM)} m below its surroundings`);
  });
  applyLayers();
}

function applyLayers() {
  if (!mapReady) return;
  for (const id of ["dead", "coverage", "hillshade"] as const) {
    if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", layersOn[id] ? "visible" : "none");
  }
  for (const g of ["kt", "highs", "lows", "units"] as const) {
    for (const m of markers[g] ?? []) {
      if (layersOn[g]) m.addTo(map);
      else m.remove();
    }
  }
}

// ---------------------------------------------------------------- start
renderPanel();
renderResults();
setStatus("Start with step 1, or load the example exercise.");
