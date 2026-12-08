import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import OpenSeadragon from "openseadragon";
import { useAtomValue, useStore } from "jotai";
import { addAnnotation, KINDS, type Collab, type Presence, type Rect, type RegionKind } from "./collab.ts";
import { detectionStatsAtom } from "./atoms/annotations.ts";
import { followedViewAtom, followIdAtom, peerUserAtom } from "./atoms/peers.ts";
import { HEIGHT, TILE_STYLE, WIDTH } from "../shared/image.ts";
import { Annotations } from "./components/viewer/Annotations.tsx";
import { detectionsLayer, type Detections } from "./components/viewer/detections.ts";
import { Cursors } from "./components/viewer/Cursors.tsx";
import { DrawLayer, type ToImage } from "./components/viewer/DrawLayer.tsx";
import { PeerViews } from "./components/viewer/PeerViews.tsx";

type Props = {
  collab: Collab;
  kind: RegionKind;
  drawing: boolean;
  presenting: boolean;
  onDrawn: () => void;
  showDetections: boolean;
  goTo: { rect: Rect; n: number } | null;
  sid: string;
};

export function Viewer(p: Props) {
  const store = useStore();
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const world = useRef<SVGGElement>(null);
  const viewer = useRef<OpenSeadragon.Viewer | null>(null);
  const detections = useRef<Detections | null>(null);
  const props = useRef(p);
  useLayoutEffect(() => {
    props.current = p;
  });
  const actions = useRef<{ loadDetections: () => void; schedule: () => void } | null>(null);

  useEffect(() => {
    const v = OpenSeadragon({
      element: host.current!,
      drawer: "canvas",
      showNavigationControl: false,
      showNavigator: true,
      navigatorPosition: "BOTTOM_LEFT",
      maxZoomPixelRatio: 2,
      visibilityRatio: 0.6,
      imageLoaderLimit: 8,
      tileSources: {
        width: WIDTH,
        height: HEIGHT,
        tileSize: 256,
        tileOverlap: 0,
        minLevel: 8,
        getTileUrl: (level: number, x: number, y: number) => `/tiles/v${TILE_STYLE}/${level}/${x}_${y}.svg`,
      } as unknown as OpenSeadragon.TileSourceOptions,
    });
    viewer.current = v;

    const placeWorld = () => {
      const scale = v.viewport.viewportToImageZoom(v.viewport.getZoom(true));
      const origin = v.viewport.imageToViewerElementCoordinates(new OpenSeadragon.Point(0, 0));
      world.current?.setAttribute("transform", `translate(${origin.x} ${origin.y}) scale(${scale})`);
      svg.current?.style.setProperty("--inv", String(1 / scale));
    };
    let frame = 0;
    const schedule = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          placeWorld();
          drawDetections();
        });
    };
    let lastSent = 0,
      pending: ReturnType<typeof setTimeout> | undefined;
    const publishView = () => {
      const now = performance.now();
      const send = () => {
        lastSent = performance.now();
        const r = v.viewport.viewportToImageRectangle(v.viewport.getBounds(true));
        props.current.collab.provider.setAwarenessField("view", {
          x: Math.round(r.x),
          y: Math.round(r.y),
          w: Math.round(r.width),
          h: Math.round(r.height),
        });
      };
      clearTimeout(pending);
      if (now - lastSent > 80) send();
      else pending = setTimeout(send, 80);
    };
    const {
      loadDetections,
      drawDetections,
      stop: stopDetections,
    } = detectionsLayer(v, canvas, detections, props, store, schedule);

    const userMoved = () => {
      if (store.get(followIdAtom) !== null) store.set(followIdAtom, null);
    };
    v.addHandler("viewport-change", () => {
      schedule();
      publishView();
    });
    v.addHandler("animation-finish", loadDetections);
    v.addHandler("open", () => {
      schedule();
      publishView();
      loadDetections();
    });
    v.addHandler("resize", () => {
      schedule();
      publishView();
    });
    v.addHandler("canvas-drag", userMoved);
    v.addHandler("canvas-scroll", userMoved);

    let lastCursor = 0;
    const move = (e: PointerEvent) => {
      const now = performance.now();
      if (now - lastCursor < 40) return;
      lastCursor = now;
      const rect = host.current!.getBoundingClientRect();
      const pt = v.viewport.viewerElementToImageCoordinates(
        new OpenSeadragon.Point(e.clientX - rect.left, e.clientY - rect.top),
      );
      props.current.collab.provider.setAwarenessField("cursor", { x: Math.round(pt.x), y: Math.round(pt.y) });
    };
    const leave = () => props.current.collab.provider.setAwarenessField("cursor", null);
    const el = host.current!;
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerleave", leave);
    actions.current = { loadDetections, schedule };

    const fit = (r: Rect | null) => {
      if (r) v.viewport.fitBounds(v.viewport.imageToViewportRectangle(r.x, r.y, r.w, r.h));
    };
    const unfollow = store.sub(followedViewAtom, () => fit(store.get(followedViewAtom)));
    fit(store.get(followedViewAtom));

    return () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerleave", leave);
      unfollow();
      cancelAnimationFrame(frame);
      stopDetections();
      clearTimeout(pending);
      v.destroy();
      viewer.current = null;
      actions.current = null;
    };
  }, [store]);

  useEffect(() => {
    if (!p.showDetections) {
      detections.current = null;
      store.set(detectionStatsAtom, null);
    }
    actions.current?.loadDetections();
    actions.current?.schedule();
  }, [p.showDetections, store]);

  useEffect(() => {
    const v = viewer.current;
    if (!v || !p.goTo) return;
    const r = p.goTo.rect,
      pad = 0.15;
    v.viewport.fitBounds(
      v.viewport.imageToViewportRectangle(r.x - r.w * pad, r.y - r.h * pad, r.w * (1 + 2 * pad), r.h * (1 + 2 * pad)),
    );
  }, [p.goTo]);

  useEffect(() => {
    viewer.current?.setMouseNavEnabled(!p.drawing);
    if (!p.drawing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") props.current.onDrawn();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [p.drawing]);

  const toImage = useCallback<ToImage>(() => {
    const v = viewer.current;
    if (!v) return null;
    const rect = host.current!.getBoundingClientRect();
    return (clientX, clientY) =>
      v.viewport.viewerElementToImageCoordinates(new OpenSeadragon.Point(clientX - rect.left, clientY - rect.top));
  }, []);
  const onDrawn = useCallback((r: Rect) => {
    const c = props.current.collab;
    const name = (c.provider.awareness?.getLocalState() as Presence | null)?.user.name ?? "?";
    const kind = props.current.kind;
    addAnnotation(c, {
      ...r,
      kind,
      label: `${KINDS[kind].label} ${c.annotations.length + 1}`,
      author: name,
      color: KINDS[kind].color,
    });
    props.current.onDrawn();
  }, []);

  const zoom = (factor: number) => viewer.current?.viewport.zoomBy(factor);
  const fitImage = () => viewer.current?.viewport.goHome();

  return (
    <div className="stage">
      <div ref={host} className="osd" />
      <canvas ref={canvas} className="detections-layer" />
      <svg ref={svg} className={`overlay ${p.drawing ? "drawing" : ""}`}>
        <g ref={world}>
          <PeerViews />
          <Annotations />
          {p.drawing && <DrawLayer toImage={toImage} onDone={onDrawn} color={KINDS[p.kind].color} />}
          <Cursors />
        </g>
      </svg>
      <StageHud drawing={p.drawing} kind={p.kind} presenting={p.presenting} onCancelDraw={p.onDrawn} />
      <div className="zoom-controls" role="group" aria-label="Zoom controls">
        <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => zoom(1.5)}>
          +
        </button>
        <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => zoom(1 / 1.5)}>
          −
        </button>
        <button type="button" aria-label="Reset view" title="Fit image" onClick={fitImage}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
            <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </div>
  );
}

