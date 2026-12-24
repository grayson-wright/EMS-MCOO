// Text out of a PDF in the browser with pdf.js (Apache-2.0), loaded only when a student picks a PDF.
// Lines are rebuilt from the text positions, with indentation, so the order's paragraph outline survives.
// A scanned PDF has no text layer; that is reported instead of guessed at (no OCR).

import type { FileText } from "./core/fileText";

export async function pdfText(bytes: Uint8Array, onPage?: (done: number, total: number) => void): Promise<FileText> {
  const pdfjs = await import("pdfjs-dist");
  const workerUrl = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const doc = await pdfjs.getDocument({ data: bytes }).promise;
  const pages: string[] = [];
  let emptyPages = 0;
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    type It = { str: string; x: number; y: number; w: number; h: number };
    const items: It[] = [];
    for (const it of tc.items) {
      if (!("str" in it) || !it.str) continue;
      const [, , , d, e, f] = it.transform as number[];
      items.push({ str: it.str, x: e, y: f, w: it.width, h: Math.abs(d) || it.height || 10 });
    }
    if (items.reduce((n, i) => n + i.str.trim().length, 0) < 20) emptyPages++;
    // Rows: items whose baselines are within a third of the text height of each other.
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const rows: It[][] = [];
    for (const it of items) {
      const row = rows[rows.length - 1];
      if (row && Math.abs(row[0].y - it.y) <= Math.max(2, row[0].h / 3)) row.push(it);
      else rows.push([it]);
    }
    const left = Math.min(...items.map((i) => i.x));
    const lines = rows.map((row) => {
      row.sort((a, b) => a.x - b.x);
      const charW = (row[0].h || 10) * 0.5;
      let s = " ".repeat(Math.max(0, Math.round((row[0].x - left) / charW)));
      let end = row[0].x;
      for (const it of row) {
        if (s.trim() && it.x - end > charW * 0.6 && !s.endsWith(" ")) s += it.x - end > charW * 4 ? "\t" : " ";
        s += it.str;
        end = it.x + it.w;
      }
      return s.replace(/\s+$/, "");
    });
    pages.push(lines.join("\n"));
    onPage?.(p, doc.numPages);
  }
  const text = pages.join("\n");
  const warnings: string[] = [];
  if (emptyPages === doc.numPages) warnings.push("This PDF has no text layer: it is a scan or a picture. The app can't read grids from it (it has no OCR). Use the Word or text version, or type the grids in.");
  else if (emptyPages > 0) warnings.push(`${emptyPages} of ${doc.numPages} pages have no text (scans, maps or graphics). Grids on those pages can't be read.`);
  return { text, summary: `PDF, ${doc.numPages} page${doc.numPages === 1 ? "" : "s"}`, warnings };
}
