import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { aliasesFor, dominantGzd, outline, readOrder, suggestUnits, cleanOrderText } from "../src/core/orderReader";
import { officeOrPlainText } from "../src/core/fileText";
import { findGrids } from "../src/core/gridFinder";

// A short fictional order (tests/fixtures). Every unit, grid and name in it is made up.
const txt = readFileSync(new URL("./fixtures/fictional-opord.txt", import.meta.url), "utf8");

describe("order reader", () => {
  it("rebuilds the paragraph outline", () => {
    const items = outline(cleanOrderText(txt));
    const secs = items.map((i) => `${i.section} ${i.title}`);
    expect(secs).toContain("1.c Enemy Forces");
    expect(secs).toContain("3.b(2) TF Granite Boundaries");
    expect(secs).toContain("3.b(2).1 Phase I");
    expect(secs).toContain("5.a(2) TF Granite CP");
    expect(secs).toContain("1 Situation"); // not nested under reference (b)
  });

  it("does not read dates as grids", () => {
    expect(findGrids("between 13NOV26 and 04DEC26, or 04DEC2026")).toHaveLength(0);
  });

  it("reads grids written without a grid zone in the order's zone", () => {
    expect(dominantGzd(txt)).toBe("18S");
    const r = readOrder(txt, { me: "TF Granite" });
    const obj = r.grids.find((g) => g.name === "Obj RIDGE")!;
    expect(obj.grid).toBe("18S TJ 860 690");
    expect(obj.zoneInferred).toBe(true);
    expect(obj.kind).toBe("control");
  });

  it("labels grids for the unit the student says they are", () => {
    const r = readOrder(txt, { me: "TF Granite" });
    const by = (name: string) => r.grids.find((g) => g.name === name);
    expect(by("AO NW corner")?.kind).toBe("ao-nw");
    expect(by("AO SE corner")?.kind).toBe("ao-se");
    expect(by("TF Granite CP")?.kind).toBe("own-unit");
    expect(by("TF Slate CP")?.kind).toBe("friendly-unit");
    expect(r.grids.filter((g) => g.kind === "enemy").map((g) => g.grid)).toEqual(["18S TJ 6500 6000", "18S TJ 6000 8000"]);
    const ao = r.groups.find((g) => g.kind === "own-ao")!;
    expect(ao.gridIds).toHaveLength(4);
    expect(r.groups.find((g) => g.name === "PL BLUE")?.kind).toBe("control");

    // The same order read as TF Slate: TF Granite's CP and boundary now belong to someone else.
    const s = readOrder(txt, { me: "TF Slate" });
    expect(s.grids.find((g) => g.name === "TF Granite CP")?.kind).toBe("friendly-unit");
    expect(s.grids.find((g) => g.name === "TF Slate CP")?.kind).toBe("own-unit");
    expect(s.groups.find((g) => g.gridIds.length === 4)?.kind).toBe("other-ao");
  });

  it("suggests the issuing headquarters and other names", () => {
    expect(suggestUnits(txt).issuer).toMatch(/TF GRANITE/);
    expect(aliasesFor("TF Granite")).toContain("Task Force Granite");
    expect(aliasesFor("1/3")).toContain("1st Bn");
    expect(aliasesFor("2/1")).toContain("2d Bn");
  });
});

describe("office files", () => {
  it("reads a Word file, keeping tabs after paragraph markers", async () => {
    const b = new Uint8Array(readFileSync(new URL("./fixtures/fictional-opord.docx", import.meta.url)));
    const f = await officeOrPlainText("fictional-opord.docx", b);
    expect(f.summary).toMatch(/Word/);
    const r = readOrder(f.text, { me: "TF Granite" });
    expect(r.grids.find((g) => g.name === "TF Granite CP")?.kind).toBe("own-unit");
    expect(r.groups.find((g) => g.kind === "own-ao")?.gridIds).toHaveLength(4);
  });
  it("reads PowerPoint slide text", async () => {
    const b = new Uint8Array(readFileSync(new URL("./fixtures/fictional-taskorg.pptx", import.meta.url)));
    const f = await officeOrPlainText("t.pptx", b);
    expect(f.text).toContain("TF Granite CP: 18S UJ 0175 5592");
  });
  it("refuses old binary Office files with a plain message", async () => {
    await expect(officeOrPlainText("x.doc", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]))).rejects.toThrow(/save it as \.docx/i);
  });
});
