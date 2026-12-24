// Reads a whole order (OPORD, FRAGO, annex) and labels every grid in it, with plain rules and no AI.
//
// 1. Clean the text: drop classification banners, page markers and page footers.
// 2. Rebuild the paragraph outline (1. / a. / (1) / (a) / 1) so every grid knows the headings above it,
//    for example "1.c Enemy Forces" or "5.a(2) TF Salado CP".
// 3. Find every grid, including grids written without a grid zone ("TJ 860 120"), using the zone the rest of the
//    order uses.
// 4. Label each grid from its headings and the words in front of it: AO corner, AO boundary point, our own unit,
//    another friendly unit (higher, adjacent, supporting), enemy, or a control measure. Lists of grids under one
//    heading (boundaries, phase lines) are kept together as one line or area.
//
// The student says which unit they are, and that decides "our unit" and "our AO". Every label is a suggestion the
// student confirms or changes; each comes with the sentence it was read from and the reason.

import { findGrids } from "./gridFinder";
import { haversineM, lonLatToMgrs, mgrsToLonLat, type LonLat } from "./geo";

export type FoundKind = "ao-nw" | "ao-se" | "own-ao" | "other-ao" | "own-unit" | "friendly-unit" | "enemy" | "control" | "other";

export const KIND_LABEL: Record<FoundKind, string> = {
  "ao-nw": "AO northwest corner",
  "ao-se": "AO southeast corner",
  "own-ao": "Our AO boundary",
  "other-ao": "Another unit's boundary",
  "own-unit": "Our unit",
  "friendly-unit": "Other friendly unit",
  enemy: "Enemy",
  control: "Control measure",
  other: "Other (ignore)",
};

export interface OrderItem {
  id: number;
  parent: number;
  depth: number;
  /** Marker as written: "1.", "a.", "(2)", "(a)", "1". Empty for text before the first marker. */
  marker: string;
  /** Short heading: the words after the marker up to the first period, colon, bracket or grid. */
  title: string;
  /** Section number such as "5.a(2)". */
  section: string;
  start: number;
  end: number;
  indent: number;
}

export interface FoundGrid {
  id: number;
  /** As written in the order. */
  text: string;
  /** Full MGRS with grid zone, as the rest of the app reads it. */
  grid: string;
  lonLat: LonLat;
  /** Precision of the reference in metres (1 for 10 digits, 1000 for 4 digits). */
  precisionM: number;
  kind: FoundKind;
  name: string;
  /** Friendly units only: higher, adjacent, supporting or subordinate, when the headings say so. */
  relation: string;
  section: string;
  /** The sentence or paragraph line the grid was read from. */
  sentence: string;
  reason: string;
  confidence: "high" | "medium" | "low";
  /** Index into OrderReading.groups, or -1. */
  group: number;
  /** Id of an earlier grid at the same place, or -1. */
  sameAs: number;
  /** True when the grid zone was not written and was taken from the rest of the order. */
  zoneInferred: boolean;
}

export interface GridGroup {
  id: number;
  name: string;
  section: string;
  /** own-ao, other-ao or control (a line such as a phase line). */
  kind: FoundKind;
  gridIds: number[];
  sentence: string;
  reason: string;
}

export interface OrderReading {
  text: string;
  items: OrderItem[];
  grids: FoundGrid[];
  groups: GridGroup[];
  /** The grid zone used for grids written without one, e.g. "18S". */
  gzd: string;
  warnings: string[];
}

// ---------------------------------------------------------------------------------------------------------------
// Cleaning

const NOISE_LINE = [
  /^\s*-{2,}\s*page\s+\d+\s*-{2,}\s*$/i,
  /^\s*(UNCLASSIFIED|CONFIDENTIAL|SECRET|CUI)\b[^a-z]{0,60}$/,
  /^\s*page\s+\d+(\s+of\s+\d+)?\s*$/i,
  /^\s*[A-Z][A-Z0-9 .()/&-]{1,40}?\s*-\s*\d{1,3}\s*$/, // footers like "TF SALADO- 8" or "B-3"
  /^\s*\d{1,3}\s*$/,
];

export function cleanOrderText(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\u00a0\u2007\u202f]/g, " ")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .split("\n")
    .filter((l) => !NOISE_LINE.some((re) => re.test(l)))
    .join("\n");
}

