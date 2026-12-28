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

/** Bands the app analyses. VHF is the default for the MCOO. */
export type Band = "VHF" | "UHF" | "HF" | "AIR" | "SATCOM" | "GNSS";
export const BANDS: { id: Band; name: string }[] = [
  { id: "VHF", name: "VHF (30–88 MHz combat net radio)" },
  { id: "UHF", name: "UHF line of sight (225–400 MHz and Azart to 530 MHz)" },
  { id: "HF", name: "HF (2–30 MHz ground wave and NVIS)" },
  { id: "AIR", name: "Air-ground: UHF air, Link 16, UAS control" },
  { id: "SATCOM", name: "SATCOM look angle to a geostationary satellite" },
  { id: "GNSS", name: "GPS and other GNSS: open sky" },
];

export interface Measure {
  name: string;
  /** point: one grid; line: phase line, route, boundary trace; area: a closed boundary. */
  kind: "point" | "line" | "area";
  grids: string[];
  /** What the order calls it (control measure, other unit's boundary, other friendly unit). */
  what?: string;
}

/** A jammer or DF site (fictional laydown). `system` is an id from core/ew.ts. */
export interface EwEntry {
  name: string;
  grid: string;
  system: string;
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
  /** The planner's own key terrain: sites added by name and grid, and grids of screened sites ruled out. */
  keyTerrainSites?: { added: { name: string; grid: string }[]; excluded: string[] };
  /** Friendly stations on the net. The first is net control. */
  friendlyUnits: UnitEntry[];
  /** Enemy stations entered by the student or instructor (fictional). The first is net control. */
  enemyUnits: UnitEntry[];
  enemyNotes?: string;
  /** Who the student is in the order, for reading the whole order again. */
  orderReader?: { me: string; aliases: string; gzd: string; files: string[] };
  /** Control measures and other boundaries read from the order, shown on the map for reference. */
  measures?: Measure[];
  comms: {
    band: Band;
    /** VHF radio a soldier in the field carries, for "where can we talk from". */
    friendlyField: string;
    enemyField: string;
    /** Field radios for the other ground bands (HF, UHF), by band. */
    fieldByBand?: Partial<Record<"HF" | "UHF", { friendly: string; enemy: string }>>;
    /** HF: day or night ionosphere, and the working frequency (MHz). */
    hfPeriod?: "day" | "night";
    hfFreqMHz?: number;
    /** Air-ground: which link, and the aircraft or UAS height above ground (m). */
    airLink?: string;
    airAltM?: number;
    /** SATCOM: geostationary satellite longitude (degrees east, west negative) for each side. */
    satLon?: { friendly: number | null; enemy: number | null };
  };
  /** Jammers and DF sites on each side; `show` turns their effect on or off. */
  ew?: { show: boolean; friendly: EwEntry[]; enemy: EwEntry[] };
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
    // Screening density is the app's, not the file's, so older files get today's screening.
    keyTerrain: { ...base.keyTerrain, ...(o.keyTerrain ?? {}), pool: base.keyTerrain.pool, windowM: base.keyTerrain.windowM, sepM: base.keyTerrain.sepM },
    keyTerrainSites: { added: Array.isArray(o.keyTerrainSites?.added) ? o.keyTerrainSites!.added : [], excluded: Array.isArray(o.keyTerrainSites?.excluded) ? o.keyTerrainSites!.excluded : [] },
    friendlyUnits: Array.isArray(o.friendlyUnits) ? o.friendlyUnits : [],
    enemyUnits: Array.isArray(o.enemyUnits) ? o.enemyUnits : [],
    measures: Array.isArray(o.measures) ? o.measures : [],
    comms: { ...base.comms, ...(o.comms ?? {}) },
    ew: { show: o.ew?.show ?? true, friendly: Array.isArray(o.ew?.friendly) ? o.ew!.friendly : [], enemy: Array.isArray(o.ew?.enemy) ? o.ew!.enemy : [] },
  };
}
