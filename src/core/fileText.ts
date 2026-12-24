// Text out of the files students are likely to have: Word (.docx), PowerPoint (.pptx), Excel (.xlsx) and plain text.
// Everything happens in memory in the browser (or Node, for tests); nothing is uploaded. PDFs are read in
// src/pdfText.ts with pdf.js, because that needs a browser worker.
//
// Office files are zip archives of XML. A small zip reader inflates only the parts needed, with the platform's
// DecompressionStream, and the XML is read with plain patterns (no DOM), which is enough for text.

export interface FileText {
  text: string;
  /** What was read, for the status line: "Word document, 12 pages of text". */
  summary: string;
  warnings: string[];
}

// ------------------------------------------------------------------------------------------------ zip

interface ZipEntry {
  name: string;
  method: number;
  compSize: number;
  offset: number;
}

export class Zip {
  readonly entries = new Map<string, ZipEntry>();
  constructor(private readonly buf: Uint8Array) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error("not a zip file");
    const n = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder();
    for (let k = 0; k < n; k++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true);
      const compSize = dv.getUint32(p + 20, true);
      const nameLen = dv.getUint16(p + 28, true);
      const extraLen = dv.getUint16(p + 30, true);
      const commentLen = dv.getUint16(p + 32, true);
      const offset = dv.getUint32(p + 42, true);
      const name = dec.decode(buf.subarray(p + 46, p + 46 + nameLen));
      this.entries.set(name, { name, method, compSize, offset });
      p += 46 + nameLen + extraLen + commentLen;
    }
  }
  has(name: string) {
    return this.entries.has(name);
  }
  names() {
    return [...this.entries.keys()];
  }
  async bytes(name: string): Promise<Uint8Array | null> {
    const e = this.entries.get(name);
    if (!e) return null;
    const dv = new DataView(this.buf.buffer, this.buf.byteOffset, this.buf.byteLength);
    const start = e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
    const data = this.buf.subarray(start, start + e.compSize);
    if (e.method === 0) return data;
    if (e.method !== 8) throw new Error(`unsupported zip compression ${e.method}`);
    const ds = new DecompressionStream("deflate-raw");
    const out = new Response(new Blob([data as BlobPart]).stream().pipeThrough(ds));
    return new Uint8Array(await out.arrayBuffer());
  }
  async text(name: string): Promise<string | null> {
    const b = await this.bytes(name);
    return b ? new TextDecoder().decode(b) : null;
  }
}

// ------------------------------------------------------------------------------------------------ XML helpers

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export function xmlText(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENT[e] ?? m),
  );
}

const attr = (tag: string, name: string) => tag.match(new RegExp(`${name}="([^"]*)"`))?.[1];

// ------------------------------------------------------------------------------------------------ Word

interface Level {
  fmt: string;
  text: string;
  start: number;
}

function parseNumbering(xml: string | null): Map<string, Level[]> {
  const out = new Map<string, Level[]>();
  if (!xml) return out;
  const abstract = new Map<string, Level[]>();
  for (const m of xml.matchAll(/<w:abstractNum\b[^>]*w:abstractNumId="(\d+)"[^>]*>([\s\S]*?)<\/w:abstractNum>/g)) {
    const lv: Level[] = [];
    for (const l of m[2].matchAll(/<w:lvl\b[^>]*w:ilvl="(\d)"[^>]*>([\s\S]*?)<\/w:lvl>/g)) {
      const body = l[2];
      lv[Number(l[1])] = {
        fmt: attr(body.match(/<w:numFmt\b[^>]*>/)?.[0] ?? "", "w:val") ?? "decimal",
        text: xmlText(attr(body.match(/<w:lvlText\b[^>]*>/)?.[0] ?? "", "w:val") ?? ""),
        start: Number(attr(body.match(/<w:start\b[^>]*>/)?.[0] ?? "", "w:val") ?? 1),
      };
    }
    abstract.set(m[1], lv);
  }
  for (const m of xml.matchAll(/<w:num\b[^>]*w:numId="(\d+)"[^>]*>([\s\S]*?)<\/w:num>/g)) {
    const a = m[2].match(/<w:abstractNumId\b[^>]*w:val="(\d+)"/)?.[1];
    if (a && abstract.has(a)) out.set(m[1], abstract.get(a)!);
  }
  return out;
}