// ---------------------------------------------------------------------------------------------------------------
// Outline

type MarkerType = "num" | "lower" | "pnum" | "plower" | "bare";
const RANK: Record<MarkerType, number> = { num: 0, lower: 1, pnum: 2, plower: 3, bare: 4 };
const MARKER_RE = /^(\s*)(?:(\d{1,2})\.(?=\s)|([a-z])\.(?=\s)|\((\d{1,2})\)\.?(?=\s)|\(([a-z]{1,2})\)\.?(?=\s)|(\d{1,2})(?=\s+\((?:U|CUI)\)))\s*/;
const CLASS_MARK = /^\s*\((?:U|CUI|C|S|TS|FOUO|U\/\/FOUO)\)\s*/i;

function titleOf(body: string): string {
  let t = body.replace(CLASS_MARK, "").trim();
  const g = findGridStart(t);
  if (g >= 0) t = t.slice(0, g);
  const cut = t.search(/[.;]\s|:|\.$|\s{3,}/);
  if (cut > 0) t = t.slice(0, cut);
  return t.replace(/\s+/g, " ").trim().slice(0, 80);
}

function findGridStart(s: string): number {
  const m = s.match(/\b\d{1,2}\s?[C-HJ-NP-X]\s?[A-HJ-NP-Z]{2}\s?\d{2,10}|\b[A-HJ-NP-Z]{2}\s?\d{2,5}\s\d{2,5}\b/);
  return m?.index ?? -1;
}

export function outline(text: string): OrderItem[] {
  const items: OrderItem[] = [{ id: 0, parent: -1, depth: 0, marker: "", title: "", section: "", start: 0, end: text.length, indent: 0 }];
  const stack: { item: OrderItem; type: MarkerType; ord: number }[] = [];
  let pos = 0;
  for (const line of text.split("\n")) {
    const m = line.match(MARKER_RE);
    if (m) {
      const indent = m[1].replace(/\t/g, "    ").length;
      const type: MarkerType = m[2] ? "num" : m[3] ? "lower" : m[4] ? "pnum" : m[5] ? "plower" : "bare";
      const marker = m[2] ? `${m[2]}.` : m[3] ? `${m[3]}.` : m[4] ? `(${m[4]})` : m[5] ? `(${m[5]})` : m[6];
      // A wrapped line that happens to start with "(a)." and has no words after it is not a new paragraph.
      if (!/[A-Za-z]{2,}/.test(line.slice(m[0].length))) {
        pos += line.length + 1;
        continue;
      }
      // Where this marker sits. Orders reuse (1) and (a) at deeper levels and their indentation is unreliable, so go
      // by numbering first: "2." continues the open "1.", and a "1." or "a." starts a new level under the current
      // item. Otherwise fall back to indentation.
      const ord = ordOf(marker);
      const cands = stack.flatMap((s, i) => (s.type === type ? [i] : []));
      const next = [...cands].reverse().find((i) => stack[i].ord === ord - 1);
      if (next !== undefined) stack.length = next;
      else if (ord === 1 && stack.length && (cands.length > 0 || RANK[type] > RANK[stack[stack.length - 1].type])) {
        /* first item of a new level: nest under the current item */
      } else if (cands.length) {
        let pick = -1;
        for (const i of cands) if (stack[i].item.indent <= indent + 2) pick = i;
        if (pick < 0) pick = cands[0];
        stack.length = pick;
      } else {
        while (stack.length && RANK[stack[stack.length - 1].type] > RANK[type]) stack.pop();
      }
      const parent = stack.length ? stack[stack.length - 1].item.id : 0;
      const prev = items[items.length - 1];
      prev.end = pos;
      const item: OrderItem = {
        id: items.length,
        parent,
        depth: stack.length + 1,
        marker,
        title: titleOf(line.slice(m[0].length)),
        section: "",
        start: pos,
        end: text.length,
        indent,
      };
      item.section = sectionOf(stack.map((s) => s.item.marker).concat(marker));
      items.push(item);
      stack.push({ item, type, ord });
    }
    pos += line.length + 1;
  }
  return items;
}

function ordOf(marker: string): number {
  const m = marker.match(/\d+|[a-z]+/);
  if (!m) return 0;
  return /\d/.test(m[0]) ? Number(m[0]) : m[0].charCodeAt(0) - 96 + 26 * (m[0].length - 1);
}