function StageHud({
  drawing,
  kind,
  presenting,
  onCancelDraw,
}: {
  drawing: boolean;
  kind: RegionKind;
  presenting: boolean;
  onCancelDraw: () => void;
}) {
  const followId = useAtomValue(followIdAtom);
  if (!drawing && !presenting && followId === null) return null;
  return (
    <div className="stage-hud">
      {drawing && (
        <span className="hud-pill draw">
          <span className="hud-dot" />
          Drag to draw {KINDS[kind].label.toLowerCase()} region
          <button
            type="button"
            className="small"
            style={{ minHeight: 22, padding: "0 7px", background: "rgb(255 255 255 / 0.2)", color: "#fff", border: 0 }}
            onClick={onCancelDraw}
          >
            Esc
          </button>
        </span>
      )}
      {presenting && (
        <span className="hud-pill present">
          <span className="hud-dot" />
          Presenting your view
        </span>
      )}
      {followId !== null && <FollowingPill id={followId} />}
    </div>
  );
}

function FollowingPill({ id }: { id: number }) {
  const user = useAtomValue(peerUserAtom(id));
  if (!user) return null;
  return (
    <span className="hud-pill">
      <span className="hud-dot" style={{ color: user.color }} />
      Following {user.name} · drag to release
    </span>
  );
}
