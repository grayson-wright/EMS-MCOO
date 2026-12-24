import { describe, expect, it } from "vitest";
import { Grid } from "../src/core/grid";
import { HF_DAY, HF_NIGHT, basicLossDb, groundwaveDb, nvisDb, radioForBand, setHfEnv, fsplDb } from "../src/core/radio";
import { geoLook, gnssSky, satcomMask } from "../src/core/sky";

function flat(n = 100, cell = 100, z = 100) {
  return new Grid({ zone: 18, north: true }, 500000, 4300000, n, n, cell, new Float32Array(n * n).fill(z));
}

describe("HF", () => {
  it("has a ground wave that loses more than free space, and NVIS only below the MUF", () => {
    expect(groundwaveDb(20000, 5)).toBeGreaterThan(fsplDb(20000, 5));
    setHfEnv(HF_DAY);
    expect(Number.isFinite(nvisDb(50000, 5))).toBe(true);
    setHfEnv(HF_NIGHT);
    expect(nvisDb(50000, 5)).toBe(Infinity); // 5 MHz is above a 4 MHz night foF2 at short range
    expect(Number.isFinite(nvisDb(50000, 3))).toBe(true);
    setHfEnv(HF_DAY);
    // Behind a ridge, NVIS keeps HF loss close to the flat-ground value.
    expect(basicLossDb(30000, 5, 2, 2, 50, -10) - basicLossDb(30000, 5, 2, 2, -10, -10)).toBeLessThan(3);
  });
  it("maps a station's VHF radio class onto the other bands", () => {
    expect(radioForBand("vhf-mast", "UHF", "friendly").id).toBe("uhf-mast");
    expect(radioForBand("r168-25ue", "HF", "enemy").id).toBe("r168-5kve");
  });
});

describe("SATCOM and GNSS", () => {
  it("computes geostationary look angles", () => {
    const l = geoLook(38.9, -77, -77); // satellite due south
    expect(l.azDeg).toBeCloseTo(180, 0);
    expect(l.elDeg).toBeGreaterThan(40);
    expect(l.elDeg).toBeLessThan(46);
  });
  it("masks the satellite behind a wall to the south, and open sky is 100% on flat ground", () => {
    const g = flat();
    const ao = new Uint8Array(g.nx * g.ny).fill(1);
    // A 3 km high wall along row 40: cells just north of it look south into it.
    for (let j = 0; j < g.nx; j++) g.Z[40 * g.nx + j] = 3000;
    const r = satcomMask(g, ao, { lat: 38.9, lon: -77 }, -77);
    expect(Number.isNaN(r.margin[45 * g.nx + 50])).toBe(true);
    expect(r.margin[30 * g.nx + 50]).toBeGreaterThan(0); // south of the wall, looking south
    const sky = gnssSky(flat(), new Uint8Array(100 * 100).fill(1));
    expect(sky.usablePct).toBeCloseTo(100, 0);
  });
});