function sectionOf(markers: string[]): string {
  return markers
    .map((m, i) => {
      if (/^\d+\.$/.test(m)) return i === 0 ? m.slice(0, -1) : `.${m.slice(0, -1)}`;
      if (/^[a-z]\.$/.test(m)) return `.${m.slice(0, -1)}`;
      if (/^\d+$/.test(m)) return `.${m}`;
      return m;
    })
    .join("");
}

/** The item a text offset falls in (the last item starting at or before it; items are in text order). */
function itemAt(items: OrderItem[], index: number): OrderItem {
  let lo = 0;
  let hi = items.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (items[mid].start <= index) lo = mid;
    else hi = mid - 1;
  }
  return items[lo];
}

function ancestors(items: OrderItem[], it: OrderItem): OrderItem[] {
  const out: OrderItem[] = [];
  let p = it.parent;
  while (p > 0) {
    out.unshift(items[p]);
    p = items[p].parent;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Grids, including ones written without a grid zone

const COLUMN_SETS = ["STUVWXYZ", "ABCDEFGH", "JKLMNPQR"]; // zone % 3 = 0, 1, 2
const SQUARE_ONLY_RE = /(?<![\w/-])([A-HJ-NP-Z])([A-HJ-NP-V])\s?(\d{2,5})\s?(\d{2,5})(?![\w/-])/g;

interface RawGrid {
  text: string;
  index: number;
  grid: string;
  lonLat: LonLat;
  digits: number;
  zoneInferred: boolean;
}

/** Most common grid zone among the full grids, e.g. "18S". */
export function dominantGzd(text: string): string {
  const count = new Map<string, number>();
  for (const h of findGrids(text)) {
    if (h.kind !== "mgrs") continue;
    const m = h.text.replace(/\s/g, "").match(/^(\d{1,2}[C-HJ-NP-X])/i);
    if (m) count.set(m[1].toUpperCase(), (count.get(m[1].toUpperCase()) ?? 0) + 1);
  }
  let best = "";
  let n = 0;
  for (const [k, v] of count) if (v > n) [best, n] = [k, v];
  return best;
}

function zoneForSquare(gzd: string, col: string): string | null {
  const m = gzd.match(/^(\d{1,2})([C-HJ-NP-X])$/i);
  if (!m) return null;
  const zone = Number(m[1]);
  for (const z of [zone, zone - 1, zone + 1]) {
    if (z < 1 || z > 60) continue;
    if (COLUMN_SETS[z % 3].includes(col)) return `${z}${m[2].toUpperCase()}`;
  }
  return null;
}

function rawGrids(text: string, gzd: string): RawGrid[] {
  const out: RawGrid[] = [];
  for (const h of findGrids(text)) {
    if (h.kind === "mgrs") {
      const t = h.text.replace(/\s/g, "").toUpperCase();
      const digits = t.replace(/^\d{1,2}[A-Z]{3}/, "").length;
      out.push({ text: h.text, index: h.index, grid: spaced(t), lonLat: h.lonLat, digits, zoneInferred: false });
    } else if (h.kind === "dms" || /[NSEW°]/i.test(h.text)) {
      out.push({ text: h.text, index: h.index, grid: lonLatToMgrs(h.lonLat[0], h.lonLat[1], 5), lonLat: h.lonLat, digits: 10, zoneInferred: false });
    }
  }
  const taken = (i: number, len: number) => out.some((g) => i < g.index + g.text.length && g.index < i + len);
  if (gzd) {
    for (const m of text.matchAll(SQUARE_ONLY_RE)) {
      const [whole, col, row, a, b] = m;
      if (a.length !== b.length || taken(m.index!, whole.length)) continue;
      const z = zoneForSquare(gzd, col);
      if (!z) continue;
      try {
        const t = `${z}${col}${row}${a}${b}`;
        const ll = mgrsToLonLat(t);
        if (!Number.isFinite(ll[0]) || !Number.isFinite(ll[1])) continue;
        out.push({ text: whole, index: m.index!, grid: spaced(t), lonLat: ll, digits: a.length * 2, zoneInferred: true });
      } catch {
        /* not a grid */
      }
    }
  }
  out.sort((x, y) => x.index - y.index);
  // A grid far from all the others is almost always a false match (a part number, a date). Drop zone-less ones
  // more than 400 km from the middle of the written-out grids.
  const full = out.filter((g) => !g.zoneInferred);
  const ref = full.length ? full : out;
  if (ref.length >= 2) {
    const lon = median(ref.map((g) => g.lonLat[0]));
    const lat = median(ref.map((g) => g.lonLat[1]));
    return out.filter((g) => !g.zoneInferred || haversineM(g.lonLat, [lon, lat]) < 400_000);
  }
  return out;
}

function spaced(t: string): string {
  const m = t.match(/^(\d{1,2}[A-Z])([A-Z]{2})(\d*)$/);
  if (!m) return t;
  const d = m[3];
  const h = d.length / 2;
  return h ? `${m[1]} ${m[2]} ${d.slice(0, h)} ${d.slice(h)}` : `${m[1]} ${m[2]}`;
}

function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b);
  return s[s.length >> 1];
}

