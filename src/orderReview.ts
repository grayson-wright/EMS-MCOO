// The "upload the whole order" flow: read files in the browser, ask who the student is, label every grid, and let
// the student confirm or correct a table before anything goes on the map. No AI, nothing uploaded.

import { officeOrPlainText, type FileText } from "./core/fileText";
import { KIND_LABEL, aliasesFor, readOrder, suggestUnits, type FoundGrid, type FoundKind, type GridGroup, type OrderReading } from "./core/orderReader";
import { lonLatToMgrs, pointInPolygon, type LonLat } from "./core/geo";
import type { Measure, Scenario, UnitEntry } from "./core/scenario";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export interface LoadedOrder {
  text: string;
  files: string[];
  summary: string[];
  warnings: string[];
}

/** Read one or more files into one text, in the order picked. */
export async function readFiles(files: File[], onProgress: (msg: string) => void): Promise<LoadedOrder> {
  const parts: string[] = [];
  const summary: string[] = [];
  const warnings: string[] = [];
  for (const f of files) {
    onProgress(`Reading ${f.name}…`);
    const bytes = new Uint8Array(await f.arrayBuffer());
    let r: FileText;
    try {
      if (/\.pdf$/i.test(f.name) || (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46)) {
        const { pdfText } = await import("./pdfText");
        r = await pdfText(bytes, (d, t) => onProgress(`Reading ${f.name}: page ${d} of ${t}…`));
      } else r = await officeOrPlainText(f.name, bytes);
    } catch (e) {
      warnings.push(`${f.name}: ${(e as Error).message}`);
      continue;
    }
    parts.push(r.text);
    summary.push(`${f.name}: ${r.summary}`);
    warnings.push(...r.warnings.map((w) => `${f.name}: ${w}`));
  }
  return { text: parts.join("\n\n"), files: files.map((f) => f.name), summary, warnings };
}

export function unitChoices(text: string) {
  return suggestUnits(text);
}

// ------------------------------------------------------------------------------------------------ review state

interface Row {
  use: boolean;
  kind: FoundKind;
  name: string;
  note: string;
}

let reading: OrderReading | null = null;
let rows: Row[] = [];
let groupRows: Row[] = [];
let me = "";

export function startReview(text: string, opts: { me: string; aliases: string; gzd: string }): OrderReading {
  me = opts.me;
  reading = readOrder(text, { me: opts.me, aliases: opts.aliases.split(",").map((s) => s.trim()).filter(Boolean), gzd: opts.gzd || undefined });
  const r = reading;
  groupRows = r.groups.map((g) => ({ use: g.kind !== "other", kind: g.kind, name: g.name, note: "" }));
  // The first "our AO" list is the AO; later ones (another phase) are kept as reference lines.
  let ownSeen = false;
  groupRows.forEach((gr) => {
    if (gr.kind === "own-ao") {
      if (ownSeen) gr.note = "Another list of your boundaries (a later phase?). Only one can be the AO.";
      ownSeen = true;
    }
  });
  const aoRing = provisionalAo(r);
  rows = r.grids.map((g) => {
    const row: Row = { use: g.kind !== "other", kind: g.kind, name: g.name, note: "" };
    if (g.sameAs >= 0 && g.kind !== "own-unit") {
      row.use = false;
      row.note = `Same place as "${r.grids[g.sameAs].name}".`;
    }
    if (aoRing && (g.kind === "friendly-unit" || g.kind === "enemy" || g.kind === "control") && !nearRing(g.lonLat, aoRing, 20)) {
      row.use = false;
      row.note = row.note || "More than 20 km outside the AO.";
    }
    return row;
  });
  return reading;
}

function provisionalAo(r: OrderReading): LonLat[] | null {
  const own = r.groups.find((g) => g.kind === "own-ao");
  if (own) return own.gridIds.map((i) => r.grids[i].lonLat);
  const nw = r.grids.find((g) => g.kind === "ao-nw");
  const se = r.grids.find((g) => g.kind === "ao-se");
  if (nw && se) return [nw.lonLat, [se.lonLat[0], nw.lonLat[1]], se.lonLat, [nw.lonLat[0], se.lonLat[1]]];
  return null;
}

