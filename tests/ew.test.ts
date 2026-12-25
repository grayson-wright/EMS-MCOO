import { describe, expect, it } from "vitest";
import { Grid } from "../src/core/grid";
import { analyzeNet, radioById, type NetStation } from "../src/core/radio";
import { bestSystem, ewById, ewEffect, nominateEnemySites, EW_SYSTEMS } from "../src/core/ew";

/** 40 km x 10 km valley at 100 m with a 600 m ridge at x = 20 km; friendly on the west, enemy on the east. */
function ridgeGrid(cell = 200) {
  const nx = 40000 / cell;
  const ny = 10000 / cell;
  const g = new Grid({ zone: 18, north: true }, 500000, 4300000, nx, ny, cell, new Float32Array(nx * ny).fill(100));
  for (let i = 0; i < ny; i++) for (let j = 0; j < nx; j++) {
    const d = Math.abs(g.x(j) - 520000);
    if (d < 1500) g.Z[i * nx + j] = 100 + 500 * (1 - d / 1500);
  }
  return g;
}

const g = ridgeGrid();
const ao = new Uint8Array(g.nx * g.ny).fill(1);
const field = radioById("vhf-manpack", "friendly");
const veh = radioById("vhf-vehicle", "friendly");
const ours: NetStation[] = [
  { name: "NC", x: 503000, y: 4305000, radio: veh, retrans: false },
  { name: "Fwd", x: 512000, y: 4305000, radio: veh, retrans: false },
];
const net = analyzeNet(g, ao, "friendly", ours, field);

describe("EW library", () => {
  it("cites every system and keeps enemy spans from ODIN", () => {
    for (const s of EW_SYSTEMS) expect(s.source.length).toBeGreaterThan(10);
    expect(ewById("leer2", "enemy").jam).toEqual([20, 2700]);
    expect(ewById("r330zh", "enemy").gnss).toBe(true);
  });
  it("picks a system that covers the band", () => {
    expect(bestSystem("enemy", "HF", radioById("hf-manpack", "friendly"), "jam")?.id).toBe("jn1601");
    expect(bestSystem("enemy", "GNSS", null, "jam")?.id).toBe("r330zh");
    expect(bestSystem("enemy", "VHF", field, "jam")?.id).toBe("leer2");
  });
});

describe("jamming and DF", () => {
  it("jams our net near a jammer on our side of the ridge, not behind the ridge", () => {
    const near = ewEffect(g, ao, "VHF", "friendly", net, field, ours, [{ name: "J", x: 516000, y: 4305000, system: ewById("leer2", "enemy") }]);
    expect(near.jammedKm2).toBeGreaterThan(0);
    expect(near.stations.find((s) => s.name === "Fwd")!.jammedBy).toContain("J");
    const behind = ewEffect(g, ao, "VHF", "friendly", net, field, ours, [{ name: "J", x: 530000, y: 4305000, system: ewById("leer2", "enemy") }]);
    expect(behind.jammedKm2).toBeLessThan(near.jammedKm2 / 2);
  });
  it("reports a system that can't reach the band", () => {
    const e = ewEffect(g, ao, "VHF", "friendly", net, field, ours, [{ name: "HFJ", x: 516000, y: 4305000, system: ewById("jn1601", "enemy") }]);
    expect(e.outOfBand).toEqual(["HFJ"]);
    expect(e.jammedKm2).toBe(0);
  });
  it("hears our radios from a DF site that sees our ground", () => {
    const e = ewEffect(g, ao, "VHF", "friendly", net, field, ours, [{ name: "DF", x: 518000, y: 4305000, system: ewById("leer2", "enemy") }]);
    expect(e.heardKm2).toBeGreaterThan(50);
    expect(e.stations.find((s) => s.name === "Fwd")!.heardBy).toContain("DF");
  });
  it("nominates enemy sites only on his side of the line", () => {
    const sites = [
      { id: "W", x: 508000, y: 4305000, z: 100, seenKm2: 300 },
      { id: "Crest", x: 520500, y: 4305000, z: 580, seenKm2: 380 },
      { id: "E", x: 532000, y: 4305000, z: 100, seenKm2: 200 },
    ];
    const enemy = [{ name: "Enemy CP", x: 528000, y: 4305000 }];
    const noms = nominateEnemySites(g, ao, sites, ours, enemy, net, field, "VHF", ewById("leer2", "enemy"), ewById("leer2", "enemy"));
    expect(noms.some((n) => n.siteId === "W")).toBe(false);
    expect(noms.find((n) => n.role === "cp")?.siteId).toBe("Crest");
    expect(noms.find((n) => n.role === "jammer")?.siteId).toBe("Crest");
  });
});
