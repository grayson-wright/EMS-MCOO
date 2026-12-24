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

describe("chained retrans", () => {
  it("puts a retrans on each of two ridges, and the second may link through the first", async () => {
    const { chainRetrans } = await import("../src/core/radio");
    // 60 km valley with ridges at 20 km and 40 km.
    const cell = 200;
    const nx = 60000 / cell;
    const ny = 10000 / cell;
    const g = new Grid({ zone: 18, north: true }, 500000, 4300000, nx, ny, cell, new Float32Array(nx * ny).fill(100));
    for (let i = 0; i < ny; i++) for (let j = 0; j < nx; j++) {
      for (const rx of [520000, 540000]) {
        const d = Math.abs(g.x(j) - rx);
        if (d < 1500) g.Z[i * nx + j] = Math.max(g.Z[i * nx + j], 100 + 500 * (1 - d / 1500));
      }
    }
    const ao = new Uint8Array(nx * ny).fill(1);
    const field = radioById("vhf-manpack", "friendly");
    const st: NetStation[] = [{ name: "NC", x: 505000, y: 4305000, radio: radioById("vhf-vehicle", "friendly"), retrans: false }];
    const net = analyzeNet(g, ao, "friendly", st, field);
    const rtx = radioById("vhf-mast", "friendly");
    const cands = [
      { x: 520000, y: 4305000, z: 600, id: "K1" },
      { x: 540000, y: 4305000, z: 600, id: "K2" },
    ];
    const plan = chainRetrans(g, ao, net, st, cands, rtx, field);
    expect(plan.map((p) => p.siteId).sort()).toEqual(["K1", "K2"]);
    expect(plan.map((p) => p.step)).toEqual([1, 2]);
    // Step 2 links to net control or to the step 1 retrans, never to a site not yet on the net.
    expect(["NC", `RTX at ${plan[0].siteId}`]).toContain(plan[1].linksTo);
  });
});
