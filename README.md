# EMS MCOO Planner

**UNCLASSIFIED // EWS EXERCISE USE ONLY.** Fictional exercise data only.

A browser tool for Expeditionary Warfare School students to build an electromagnetic spectrum modified combined
obstacle overlay (EMS MCOO): where friendly forces can communicate (green), where the enemy can communicate (red), and
where each side can jam the other. It runs entirely in the student's browser. There is no login, no account and no AI
service, and nothing the student enters is sent anywhere. The only downloads are open map and elevation tiles.

## Status

| Phase | Scope | State |
| --- | --- | --- |
| 1 | Orders intake and grid finder, AO from NW and SE corners, terrain from open elevation, high and low points, dead zones, EMS key terrain | Built |
| 2 | Friendly (green) and enemy (red) views from the stations entered on VHF, UHF, HF, air-ground (UHF air, Link 16, UAS control), SATCOM look angle and GNSS open sky; comms dead zones; chained retrans plan | Built |
| 3 | Likely enemy CP, jammer and DF sites; enemy jamming and DF on our overlay (red hatching, yellow); our jamming on his (green hatching) | Built |
| 4 | Brief mode and printed brief (PDF), map picture (PNG), Google Earth (KMZ), offline terrain pack, glossary and walkthrough | Built |

## Using it

