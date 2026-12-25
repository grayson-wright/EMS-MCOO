import "maplibre-gl/dist/maplibre-gl.css";
import "./style.css";
import maplibregl from "maplibre-gl";
import { defineAo, type Ao } from "./core/ao";
import { lonLatToMgrs, type LonLat } from "./core/geo";
import { findGrids, parseGrid, type GridHit } from "./core/gridFinder";
import { Grid } from "./core/grid";
import { BANDS, BANNER, newScenario, readScenario, type Band, type Scenario } from "./core/scenario";
import { TERRARIUM_URL } from "./core/terrarium";
import { DEAD_ZONE_ANGLE_DEG, type KeyTerrainSite, type TerrainPoint } from "./core/terrainAnalysis";
import { AIR_LINKS, RADIOS, type Side } from "./core/radio";
import { defaultField } from "./core/pipeline";
import { EW_LIMITS, EW_SYSTEMS, ewById, type Nomination } from "./core/ew";
import type { EwEntry } from "./core/scenario";
import type { UnitEntry } from "./core/scenario";
import type { SerializedResult, WorkerMessage, WorkerStage } from "./worker";

// ---------------------------------------------------------------- state
import { aliasHint, applyReview, readFiles, reviewHtml, startReview, unitChoices, wireReview, type LoadedOrder } from "./orderReview";

const STORE = "ems-mcoo.scenario.v1";
let loaded: LoadedOrder | null = null;
let scenario: Scenario = loadStored();
let hits: GridHit[] = [];
let result: SerializedResult | null = null;
let grid: Grid | null = null;
let running = false;
const layersOn = { jam: true, df: true, ew: true, noms: true, measures: true, comms: true, commsDead: true, dead: false, coverage: false, kt: true, highs: false, lows: false, units: true, enemies: true, hillshade: true };
/** Which side's communications the map and results show. */
let view: Side = "friendly";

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
  <label for="f-order-file">Upload the order</label>
  <input id="f-order-file" type="file" multiple accept=".docx,.pdf,.pptx,.xlsx,.txt,.md,text/plain,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet">
  <p class="note">The whole OPORD or FRAGO, with annexes if you like: Word, PDF, PowerPoint, Excel or text. It is read in this browser and never uploaded.</p>
  <details ${scenario.ordersText && !loaded ? "open" : ""}>
    <summary>Or paste the text</summary>
    <textarea id="f-orders" placeholder="Paste the order text here.">${esc((scenario.ordersText ?? "").slice(0, 200000))}</textarea>
    <div class="row"><button id="b-paste" type="button">Read the pasted text</button><button id="b-find" type="button">Just list the grids</button></div>
  </details>
  ${loaded ? orderWhoHtml() : ""}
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

  <h3>Friendly stations</h3>
  <p class="note">Each CP, unit or retrans on the net. The first is net control. Pick each station's VHF radio; on HF and UHF it keeps the same kind (manpack, vehicle or mast). A unit behind a ridge only joins the net through a retrans or a unit both sides can reach.</p>
  ${unitRows("friendly")}
  <div class="row"><button type="button" data-add="friendly">Add a friendly station</button></div>

  <h3>Enemy stations (fictional)</h3>
  <p class="note">Enemy CPs and radios from paragraph 1b or the instructor's laydown. The first is his net control.</p>
  ${unitRows("enemy")}
  <div class="row"><button type="button" data-add="enemy">Add an enemy station</button></div>
  <label for="f-enemy">Enemy situation notes</label>
  <textarea id="f-enemy" style="min-height:60px">${esc(scenario.enemyNotes)}</textarea>

  <h3>Electronic warfare (fictional laydown)</h3>
  <p class="note">Jammers and direction-finding (DF) sites. Each side's EW is laid over the other side's coverage on the band you are looking at. Enemy systems use ODIN WEG frequency spans and ranges; friendly ones are generic presets. Results has a button that suggests likely enemy sites.</p>
  <h4>Ours</h4>
  ${ewRows("friendly")}
  <div class="row"><button type="button" data-addew="friendly">Add a friendly jammer or DF site</button></div>
  <h4>Enemy</h4>
  ${ewRows("enemy")}
  <div class="row"><button type="button" data-addew="enemy">Add an enemy jammer or DF site</button></div>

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

  <h2><span class="n">3</span>Terrain, key terrain and coverage</h2>
  <div class="row"><button type="button" class="pri" id="b-run" ${!ao || running ? "disabled" : ""}>${running ? "Running…" : "Run the analysis"}</button></div>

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
  drawMeasures();
}

const unitsOf = (side: Side): UnitEntry[] => (side === "friendly" ? scenario.friendlyUnits : scenario.enemyUnits);
const ewOf = (side: Side): EwEntry[] => {
  scenario.ew ??= { show: true, friendly: [], enemy: [] };
  return scenario.ew[side];
};

