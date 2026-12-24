# Working on the EMS MCOO Planner

Instructions for anyone, human or AI, changing this repository.

## What it is
A static, in-browser EMS MCOO planning tool for Expeditionary Warfare School students. No login, no AI service, no
server. Plan of record: https://claude.ai/artifact/Qgs14iTqQa7V9dxsy2n7je (owner: Grayson).

## Hard rules (the repository and the site are public)
- Every page, export and file carries `UNCLASSIFIED // EWS EXERCISE USE ONLY` and is for fictional exercises.
- Only already-public data. Never add classified, CUI, FOUO or distribution-limited material, even if available.
- No real friendly frequency plans, COMSEC, call signs or unit locations. No real current enemy positions or orders of
  battle; enemy laydowns are templated by the tool onto terrain in fictional scenarios.
- Threat and radio library values: planning cell work first, then ODIN WEG content approved for public release, then
  other open sources. Every value carries its source and the date pulled. A value with no public source does not go in.
- Never commit a real exercise order, annex or planning cell file, even an unclassified one. Order-reader tests use
  the made-up order in `tests/fixtures/fictional-opord.*`.
- Nothing the student enters leaves the browser. The only network requests are open map and elevation tiles.

## Colours
Friendly communications overlay: green. Enemy communications overlay: red. Our jamming of the enemy: green hatching on
the red overlay. Enemy jamming of us: red hatching on the green overlay; enemy DF exposure: yellow.

## Checks before a change lands
`npm run typecheck`, `npm test`, `npm run build`. Terrain or propagation changes: also `npm run regress:bullrun`.