function fmtNum(n: number, fmt: string): string {
  switch (fmt) {
    case "lowerLetter":
      return String.fromCharCode(96 + (((n - 1) % 26) + 1));
    case "upperLetter":
      return String.fromCharCode(64 + (((n - 1) % 26) + 1));
    case "lowerRoman":
      return roman(n).toLowerCase();
    case "upperRoman":
      return roman(n);
    case "bullet":
    case "none":
      return "";
    default:
      return String(n);
  }
}

function roman(n: number): string {
  const v: [number, string][] = [[10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
  let s = "";
  for (const [k, r] of v) while (n >= k) [s, n] = [s + r, n - k];
  return s;
}

/** Paragraph text of a WordprocessingML body, one line per paragraph, with list numbers written out. */
export function docxBodyText(doc: string, numberingXml: string | null): string {
  const numbering = parseNumbering(numberingXml);
  const counters = new Map<string, number[]>();
  // Text boxes hold paragraphs inside paragraphs; read them separately, after the body.
  const boxes: string[] = [];
  const body = doc.replace(/<w:txbxContent\b[^>]*>([\s\S]*?)<\/w:txbxContent>/g, (_m, inner: string) => {
    boxes.push(inner);
    return "";
  });
  const paraLines = (xml: string) => {
    const lines: string[] = [];
    for (const p of xml.matchAll(/<w:p\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:p>)/g)) {
      const inner = p[1] ?? "";
      const pPr = inner.match(/<w:pPr\b[\s\S]*?<\/w:pPr>/)?.[0] ?? "";
      let text = "";
      for (const r of inner.replace(/<w:pPr\b[\s\S]*?<\/w:pPr>/, "").matchAll(/<w:t\b[^>]*>([^<]*)<\/w:t>|<w:tab\/>|<w:br\b[^>]*\/>|<w:cr\/>|<w:noBreakHyphen\/>/g)) {
        if (r[1] !== undefined) text += xmlText(r[1]);
        else if (r[0].startsWith("<w:tab")) text += "\t";
        else if (r[0].startsWith("<w:noBreakHyphen")) text += "-";
        else text += "\n";
      }
      const left = Number(attr(pPr.match(/<w:ind\b[^>]*>/)?.[0] ?? "", "w:(?:left|start)") ?? 0);
      let marker = "";
      const numId = pPr.match(/<w:numId\b[^>]*w:val="(\d+)"/)?.[1];
      const ilvl = Number(pPr.match(/<w:ilvl\b[^>]*w:val="(\d)"/)?.[1] ?? 0);
      const levels = numId ? numbering.get(numId) : undefined;
      if (numId && numId !== "0" && levels?.[ilvl]) {
        const c = counters.get(numId) ?? [];
        for (let k = 0; k < ilvl; k++) if (c[k] === undefined) c[k] = levels[k]?.start ?? 1;
        c[ilvl] = c[ilvl] === undefined ? levels[ilvl].start : c[ilvl] + 1;
        c.length = ilvl + 1;
        counters.set(numId, c);
        marker = levels[ilvl].text.replace(/%(\d)/g, (_m, d: string) => fmtNum(c[Number(d) - 1] ?? 1, levels[Number(d) - 1]?.fmt ?? "decimal"));
        if (levels[ilvl].fmt === "bullet") marker = "";
      }
      const indent = " ".repeat(Math.min(40, Math.round(left / 90)));
      lines.push(`${indent}${marker ? `${marker} ` : ""}${text}`);
    }
    return lines;
  };
  return [...paraLines(body), ...boxes.flatMap(paraLines)].join("\n");
}

async function readDocx(zip: Zip): Promise<FileText> {
  const doc = await zip.text("word/document.xml");
  if (!doc) throw new Error("This Word file has no document body.");
  const text = docxBodyText(doc, await zip.text("word/numbering.xml"));
  const pics = zip.names().filter((n) => /^word\/media\//.test(n)).length;
  const warnings = pics ? [`The file has ${pics} picture${pics > 1 ? "s" : ""}. Grids drawn on graphics, overlays or scanned pages can't be read.`] : [];
  return { text, summary: `Word document, ${fmtInt(text.length)} characters`, warnings };
}

async function readPptx(zip: Zip): Promise<FileText> {
  const slides = zip
    .names()
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/)![1]) - Number(b.match(/(\d+)\.xml$/)![1]));
  const parts: string[] = [];
  for (const s of slides) {
    const xml = (await zip.text(s)) ?? "";
    const lines = [...xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)].map((p) => [...p[1].matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((t) => xmlText(t[1])).join(""));
    parts.push(lines.filter((l) => l.trim()).join("\n"));
  }
  const text = parts.join("\n\n");
  return {
    text,
    summary: `PowerPoint, ${slides.length} slides`,
    warnings: ["PowerPoint graphics (overlays, maps, arrows) can't be read; only the text on the slides is."],
  };
}

