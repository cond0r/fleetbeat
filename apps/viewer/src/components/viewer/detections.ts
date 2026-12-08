import OpenSeadragon from "openseadragon";
import type { RefObject } from "react";
import type { createStore } from "jotai";
import { detectionStatsAtom } from "../../atoms/annotations.ts";
import type { Rect } from "../../collab.ts";

const DETECTION_MIN_SCALE = 1 / 8;
const DETECTION_COLORS = ["#2f9e44", "#e03131", "#1c7ed6"];

export type Detections = { region: Rect; data: Float32Array; truncated: boolean };
type Store = ReturnType<typeof createStore>;
type Inputs = { showDetections: boolean; sid: string };

export function detectionsLayer(
  v: OpenSeadragon.Viewer,
  canvas: RefObject<HTMLCanvasElement | null>,
  detections: RefObject<Detections | null>,
  props: RefObject<Inputs>,
  store: Store,
  schedule: () => void,
) {
  let fetchTimer: ReturnType<typeof setTimeout> | undefined, ctrl: AbortController | undefined;
  const loadDetections = () => {
    clearTimeout(fetchTimer);
    fetchTimer = setTimeout(async () => {
      if (!props.current.showDetections) return;
      const b = v.viewport.viewportToImageRectangle(v.viewport.getBounds());
      const scale = v.viewport.viewportToImageZoom(v.viewport.getZoom());
      if (scale < DETECTION_MIN_SCALE) {
        detections.current = null;
        store.set(detectionStatsAtom, null);
        schedule();
        return;
      }
      const have = detections.current?.region;
      if (
        have &&
        b.x >= have.x &&
        b.y >= have.y &&
        b.x + b.width <= have.x + have.w &&
        b.y + b.height <= have.y + have.h &&
        !detections.current!.truncated
      ) {
        stats(b);
        return;
      }
      const region = {
        x: Math.floor(b.x - b.width * 0.25),
        y: Math.floor(b.y - b.height * 0.25),
        w: Math.ceil(b.width * 1.5),
        h: Math.ceil(b.height * 1.5),
      };
      ctrl?.abort();
      ctrl = new AbortController();
      try {
        const res = await fetch(`/api/detections?x=${region.x}&y=${region.y}&w=${region.w}&h=${region.h}`, {
          headers: { "x-sv-session": props.current.sid },
          signal: ctrl.signal,
        });
        if (!res.ok) return;
        detections.current = {
          region,
          data: new Float32Array(await res.arrayBuffer()),
          truncated: res.headers.get("x-truncated") === "true",
        };
        stats(v.viewport.viewportToImageRectangle(v.viewport.getBounds()));
        schedule();
      } catch {}
    }, 180);
  };
  const stats = (b: OpenSeadragon.Rect) => {
    const d = detections.current?.data;
    if (!d) return;
    const s = { total: 0, building: 0, vehicle: 0, truncated: detections.current!.truncated };
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] < b.x || d[i] > b.x + b.width || d[i + 1] < b.y || d[i + 1] > b.y + b.height) continue;
      s.total++;
      if (d[i + 3] === 1) s.building++;
      else if (d[i + 3] === 2) s.vehicle++;
    }
    store.set(detectionStatsAtom, s);
  };

  let navCut: { x: number; y: number; w: number; h: number } | null = null;
  const measureNav = () => {
    const cv = canvas.current;
    const navEl = (v as unknown as { navigator?: { element: HTMLElement } }).navigator?.element;
    if (!cv || !navEl) {
      navCut = null;
      return;
    }
    const nav = navEl.getBoundingClientRect();
    const box = cv.getBoundingClientRect();
    navCut = { x: nav.left - box.left, y: nav.top - box.top, w: nav.width, h: nav.height };
  };
  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measureNav) : null;
  if (ro && canvas.current) ro.observe(canvas.current);
  v.addHandler("resize", measureNav);
  v.addHandler("open", measureNav);

  const drawDetections = () => {
    const cv = canvas.current;
    if (!cv) return;
    const dpr = devicePixelRatio || 1;
    const { clientWidth: w, clientHeight: h } = cv;
    const pw = Math.round(w * dpr),
      ph = Math.round(h * dpr);
    if (cv.width !== pw || cv.height !== ph) {
      cv.width = pw;
      cv.height = ph;
      measureNav();
    }
    const ctx = cv.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const d = detections.current?.data;
    if (!d || !props.current.showDetections) return;
    const scale = v.viewport.viewportToImageZoom(v.viewport.getZoom(true));
    if (scale < DETECTION_MIN_SCALE) return;
    const origin = v.viewport.imageToViewerElementCoordinates(new OpenSeadragon.Point(0, 0));
    const paths = [new Path2D(), new Path2D(), new Path2D()];
    for (let i = 0; i < d.length; i += 4) {
      const x = origin.x + d[i] * scale,
        y = origin.y + d[i + 1] * scale;
      if (x < -10 || y < -10 || x > w + 10 || y > h + 10) continue;
      const r = Math.max(1.5, d[i + 2] * scale);
      paths[d[i + 3]].moveTo(x + r, y);
      paths[d[i + 3]].arc(x, y, r, 0, Math.PI * 2);
    }
    ctx.lineWidth = scale > 0.5 ? 2 : 1;
    paths.forEach((path, k) => {
      ctx.strokeStyle = DETECTION_COLORS[k];
      ctx.stroke(path);
    });
    if (navCut) ctx.clearRect(navCut.x, navCut.y, navCut.w, navCut.h);
  };
  const stop = () => {
    clearTimeout(fetchTimer);
    ctrl?.abort();
    ro?.disconnect();
  };
  return { loadDetections, drawDetections, stop };
}