function nearRing(p: LonLat, ring: LonLat[], km: number): boolean {
  if (pointInPolygon(p[0], p[1], ring)) return true;
  const lat = p[1] * (Math.PI / 180);
  const kx = 111.32 * Math.cos(lat);
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const ax = (a[0] - p[0]) * kx;
    const ay = (a[1] - p[1]) * 110.57;
    const bx = (b[0] - p[0]) * kx;
    const by = (b[1] - p[1]) * 110.57;
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best <= km;
}

// ------------------------------------------------------------------------------------------------ table

const POINT_KINDS: FoundKind[] = ["own-unit", "friendly-unit", "enemy", "control", "ao-nw", "ao-se", "other"];
const GROUP_KINDS: FoundKind[] = ["own-ao", "other-ao", "control", "other"];

function kindSelect(kinds: FoundKind[], cur: FoundKind, attrs: string): string {
  return `<select ${attrs}>${kinds.map((k) => `<option value="${k}" ${k === cur ? "selected" : ""}>${esc(groupKindLabel(k, kinds === GROUP_KINDS))}</option>`).join("")}</select>`;
}

function groupKindLabel(k: FoundKind, group: boolean) {
  if (!group) return KIND_LABEL[k];
  return k === "own-ao" ? "Our AO (use as the AO)" : k === "other-ao" ? "Another unit's boundary (show)" : k === "control" ? "Control line (show)" : "Ignore";
}

function mark(sentence: string, text: string): string {
  const s = esc(sentence);
  const t = esc(text);
  const i = s.indexOf(t);
  return i < 0 ? s : `${s.slice(0, i)}<mark>${t}</mark>${s.slice(i + t.length)}`;
}

const conf = (c: FoundGrid["confidence"]) => `<span class="cf cf-${c}">${c === "high" ? "Sure" : c === "medium" ? "Likely" : "Guess"}</span>`;

