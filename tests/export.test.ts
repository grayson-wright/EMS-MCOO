import { describe, expect, it } from "vitest";
import { Zip } from "../src/core/fileText";
import { crc32, kml, zipStore } from "../src/kmz";

describe("exports", () => {
  it("writes a zip the reader opens again", async () => {
    const enc = new TextEncoder();
    const z = new Zip(zipStore([{ name: "doc.kml", data: enc.encode("<kml/>") }, { name: "tiles/9/1/2.png", data: new Uint8Array([1, 2, 3]) }]));
    expect(z.names()).toEqual(["doc.kml", "tiles/9/1/2.png"]);
    expect(await z.text("doc.kml")).toBe("<kml/>");
    expect([...(await z.bytes("tiles/9/1/2.png"))!]).toEqual([1, 2, 3]);
  });
  it("has the standard CRC-32", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });
  it("puts the banner in the KML and escapes names", () => {
    const k = kml("A & B", "UNCLASSIFIED // EWS EXERCISE USE ONLY", [{ name: "Stations", items: [{ name: "<CP>", style: "friendly", point: [-77, 38] }] }], []);
    expect(k).toContain("UNCLASSIFIED // EWS EXERCISE USE ONLY: A &amp; B");
    expect(k).toContain("&lt;CP&gt;");
    expect(k).toContain("-77.000000,38.000000,0");
  });
});