async function readXlsx(zip: Zip): Promise<FileText> {
  const ss = (await zip.text("xl/sharedStrings.xml")) ?? "";
  const shared = [...ss.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => [...m[1].matchAll(/<t\b[^>]*>([^<]*)<\/t>/g)].map((t) => xmlText(t[1])).join(""));
  const sheets = zip
    .names()
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/)![1]) - Number(b.match(/(\d+)\.xml$/)![1]));
  const out: string[] = [];
  for (const s of sheets) {
    const xml = (await zip.text(s)) ?? "";
    for (const row of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells: string[] = [];
      for (const c of row[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const t = attr(c[1], "t");
        const inner = c[2] ?? "";
        const v = inner.match(/<v>([^<]*)<\/v>/)?.[1];
        const is = [...inner.matchAll(/<t\b[^>]*>([^<]*)<\/t>/g)].map((m) => m[1]).join("");
        cells.push(t === "s" && v !== undefined ? (shared[Number(v)] ?? "") : xmlText(t === "inlineStr" ? is : (v ?? "")));
      }
      if (cells.some((c) => c.trim())) out.push(cells.join("\t"));
    }
    out.push("");
  }
  return { text: out.join("\n"), summary: `Excel workbook, ${sheets.length} sheet${sheets.length === 1 ? "" : "s"}`, warnings: [] };
}

const fmtInt = (n: number) => n.toLocaleString("en-US");

/** Text of a .docx, .pptx, .xlsx, .txt or .md file. Throws a plain message for formats it can't read. */
export async function officeOrPlainText(name: string, bytes: Uint8Array): Promise<FileText> {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (isZip) {
    const zip = new Zip(bytes);
    if (zip.has("word/document.xml")) return readDocx(zip);
    if (zip.has("ppt/presentation.xml")) return readPptx(zip);
    if (zip.has("xl/workbook.xml")) return readXlsx(zip);
    throw new Error(`"${name}" is a zip file but not a Word, PowerPoint or Excel file.`);
  }
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new Error(`"${name}" is an old-style Office file (.doc, .ppt or .xls). Open it and save it as .docx or PDF first.`);
  if (ext === "rtf" || (bytes[0] === 0x7b && bytes[1] === 0x5c)) throw new Error(`"${name}" is a rich text file. Save it as .docx, PDF or plain text first.`);
  const text = new TextDecoder().decode(bytes);
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x08\x0e-\x1f]/.test(text.slice(0, 2000))) throw new Error(`"${name}" doesn't look like text. Use a Word, PDF, PowerPoint or text file.`);
  return { text, summary: `Text file, ${fmtInt(text.length)} characters`, warnings: [] };
}