export function reviewHtml(loaded: LoadedOrder): string {
  const r = reading!;
  const counts = new Map<FoundKind, number>();
  rows.forEach((x) => counts.set(x.kind, (counts.get(x.kind) ?? 0) + 1));
  const inGroups = new Set(r.groups.flatMap((g) => g.gridIds));
  const pointRows = r.grids.filter((g) => !inGroups.has(g.id));
  const groupHtml = r.groups
    .map((g: GridGroup, gi) => {
      const st = groupRows[gi];
      const pts = g.gridIds.map((i) => r.grids[i]);
      return `<tr class="${st.use ? "" : "off"}">
        <td><input type="checkbox" data-gu="${gi}" ${st.use ? "checked" : ""} aria-label="Use ${esc(g.name)}"></td>
        <td>${kindSelect(GROUP_KINDS, st.kind, `data-gk="${gi}" aria-label="What it is"`)}</td>
        <td><input type="text" data-gn="${gi}" value="${esc(st.name)}" aria-label="Name"></td>
        <td><details><summary>${pts.length} points</summary>${pts.map((p) => `<code>${esc(p.grid)}</code>`).join("<br>")}</details></td>
        <td class="sec">${esc(g.section)}</td>
        <td class="src">${mark(g.sentence, pts[0]?.text ?? "")}<div class="why">${conf("high")} ${esc(g.reason)}${st.note ? `. ${esc(st.note)}` : ""}</div></td>
      </tr>`;
    })
    .join("");
  const pointHtml = pointRows
    .map((g) => {
      const st = rows[g.id];
      return `<tr class="${st.use ? "" : "off"}">
        <td><input type="checkbox" data-ru="${g.id}" ${st.use ? "checked" : ""} aria-label="Use ${esc(g.name)}"></td>
        <td>${kindSelect(POINT_KINDS, st.kind, `data-rk="${g.id}" aria-label="What it is"`)}</td>
        <td><input type="text" data-rn="${g.id}" value="${esc(st.name)}" aria-label="Name"></td>
        <td><code>${esc(g.grid)}</code>${g.zoneInferred ? `<div class="why">zone added</div>` : ""}</td>
        <td class="sec">${esc(g.section)}</td>
        <td class="src">${mark(g.sentence, g.text)}<div class="why">${conf(g.confidence)} ${esc(g.reason)}${st.note ? `. ${esc(st.note)}` : ""}</div></td>
      </tr>`;
    })
    .join("");
  const total = r.grids.length;
  return `<div class="rv-head">
      <h2>What the order says</h2>
      <p>${esc(loaded.summary.join(" · "))}. Found <b>${total}</b> grid${total === 1 ? "" : "s"} for <b>${esc(me || "(no unit chosen)")}</b>${r.gzd ? `, grid zone ${esc(r.gzd)}` : ""}. Check each row: change what it is or its name, untick what you don't want, then put them on the map.</p>
      ${[...loaded.warnings, ...r.warnings].map((w) => `<p class="warn">${esc(w)}</p>`).join("")}
    </div>
    <div class="rv-body">
      ${r.groups.length ? `<h3>Boundaries and lines</h3><table class="rv"><thead><tr><th>Use</th><th>What it is</th><th>Name</th><th>Grids</th><th>Para</th><th>From the order</th></tr></thead><tbody>${groupHtml}</tbody></table>` : ""}
      ${pointRows.length ? `<h3>Points</h3><table class="rv"><thead><tr><th>Use</th><th>What it is</th><th>Name</th><th>Grid</th><th>Para</th><th>From the order</th></tr></thead><tbody>${pointHtml}</tbody></table>` : ""}
      ${!total ? `<p>No grids to show.</p>` : ""}
    </div>
    <div class="rv-foot">
      <button type="button" class="pri" id="rv-apply" ${total ? "" : "disabled"}>Put the ticked rows on the map</button>
      <button type="button" id="rv-close">Close</button>
      <span class="note">Our unit and other friendly units become friendly stations (ours first, as net control); enemy rows become enemy stations; control measures and other boundaries are drawn for reference.</span>
    </div>`;
}

export function wireReview(root: HTMLElement, onChange: () => void) {
  const on = (sel: string, ev: string, f: (el: HTMLInputElement & HTMLSelectElement) => void) =>
    root.querySelectorAll<HTMLInputElement & HTMLSelectElement>(sel).forEach((el) => el.addEventListener(ev, () => f(el)));
  on("[data-ru]", "change", (el) => {
    rows[Number(el.dataset.ru)].use = el.checked;
    el.closest("tr")?.classList.toggle("off", !el.checked);
  });
  on("[data-rk]", "change", (el) => {
    const row = rows[Number(el.dataset.rk)];
    row.kind = el.value as FoundKind;
    row.use = row.kind !== "other";
    onChange();
  });
  on("[data-rn]", "input", (el) => (rows[Number(el.dataset.rn)].name = el.value));
  on("[data-gu]", "change", (el) => {
    groupRows[Number(el.dataset.gu)].use = el.checked;
    el.closest("tr")?.classList.toggle("off", !el.checked);
  });
  on("[data-gk]", "change", (el) => {
    const g = groupRows[Number(el.dataset.gk)];
    g.kind = el.value as FoundKind;
    g.use = g.kind !== "other";
    onChange();
  });
  on("[data-gn]", "input", (el) => (groupRows[Number(el.dataset.gn)].name = el.value));
}

// ------------------------------------------------------------------------------------------------ apply

const CPISH = /\b(?:CP|HQ|headquarters|main|TOC|COC)\b|\b\d\/\d+\b|\b(?:bn|regt|rct|bde|brigade|battalion|regiment|clb|mag)\b/i;

