// Google Earth export: a KML document with the stations, sites and AO, plus the coverage and jamming overlays as
// pictures, packed into a KMZ (a zip file). The zip is written uncompressed ("stored"), which every reader accepts.

import type { LonLat } from "./core/geo";

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A zip archive with the files stored uncompressed. */
export function zipStore(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, f.data.length, true);
    local.setUint32(22, f.data.length, true);
    local.setUint16(26, name.length, true);
    parts.push(new Uint8Array(local.buffer), name, f.data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, f.data.length, true);
    cen.setUint32(24, f.data.length, true);
    cen.setUint16(28, name.length, true);
    cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), name);
    offset += 30 + name.length + f.data.length;
  }
  const cenSize = central.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cenSize, true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
  let p = 0;
  for (const a of all) {
    out.set(a, p);
    p += a.length;
  }
  return out;
}

export interface KmlPlacemark {
  name: string;
  description?: string;
  style: string;
  point?: LonLat;
  line?: LonLat[];
}
export interface KmlFolder {
  name: string;
  items: KmlPlacemark[];
}
export interface KmlOverlay {
  name: string;
  href: string;
  /** Corners counter-clockwise from the south-west, as gx:LatLonQuad wants. */
  quad: LonLat[];
  visible: boolean;
}

const x = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);
const ll = (p: LonLat) => `${p[0].toFixed(6)},${p[1].toFixed(6)},0`;

/** Styles: name -> [icon colour aabbggrr, line colour aabbggrr]. */
const STYLES: Record<string, [string, string]> = {
  friendly: ["ffff8050", "ffff8050"],
  enemy: ["ff3d26d7", "ff3d26d7"],
  ew: ["ff00d4ff", "ff00d4ff"],
  kt: ["ffffffff", "ffffffff"],
  nom: ["ff2b18b2", "ff2b18b2"],
  ao: ["ff111111", "ff111111"],
  measure: ["ff9a3d6a", "ff9a3d6a"],
};

export function kml(name: string, banner: string, folders: KmlFolder[], overlays: KmlOverlay[]): string {
  const styles = Object.entries(STYLES)
    .map(([id, [ic, ln]]) => `<Style id="${id}"><IconStyle><color>${ic}</color><scale>0.9</scale><Icon><href>http://maps.google.com/mapfiles/kml/shapes/placemark_circle.png</href></Icon></IconStyle><LineStyle><color>${ln}</color><width>2.5</width></LineStyle><PolyStyle><fill>0</fill></PolyStyle></Style>`)
    .join("");
  const pm = (p: KmlPlacemark) =>
    `<Placemark><name>${x(p.name)}</name>${p.description ? `<description>${x(p.description)}</description>` : ""}<styleUrl>#${p.style}</styleUrl>${p.point ? `<Point><coordinates>${ll(p.point)}</coordinates></Point>` : `<LineString><tessellate>1</tessellate><coordinates>${(p.line ?? []).map(ll).join(" ")}</coordinates></LineString>`}</Placemark>`;
  const fol = folders.filter((f) => f.items.length).map((f) => `<Folder><name>${x(f.name)}</name>${f.items.map(pm).join("")}</Folder>`).join("");
  const ov = overlays
    .map((o) => `<GroundOverlay><name>${x(o.name)}</name><visibility>${o.visible ? 1 : 0}</visibility><Icon><href>${x(o.href)}</href></Icon><gx:LatLonQuad><coordinates>${o.quad.map(ll).join(" ")}</coordinates></gx:LatLonQuad></GroundOverlay>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Document><name>${x(banner)}: ${x(name)}</name><description>${x(banner)}. Fictional exercise data. Planning grade, bare earth, about ±10 dB. Made with the EMS MCOO Planner.</description>${styles}${ov ? `<Folder><name>Overlays</name>${ov}</Folder>` : ""}${fol}</Document></kml>`;
}
