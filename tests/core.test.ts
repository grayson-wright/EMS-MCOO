import { describe, expect, it } from "vitest";
import { fromUtm, lonLatToMgrs, mgrsToLonLat, polygonAreaKm2, rectAreaKm2, toUtm, haversineM } from "../src/core/geo";
import { defineAo, autoCell } from "../src/core/ao";
import { findGrids, parseGrid } from "../src/core/gridFinder";
import { decodeTerrarium, chooseZoom } from "../src/core/terrarium";
import { Grid, aoMask, despike, gridForAo } from "../src/core/grid";
import { viewshed, SEEN, HIDDEN, OUT_OF_RANGE } from "../src/core/viewshed";
import { localPeaks, maskedGround, analyzeTerrain, DEFAULT_KEY_TERRAIN } from "../src/core/terrainAnalysis";
import { readScenario, newScenario } from "../src/core/scenario";

describe("geo", () => {
  it("round-trips UTM to well under a millimetre", () => {
    const f = { zone: 18, north: true };
    for (const [lon, lat] of [[-77.6, 38.9], [-75.1, 36.4], [-80.9, 40.0]]) {
      const [e, n] = toUtm(lon, lat, f);
      const [lo, la] = fromUtm(e, n, f);
      expect(haversineM([lon, lat], [lo, la])).toBeLessThan(0.001);
    }
  });
  it("matches the MGRS library on a known grid", () => {
    const [lon, lat] = mgrsToLonLat("18S TJ 67624 08705");
    expect(lonLatToMgrs(lon, lat)).toBe("18S TJ 67624 08705");
    const [e, n] = toUtm(lon, lat, { zone: 18, north: true });
    expect(e % 100000).toBeCloseTo(67624.5, 0);
    expect(n % 100000).toBeCloseTo(8705.5, 0);
  });
  it("computes areas", () => {
    expect(rectAreaKm2(0, 0, 1, 1)).toBeCloseTo(12363.7, 0);
    const ring: [number, number][] = [[0, 1], [1, 1], [1, 0], [0, 0]];
    expect(polygonAreaKm2(ring) / rectAreaKm2(0, 0, 1, 1)).toBeCloseTo(1, 3);
  });
});

describe("area of operations", () => {
  it("builds the AO from NW and SE corners", () => {
    const ao = defineAo([-78, 39], [-77, 38]);
    expect(ao.widthKm).toBeCloseTo(87.0, 0);
    expect(ao.heightKm).toBeCloseTo(111.2, 0);
    expect(ao.areaKm2).toBeCloseTo(rectAreaKm2(-78, 38, -77, 39), 6);
    expect(ao.frame.zone).toBe(18);
  });
  it("rejects swapped corners", () => {
    expect(() => defineAo([-77, 38], [-78, 39])).toThrow(/north/);
  });
  it("picks a coarser cell for a bigger AO", () => {
    expect(autoCell(20, 20, 5)).toBe(90);
    expect(autoCell(170, 350, 5)).toBe(400);
  });
});

describe("grid finder", () => {
  const text = `1. AO GRIZZLY. NW corner 18S TJ 6762 0870, SE corner 18SUH6695884590. 2d Bn CP vic 38.4512N, 77.1033W.
  Retrans at 38°53'51.7"N 77°02'11.6"W. Phone 555-1234 is not a grid.`;
  const hits = findGrids(text);
  it("finds spaced and run-together MGRS, decimal and DMS grids", () => {
    expect(hits.map((h) => h.kind)).toEqual(["mgrs", "mgrs", "decimal", "dms"]);
  });
  it("guesses the corner from nearby words", () => {
    expect(hits[0].role).toBe("nw");
    expect(hits[1].role).toBe("se");
  });
  it("reads hemisphere letters", () => {
    expect(hits[2].lonLat[0]).toBeCloseTo(-77.1033, 4);
    expect(hits[3].lonLat[1]).toBeCloseTo(38.8977, 3);
  });
  it("parses typed grids and refuses junk", () => {
    expect(parseGrid("38.9, -77.6")).toEqual([-77.6, 38.9]);
    expect(() => parseGrid("hello")).toThrow(/not a grid/);
  });
});

describe("terrain tiles", () => {
  it("decodes Terrarium pixels", () => {
    const rgba = new Uint8Array(256 * 256 * 4);
    rgba.set([128, 100, 128, 255], 0); // 128*256 + 100 + 0.5 - 32768 = 100.5 m
    expect(decodeTerrarium(rgba)[0]).toBeCloseTo(100.5, 5);
  });
  it("chooses zoom 10 for 400 m cells at 38 N (as the earlier tool did)", () => {
    expect(chooseZoom(400, -78.4, 36.2, -75.4, 40.1)).toBe(10);
  });
});

function flatGrid(n: number, cell: number, z = 0) {
  return new Grid({ zone: 18, north: true }, 500000, 4300000, n, n, cell, new Float32Array(n * n).fill(z));
}

