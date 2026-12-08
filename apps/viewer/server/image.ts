import { HEIGHT, GSD, WIDTH } from "../shared/image.ts";

export { HEIGHT, WIDTH };
export const TILE = 256;
export const MAX_LEVEL = Math.ceil(Math.log2(Math.max(WIDTH, HEIGHT)));
const BUCKET = 256;
const MAX_DETECTIONS = 60_000;

export type Detection = { x: number; y: number; r: number; kind: 0 | 1 | 2 };

function hash(a: number, b: number, seed = 0): number {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(seed, 2246822519)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function valueNoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x),
    iy = Math.floor(y);
  const fx = x - ix,
    fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx),
    sy = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy, seed),
    b = hash(ix + 1, iy, seed),
    c = hash(ix, iy + 1, seed),
    d = hash(ix + 1, iy + 1, seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

function fbm(x: number, y: number, seed: number): number {
  let sum = 0,
    amp = 0.5,
    freq = 1;
  for (let i = 0; i < 4; i++) {
    sum += amp * valueNoise(x * freq, y * freq, seed + i);
    amp /= 2;
    freq *= 2;
  }
  return sum / 0.9375;
}

const lake = (x: number, y: number) => fbm(x / 26_000, y / 26_000, 3);

function land(x: number, y: number): number {
  return lake(x, y) < 0.3 ? 0 : 0.15 + fbm(x / 7_000, y / 7_000, 7) * 0.85;
}

function town(x: number, y: number): boolean {
  return fbm(x / 9_000, y / 9_000, 31) > 0.66;
}

export function bucketDetections(bx: number, by: number): Detection[] {
  const cx = (bx + 0.5) * BUCKET,
    cy = (by + 0.5) * BUCKET;
  const t = land(cx, cy);
  if (t <= 0) return [];
  const inTown = town(cx, cy);
  const n = Math.round(t * 2 + hash(bx, by, 1) + (inTown ? 1.5 : 0));
  const detections: Detection[] = [];
  for (let i = 0; i < n; i++) {
    const x = bx * BUCKET + hash(bx, by, 10 + i) * BUCKET;
    const y = by * BUCKET + hash(bx, by, 50 + i) * BUCKET;
    const roll = hash(bx, by, 90 + i);
    const kind: Detection["kind"] = inTown ? (roll < 0.7 ? 1 : roll > 0.9 ? 2 : 0) : 0;
    const r = kind === 1 ? 9 + roll * 6 : kind === 2 ? 4 + roll * 2 : 6 + roll * 3;
    detections.push({ x, y, r, kind });
  }
  return detections;
}

export function detectionsIn(
  x: number,
  y: number,
  w: number,
  h: number,
  limit = MAX_DETECTIONS,
): { detections: Detection[]; truncated: boolean } {
  const x0 = Math.max(0, x),
    y0 = Math.max(0, y),
    x1 = Math.min(WIDTH, x + w),
    y1 = Math.min(HEIGHT, y + h);
  const detections: Detection[] = [];
  if (x1 <= x0 || y1 <= y0) return { detections, truncated: false };
  for (let by = Math.floor(y0 / BUCKET); by * BUCKET < y1; by++) {
    for (let bx = Math.floor(x0 / BUCKET); bx * BUCKET < x1; bx++) {
      for (const c of bucketDetections(bx, by)) {
        if (c.x < x0 || c.x >= x1 || c.y < y0 || c.y >= y1) continue;
        if (detections.length >= limit) return { detections, truncated: true };
        detections.push(c);
      }
    }
  }
  return { detections, truncated: false };
}

export function countDetectionsIn(x: number, y: number, w: number, h: number) {
  const x0 = Math.max(0, x),
    y0 = Math.max(0, y),
    x1 = Math.min(WIDTH, x + w),
    y1 = Math.min(HEIGHT, y + h);
  const out = { detections: 0, building: 0, vehicle: 0, areaKm2: 0 };
  if (x1 <= x0 || y1 <= y0) return out;
  out.areaKm2 = Math.round((((x1 - x0) * GSD) / 1000) * (((y1 - y0) * GSD) / 1000) * 10_000) / 10_000;
  for (let by = Math.floor(y0 / BUCKET); by * BUCKET < y1; by++) {
    for (let bx = Math.floor(x0 / BUCKET); bx * BUCKET < x1; bx++) {
      for (const c of bucketDetections(bx, by)) {
        if (c.x < x0 || c.x >= x1 || c.y < y0 || c.y >= y1) continue;
        out.detections++;
        if (c.kind === 1) out.building++;
        else if (c.kind === 2) out.vehicle++;
      }
    }
  }
  return out;
}

export function tileRegion(level: number, col: number, row: number) {
  if (!Number.isInteger(level) || level < 0 || level > MAX_LEVEL) return null;
  const scale = 2 ** (level - MAX_LEVEL);
  const span = TILE / scale;
  const levelW = Math.ceil(WIDTH * scale),
    levelH = Math.ceil(HEIGHT * scale);
  if (col < 0 || row < 0 || col * TILE >= levelW || row * TILE >= levelH) return null;
  const pxW = Math.min(TILE, levelW - col * TILE),
    pxH = Math.min(TILE, levelH - row * TILE);
  return { scale, x: col * span, y: row * span, w: pxW / scale, h: pxH / scale, pxW, pxH };
}

const CROPS = ["#a9b96d", "#c8bf78", "#8fae5a", "#b9a76d", "#9fc077", "#d4c68e", "#7fa05a"];
const ROOFS = ["#a8483b", "#8a8d92", "#b9654d"];
const PARCEL_W = 1_800,
  PARCEL_H = 1_200,
  ROAD_EVERY_X = 14_000,
  ROAD_EVERY_Y = 10_000,
  ROAD_W = 24;

function ground(x: number, y: number, fine: boolean): string {
  const w = lake(x, y);
  if (w < 0.3) return w < 0.26 ? "#4f7fa8" : "#6f9cc0";
  if (town(x, y)) {
    if (fine && (x % 500 < 24 || y % 500 < 24)) return "#e2ddd2";
    return ["#bdb7ad", "#b1aca3", "#c6c1b8"][Math.floor(hash(Math.floor(x / 500), Math.floor(y / 500), 21) * 3)];
  }
  if (land(x, y) > 0.68) return hash(Math.floor(x / 700), Math.floor(y / 700), 23) < 0.5 ? "#4c7442" : "#557f4a";
  if (!fine) return hash(Math.floor(x / 9_000), Math.floor(y / 9_000), 13) < 0.5 ? "#a3b76c" : "#b2b874";
  const py = Math.floor(y / PARCEL_H);
  const px = Math.floor((x + hash(0, py, 5) * PARCEL_W) / PARCEL_W);
  const crop = CROPS[Math.floor(hash(px, py, 11) * CROPS.length)];
  return Math.floor(y / 16) % 2 ? shade(crop, 0.9) : crop;
}

function roads(r: NonNullable<ReturnType<typeof tileRegion>>): string[] {
  if (r.scale < 1 / 128) return [];
  const out: string[] = [];
  const px = Math.max(1, ROAD_W * r.scale);
  for (let k = Math.ceil(r.x / ROAD_EVERY_X); k * ROAD_EVERY_X <= r.x + r.w; k++)
    out.push(
      `<rect x="${((k * ROAD_EVERY_X - r.x) * r.scale).toFixed(1)}" y="0" width="${px.toFixed(1)}" height="${r.pxH}" fill="#ece7da"/>`,
    );
  for (let k = Math.ceil(r.y / ROAD_EVERY_Y); k * ROAD_EVERY_Y <= r.y + r.h; k++)
    out.push(
      `<rect x="0" y="${((k * ROAD_EVERY_Y - r.y) * r.scale).toFixed(1)}" width="${r.pxW}" height="${px.toFixed(1)}" fill="#ece7da"/>`,
    );
  return out;
}

function shade(hex: string, f: number): string {
  const n = parseInt(hex.slice(1), 16);
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v * f)));
  return `#${((c(n >> 16) << 16) | (c((n >> 8) & 255) << 8) | c(n & 255)).toString(16).padStart(6, "0")}`;
}