function ewRows(side: Side): string {
  const list = ewOf(side);
  if (!list.length) return `<p class="note">None yet.</p>`;
  const systems = EW_SYSTEMS.filter((x) => x.side === side);
  return `<div class="units">${list
    .map((e, i) => `<div class="unit">
      <div class="u"><input type="text" aria-label="${side} EW ${i + 1} name" data-ewside="${side}" data-ew="${i}" data-f="name" value="${esc(e.name)}">
      <input type="text" aria-label="${side} EW ${i + 1} grid" data-ewside="${side}" data-ew="${i}" data-f="grid" value="${esc(e.grid)}" class="${e.grid && !tryParse(e.grid) ? "bad" : ""}">
      <button type="button" class="small" data-ewside="${side}" data-ewdel="${i}" aria-label="Remove ${side} EW ${i + 1}">✕</button></div>
      <div class="u2"><select aria-label="${side} EW ${i + 1} system" data-ewside="${side}" data-ew="${i}" data-f="system">${systems.map((x) => `<option value="${x.id}" ${ewById(e.system, side).id === x.id ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select></div>
      ${e.grid && !tryParse(e.grid) ? `<span class="hint bad">Grid not readable</span>` : ""}</div>`)
    .join("")}</div>`;
}

function unitRows(side: Side): string {
  const units = unitsOf(side);
  if (!units.length) return `<p class="note">None yet. Add one, use a grid from the order, or click the map.</p>`;
  const radios = RADIOS.filter((r) => r.side === side);
  return `<div class="units">${units
    .map((u, i) => {
      const st = result?.comms[side].net.stations.find((_, n) => result!.comms[side].placed[n]?.index === i);
      const state = !u.grid ? "" : !tryParse(u.grid) ? `<span class="hint bad">Grid not readable</span>` : st ? (st.onNet ? `<span class="hint">${i === 0 ? "Net control" : `On the net via ${esc(st.via)} (${fmt(st.linkDb, 0)} dB)`}</span>` : `<span class="hint bad">Can't reach the net: needs a retrans or a unit in between</span>`) : "";
      return `<div class="unit">
      <div class="u"><input type="text" aria-label="${side} station ${i + 1} name" data-side="${side}" data-u="${i}" data-f="name" value="${esc(u.name)}">
      <input type="text" aria-label="${side} station ${i + 1} grid" data-side="${side}" data-u="${i}" data-f="grid" value="${esc(u.grid)}" class="${u.grid && !tryParse(u.grid) ? "bad" : ""}">
      <button type="button" class="small" data-side="${side}" data-del="${i}" aria-label="Remove ${side} station ${i + 1}">✕</button></div>
      <div class="u2"><select aria-label="${side} station ${i + 1} radio" data-side="${side}" data-u="${i}" data-f="radio">${radios.map((r) => `<option value="${r.id}" ${(u.radio ?? radios[0].id) === r.id ? "selected" : ""}>${esc(r.name)}</option>`).join("")}</select>
      <label class="ck"><input type="checkbox" data-side="${side}" data-u="${i}" data-f="retrans" ${u.retrans ? "checked" : ""}> Retrans</label></div>
      ${state}</div>`;
    })
    .join("")}</div>`;
}

function orderWhoHtml(): string {
  const l = loaded!;
  const o = scenario.orderReader ?? { me: "", aliases: "", gzd: "", files: [] };
  const { issuer, units } = unitChoices(l.text);
  const me = o.me || issuer;
  return `<div class="filebox">
    <p>${l.summary.map(esc).join("<br>")}</p>
    ${l.warnings.map((w) => `<p class="warn">${esc(w)}</p>`).join("")}
    <label for="f-me">Who are you? Your unit as the order writes it</label>
    <input id="f-me" type="text" list="me-list" value="${esc(me)}" placeholder="e.g. TF Salado, 1/3, 2d Bn">
    <datalist id="me-list">${units.map((u) => `<option value="${esc(u)}"></option>`).join("")}</datalist>
    <p class="hint" id="me-hint">${esc(aliasHint(me))}</p>
    <div class="two">
      <div><label for="f-aka">Other names (comma separated)</label><input id="f-aka" type="text" value="${esc(o.aliases)}" placeholder="1st Bn, 1ST BN"></div>
      <div><label for="f-gzd">Grid zone if left off</label><input id="f-gzd" type="text" value="${esc(o.gzd)}" placeholder="from the order"></div>
    </div>
    <div class="row"><button type="button" class="pri" id="b-locate">Find the locations</button></div>
  </div>`;
}

function openReview() {
  if (!loaded) return;
  const o = scenario.orderReader!;
  startReview(loaded.text, o);
  showReview();
}

function showReview() {
  const el = $("review");
  el.innerHTML = reviewHtml(loaded!);
  el.hidden = false;
  wireReview(el, showReview);
  $("rv-close").onclick = () => (el.hidden = true);
  $("rv-apply").onclick = () => {
    const r = applyReview(scenario);
    el.hidden = true;
    clearResult();
    store();
    renderPanel();
    fitAo();
    setStatus(`${r.aoFrom ? `AO set from ${r.aoFrom}. ` : "No AO set: pick a boundary or corners, or type them in step 2. "}Added ${r.friendly} friendly and ${r.enemy} enemy station${r.enemy === 1 ? "" : "s"} and ${r.measures} control measure${r.measures === 1 ? "" : "s"}. Check the radios in step 2, then run the analysis.`);
  };
}

function renderHits(): string {
  if (!hits.length) return "";
  return hits
    .map(
      (h, i) => `<li><code>${esc(h.text)}</code> <span class="note">${h.kind === "mgrs" ? "MGRS" : "lat/long"}${h.role !== "unknown" ? `, looks like the ${h.role.toUpperCase()} corner` : ""}</span>
      <span class="ctx">…${esc(h.before.slice(-50))}</span>
      <span class="row" style="margin-top:4px"><button type="button" class="small" data-hit="${i}" data-as="nw">Use as NW</button><button type="button" class="small" data-hit="${i}" data-as="se">Use as SE</button><button type="button" class="small" data-hit="${i}" data-as="unit">Friendly station</button><button type="button" class="small" data-hit="${i}" data-as="enemy">Enemy station</button><button type="button" class="small" data-hit="${i}" data-as="show">Show</button></span></li>`,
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

  ($("f-order-file") as HTMLInputElement).onchange = async (e) => {
    const files = [...((e.target as HTMLInputElement).files ?? [])];
    if (!files.length) return;
    try {
      loaded = await readFiles(files, (msg) => setStatus(msg));
      scenario.ordersText = loaded.text.slice(0, 400000);
      scenario.orderReader = { me: scenario.orderReader?.me ?? "", aliases: scenario.orderReader?.aliases ?? "", gzd: "", files: loaded.files };
      hits = [];
      store();
      renderPanel();
      setStatus(loaded.text.trim() ? "Read the order. Say which unit you are, then press Find the locations." : "No text could be read from that file.", !loaded.text.trim());
      ($("f-me") as HTMLInputElement | null)?.focus();
    } catch (err) {
      setStatus(`Could not read the file: ${(err as Error).message}`, true);
    }
  };
  $("b-paste").onclick = () => {
    const text = scenario.ordersText ?? "";
    if (!text.trim()) return setStatus("Paste the order text first.", true);
    loaded = { text, files: ["pasted text"], summary: [`Pasted text, ${text.length.toLocaleString("en-US")} characters`], warnings: [] };
    scenario.orderReader = { me: scenario.orderReader?.me ?? "", aliases: scenario.orderReader?.aliases ?? "", gzd: "", files: loaded.files };
    hits = [];
    store();
    renderPanel();
    setStatus("Say which unit you are, then press Find the locations.");
  };
  if (loaded) {
    const sync = () => {
      scenario.orderReader = {
        me: ($("f-me") as HTMLInputElement).value.trim(),
        aliases: ($("f-aka") as HTMLInputElement).value,
        gzd: ($("f-gzd") as HTMLInputElement).value.trim(),
        files: loaded!.files,
      };
      $("me-hint").textContent = aliasHint(scenario.orderReader.me);
      store();
    };
    ["f-me", "f-aka", "f-gzd"].forEach((id) => $(id).addEventListener("input", sync));
    sync();
    $("b-locate").onclick = () => {
      sync();
      if (!scenario.orderReader!.me) setStatus("Say which unit you are first, so the app can tell your unit and AO from the others.", true);
      else openReview();
    };
  }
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
      else if (b.dataset.as === "unit") scenario.friendlyUnits.push({ name: nameFrom(h.before) || `Unit ${scenario.friendlyUnits.length + 1}`, grid: h.text });
      else if (b.dataset.as === "enemy") scenario.enemyUnits.push({ name: nameFrom(h.before) || `Enemy ${scenario.enemyUnits.length + 1}`, grid: h.text });
      else {
        map.flyTo({ center: h.lonLat, zoom: 11 });
        return;
      }
      store();
      renderPanel();
    };
  });
  document.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-u]").forEach((el) => {
    el.addEventListener("change", () => {
      const u = unitsOf(el.dataset.side as Side)[Number(el.dataset.u)] as unknown as Record<string, unknown>;
      u[el.dataset.f!] = el instanceof HTMLInputElement && el.type === "checkbox" ? el.checked : el.value.trim();
      unitsChanged();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-del]").forEach((b) => {
    b.onclick = () => {
      unitsOf(b.dataset.side as Side).splice(Number(b.dataset.del), 1);
      unitsChanged();
    };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-add]").forEach((b) => {
    b.onclick = () => {
      const side = b.dataset.add as Side;
      unitsOf(side).push({ name: side === "friendly" ? `Unit ${scenario.friendlyUnits.length + 1}` : `Enemy ${scenario.enemyUnits.length + 1}`, grid: "" });
      store();
      renderPanel();
    };
  });
  document.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-ew]").forEach((el) => {
    el.addEventListener("change", () => {
      const e = ewOf(el.dataset.ewside as Side)[Number(el.dataset.ew)] as unknown as Record<string, unknown>;
      e[el.dataset.f!] = el.value.trim();
      unitsChanged();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-ewdel]").forEach((b) => {
    b.onclick = () => {
      ewOf(b.dataset.ewside as Side).splice(Number(b.dataset.ewdel), 1);
      unitsChanged();
    };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-addew]").forEach((b) => {
    b.onclick = () => {
      const side = b.dataset.addew as Side;
      const list = ewOf(side);
      list.push({ name: `${side === "friendly" ? "EW" : "Enemy EW"} ${list.length + 1}`, grid: "", system: EW_SYSTEMS.find((x) => x.side === side)!.id });
      store();
      renderPanel();
    };
  });
  $("b-run").onclick = () => run("all");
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

/** A unit name from the words just before a grid ("2d Bn CP vic 18S ..."), or "". */
function nameFrom(before: string): string {
  const m = before.match(/([A-Z0-9][\w/ .-]{1,40}?)\s*(?:vic\.?|vicinity|at|located at|loc|grid|IVO|in vicinity of)?\s*[:,(]?\s*$/i);
  const t = (m?.[1] ?? "").replace(/^.*[.;]\s*/, "").trim();
  return t.length >= 2 && t.length <= 40 ? t : "";
}

let commsTimer = 0;
/** Units changed: save, redraw, and if terrain is already loaded, re-run the comms step only. */
function unitsChanged() {
  store();
  renderPanel();
  if (result && !running) {
    clearTimeout(commsTimer);
    commsTimer = window.setTimeout(() => run("comms"), 400);
  }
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
const STAGE_TEXT: Record<WorkerStage, string> = {
  friendly: "Working out friendly coverage",
  enemy: "Working out enemy coverage",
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
let rerunComms = false;
let nominateNext = false;
function run(kind: "all" | "comms" = "all") {
  const { ao } = currentAo();
  if (!ao) return;
  if (running) {
    // A change made while a run is going (a station, a band) is picked up as soon as it finishes.
    if (kind === "comms") rerunComms = true;
    return;
  }
  running = true;
  if (kind === "all") clearResult();
  renderPanel();
  worker ??= new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  const t0 = performance.now();
  const weights: Record<WorkerStage, [number, number]> = { ao: [0, 0.02], tiles: [0.02, 0.3], grid: [0.32, 0.13], terrain: [0.45, 0.25], friendly: [0.7, 0.15], enemy: [0.85, 0.15] };
  worker.onmessage = (e: MessageEvent<WorkerMessage>) => {
    const m = e.data;
    if (m.type === "progress") {
      const [a, w] = weights[m.stage];
      setStatus(`${STAGE_TEXT[m.stage]}${m.stage === "friendly" || m.stage === "enemy" ? ` on ${scenario.comms.band ?? "VHF"}` : ""} (${m.done} of ${m.total})`, false, a + (w * m.done) / Math.max(m.total, 1));
    } else if (m.type === "error") {
      running = false;
      setStatus(`The analysis stopped: ${m.message}`, true);
      renderPanel();
    } else {
      running = false;
      // Keep the last nominations until the student asks again.
      if (!m.result.comms.nominations && result?.comms.nominations) m.result.comms.nominations = result.comms.nominations;
      result = m.result;
      const g = m.result.grid;
      grid = new Grid({ zone: g.zone, north: g.north }, g.x0, g.y0, g.nx, g.ny, g.cell, m.result.Z);
      setStatus(kind === "all" ? `Done in ${((performance.now() - t0) / 1000).toFixed(1)} s: ${fmt(g.nx * g.ny)} cells at ${g.cell} m from ${m.result.tilesFetched} elevation tiles.` : `Coverage updated in ${((performance.now() - t0) / 1000).toFixed(1)} s.`);
      renderPanel();
      renderResults();
      drawResult();
      if (rerunComms) {
        rerunComms = false;
        run("comms");
      }
    }
  };
  worker.onerror = (e) => {
    running = false;
    worker?.terminate();
    worker = null;
    setStatus(`The analysis stopped: ${e.message || "unknown error"}`, true);
    renderPanel();
  };
  const nominate = nominateNext;
  nominateNext = false;
  worker.postMessage({ scenario: JSON.parse(JSON.stringify(scenario)), kind, nominate });
}

function clearResult() {
  result = null;
  grid = null;
  for (const id of ["dead", "coverage", "comms", "commsDead", "jam", "df"]) {
    if (map.getLayer(id)) map.removeLayer(id);
    if (map.getSource(id)) map.removeSource(id);
  }
  clearMarkers("kt");
  clearMarkers("highs");
  clearMarkers("lows");
  clearMarkers("noms");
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
    <p class="note">Enter the AO corners and your stations, then press <b>Run the analysis</b>. It finds:</p>
    <ul class="note">
      <li><b>Where each side can talk on VHF</b> from where its stations sit: friendly in green, enemy in red.</li>
      <li><b>Comms dead zones</b>: AO ground no station on the net can reach. A ridge blocks the net until a retrans or a unit sits where both sides can reach it.</li>
      <li><b>Retrans sites</b> on key terrain that would close the biggest gaps.</li>
      <li><b>EMS key terrain</b>, high and low points.</li>
    </ul>
    <p class="note">Add jammers and DF sites to see enemy jamming on our overlay (red hatching) and ours on his (green hatching).</p>`;
    return;
  }
  const t = result.terrain;
  const k = scenario.keyTerrain;
  const c = result.comms[view];
  const net = c.net;
  const sideWord = view === "friendly" ? "we" : "the enemy";
  const units = unitsOf(view);
  el.innerHTML = `<h2>Results</h2>
  <div class="seg" role="group" aria-label="View">
    <button type="button" data-view="friendly" aria-pressed="${view === "friendly"}" class="${view === "friendly" ? "on-f" : ""}">Friendly view</button>
    <button type="button" data-view="enemy" aria-pressed="${view === "enemy"}" class="${view === "enemy" ? "on-e" : ""}">Enemy view</button>
  </div>
  ${bandControls()}

  ${
    !c.placed.length
      ? `<p class="notice">No ${view} stations with readable grids yet. Add them on the left; coverage updates by itself.</p>`
      : `<div class="big">
    <div><b class="${view === "friendly" ? "tf" : "te"}">${fmt(net.talkPct, 1)}%</b><span>${bandWords(c, sideWord).talk} (${fmt(net.talkKm2)} km²)</span></div>
    <div><b>${fmt(net.deadKm2)}</b><span>${bandWords(c, sideWord).dead}</span></div>
  </div>
  ${bandWords(c, sideWord).note ? `<p class="note">${bandWords(c, sideWord).note}</p>` : ""}
  <div class="scroll"><table>
    <thead><tr><th>Station</th><th>${c.band === "SATCOM" ? "Look at the satellite" : c.band === "GNSS" ? "Sky at the station" : "Link to the net"}</th><th class="num">${c.band === "SATCOM" || c.band === "GNSS" ? "" : "Reaches (km²)"}</th></tr></thead>
    <tbody>${net.stations
      .map((st, n) => {
        if (c.band === "SATCOM" || c.band === "GNSS") {
          const ok = st.onNet ? (c.band === "SATCOM" ? st.linkDb >= 30 ? "Clear by more than 30°" : `Clear by ${fmt(st.linkDb, 1)}°` : "Open sky") : `<b class="bad">${c.band === "SATCOM" ? "Masked by terrain" : "Degraded: terrain hides much of the sky"}</b>`;
          return `<tr><td>${esc(st.name)}</td><td>${ok}</td><td></td></tr>`;
        }
        if (c.band === "AIR") return `<tr><td>${esc(st.name)}</td><td>Ground station</td><td class="num">${fmt(st.coverKm2)}</td></tr>`;
        const link = n === 0 ? "Net control" : st.onNet ? `Via ${esc(st.via)}, ${fmt(st.linkDb)} dB${st.hops > 1 ? `, ${st.hops} hops` : ""}` : `<b class="bad">No link</b>: blocked by terrain or range`;
        return `<tr><td>${esc(st.name)}${st.retrans ? " <span class='note'>(RTX)</span>" : ""}</td><td>${link}</td><td class="num">${fmt(st.coverKm2)}</td></tr>`;
      })
      .join("")}</tbody>
  </table></div>
  ${c.band === "VHF" || c.band === "UHF" ? `<h3>Retrans plan</h3>
  ${
    c.retrans.length
      ? `<p class="note">Sites on key terrain (K) or high points (H), chosen one at a time with a mast-mounted ${view === "friendly" ? "retrans" : "R-168-25UE"}: each links to the net as it stands, including the retrans before it, and adds the most AO coverage. Add them in order.</p>
    <div class="scroll"><table><thead><tr><th>#</th><th>Site</th><th>Grid (MGRS)</th><th class="num">Adds (km²)</th><th>Links to</th><th></th></tr></thead><tbody>${c.retrans
      .map((r, i) => `<tr><td>${r.step}</td><td><b>${r.siteId}</b></td><td>${esc(mgrsOf(ptLL(r)))}</td><td class="num">${fmt(r.gainKm2)}</td><td>${esc(r.linksTo)} (${fmt(r.linkDb)} dB)</td><td><button type="button" class="small" data-rtx="${i}">Add</button></td></tr>`)
      .join("")}</tbody></table></div>
    ${c.retrans.length > 1 ? `<div class="row"><button type="button" class="small" id="b-rtx-all">Add all ${c.retrans.length}</button></div>` : ""}`
      : `<p class="note">No hilltop links to the net and adds coverage. Move a station, add one in between, or check the radios.</p>`
  }` : ""}
  ${ewSection(c)}`
  }
  ${nominationSection()}

  <h3>Terrain</h3>
  <div class="big">
    <div><b>${fmt(result.ao.areaKm2)}</b><span>km² in the AO</span></div>
    <div><b>${fmt(t.zMin)}–${fmt(t.zMax)} m</b><span>elevation range on the grid</span></div>
    <div><b>${fmt(t.deadZoneKm2)}</b><span>km² of masked ground: draws and valleys (${fmt(t.deadZonePct, 1)}% of the AO)</span></div>
    <div><b>${fmt(100 - t.uncoveredPct, 1)}%</b><span>of the AO seen from at least one screened hilltop</span></div>
  </div>
  <p class="note">Mean AO elevation ${fmt(t.zMeanAo)} m; ${fmt(t.waterPctAo, 1)}% of the AO is water or sea level.</p>

  <h3>Map layers</h3>
  <div class="layers">
    ${layerBox("comms", view === "friendly" ? "Where we can talk (green, darker = stronger)" : "Where the enemy can talk (red, darker = stronger)", view === "friendly" ? "#1b7837" : "#b2182b")}
    ${layerBox("commsDead", "Comms dead zones: no station on the net reaches", "#4d4d4d")}
    ${layerBox("jam", view === "friendly" ? "Enemy jamming denies us (red hatching)" : "Our jamming denies him (green hatching)", view === "friendly" ? "repeating-linear-gradient(45deg,#c0001a 0 2px,transparent 2px 5px)" : "repeating-linear-gradient(45deg,#00a03c 0 2px,transparent 2px 5px)")}
    ${layerBox("df", view === "friendly" ? "Enemy DF hears our field radios (yellow)" : "Our DF hears his field radios (yellow)", "repeating-linear-gradient(-45deg,#e8b400 0 2px,transparent 2px 5px)")}
    ${layerBox("ew", "Jammers and DF sites", "#ffd400")}
    ${layerBox("noms", "Likely enemy sites (suggested)", "#ffffff")}
    ${layerBox("units", "Friendly stations", "#80b4ff")}
    ${layerBox("enemies", "Enemy stations", "#d7263d")}
    ${layerBox("measures", "Control measures and boundaries from the order", "#6a3d9a")}
    ${layerBox("dead", "Masked ground (terrain only)", "#3b2a5a")}
    ${layerBox("coverage", "Key-terrain coverage (darker = seen from more hilltops)", "#2166ac")}
    ${layerBox("kt", `EMS key terrain K1–K${t.keyTerrain.length}`, "#ffffff")}
    ${layerBox("highs", "High points", "#f4e3c1")}
    ${layerBox("lows", "Low points", "#1f78b4")}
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
  el.querySelectorAll<HTMLInputElement>("[data-layer]").forEach((cb) => {
    cb.onchange = () => {
      (layersOn as Record<string, boolean>)[cb.dataset.layer!] = cb.checked;
      applyLayers();
    };
  });
  el.querySelectorAll<HTMLButtonElement>("[data-view]").forEach((b) => {
    b.onclick = () => {
      view = b.dataset.view as Side;
      renderResults();
      drawComms();
    };
  });
  wireBandControls();
  wireNominations();
  const addRtx = (r: (typeof c.retrans)[number]) => units.push({ name: `RTX at ${r.siteId}`, grid: mgrsOf(ptLL(r)), radio: view === "friendly" ? "vhf-mast" : "r168-25ue-mast", retrans: true });
  el.querySelectorAll<HTMLButtonElement>("[data-rtx]").forEach((b) => {
    b.onclick = () => {
      // A later step links through the earlier ones, so add those first.
      const r = c.retrans[Number(b.dataset.rtx)];
      for (const p of c.retrans) if (p.step <= r.step && !units.some((u) => u.name === `RTX at ${p.siteId}`)) addRtx(p);
      unitsChanged();
    };
  });
  const all = el.querySelector<HTMLButtonElement>("#b-rtx-all");
  if (all) all.onclick = () => {
    for (const p of c.retrans) if (!units.some((u) => u.name === `RTX at ${p.siteId}`)) addRtx(p);
    unitsChanged();
  };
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

/** What the other side's jammers and DF do to the net in view. */
function ewSection(c: SerializedResult["comms"]["friendly"]): string {
  const them = view === "friendly" ? "enemy" : "friendly";
  const title = view === "friendly" ? `Enemy EW against our ${c.band}` : `Our EW against his ${c.band}`;
  const placed = c.ewPlaced ?? [];
  if (!placed.length) return `<h3>${title}</h3><p class="note">No ${them === "enemy" ? "enemy" : "friendly"} jammers or DF sites placed. Add them under Electronic warfare on the left${view === "friendly" ? ", or use Suggest likely enemy sites below" : ""}.</p>`;
  const e = c.ew;
  if (!e) return `<h3>${title}</h3><p class="note">Add ${view} stations to see what the ${them} EW does to them.</p>`;
  const lim = c.band === "GNSS" ? `GPS L1 at ${EW_LIMITS.gnssSignalDbm} dBm, receiver tolerates J/S up to ${EW_LIMITS.gnssTolDb} dB` : c.band === "SATCOM" ? `downlink ${EW_LIMITS.satDownDbm} dBm at the terminal, ${EW_LIMITS.satOffAxisDb} dB off-axis rejection` : `a link is lost where the jammer arrives at or above the wanted signal (J/S ≥ ${EW_LIMITS.jsReqDb} dB)`;
  const rows = e.stations
    .map((st) => `<tr><td>${esc(st.name)}</td><td>${st.jammedBy.length ? `<b class="bad">${esc(st.jammedBy.join(", "))}</b>` : "Not jammed"}</td><td>${c.band === "GNSS" || c.band === "SATCOM" ? "n/a" : st.heardBy.length ? `<b class="warn-t">${esc(st.heardBy.join(", "))}</b>` : "Not heard"}</td></tr>`)
    .join("");
  const sys = placed.map((p) => `${esc(p.name)}: ${esc(ewById(p.systemId, them).name)}`).join("; ");
  return `<h3>${title}</h3>
  <div class="big">
    <div><b class="${view === "friendly" ? "te" : "tf"}">${fmt(e.jammedPctOfTalk, 0)}%</b><span>of ${view === "friendly" ? "our" : "his"} coverage jammed (${fmt(e.jammedKm2)} km²)</span></div>
    <div><b>${c.band === "GNSS" || c.band === "SATCOM" ? "n/a" : fmt(e.heardKm2)}</b><span>${c.band === "GNSS" || c.band === "SATCOM" ? "DF: not modelled on this band" : `km² where ${view === "friendly" ? "a friendly" : "an enemy"} field radio is heard by ${them} DF`}</span></div>
  </div>
  <div class="scroll"><table><thead><tr><th>Station</th><th>Jammed by</th><th>Heard by DF</th></tr></thead><tbody>${rows}</tbody></table></div>
  <p class="note">${sys}.${e.outOfBand.length ? ` Can't reach this band: ${esc(e.outOfBand.join(", "))}.` : ""} Rule: ${lim}. Jamming is shown only where the net would otherwise work.${view === "friendly" ? " Enemy power figures are planner values; spans and ranges come from ODIN." : " Friendly EW uses generic presets. Replace them only with publicly releasable values: nothing classified or CUI goes in this tool."}</p>`;
}

function nominationSection(): string {
  const n = result?.comms.nominations;
  const roleWord: Record<Nomination["role"], string> = { cp: "CP", jammer: "Jammer", df: "DF site" };
  let body = "";
  if (n) {
    if (!n.list.length) body = `<p class="note">${esc(n.note)}</p>`;
    else
      body = `<div class="scroll"><table><thead><tr><th>Role</th><th>Site</th><th>Grid (MGRS)</th><th class="num">km²</th><th class="num">To us (km)</th><th></th></tr></thead><tbody>${n.list
        .map((x, i) => `<tr title="${esc(x.why)}"><td>${roleWord[x.role]}</td><td><b>${x.siteId}</b></td><td>${esc(mgrsOf(ptLL(x)))}</td><td class="num">${fmt(x.scoreKm2)}</td><td class="num">${fmt(x.nearestFriendlyKm, 1)}</td><td><button type="button" class="small" data-nom="${i}">Add</button></td></tr>`)
        .join("")}</tbody></table></div>
      <p class="note">km²: AO area a 10 m mast there sees (CP), our ${esc(scenario.comms.band ?? "VHF")} coverage it would jam (jammer, as ${esc(n.jammerId ? ewById(n.jammerId, "enemy").name : "none")}), or ground where it hears our field radio (DF, as ${esc(n.dfId ? ewById(n.dfId, "enemy").name : "none")}). Templated: high ground nearer his stations than ours, at least 5 km from our nearest station, within the system's stated range. Accept, move or delete each one; adding it puts it on the left.</p>`;
  }
  return `<h3>Likely enemy sites</h3>
  ${n ? "" : `<p class="note">Templates enemy CPs, jammers and DF sites on high ground on his side, for the band in view.</p>`}
  <div class="row"><button type="button" id="b-nom" ${running ? "disabled" : ""}>${n ? "Suggest again" : "Suggest likely enemy sites"}</button></div>
  ${body}`;
}

