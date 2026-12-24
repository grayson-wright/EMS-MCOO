// Finds grid references in pasted order text with plain pattern matching (no AI).
// Recognises MGRS (spaced or run together, 4 to 10 digits), decimal lat/long, and degrees-minutes-seconds.
// Each hit carries the words just before it, so the intake form can suggest "NW corner", "SE corner", a unit, etc.

import { mgrsToLonLat, type LonLat } from "./geo";

export type GridKind = "mgrs" | "decimal" | "dms";

export interface GridHit {
  kind: GridKind;
  text: string;
  index: number;
  lonLat: LonLat;
  /** Up to ~60 characters of text before the hit, for context. */
  before: string;
  /** Best guess at what the grid is, from words near it. */
  role: "nw" | "se" | "ne" | "sw" | "unknown";
}

const MGRS_RE = /\b(\d{1,2})\s?([C-HJ-NP-X])\s?([A-HJ-NP-Z]{2})\s?(\d{1,5})\s?(\d{1,5})?\b/gi;
const DEC_RE =
  /([+-]?\d{1,2}(?:\.\d+))\s*°?\s*([NS])?\s*[,/ ]\s*([+-]?\d{1,3}(?:\.\d+))\s*°?\s*([EW])?/gi;
const DMS_RE =
  /(\d{1,2})\s*[°d ]\s*(\d{1,2})\s*['m ]\s*(\d{1,2}(?:\.\d+)?)\s*(?:"|''|s)?\s*([NS])[\s,/]*(\d{1,3})\s*[°d ]\s*(\d{1,2})\s*['m ]\s*(\d{1,2}(?:\.\d+)?)\s*(?:"|''|s)?\s*([EW])/gi;

function roleFrom(before: string): GridHit["role"] {
  const b = before.toLowerCase();
  const pick: [GridHit["role"], RegExp][] = [
    ["nw", /(north\s*-?\s*west|\bnw\b|upper\s+left|top\s+left)[^.]*$/],
    ["se", /(south\s*-?\s*east|\bse\b|lower\s+right|bottom\s+right)[^.]*$/],
    ["ne", /(north\s*-?\s*east|\bne\b)[^.]*$/],
    ["sw", /(south\s*-?\s*west|\bsw\b)[^.]*$/],
  ];
  let best: GridHit["role"] = "unknown";
  let bestAt = -1;
  for (const [role, re] of pick) {
    const m = b.match(re);
    if (m && m.index !== undefined && m.index > bestAt) {
      best = role;
      bestAt = m.index;
    }
  }
  return best;
}

function overlaps(hits: GridHit[], index: number, len: number): boolean {
  return hits.some((h) => index < h.index + h.text.length && h.index < index + len);
}

export function findGrids(text: string): GridHit[] {
  const hits: GridHit[] = [];
  const ctx = (i: number) => text.slice(Math.max(0, i - 60), i);

  for (const m of text.matchAll(MGRS_RE)) {
    const [whole, zone, band, sq, a, b] = m;
    const digits = b === undefined ? a : a + b;
    if (b !== undefined && a.length !== b.length) continue;
    if (digits.length % 2 !== 0 || digits.length < 4 || digits.length > 10) continue;
    // Dates such as 04DEC26 or 13NOV2026 look like grids (zone 04, band D, square EC).
    if (/^\d{1,2}\s?(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\s?\d{2,4}$/i.test(whole.trim())) continue;
    if (Number(zone) < 1 || Number(zone) > 60) continue;
    try {
      const ll = mgrsToLonLat(`${zone}${band}${sq}${digits}`);
      if (!Number.isFinite(ll[0]) || !Number.isFinite(ll[1])) continue;
      hits.push({ kind: "mgrs", text: whole.trim(), index: m.index!, lonLat: ll, before: ctx(m.index!), role: roleFrom(ctx(m.index!)) });
    } catch {
      /* not a real MGRS reference */
    }
  }

  for (const m of text.matchAll(DMS_RE)) {
    if (overlaps(hits, m.index!, m[0].length)) continue;
    const lat = (Number(m[1]) + Number(m[2]) / 60 + Number(m[3]) / 3600) * (m[4].toUpperCase() === "S" ? -1 : 1);
    const lon = (Number(m[5]) + Number(m[6]) / 60 + Number(m[7]) / 3600) * (m[8].toUpperCase() === "W" ? -1 : 1);
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    hits.push({ kind: "dms", text: m[0].trim(), index: m.index!, lonLat: [lon, lat], before: ctx(m.index!), role: roleFrom(ctx(m.index!)) });
  }

  for (const m of text.matchAll(DEC_RE)) {
    if (overlaps(hits, m.index!, m[0].length)) continue;
    let lat = Number(m[1]);
    let lon = Number(m[3]);
    if (m[2] && m[2].toUpperCase() === "S") lat = -Math.abs(lat);
    if (m[4] && m[4].toUpperCase() === "W") lon = -Math.abs(lon);
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    hits.push({ kind: "decimal", text: m[0].trim(), index: m.index!, lonLat: [lon, lat], before: ctx(m.index!), role: roleFrom(ctx(m.index!)) });
  }

  return hits.sort((a, b) => a.index - b.index);
}

/** Parse one typed grid (MGRS, decimal or DMS). Throws with a plain message if it can't. */
export function parseGrid(s: string): LonLat {
  const hits = findGrids(s.trim());
  if (hits.length === 0) throw new Error(`"${s}" is not a grid I can read. Use MGRS (18S TJ 6762 0870) or lat/long (38.9, -77.6).`);
  return hits[0].lonLat;
}