// ---------------------------------------------------------------------------------------------------------------
// Who the student is

/** Other ways an order may write the student's unit: "TF Salado" also "Task Force Salado", "1/3" also "1st Bn". */
export function aliasesFor(me: string, extra: string[] = []): string[] {
  const out = new Set<string>();
  const add = (s: string) => {
    const t = s.trim();
    if (t.length >= 2) out.add(t);
  };
  for (const raw of [me, ...extra]) {
    const s = raw.trim();
    if (!s) continue;
    add(s);
    add(s.replace(/\s*\((?:REIN|\+|-|\+\/-)\)\s*/gi, " "));
    let m = s.match(/^(?:TF|Task\s+Force)\s+(.+)$/i);
    if (m) {
      add(`TF ${m[1]}`);
      add(`Task Force ${m[1]}`);
      add(`TF-${m[1]}`);
    }
    m = s.match(/^(\d{1,2})\/(\d{1,2})$/);
    if (m) {
      const o = ordinal(Number(m[1]));
      for (const v of o) {
        add(`${v} Bn`);
        add(`${v} Battalion`);
      }
    }
    m = s.match(/^([A-Z]{2,5})[- ]?(\d{1,3})(?:\s*\(.*\))?$/i);
    if (m) {
      add(`${m[1]}-${m[2]}`);
      add(`${m[1]} ${m[2]}`);
    }
  }
  return [...out];
}

function ordinal(n: number): string[] {
  const suf = n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? ["nd", "d"] : n % 10 === 3 && n !== 13 ? ["rd", "d"] : "th";
  return (Array.isArray(suf) ? suf : [suf]).map((s) => `${n}${s}`);
}

function aliasRe(aliases: string[]): RegExp | null {
  const parts = aliases
    .filter((a) => a.trim().length >= 2)
    .sort((a, b) => b.length - a.length)
    .map((a) =>
      a
        .trim()
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\s+/g, "\\s+")
        .replace(/-/g, "[-\\s]?"),
    );
  return parts.length ? new RegExp(`(?<![\\w/])(?:${parts.join("|")})(?![\\w/])`, "i") : null;
}

const UNIT_WORD = /\b(?:TF|task\s+force|bn|battalion|regt|regiment|rct|blt|bde|brigade|div|division|meu|meb|mef|clb|mlg|mag|maw|mwss|co|company|plt|platoon|btry|battery|sqdn|squadron|hq|headquarters|army|corps|group|cjtf|jtf|spmagtf|magtf)\b|\b\d{1,2}\/\d{1,2}\b|^[A-Z]{2,6}-\d{1,3}\b/i;