function wireNominations() {
  const b = document.getElementById("b-nom");
  if (b) b.onclick = () => {
    nominateNext = true;
    run("comms");
  };
  const n = result?.comms.nominations;
  document.querySelectorAll<HTMLButtonElement>("[data-nom]").forEach((btn) => {
    btn.onclick = () => {
      if (!n) return;
      const x = n.list[Number(btn.dataset.nom)];
      const grid = mgrsOf(ptLL(x));
      if (x.role === "cp") scenario.enemyUnits.push({ name: `Enemy CP at ${x.siteId}`, grid, radio: "r168-25ue-mast" });
      else {
        const sys = x.role === "jammer" ? n.jammerId : n.dfId;
        ewOf("enemy").push({ name: `${x.role === "jammer" ? "Jammer" : "DF"} at ${x.siteId}`, grid, system: sys ?? "leer2" });
      }
      btn.disabled = true;
      unitsChanged();
    };
  });
}

/** Band picker and the settings that go with each band. */
function bandControls(): string {
  const cm = scenario.comms;
  const band = cm.band ?? "VHF";
  const opt = (v: string, label: string, cur: string | undefined) => `<option value="${esc(v)}" ${v === cur ? "selected" : ""}>${esc(label)}</option>`;
  let extra = "";
  if (band === "VHF" || band === "UHF" || band === "HF") {
    const cur = band === "VHF" ? (view === "friendly" ? cm.friendlyField : cm.enemyField) : (cm.fieldByBand?.[band]?.[view] ?? defaultField(band, view));
    extra += `<label for="s-field">Radio carried in the field</label>
    <select id="s-field">${RADIOS.filter((r) => r.side === view && r.band === band && r.cls !== "mast").map((r) => opt(r.id, r.name, cur)).join("")}</select>`;
  }
  if (band === "HF") {
    extra += `<div class="two"><div><label for="s-hfp">Ionosphere</label><select id="s-hfp">${opt("day", "Day", cm.hfPeriod ?? "day")}${opt("night", "Night", cm.hfPeriod ?? "day")}</select></div>
    <div><label for="s-hff">Frequency (MHz)</label><input id="s-hff" type="number" min="2" max="30" step="0.1" value="${cm.hfFreqMHz ?? 5}"></div></div>
    <p class="hint">NVIS needs a frequency below the critical frequency: about 7 MHz by day and 4 MHz by night (planner climatology).</p>`;
  }
  if (band === "AIR") {
    extra += `<label for="s-air">Link</label><select id="s-air">${AIR_LINKS.filter((r) => r.side === "both" || r.side === view).map((r) => opt(r.id, r.name, cm.airLink ?? AIR_LINKS[0].id)).join("")}</select>
    <label for="s-alt">Aircraft or UAS height above ground (m)</label><input id="s-alt" type="number" min="10" max="15000" step="10" value="${cm.airAltM ?? 300}">`;
  }
  if (band === "SATCOM") {
    const v = cm.satLon?.[view];
    extra += `<label for="s-sat">Satellite longitude (degrees, east positive, west negative)</label>
    <input id="s-sat" type="number" min="-180" max="180" step="0.1" value="${v ?? ""}" placeholder="from the ${view === "friendly" ? "SATCOM plan" : "threat brief"}">
    <p class="hint">${view === "friendly" ? "Use the slot in your SATCOM access plan." : "Enemy SATCOM (R-438 / R-441) is C-band; enter the satellite the instructor gives."} Only the look angle is modelled.</p>`;
  }
  return `<label for="s-band">Band</label><select id="s-band">${BANDS.map((b) => opt(b.id, b.name, band)).join("")}</select>${extra}`;
}