export interface ApplyResult {
  aoFrom: string;
  friendly: number;
  enemy: number;
  measures: number;
}

/** Write the ticked rows into the scenario. Returns what changed, for the status line. */
export function applyReview(s: Scenario): ApplyResult {
  const r = reading!;
  const out: ApplyResult = { aoFrom: "", friendly: 0, enemy: 0, measures: 0 };
  const m = (ll: LonLat) => lonLatToMgrs(ll[0], ll[1], 5);
  // AO
  const ownGroup = r.groups.findIndex((_g, i) => groupRows[i].use && groupRows[i].kind === "own-ao");
  if (ownGroup >= 0) {
    const pts = r.groups[ownGroup].gridIds.map((i) => r.grids[i]);
    const lons = pts.map((p) => p.lonLat[0]);
    const lats = pts.map((p) => p.lonLat[1]);
    s.ao = { nw: m([Math.min(...lons), Math.max(...lats)]), se: m([Math.max(...lons), Math.min(...lats)]), polygon: pts.map((p) => p.grid) };
    out.aoFrom = `${groupRows[ownGroup].name} (${pts.length}-point boundary)`;
  } else {
    const nw = r.grids.find((g) => rows[g.id].use && rows[g.id].kind === "ao-nw");
    const se = r.grids.find((g) => rows[g.id].use && rows[g.id].kind === "ao-se");
    if (nw && se) {
      s.ao = { nw: nw.grid, se: se.grid };
      out.aoFrom = "the NW and SE corners";
    }
  }
  // Stations
  const have = (list: UnitEntry[], g: FoundGrid, name: string) => list.some((u) => u.grid.replace(/\s/g, "") === g.grid.replace(/\s/g, "") && u.name === name);
  const own: UnitEntry[] = [];
  const friends: UnitEntry[] = [];
  const enemies: UnitEntry[] = [];
  const measures: Measure[] = [];
  for (const g of r.grids) {
    if (g.group >= 0) continue;
    const row = rows[g.id];
    if (!row.use) continue;
    const name = row.name.trim() || g.grid;
    if (row.kind === "own-unit" && !have(s.friendlyUnits, g, name)) own.push({ name, grid: g.grid, radio: CPISH.test(name) ? "vhf-mast" : undefined, notes: `From order ${g.section}` });
    else if (row.kind === "friendly-unit" && !have(s.friendlyUnits, g, name)) friends.push({ name, grid: g.grid, radio: CPISH.test(name) ? "vhf-vehicle" : undefined, notes: `From order ${g.section}${g.relation ? `, ${g.relation}` : ""}` });
    else if (row.kind === "enemy" && !have(s.enemyUnits, g, name)) enemies.push({ name, grid: g.grid, radio: CPISH.test(name) ? "r168-25ue-mast" : undefined, notes: `From order ${g.section}` });
    else if (row.kind === "control") measures.push({ name, kind: "point", grids: [g.grid], what: "Control measure" });
  }
  r.groups.forEach((g, i) => {
    const gr = groupRows[i];
    if (!gr.use || gr.kind === "other" || i === ownGroup) return;
    const grids = g.gridIds.map((k) => r.grids[k].grid);
    const area = gr.kind === "own-ao" || gr.kind === "other-ao";
    measures.push({ name: gr.name, kind: area && grids.length >= 3 ? "area" : grids.length === 1 ? "point" : "line", grids, what: area ? "Boundary" : "Control line" });
  });
  s.friendlyUnits = [...own, ...s.friendlyUnits, ...friends];
  s.enemyUnits = [...s.enemyUnits, ...enemies];
  s.measures = measures;
  out.friendly = own.length + friends.length;
  out.enemy = enemies.length;
  out.measures = measures.length;
  return out;
}

export function aliasHint(meName: string): string {
  const a = aliasesFor(meName).filter((x) => x.toLowerCase() !== meName.trim().toLowerCase());
  return a.length ? `Also matching: ${a.slice(0, 6).join(", ")}` : "";
}
