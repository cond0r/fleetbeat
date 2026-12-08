import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import {
  bucketDetections,
  detectionsIn,
  countDetectionsIn,
  HEIGHT,
  MAX_LEVEL,
  renderTile,
  tileRegion,
  WIDTH,
} from "../server/image.ts";

test("max level matches OpenSeadragon's formula", () =>
  assert.equal(MAX_LEVEL, Math.ceil(Math.log(Math.max(WIDTH, HEIGHT)) / Math.log(2))));

test("detections are deterministic", () => assert.deepEqual(bucketDetections(300, 150), bucketDetections(300, 150)));

test("tile regions cover the map edge exactly", () => {
  const r = tileRegion(MAX_LEVEL, Math.floor((WIDTH - 1) / 256), 0)!;
  assert.equal(r.x + r.w, WIDTH);
  assert.equal(tileRegion(MAX_LEVEL, Math.ceil(WIDTH / 256), 0), null);
  assert.equal(tileRegion(MAX_LEVEL + 1, 0, 0), null);
  assert.equal(tileRegion(0, 0, 0)!.pxW, 1);
});

test("detectionsIn returns only detections inside the box and caps the count", () => {
  const { detections } = detectionsIn(70_000, 30_000, 3_000, 3_000);
  assert.ok(detections.length > 0);
  assert.ok(detections.every((c) => c.x >= 70_000 && c.x < 73_000 && c.y >= 30_000 && c.y < 33_000));
  const capped = detectionsIn(0, 0, WIDTH, HEIGHT, 1000);
  assert.equal(capped.detections.length, 1000);
  assert.equal(capped.truncated, true);
});

test("off-image boxes are empty", () => assert.equal(detectionsIn(WIDTH + 10, 0, 100, 100).detections.length, 0));

test("tiles render as bounded svg at every zoom", () => {
  for (const level of [8, 12, 15, MAX_LEVEL]) {
    const scale = 2 ** (level - MAX_LEVEL);
    const svg = renderTile(level, Math.floor(((WIDTH / 2) * scale) / 256), Math.floor(((HEIGHT / 2) * scale) / 256))!;
    assert.match(svg, /^<svg /);
    assert.ok(svg.length < 400_000, `level ${level} tile is ${svg.length} bytes`);
  }
});

test("region counts cover every detection in the box, with no cap, and agree with the detection list", () => {
  const box = [70_000, 30_000, 3_000, 3_000] as const;
  const { detections } = detectionsIn(...box);
  const counts = countDetectionsIn(...box);
  assert.equal(counts.detections, detections.length);
  assert.equal(counts.building, detections.filter((c) => c.kind === 1).length);
  assert.equal(counts.vehicle, detections.filter((c) => c.kind === 2).length);
  assert.equal(counts.areaKm2, 0.5625);
  const big = countDetectionsIn(0, 0, WIDTH, HEIGHT);
  assert.ok(big.detections > 60_000);
  assert.deepEqual(countDetectionsIn(WIDTH + 10, 0, 100, 100), { detections: 0, building: 0, vehicle: 0, areaKm2: 0 });
});

test("a full screen at the first detection zoom stays under 8,000 detections", () => {
  for (let x = 0; x < WIDTH - 15_360; x += 8_000)
    for (let y = 0; y < HEIGHT - 8_640; y += 4_000)
      assert.ok(countDetectionsIn(x, y, 15_360, 8_640).detections < 8_000);
});