function wireBandControls() {
  const cm = scenario.comms;
  const on = (id: string, f: (v: string) => void) => {
    const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null;
    if (el) el.onchange = () => {
      f(el.value);
      unitsChanged();
    };
  };
  on("s-band", (v) => (cm.band = v as Band));
  on("s-field", (v) => {
    const band = cm.band ?? "VHF";
    if (band === "VHF") {
      if (view === "friendly") cm.friendlyField = v;
      else cm.enemyField = v;
    } else if (band === "UHF" || band === "HF") {
      cm.fieldByBand ??= {};
      const cur = cm.fieldByBand[band] ?? { friendly: defaultField(band, "friendly"), enemy: defaultField(band, "enemy") };
      cur[view] = v;
      cm.fieldByBand[band] = cur;
    }
  });
  on("s-hfp", (v) => (cm.hfPeriod = v === "night" ? "night" : "day"));
  on("s-hff", (v) => (cm.hfFreqMHz = clamp(Number(v), 2, 30, 5)));
  on("s-air", (v) => (cm.airLink = v));
  on("s-alt", (v) => (cm.airAltM = clamp(Number(v), 10, 15000, 300)));
  on("s-sat", (v) => {
    cm.satLon ??= { friendly: null, enemy: null };
    cm.satLon[view] = v.trim() === "" ? null : clamp(Number(v), -180, 180, 0);
  });
}

