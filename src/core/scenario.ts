// The scenario file: everything a student enters, saved and loaded as one JSON file.
// Only unclassified, fictional exercise data belongs in it.

import { DEFAULT_KEY_TERRAIN, type KeyTerrainSettings } from "./terrainAnalysis";

export const SCENARIO_SCHEMA = "ems-mcoo/scenario@1";
export const BANNER = "UNCLASSIFIED // EWS EXERCISE USE ONLY";

export interface UnitEntry {
  name: string;
  grid: string;
  /** Radio profile id (see core/radio.ts); defaults to the side's manpack. */
  radio?: string;
  /** A retrans site relays the net like any station; the flag labels it on the map and in tables. */
  retrans?: boolean;
  notes?: string;
}

export interface Scenario {
  schema: typeof SCENARIO_SCHEMA;
  name: string;
  dtg?: string;
  /** Order text the student pasted, kept so the grid finder can be re-run. */
  ordersText?: string;
  ao: {
    nw: string;
    se: string;
    /** Optional boundary inside the corners (MGRS or lat/long strings), for AOs that are not rectangles. */
    polygon?: string[];
  };
  terrain: {
    /** Grid spacing in metres, or "auto". */
    cellM: number | "auto";
    marginKm: number;
  };
  keyTerrain: KeyTerrainSettings;
  /** Friendly stations on the net. The first is net control. */
  friendlyUnits: UnitEntry[];
  /** Enemy stations entered by the student or instructor (fictional). The first is net control. */
  enemyUnits: UnitEntry[];
  enemyNotes?: string;
  comms: {
    band: "VHF";
    /** Radio a soldier in the field carries, for "where can we talk from". */
    friendlyField: string;
    enemyField: string;
  };
}

export function newScenario(): Scenario {
  return {
    schema: SCENARIO_SCHEMA,
    name: "New exercise",
    ao: { nw: "", se: "" },
    terrain: { cellM: "auto", marginKm: 5 },
    keyTerrain: { ...DEFAULT_KEY_TERRAIN },
    friendlyUnits: [],
    enemyUnits: [],
    comms: { band: "VHF", friendlyField: "vhf-manpack", enemyField: "r168-5un" },
  };
}

/** Accept a parsed JSON object as a scenario, filling defaults; throws a plain-language error if it isn't one. */
export function readScenario(obj: unknown): Scenario {
  if (!obj || typeof obj !== "object") throw new Error("That file is not a scenario.");
  const o = obj as Partial<Scenario>;
  if (o.schema !== SCENARIO_SCHEMA) throw new Error(`That file is not an EMS MCOO scenario (expected "${SCENARIO_SCHEMA}").`);
  const base = newScenario();
  return {
    ...base,
    ...o,
    schema: SCENARIO_SCHEMA,
    ao: { ...base.ao, ...(o.ao ?? {}) },
    terrain: { ...base.terrain, ...(o.terrain ?? {}) },
    keyTerrain: { ...base.keyTerrain, ...(o.keyTerrain ?? {}) },
    friendlyUnits: Array.isArray(o.friendlyUnits) ? o.friendlyUnits : [],
    enemyUnits: Array.isArray(o.enemyUnits) ? o.enemyUnits : [],
    comms: { ...base.comms, ...(o.comms ?? {}) },
  };
}