describe("viewshed", () => {
  it("reaches the smooth-earth radio horizon and no further", () => {
    const g = flatGrid(201, 250);
    const c = g.x(100);
    const v = viewshed(g, c, g.y(100), 10, 3, 24000);
    // Radio horizon on a 4/3 earth: sqrt(2kR) * (sqrt(10) + sqrt(3)) = 20.2 km.
    const at = (km: number) => v.vis[(100 - v.i0) * v.nj + (100 + Math.round((km * 1000) / 250) - v.j0)];
    expect(at(19.5)).toBe(SEEN);
    expect(at(21)).toBe(HIDDEN);
    expect(viewshed(g, c, g.y(100), 10, 3, 5000).vis.includes(OUT_OF_RANGE)).toBe(true);
  });
  it("is blocked behind a ridge and clears it from a mast above it", () => {
    const g = flatGrid(81, 100);
    for (let i = 0; i < 81; i++) g.Z[i * 81 + 45] = 50; // north-south wall 500 m east of centre
    const low = viewshed(g, g.x(40), g.y(40), 2, 2, 4000);
    const cell = (v: typeof low, i: number, j: number) => v.vis[(i - v.i0) * v.nj + (j - v.j0)];
    expect(cell(low, 40, 44)).toBe(SEEN);
    expect(cell(low, 40, 55)).toBe(HIDDEN);
    const high = viewshed(g, g.x(40), g.y(40), 400, 2, 4000);
    expect(cell(high, 40, 70)).toBe(SEEN);
  });
});

describe("terrain analysis", () => {
  // Two cones on a plain, one higher.
  const n = 161;
  const g = flatGrid(n, 200, 10);
  const cone = (ci: number, cj: number, h: number) => {
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const r = Math.hypot(i - ci, j - cj) * 200;
      g.Z[i * n + j] = Math.max(g.Z[i * n + j], 10 + h * Math.max(0, 1 - r / 4000));
    }
  };
  cone(50, 50, 300);
  cone(110, 110, 200);
  const all = new Uint8Array(n * n).fill(1);
  it("finds high points highest first", () => {
    const p = localPeaks(g, all);
    expect(p.length).toBe(2);
    expect(p[0].z).toBeCloseTo(310, 0);
    expect(g.index(p[0].x, p[0].y)).toEqual([50, 50]);
  });
  it("ranks key terrain by area seen and reports coverage", () => {
    const r = analyzeTerrain(g, all, { ...DEFAULT_KEY_TERRAIN, rangeKm: 15 });
    expect(r.keyTerrain[0].id).toBe("K1");
    expect(r.keyTerrain[0].seenKm2).toBeGreaterThanOrEqual(r.keyTerrain[1].seenKm2);
    expect(r.keyTerrain[0].seenPct).toBeGreaterThan(0);
    expect(r.uncoveredPct).toBeLessThan(100);
  });
  it("drops a site the planner rules out and keeps one they add, on its summit", () => {
    const peak = { x: g.x(50), y: g.y(50) };
    const r = analyzeTerrain(g, all, { ...DEFAULT_KEY_TERRAIN, rangeKm: 15 }, undefined, {
      added: [{ name: "Small hill", x: g.x(110) + 150, y: g.y(110) }],
      excluded: [peak],
    });
    expect(r.keyTerrain.some((k) => Math.hypot(k.x - peak.x, k.y - peak.y) < 1500)).toBe(false);
    const hill = r.keyTerrain.find((k) => k.name === "Small hill")!;
    expect(hill).toBeTruthy();
    expect(g.index(hill.x, hill.y)).toEqual([110, 110]);
  });
  it("marks a narrow valley as masked ground but not the open plain", () => {
    const v = flatGrid(81, 100, 200);
    for (let i = 0; i < 81; i++) for (let j = 36; j <= 44; j++) v.Z[i * 81 + j] = 200 - 80 * (1 - Math.abs(j - 40) / 4);
    const m = maskedGround(v, 2, 2000, 16, 1, 0.5);
    expect(m[40 * 81 + 40]).toBe(1);
    const plain = maskedGround(flatGrid(81, 100, 50), 2, 2000);
    expect(plain.some((x) => x === 1)).toBe(false);
  });
  it("removes a one-cell spike", () => {
    const s = flatGrid(21, 400, 20);
    s.Z[10 * 21 + 10] = 450;
    expect(despike(s)).toBe(1);
    expect(s.Z[10 * 21 + 10]).toBe(20);
  });
  it("masks cells inside a rectangular AO", () => {
    const ao = defineAo([-77.6, 38.6], [-77.4, 38.4], { cellM: 500, marginKm: 2 });
    const grid = gridForAo(ao, 2);
    const m = aoMask(grid, ao);
    const km2 = m.reduce((a, b) => a + b, 0) * grid.cellKm2;
    expect(Math.abs(km2 - ao.areaKm2) / ao.areaKm2).toBeLessThan(0.03);
  });
});

describe("scenario file", () => {
  it("round-trips and fills defaults", () => {
    const s = newScenario();
    s.ao.nw = "38.9, -77.6";
    const back = readScenario(JSON.parse(JSON.stringify(s)));
    expect(back.ao.nw).toBe("38.9, -77.6");
    expect(readScenario({ schema: "ems-mcoo/scenario@1" }).keyTerrain.count).toBe(8);
  });
  it("refuses other files", () => {
    expect(() => readScenario({ hello: 1 })).toThrow(/not an EMS MCOO scenario/);
  });
});