/** Words for the summary boxes, by band. */
function bandWords(c: SerializedResult["comms"]["friendly"], who: string): { talk: string; dead: string; note: string } {
  switch (c.band) {
    case "SATCOM":
      return c.sky?.elDeg === undefined
        ? { talk: "of the AO with a clear look at the satellite", dead: "km² not worked out: enter the satellite longitude", note: "" }
        : {
            talk: "of the AO with a clear look at the satellite",
            dead: "km² where terrain masks the satellite",
            note: `Satellite at azimuth ${fmt(c.sky.azDeg ?? 0)}° true, elevation ${fmt(c.sky.elDeg, 1)}° from the AO centre. ${c.sky.elDeg < 5 ? "That is below the 5° minimum, so the satellite can't be used from this AO." : "Masked where the terrain horizon in that direction is within 1° of the look angle."}`,
          };
    case "GNSS":
      return { talk: "of the AO with at least 80% of the sky above 10° open", dead: "km² where terrain hides much of the sky: fewer satellites, worse fixes", note: `Mean open sky ${fmt(c.sky?.meanOpenPct ?? 0)}%. Terrain only here; jamming (for example R-330Zh on L1 and L2) is below.` };
    case "AIR":
      return { talk: `of the AO where ${who === "we" ? "our" : "the enemy's"} aircraft can talk to a ground station`, dead: "km² where no ground station reaches the aircraft", note: esc(c.fieldName) };
    case "HF":
      return { talk: `of the AO where ${who} can talk on HF`, dead: "km² that no station reaches on ground wave or NVIS", note: `${esc(c.fieldName)}. HF ground wave plus NVIS sky wave; terrain matters little once NVIS works.` };
    default:
      return { talk: `of the AO where ${who} can talk on the net`, dead: "km² of comms dead zones: no station on the net reaches", note: "" };
  }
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
  map.addSource("measures", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({ id: "measures", type: "line", source: "measures", paint: { "line-color": "#6a3d9a", "line-width": 2, "line-dasharray": [2, 1] } });
  drawAo();
  drawUnits();
  drawMeasures();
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
    <div class="row" style="margin-top:6px"><button type="button" class="small" data-c="nw">Set NW corner</button><button type="button" class="small" data-c="se">Set SE corner</button><button type="button" class="small" data-c="unit">Friendly station</button><button type="button" class="small" data-c="enemy">Enemy station</button><button type="button" class="small" data-c="few">Our jammer or DF</button><button type="button" class="small" data-c="eew">Enemy jammer or DF</button></div>`;
  const pop = new maplibregl.Popup({ closeButton: true, maxWidth: "320px" }).setLngLat(e.lngLat).setDOMContent(div).addTo(map);
  div.querySelectorAll<HTMLButtonElement>("[data-c]").forEach((b) => {
    b.onclick = () => {
      if (b.dataset.c === "nw") scenario.ao.nw = g;
      else if (b.dataset.c === "se") scenario.ao.se = g;
      else if (b.dataset.c === "unit") scenario.friendlyUnits.push({ name: `Unit ${scenario.friendlyUnits.length + 1}`, grid: g });
      else if (b.dataset.c === "few" || b.dataset.c === "eew") {
        const side: Side = b.dataset.c === "few" ? "friendly" : "enemy";
        const list = ewOf(side);
        list.push({ name: `${side === "friendly" ? "EW" : "Enemy EW"} ${list.length + 1}`, grid: g, system: EW_SYSTEMS.find((x) => x.side === side)!.id });
      }
      else scenario.enemyUnits.push({ name: `Enemy ${scenario.enemyUnits.length + 1}`, grid: g });
      pop.remove();
      if (b.dataset.c === "nw" || b.dataset.c === "se") {
        store();
        renderPanel();
      } else unitsChanged();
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
  clearMarkers("enemies");
  clearMarkers("ew");
  for (const side of ["friendly", "enemy"] as const) {
    ewOf(side).forEach((e) => {
      const ll = tryParse(e.grid);
      if (!ll) return;
      const sys = ewById(e.system, side);
      const label = sys.jam ? "J" : "DF";
      addMarker("ew", ll, `mk-ew ${side === "friendly" ? "f" : "e"}`, label, `<b>${esc(e.name)}</b> (${side === "friendly" ? "ours" : "enemy"})<br>${esc(mgrsOf(ll))}<br>${esc(sys.name)}<br><span style="color:#555">${esc(sys.source)}</span>`);
    });
  }
  for (const side of ["friendly", "enemy"] as const) {
    unitsOf(side).forEach((u, i) => {
      const ll = tryParse(u.grid);
      if (!ll) return;
      const radio = RADIOS.find((r) => r.id === u.radio)?.name ?? "";
      const cls = `${side === "friendly" ? "mk-unit" : "mk-enemy"}${u.retrans ? " rtx" : ""}`;
      addMarker(side === "friendly" ? "units" : "enemies", ll, cls, i === 0 ? "NC" : u.retrans ? "R" : "", `<b>${esc(u.name)}</b>${i === 0 ? " (net control)" : ""}<br>${esc(mgrsOf(ll))}<br>${esc(radio)}`);
    });
  }
}

/** Control measures and other units' boundaries read from the order, in purple, for reference. */
function drawMeasures() {
  clearMarkers("measures");
  const features: { type: "Feature"; properties: Record<string, string>; geometry: { type: "LineString"; coordinates: LonLat[] } }[] = [];
  for (const m of scenario.measures ?? []) {
    const pts = m.grids.map(tryParse).filter((p): p is LonLat => !!p);
    if (!pts.length) continue;
    if (pts.length > 1) features.push({ type: "Feature", properties: { name: m.name }, geometry: { type: "LineString", coordinates: m.kind === "area" ? [...pts, pts[0]] : pts } });
    addMarker("measures", pts[0], "mk-cm", "", `<b>${esc(m.name)}</b><br>${esc(m.what ?? "From the order")}${pts.length > 1 ? `, ${pts.length} points` : `<br>${esc(mgrsOf(pts[0]))}`}`);
  }
  if (!mapReady) return;
  (map.getSource("measures") as maplibregl.GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features });
}

/** Green (friendly) or red (enemy) coverage for the current view, and the comms dead zones under it. */
function drawComms() {
  if (!mapReady || !result || !grid) return;
  const c = result.comms[view];
  const net = c.net;
  const mask = result.mask;
  const base: [number, number, number] = view === "friendly" ? [27, 120, 55] : [178, 24, 43];
  rasterLayer("comms", (k) => {
    const m = net.margin[k];
    if (!mask[k] || !(m >= 0)) return null;
    const [hi, mid] = c.band === "SATCOM" ? [10, 3] : c.band === "GNSS" ? [15, 8] : [20, 10];
    const a = m >= hi ? 215 : m >= mid ? 165 : 110;
    return [base[0], base[1], base[2], a];
  }, 0.85);
  const anyStation = result.comms[view].placed.length > 0;
  rasterLayer("commsDead", (k) => (anyStation && mask[k] && !(net.margin[k] >= 0) ? (net.isolated[k] ? [140, 140, 140, 150] : [60, 60, 60, 120]) : null), 0.7);
  // The other side's EW, hatched over this side's coverage: red where the enemy jams us, green where we jam him.
  const e = c.ew;
  const nx = grid.nx;
  const hatch: [number, number, number, number] = view === "friendly" ? [192, 0, 26, 255] : [0, 160, 60, 255];
  rasterLayer("jam", (k) => (e?.jammed[k] && ((Math.floor(k / nx) + (k % nx)) % 6 < 2) ? hatch : null), 0.95);
  rasterLayer("df", (k) => (e?.heard[k] && ((Math.floor(k / nx) - (k % nx) + 6 * nx) % 9 === 0) ? [232, 180, 0, 255] : null), 0.95);
  applyLayers();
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
  drawComms();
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
  clearMarkers("noms");
  const roleLabel = { cp: "CP?", jammer: "J?", df: "DF?" } as const;
  const seen = new Map<string, string[]>();
  for (const n of result.comms.nominations?.list ?? []) seen.set(n.siteId, [...(seen.get(n.siteId) ?? []), roleLabel[n.role]]);
  for (const [id, roles] of seen) {
    const n = result.comms.nominations!.list.find((x) => x.siteId === id)!;
    const ll = ptLL(n);
    addMarker("noms", ll, "mk-nom", roles.join(" "), `<b>Likely enemy site at ${id}</b><br>${esc(mgrsOf(ll))}<br>${roles.join(", ")}: suggested, not confirmed. Add it from Results.`);
  }
  t.lowPoints.forEach((p) => {
    const ll = ptLL(p);
    addMarker("lows", ll, "mk-lo", "", `<b>Low point</b><br>${esc(mgrsOf(ll))}<br>${fmt(p.z)} m, ${fmt(p.reliefM)} m below its surroundings`);
  });
  applyLayers();
}

function applyLayers() {
  if (!mapReady) return;
  for (const id of ["comms", "commsDead", "jam", "df", "dead", "coverage", "hillshade", "measures"] as const) {
    if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", layersOn[id] ? "visible" : "none");
  }
  for (const g of ["kt", "highs", "lows", "units", "enemies", "measures", "ew", "noms"] as const) {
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
