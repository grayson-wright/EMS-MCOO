import { describe, expect, it } from "vitest";
import { Grid } from "../src/core/grid";
import { analyzeNet, fsplDb, knifeEdgeDb, linkMarginDb, radioById, recommendRetrans, type NetStation } from "../src/core/radio";

/** 40 km x 10 km flat valley at 100 m with a 600 m ridge running north-south at x = 20 km. */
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

describe("VHF link model", () => {
  it("has textbook free-space and knife-edge values", () => {
    expect(fsplDb(10000, 50)).toBeCloseTo(86.4, 1);
    expect(knifeEdgeDb(0)).toBeCloseTo(6.0, 0);
    expect(knifeEdgeDb(-1)).toBe(0);
  });

  it("talks across the valley but not over the ridge", () => {
    const g = ridgeGrid();
    const r = radioById("vhf-vehicle", "friendly");
    const f = r.freqMHz;
    const budget = 140;
    const a = { x: 505000, y: 4305000 };
    const sameSide = linkMarginDb(g, a, 3, { x: 515000, y: 4305000 }, 3, f, budget);
    const overRidge = linkMarginDb(g, a, 3, { x: 535000, y: 4305000 }, 3, f, budget);
    expect(sameSide).toBeGreaterThan(overRidge + 20);
  });

  it("leaves a unit behind the ridge off the net until a retrans sits on the crest", () => {
    const g = ridgeGrid();
    const ao = new Uint8Array(g.nx * g.ny).fill(1);
    const field = radioById("vhf-manpack", "friendly");
    const veh = radioById("vhf-vehicle", "friendly");
    const st: NetStation[] = [
      { name: "NC", x: 505000, y: 4305000, radio: veh, retrans: false },
      { name: "Far", x: 535000, y: 4305000, radio: veh, retrans: false },
    ];
    const before = analyzeNet(g, ao, "friendly", st, field);
    expect(before.stations[1].onNet).toBe(false);
    const j = Math.round((535000 - g.x0) / g.cell);
    expect(Number.isNaN(before.margin[25 * g.nx + j]) || before.margin[25 * g.nx + j] < 0).toBe(true);

    const rtx = radioById("vhf-mast", "friendly");
    const recs = recommendRetrans(g, ao, before, st, [{ x: 520000, y: 4305000, z: 600, id: "K1" }], rtx, field);
    expect(recs.length).toBe(1);
    expect(recs[0].gainKm2).toBeGreaterThan(0);

    const after = analyzeNet(g, ao, "friendly", [...st, { name: "RTX", x: 520000, y: 4305000, radio: rtx, retrans: true }], field);
    expect(after.stations[1].onNet).toBe(true);
    expect(after.stations[1].via).toBe("RTX");
    expect(after.talkKm2).toBeGreaterThan(before.talkKm2);
  });
});