/** Unit names the order mentions, best first: the issuing headquarters, then CP list entries and task paragraphs. */
export function suggestUnits(raw: string): { issuer: string; units: string[] } {
  const text = cleanOrderText(raw);
  const items = outline(text);
  const seen = new Map<string, string>();
  const add = (s: string) => {
    const t = s.replace(CLASS_MARK, "").replace(/\s+/g, " ").replace(/\s(?:IVO|vic\.?|vicinity)\s.*$/i, "").replace(/[,:;.]+$/, "").trim();
    if (t.length < 2 || t.length > 40 || /^(?:you|o\/o|on\s+order|nlt|be\s+prepared|bpt|upon|effective|during|at|in|the)\b/i.test(t) || !UNIT_WORD.test(t) || /\b(?:obj|pl|phase|boundar)/i.test(t)) return;
    const k = t.toLowerCase();
    if (!seen.has(k)) seen.set(k, t);
  };
  // Issuing headquarters: a short line in the heading block, before "OPERATION ORDER", "OPORD" or "FRAGO".
  let issuer = "";
  const head = text.slice(0, Math.max(0, text.search(/operation\s+order|\bOPORD\b|\bFRAGO\b|fragmentary\s+order/i)));
  for (const l of head.split("\n")) {
    const t = l.trim();
    if (t && t.length <= 40 && UNIT_WORD.test(t) && !/copy\s+no/i.test(t)) {
      issuer = t.replace(/\s+/g, " ");
      break;
    }
  }
  if (issuer) add(issuer);
  const title = (s: string) => s.replace(/\s*\(.*$/, "");
  for (const it of items) {
    const anc = ancestors(items, it).map((a) => a.title.toLowerCase()).join(" / ");
    if (/\btasks?\b|command post|cp locations|locations|higher|adjacent|supporting/.test(anc)) {
      const head = it.title.split(/:/)[0];
      add(title(head));
    }
  }
  return { issuer, units: [...seen.values()].slice(0, 30) };
}

// ---------------------------------------------------------------------------------------------------------------
// Labelling

const ENEMY_HEAD = /\benem(?:y|ies)\b|\bthreat|\badversar|\bopfor\b|\bhostile|\bred\s+force/i;
const ENEMY_NEAR = /\benem(?:y|ies)\b|\bopfor\b|\badversar|\bhostile|\blast\s+(?:seen|reported)|\breported\s+(?:at|ivo|vic)|\btemplated\b|\bsighted\b|\bobserved\b/i;
const AO_WORDS = /\bboundar|\barea\s+of\s+operations?\b|\bAOs?\b|\bsector\b|\bzone\b|\bAOR\b|\bTAOR\b|\boperating\s+area/i;
const LINE_WORDS = /\bPL\b|\bphase\s+line|\broute\b|\bMSR\b|\bASR\b|\baxis\b|\bLOA\b|\bLOD\b|\bLD\b|\bFSCL\b|\bCFL\b|\bRFL\b|\bFLOT\b|\bFEBA\b|\bboundary\b|\btrace\b/i;
const CONTROL = /\b(?:obj(?:ective)?|PL|phase\s+line|TAA|assembly\s+area|AA|BP|battle\s+position|EA|engagement\s+area|H?LZ|DZ|PZ|checkpoint|chkpt|CP\s?\d+|RRP|FARP|CSSA|LOA|LOD|LD|NAI|TAI|TRP|OP\s?\d+|ORP|RP|SP|ASR|MSR|route|axis|APOD|SPOD|POD|BSA|FSB|kill\s*box|ROZ|ACA|FSCL|CFL|RFL|NFA|FFA|RFA|ATP|LRP|beach|landing\s+site|crossing\s+site|gap)(?=\d|\b)/i;
const ENEMY_THING = /\b(?:[\w-]+\s)?(?:regiment(?:al)?|battalion|brigade|company|platoon|squad|HQ|headquarters|CP|command\s+post|artillery|battery|radar|EW|jammer|air\s+defen[cs]e|SAM|reserve|recon\w*|mortars?|MLRS|team)\b(?:\s(?:headquarters|HQ|CP))?/gi;
const CP_HEAD = /\bcommand\s+posts?\b|\bCP\s+locations?\b|\bheadquarters\s+locations?\b|\blocations?\b/i;
const UNIT_LOC = /\b(?:CP|command\s+post|HQ|headquarters|TOC|COC|main|fwd|forward|rear|located|position(?:ed)?|base)\b/i;

function cleanName(s: string): string {
  let t = cleanName0(s);
  while (t.endsWith(")") && (t.match(/\)/g)?.length ?? 0) > (t.match(/\(/g)?.length ?? 0)) t = t.slice(0, -1).trim();
  return t;
}

function cleanName0(s: string): string {
  return s
    .replace(CLASS_MARK, "")
    .replace(/\((?:U|CUI)\)\s*/g, "")
    .replace(/\b(?:is|are|at|in|vic\.?|vicinity(?:\s+of)?|IVO|in\s+vicinity\s+of(?:\s+\(IVO\))?|located(?:\s+at)?|grid|loc)\s*[:(,]*\s*$/i, "")
    .replace(/[\s:,(–-]+$/, "")
    .replace(/^[\s,;:)–-]+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** A short name from the words before a grid: the label before a colon, a control measure, or the last few words. */
function nameFrom(local: string, fallback: string): string {
  const l = cleanName(local);
  if (!l) return cleanName(fallback) || "";
  const colon = l.indexOf(":");
  if (colon > 0 && colon <= 45) return cleanName(l.slice(0, colon));
  const ivo = l.search(/\s(?:IVO|vic\.?|vicinity\s+of|located\s+at)\s/i);
  if (ivo > 1 && ivo <= 45 && l.length <= 60) return cleanName(l.slice(0, ivo));
  if (l.length <= 45) return l;
  const sentences = l.split(/(?<=[.;])\s+/);
  const last = sentences[sentences.length - 1];
  const cm = [...last.matchAll(new RegExp(CONTROL.source, "gi"))].pop();
  if (cm) {
    const after = last.slice(cm.index!).split(/\s+/).slice(0, 3).join(" ");
    return cleanName(after).slice(0, 45);
  }
  return cleanName(last.split(/\s+/).slice(-5).join(" ")).slice(0, 45);
}

export interface ReadOptions {
  /** The student's unit as the order writes it, e.g. "TF Salado" or "1/3". */
  me: string;
  /** Other names for the same unit. */
  aliases?: string[];
  /** Grid zone for grids written without one. Found from the order when left out. */
  gzd?: string;
}

export function readOrder(raw: string, opts: ReadOptions): OrderReading {
  const text = cleanOrderText(raw);
  const items = outline(text);
  const gzd = (opts.gzd || dominantGzd(text)).toUpperCase().replace(/\s/g, "");
  const raws = rawGrids(text, gzd);
  const ownRe = aliasRe(aliasesFor(opts.me, opts.aliases));
  const isOwn = (s: string) => !!ownRe && ownRe.test(s);
  const warnings: string[] = [];

  // Which item supplies the label: the grid's own item, or its parent when the item holds nothing but grids.
  const wordsOf = (it: OrderItem) => {
    let t = text.slice(it.start, it.end).replace(MARKER_RE, "").replace(CLASS_MARK, "");
    for (const g of raws) if (g.index >= it.start && g.index < it.end) t = t.replace(g.text, " ");
    return t.replace(/[\s,;.():–-]+/g, " ");
  };
  const labelCache = new Map<number, OrderItem>();
  const labelItem = (it: OrderItem): OrderItem => {
    const c = labelCache.get(it.id);
    if (c) return c;
    let li = it;
    while (li.parent > 0 && !/[A-Za-z]{2,}|\d\/\d/.test(wordsOf(li))) li = items[li.parent];
    labelCache.set(it.id, li);
    return li;
  };

  const grids: FoundGrid[] = [];
  const groups: GridGroup[] = [];
  const groupByKey = new Map<number, GridGroup>();

  raws.forEach((g, gi) => {
    const it = itemAt(items, g.index);
    const li = labelItem(it);
    const anc = [...ancestors(items, li), li];
    const ancTitles = anc.map((a) => a.title).join(" / ");
    // Words in front of the grid on its own line of the order, back to the previous grid or the item's start.
    const prevEnd = gi > 0 && raws[gi - 1].index >= it.start ? raws[gi - 1].index + raws[gi - 1].text.length : it.start;
    let local = text.slice(prevEnd, g.index).replace(MARKER_RE, "");
    if (!/[A-Za-z]{2,}/.test(local.replace(/\((?:U|CUI)\)/g, ""))) local = "";
    const itemText = text.slice(li.start, Math.min(li.end, Math.max(g.index + g.text.length + 80, li.start)));
    const sentence = snippet(text, li.start, li.end, g.index, g.text.length);
    const name0 = nameFrom(local, li.title);
    const ctxLocal = local || li.title;

    // Lists of grids under one heading: boundaries, phase lines, routes.
    // The deepest heading that names a boundary or line, skipping "Phase I" splits, which stay as separate lists.
    let groupItem: OrderItem | null = null;
    for (let k = anc.length - 1; k >= 0; k--) {
      const t = anc[k].title;
      if ((AO_WORDS.test(t) || LINE_WORDS.test(t)) && !(/^phase\b/i.test(t) && anc.slice(0, k).some((a) => AO_WORDS.test(a.title)))) {
        groupItem = anc[k];
        break;
      }
    }
    if (!groupItem && (AO_WORDS.test(ctxLocal) || LINE_WORDS.test(ctxLocal)) && !local) groupItem = li;
    // One list per heading, or per item just under it (Phase I, Phase II-V).
    const gi0 = groupItem ? anc.indexOf(groupItem) : -1;
    const groupKeyItem = groupItem ? (anc[gi0 + 1] ?? groupItem) : null;

    let kind: FoundKind = "other";
    let reason = "";
    let confidence: FoundGrid["confidence"] = "low";
    let relation = "";
    let group = -1;
    const enemyAnc = anc.find((a) => ENEMY_HEAD.test(a.title) && a.title.split(/\s+/).length <= 6);

    if (groupItem) {
      const key = groupKeyItem!.id;
      let gr = groupByKey.get(key);
      if (!gr) {
        const isAo = AO_WORDS.test(groupItem.title) && !/\bPL\b|phase\s+line/i.test(groupItem.title);
        const gname = groupKeyItem === groupItem ? groupItem.title : `${groupItem.title}, ${groupKeyItem!.title}`;
        const own = isAo && isOwn(groupItem.title + " " + groupKeyItem!.title);
        gr = {
          id: groups.length,
          name: cleanName(gname) || "Boundary",
          section: groupKeyItem!.section,
          kind: isAo ? (own ? "own-ao" : "other-ao") : "control",
          gridIds: [],
          sentence,
          reason: isAo
            ? own
              ? `Listed under "${groupItem.title}", which names your unit`
              : `Listed under "${groupItem.title}"`
            : `Points of "${groupItem.title}"`,
        };
        groups.push(gr);
        groupByKey.set(key, gr);
      }
      gr.gridIds.push(grids.length);
      group = gr.id;
      kind = gr.kind;
      reason = gr.reason;
      confidence = "high";
    } else if (enemyAnc) {
      kind = "enemy";
      reason = `Under "${enemyAnc.section} ${enemyAnc.title}"`;
      confidence = "high";
    } else {
      const roleMatch = /(north\s*-?\s*west|\bNW\b|upper\s+left)[^.]*$/i.test(local) ? "ao-nw" : /(south\s*-?\s*east|\bSE\b|lower\s+right)[^.]*$/i.test(local) ? "ao-se" : "";
      const headLabel = cleanName(local.split(":")[0]);
      const underCps = anc.find((a) => CP_HEAD.test(a.title));
      const unitish = UNIT_WORD.test(headLabel) || /\bCP\b|\bHQ\b/.test(headLabel);
      if (roleMatch && /corner|\bAO\b|area\s+of\s+operations|bounded/i.test(local + " " + ancTitles)) {
        kind = roleMatch as FoundKind;
        reason = `The words before it say ${roleMatch === "ao-nw" ? "northwest" : "southeast"} corner`;
        confidence = "high";
      } else if ((underCps || (local.includes(":") && unitish)) && !CONTROL.test(headLabel.replace(/\bCP\b(?!\s?\d)/g, ""))) {
        kind = isOwn(local || li.title) ? "own-unit" : "friendly-unit";
        reason = underCps ? `Listed under "${underCps.section} ${underCps.title}"` : `Labelled "${headLabel}"`;
        confidence = underCps ? "high" : "medium";
      } else if (CONTROL.test(lastClause(ctxLocal))) {
        kind = "control";
        reason = `Named as a control measure ("${(lastClause(ctxLocal).match(CONTROL) ?? [""])[0]}")`;
        confidence = "medium";
        if (isOwn(lastClause(ctxLocal)) && /\b(?:ivo|vic|vicinity|located|are\s+in|is\s+in|at)\b/i.test(lastClause(ctxLocal))) {
          kind = "own-unit";
          reason = "The sentence puts your unit at this control measure";
        }
      } else if (ENEMY_NEAR.test(lastClause(ctxLocal))) {
        kind = "enemy";
        reason = "The sentence it is in talks about the enemy";
        confidence = "medium";
      } else if (UNIT_LOC.test(lastClause(ctxLocal)) || unitish) {
        kind = isOwn(lastClause(ctxLocal)) ? "own-unit" : "friendly-unit";
        reason = "The words before it name a unit or CP";
        confidence = "low";
      } else {
        reason = "No heading or words near it say what it is";
      }
      if (kind === "friendly-unit" || kind === "own-unit") {
        if (kind === "friendly-unit" && isOwn(name0)) kind = "own-unit";
        const rel = anc.map((a) => a.title.toLowerCase()).find((t) => /\bhigher\b|\badjacent\b|\bsupporting\b|\bsubordinate\b/.test(t));
        relation = rel ? (rel.match(/higher|adjacent|supporting|subordinate/)?.[0] ?? "") : "";
      }
    }
    if (enemyAnc && kind !== "enemy" && kind !== "control" && !groupItem) kind = "enemy";

    let enemyName = "";
    if (kind === "enemy") {
      const m = [...(local || sentence).matchAll(ENEMY_THING)].pop();
      if (m) {
        const t = m[0].trim().replace(/^(?:this|that|the|an?|his|its|their)\s+/i, "");
        enemyName = /^enemy\b/i.test(t) ? t.replace(/^enemy/i, "Enemy") : `Enemy ${t}`;
      }
    }
    const name = kind === "ao-nw" ? "AO NW corner" : kind === "ao-se" ? "AO SE corner" : enemyName ? enemyName : kind === "own-unit" && !isOwn(name0) ? `${opts.me}${name0 ? ` (${name0})` : ""}` : name0 || li.title || g.text;
    const sameAs = grids.findIndex((o) => haversineM(o.lonLat, g.lonLat) < Math.max(50, precisionM(g.digits)) && o.group === -1);
    grids.push({
      id: grids.length,
      text: g.text,
      grid: g.grid,
      lonLat: g.lonLat,
      precisionM: precisionM(g.digits),
      kind,
      name: name.slice(0, 60),
      relation,
      section: li.section,
      sentence,
      reason,
      confidence,
      group,
      sameAs: group === -1 ? sameAs : -1,
      zoneInferred: g.zoneInferred,
    });
    void itemText;
  });

  // A boundary needs three points; two is a line, one is a point.
  for (const gr of groups) {
    if ((gr.kind === "own-ao" || gr.kind === "other-ao") && gr.gridIds.length < 3) {
      gr.kind = "control";
      gr.reason += " (fewer than 3 points, so shown as a line)";
      for (const id of gr.gridIds) grids[id].kind = "control";
    }
  }
  if (!raws.length) warnings.push("No grids found. If the order is a scanned PDF or its grids are only on graphics or overlays, they can't be read as text.");
  if (raws.some((g) => g.zoneInferred)) warnings.push(`Some grids in the order are written without a grid zone (for example "TJ 860 120"). They were read in zone ${gzd} or the zone next to it whose 100 km squares match.`);
  else if (!gzd) warnings.push("No full grid zone found in the order, so grids written as \"TJ 860 120\" were skipped. Enter the grid zone (e.g. 18S) to read them.");
  if (opts.me && !grids.some((g) => g.kind === "own-unit" || g.kind === "own-ao")) {
    warnings.push(`Nothing in the order places "${opts.me}" directly. Check the spelling the order uses, or add other names for your unit.`);
  }
  return { text, items, grids, groups, gzd, warnings };
}

function precisionM(digits: number) {
  return 10 ** (5 - digits / 2);
}

function lastClause(s: string): string {
  const parts = s.split(/(?<=[.;])\s+/);
  return parts[parts.length - 1] ?? s;
}

/** About 220 characters of the order around the grid, within its paragraph item, on one line. */
function snippet(text: string, start: number, end: number, at: number, len: number): string {
  const a = Math.max(start, at - 150);
  const b = Math.min(end, at + len + 70);
  let s = text.slice(a, b).replace(/\s+/g, " ").trim();
  if (a > start) s = `…${s.replace(/^\S*\s/, "")}`;
  if (b < end) s = `${s.replace(/\s\S*$/, "")}…`;
  return s;
}