function mark(d: Detection, r: NonNullable<ReturnType<typeof tileRegion>>): string {
  const s = Math.max(1, Math.round(d.r * r.scale));
  const x = Math.round((d.x - r.x) * r.scale) - s,
    y = Math.round((d.y - r.y) * r.scale) - s;
  const box = (dx: number, dy: number, w: number, h: number, fill: string) =>
    `<rect x="${x + dx}" y="${y + dy}" width="${w}" height="${h}" fill="${fill}"/>`;
  if (d.kind === 0) {
    const out = box(0, 0, 2 * s, 2 * s, "#2b552c");
    return s < 3 ? out : out + box(Math.round(s / 2), Math.round(s / 3), s, s, "#3f7a3c");
  }
  if (d.kind === 1) {
    const roof = ROOFS[Math.floor(d.r) % 3];
    const out = box(0, 0, 2 * s, 2 * s, shade(roof, 0.82));
    return s < 3 ? out : out + box(0, 0, 2 * s, s, roof);
  }
  return box(0, Math.round(s / 2), 2 * s, s, "#f1c232");
}

export function renderTile(level: number, col: number, row: number): string | null {
  const r = tileRegion(level, col, row);
  if (!r) return null;
  const fine = r.scale >= 1 / 48;
  const bw = 2 ** Math.round(Math.log2(8 / r.scale));
  const parts: string[] = [];
  for (let wy = Math.floor(r.y / bw) * bw; wy < r.y + r.h; wy += bw) {
    for (let wx = Math.floor(r.x / bw) * bw; wx < r.x + r.w; wx += bw) {
      const base = ground(wx + bw / 2, wy + bw / 2, fine);
      const f = 0.93 + hash(wx / bw, wy / bw, 41) * 0.14;
      const x0 = Math.round((wx - r.x) * r.scale),
        y0 = Math.round((wy - r.y) * r.scale),
        x1 = Math.round((wx + bw - r.x) * r.scale),
        y1 = Math.round((wy + bw - r.y) * r.scale);
      parts.push(`<rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" fill="${shade(base, f)}"/>`);
    }
  }
  parts.push(...roads(r));
  if (r.scale >= 1 / 16) {
    for (const d of detectionsIn(r.x - 16, r.y - 16, r.w + 32, r.h + 32, 50_000).detections) {
      if (d.r * r.scale < 0.6) continue;
      parts.push(mark(d, r));
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${r.pxW}" height="${r.pxH}" shape-rendering="crispEdges">${parts.join("")}</svg>`;
}