1. **Orders.** Upload the whole order (OPORD, FRAGO, annexes; several files at once is fine) as Word, PDF,
   PowerPoint, Excel or text, or paste it. The file is read in the browser and never uploaded. Say which unit you are
   as the order writes it ("TF Salado", "1/3"), then *Find the locations*. The reader rebuilds the paragraph outline,
   finds every grid (including grids written without a grid zone, such as "TJ 860 120", read in the order's zone),
   and labels each one from its headings and the words before it: AO corner, our AO boundary, our unit, another
   friendly unit, enemy, or control measure. A table shows each grid with the sentence it came from and why it got
   its label; correct it, untick what you don't want, and put the rest on the map. What it can't read: scanned PDFs
   (no text layer, no OCR), grids that are only on graphics, overlays or slides' pictures, and old .doc/.ppt files
   (save as .docx or PDF first). You can also click the map to read a grid.
2. **Area of operations.** The NW and SE corners (MGRS or lat/long) give the AO rectangle, its size in km², the UTM
   zone and the analysis grid spacing.
3. **Terrain and key terrain.** *Run the analysis* downloads open elevation for the AO plus a margin and finds:
   - high points and low points;
   - dead zones: masked ground such as draws and valleys, where a 2 m antenna's horizon is above 1.5° in at least
     12 of 16 directions within 5 km;
   - EMS key terrain: summits ranked by how much of the AO a 10 m mast there can see, out to 30 km. Every summit
     that is the highest ground within 1 km is screened, 2 km apart, so lower named knobs beside a higher ridge are
     considered. *Don't use* rules a site out (nothing within 1.5 km is offered again); *Add a site you know* puts
     a named site on the list, with the mast on the highest cell within 250 m of the grid. The retrans plan uses
     the list as you leave it. The example carries Grayson's review of its sites.
4. **Stations and VHF.** Enter friendly stations (the first is net control) and fictional enemy stations with their
   radios. *Friendly view* shows in green where a radio in the field can talk to a station that is on the net;
   *Enemy view* shows the same for the enemy in red. Grey is comms dead zones. A station only joins the net if a chain
   of links reaches net control, so a unit behind a ridge stays off the net until a retrans or another unit sits where
   both sides can be reached. The tool builds a retrans plan of up to three sites from the key terrain and high points, chosen one at a time so a
   later retrans can link through an earlier one (over a second ridge); *Add* or *Add all* puts them on the net.

5. **Electronic warfare.** Place jammers and DF sites for each side (fictional laydown) under *Electronic warfare*,
   or press *Suggest likely enemy sites* in Results: it templates enemy CPs, jammers and DF sites on high ground on
   his side (nearer his stations than ours, at least 5 km from ours, within each system's stated range) and ranks
   them by what they see, jam or hear. *Add* puts one on the left to accept, move or delete. On the band in view,
   the friendly overlay shows red hatching where enemy jammers deny our links and yellow where his DF hears our field
   radio; the enemy overlay shows our jamming as green hatching. Each station's row says who jams or hears it.

6. **Brief it.** *Brief mode* steps through the findings on the map, each step written from the results and
   showing only the layers it talks about. *Print the brief* lays every step out with its map for printing or saving
   as PDF. *Map picture* saves the map in view with the banner, title and legend; *Google Earth* saves a KMZ with the
   stations, EW sites, key terrain, retrans plan, likely enemy sites and the coverage and jamming overlays.

**Offline.** Once the site has been opened, it keeps working without a connection (a service worker keeps the app
and the tiles already seen). For a classroom with no internet, run the AO once where there is a connection and
*Save terrain pack*; *Open terrain pack* later and the same AO runs with no downloads. The *Walkthrough* and
*Glossary* buttons at the top explain the steps and terms for students who are not communications officers.

Save the scenario as a file to hand it in or share it, and open it again later. *Load the example exercise* fills in a
small fictional AO to try.

## Method notes

- Elevation: [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Terrarium encoding, SRTM-derived and
  other open sources), no key needed. Bare earth: trees and buildings are not modelled. Sea and bathymetry are set to
  0 m, and isolated spikes more than 60 m above their neighbourhood median are removed.
- Line of sight: rays cast every grid cell around the antenna on an effective 4/3 earth; a cell is in sight when no
  intermediate terrain rises above the straight line between the two antennas. This is the same geometric test the
  planning cell's earlier Python tool used.
- VHF links (default band): basic loss is the larger of free space (ITU-R P.525) and plane earth, plus the terrain
  diffraction loss above that of a smooth earth (ITU-R P.526 single knife edge on the worst obstruction). Antenna
  heights count above the average terrain along the path, so a hilltop site gets its height advantage. Noise is
  ITU-R P.372 rural man-made noise; a link closes with 10 dB SNR and a 6 dB fade margin, both ends' budgets
  considered. Radio values and their sources are in `src/core/radio.ts`.
- Other bands. UHF uses the same model at 350 MHz. HF adds a ground wave (Sommerfeld-Norton, medium dry ground,
  ITU-R P.527) and an NVIS sky wave (one hop off 300 km, D-layer absorption scaling 1/f², no sky wave above the path
  MUF), with planner day and night ionospheres; set the frequency below foF2. Air-ground is the same LOS model to an
  aircraft or UAS at the height you set; every ground station counts, since the aircraft relays. SATCOM is the terrain
  mask on the look angle to a geostationary satellite whose longitude you enter (5° minimum elevation, 1° clearance).
  GNSS is the share of the sky above a 10° mask that terrain leaves open (80% or more counts as good). On HF and UHF a
  station keeps its radio class (manpack, vehicle or mast). Cellular is not modelled (no tower data).
- Jamming: a radio is jammed where the jammer's power at it (ERP less the same terrain loss model, inside the
  system's frequency span and stated range) is at least the wanted signal (J/S ≥ 0 dB), and only where the net would
  otherwise work. Above HF, jamming and DF also need line of sight from the EW antenna to the radio (the same terrain
  test as key terrain), so a ridge between them blocks both; HF is left without it because its sky wave reaches past
  ridges. A station is judged on its own link to the net. GNSS: J above −130 dBm + 30 dB tolerance. SATCOM:
  J less 10 dB off-axis rejection above a −125 dBm downlink. DF: a field radio is heard where its signal reaches the
  DF antenna above the site's sensitivity, within range. Enemy systems (Leer-2, R-330Zh, JN-1105A, JN-1601) take
  frequency spans and ranges from ODIN WEG cards through the planning cell's library; their power, and ranges ODIN
  lists as INA, are planner values and say so. Friendly EW is generic (Marine EW has no ODIN card). Values are in
  `src/core/ew.ts`.
- Grid spacing: "auto" keeps the grid near 600,000 cells (about 90 m for a small AO, 400 m for 45,000 km²).

## Checks

```sh
npm ci
npm test                 # unit tests
npm run regress:bullrun  # rerun the planning cell's BULLRUN_COAST v1 AO and compare (needs internet)
```

The BULLRUN_COAST regression (Bull Run Mountains to the Chesapeake, 400 m cells) gives an AO of 45,518 km² against the
earlier 45,502 km² (0.03%). It uses the app's own hill screening with the earlier run's antennas and range. Every
earlier K1 to K8 site has a site in the new top 25 on the same high ground (within 4 km) with a seen area within 20%.
Six are within 10%; K6 (10.2% lower) and K7 (15.8% lower) are over it. Ranks differ from the earlier list (K6 is now K15
and K7 is K23) because the app screens summits closer together, so more hills rank between them.

## Development

```sh
npm ci
npm run dev       # http://localhost:5173/
npm run build     # static site in dist/
```

Code layout: `src/core/` is the analysis in plain TypeScript (runs in a Web Worker and in Node); `src/main.ts` is the
page; `src/worker.ts` runs the analysis off the main thread.

## Rules for this public repository

Every value in this repository must already be public. No classified, CUI, FOUO or distribution-limited material; no
real friendly frequencies, COMSEC, call signs or unit locations; no real current enemy positions. Threat and radio
values come from the planning cell's work first, then ODIN Worldwide Equipment Guide content approved for public
release, each with its source cited. See `AGENTS.md`.
