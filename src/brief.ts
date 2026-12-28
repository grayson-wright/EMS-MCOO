// Brief mode: a short walk through the findings, built from the results of the run in front of the student.
// Each step says what the map shows and turns on only the layers that show it.

import type { Scenario } from "./core/scenario";
import { ewById } from "./core/ew";
import type { Side } from "./core/radio";
import type { SerializedResult } from "./worker";

export type LayerId = "comms" | "commsDead" | "jam" | "df" | "ew" | "noms" | "dead" | "coverage" | "kt" | "highs" | "lows" | "units" | "enemies" | "measures";

export interface BriefStep {
  title: string;
  /** Plain-language points, already HTML-escaped. */
  points: string[];
  view: Side;
  layers: LayerId[];
  /** Fly to a point (UTM metres) instead of the whole AO. */
  focus?: { x: number; y: number };
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const fmt = (n: number, d = 0) => n.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d });
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

export function buildBrief(s: Scenario, r: SerializedResult, mgrs: (p: { x: number; y: number }) => string): BriefStep[] {
  const t = r.terrain;
  const band = s.comms.band ?? "VHF";
  const steps: BriefStep[] = [];
  const ground = band === "VHF" || band === "UHF" || band === "HF";

  steps.push({
    title: `Area of operations: ${esc(s.name)}`,
    points: [
      `${fmt(r.ao.areaKm2)} km², ${fmt(r.ao.widthKm)} km west to east by ${fmt(r.ao.heightKm)} km north to south (UTM zone ${r.ao.frame.zone}).`,
      `Elevation runs from ${fmt(t.zMin)} to ${fmt(t.zMax)} m; the AO averages ${fmt(t.zMeanAo)} m${t.waterPctAo >= 1 ? `, and ${fmt(t.waterPctAo, 1)}% of it is water` : ""}.`,
      `This brief covers the ${esc(band)} band. Change the band in Results and run the brief again for the others.`,
    ],
    view: "friendly",
    layers: ["units", "enemies", "measures"],
  });

  steps.push({
    title: "Terrain: where the ground hides radios",
    points: [
      `${fmt(t.deadZoneKm2)} km² (${fmt(t.deadZonePct, 1)}% of the AO) is masked ground: draws and valleys where a radio's horizon is high in most directions.`,
      `${fmt(t.uncoveredPct, 1)}% of the AO can't be seen from any screened hilltop. A unit there needs a station close by.`,
    ],
    view: "friendly",
    layers: ["dead", "highs", "lows"],
  });

  const kt = t.keyTerrain.slice(0, 5);
  if (kt.length)
    steps.push({
      title: "EMS key terrain",
      points: [
        `Ranked by how much of the AO a ${s.keyTerrain.mastM} m mast there sees.`,
        ...kt.map((k) => `<b>${k.id}${k.name ? ` ${esc(k.name)}` : ""}</b> at ${esc(mgrs(k))}, ${fmt(k.z)} m: sees ${fmt(k.seenKm2)} km² (${fmt(k.seenPct, 1)}% of the AO)${k.inAo ? "" : ", outside the AO"}.`),
        "Whoever holds this ground talks, jams and listens farther. Expect the enemy to want it too.",
      ],
      view: "friendly",
      layers: ["kt", "coverage"],
      focus: undefined,
    });

  const sideStep = (side: Side) => {
    const c = r.comms[side];
    const who = side === "friendly" ? "We" : "The enemy";
    const net = c.net;
    if (!c.placed.length) {
      steps.push({ title: `${side === "friendly" ? "Friendly" : "Enemy"} communications on ${esc(band)}`, points: [`No ${side} stations were entered, so there is nothing to show.`], view: side, layers: [side === "friendly" ? "units" : "enemies"] });
      return;
    }
    const off = net.stations.filter((st, n) => n > 0 && !st.onNet && ground).map((st) => esc(st.name));
    const pts = [
      `${who} can talk across ${fmt(net.talkPct, 1)}% of the AO (${fmt(net.talkKm2)} km²) with ${esc(c.fieldName)}.`,
      ground || band === "AIR" ? `${fmt(net.deadKm2)} km² of the AO is a comms dead zone: no station on the net reaches it.` : `${fmt(net.deadKm2)} km² is masked by terrain.`,
    ];
    if (ground) pts.push(off.length ? `<b>Off the net:</b> ${list(off)}. Terrain blocks the link to every station on the net.` : "Every station links to net control.");
    if (band === "SATCOM" && c.sky?.elDeg !== undefined) pts.push(`Satellite look angle: azimuth ${fmt(c.sky.azDeg ?? 0)}°, elevation ${fmt(c.sky.elDeg, 1)}°.`);
    steps.push({ title: `${side === "friendly" ? "Friendly" : "Enemy"} communications on ${esc(band)}`, points: pts, view: side, layers: ["comms", "commsDead", side === "friendly" ? "units" : "enemies"] });

    if (c.retrans.length && side === "friendly") {
      steps.push({
        title: "Retrans plan",
        points: [
          "Sites chosen one at a time; each links to the net as it stands, including the retrans before it.",
          ...c.retrans.map((p) => `<b>${p.step}. ${p.siteId}${r.terrain.screened.find((k) => k.id === p.siteId)?.name ? ` ${esc(r.terrain.screened.find((k) => k.id === p.siteId)!.name)}` : ""}</b> at ${esc(mgrs(p))}: adds ${fmt(p.gainKm2)} km², links to ${esc(p.linksTo)} (${fmt(p.linkDb)} dB).`),
        ],
        view: "friendly",
        layers: ["comms", "commsDead", "units", "kt"],
        focus: c.retrans[0],
      });
    }
  };
  sideStep("friendly");
  sideStep("enemy");

  const ewStep = (victim: Side) => {
    const c = r.comms[victim];
    const them: Side = victim === "friendly" ? "enemy" : "friendly";
    const title = victim === "friendly" ? `Enemy EW against our ${band}` : `Our EW against his ${band}`;
    const placed = c.ewPlaced ?? [];
    if (!placed.length || !c.ew) {
      steps.push({ title, points: [`No ${them} jammers or DF sites were placed.`], view: victim, layers: ["comms", "ew"] });
      return;
    }
    const e = c.ew;
    const jammed = e.stations.filter((st) => st.jammedBy.length).map((st) => `${esc(st.name)} (by ${esc(list(st.jammedBy))})`);
    const heard = e.stations.filter((st) => st.heardBy.length).map((st) => esc(st.name));
    const pts = [
      `${list(placed.map((p) => `${esc(p.name)} (${esc(ewById(p.systemId, them).name.split(",")[0])})`))}.`,
      `${victim === "friendly" ? "He jams" : "We jam"} ${fmt(e.jammedPctOfTalk, 0)}% of ${victim === "friendly" ? "our" : "his"} coverage (${fmt(e.jammedKm2)} km²)${victim === "friendly" ? ", red hatching" : ", green hatching"}.`,
      jammed.length ? `<b>Stations jammed:</b> ${list(jammed)}.` : "No station is jammed at its own location.",
    ];
    if (band !== "GNSS" && band !== "SATCOM") pts.push(heard.length ? `<b>Heard by DF:</b> ${list(heard)}; ${fmt(e.heardKm2)} km² where a field radio gives itself away (yellow).` : `No DF site hears ${victim === "friendly" ? "our" : "his"} stations${e.heardKm2 > 0 ? `, but field radios are heard over ${fmt(e.heardKm2)} km² (yellow)` : ""}.`);
    if (e.outOfBand.length) pts.push(`Can't reach ${esc(band)}: ${esc(list(e.outOfBand))}.`);
    steps.push({ title, points: pts, view: victim, layers: ["comms", "jam", "df", "ew", victim === "friendly" ? "units" : "enemies"] });
  };
  ewStep("friendly");
  ewStep("enemy");

  const n = r.comms.nominations;
  if (n?.list.length) {
    const role = { cp: "CPs", jammer: "Jammers", df: "DF sites" } as const;
    steps.push({
      title: "Likely enemy sites (templated)",
      points: [
        "High ground on his side, at least 5 km from our stations, within each system's stated range. Templated, not reported.",
        ...(["cp", "jammer", "df"] as const)
          .map((k) => {
            const xs = n.list.filter((x) => x.role === k);
            return xs.length ? `<b>${role[k]}:</b> ${xs.map((x) => `${x.siteId} (${esc(mgrs(x))})`).join(", ")}.` : "";
          })
          .filter(Boolean),
      ],
      view: "friendly",
      layers: ["noms", "enemies", "kt"],
    });
  }

  // What to do about it, from the numbers above.
  const f = r.comms.friendly;
  const todo: string[] = [];
  const offNet = ground ? f.net.stations.filter((st, k) => k > 0 && !st.onNet).map((st) => esc(st.name)) : [];
  if (offNet.length && f.retrans.length) todo.push(`Put a retrans at ${f.retrans[0].siteId} (${esc(mgrs(f.retrans[0]))}) to bring ${list(offNet)} back on the net.`);
  else if (offNet.length) todo.push(`${list(offNet)} can't reach the net and no hilltop closes the gap: move a station or add one in between.`);
  const fe = f.ew;
  if (fe && fe.jammedPctOfTalk >= 25) todo.push(`Enemy jamming covers ${fmt(fe.jammedPctOfTalk, 0)}% of our ${esc(band)} coverage: plan an alternate band (PACE) and use terrain between his jammers and our nets.`);
  if (fe && fe.heardKm2 > 0) todo.push("Keep transmissions short and low power where the yellow DF area covers our positions; move CPs off the lines of sight his DF sites have.");
  const topJam = n?.list.find((x) => x.role === "jammer");
  if (topJam) todo.push(`Nominate ${topJam.siteId} (${esc(mgrs(topJam))}) as a likely enemy jammer site for collection and targeting.`);
  todo.push("Planning grade: bare earth, about ±10 dB. Confirm sites with a map reconnaissance and a site survey.");
  steps.push({ title: "So what", points: todo, view: "friendly", layers: ["comms", "commsDead", "jam", "units", "enemies", "ew", "kt"] });
  return steps;
}
