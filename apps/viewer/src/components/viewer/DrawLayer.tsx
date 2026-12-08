import { memo, useRef } from "react";
import type OpenSeadragon from "openseadragon";
import type { Rect } from "../../collab.ts";
import { HEIGHT, WIDTH } from "../../../shared/image.ts";

export type ToImage = () => ((clientX: number, clientY: number) => OpenSeadragon.Point) | null;

export const DrawLayer = memo(function DrawLayer({
  toImage,
  onDone,
  color,
}: {
  toImage: ToImage;
  onDone: (r: Rect) => void;
  color: string;
}) {
  const box = useRef<SVGRectElement>(null);
  const drag = useRef<{ map: (x: number, y: number) => OpenSeadragon.Point; start: OpenSeadragon.Point } | null>(null);
  const draft = useRef<Rect | null>(null);
  const frame = useRef(0);

  const paint = () => {
    frame.current = 0;
    const el = box.current,
      d = draft.current;
    if (!el) return;
    el.style.display = d ? "" : "none";
    if (!d) return;
    el.setAttribute("x", String(d.x));
    el.setAttribute("y", String(d.y));
    el.setAttribute("width", String(d.w));
    el.setAttribute("height", String(d.h));
  };
  const set = (d: Rect | null) => {
    draft.current = d;
    if (!frame.current) frame.current = requestAnimationFrame(paint);
  };
  const end = () => {
    drag.current = null;
    cancelAnimationFrame(frame.current);
    set(null);
  };

  return (
    <>
      <rect
        x={0}
        y={0}
        width={WIDTH}
        height={HEIGHT}
        fill="transparent"
        pointerEvents="all"
        onPointerDown={(e) => {
          const map = toImage();
          if (!map) return;
          (e.target as Element).setPointerCapture(e.pointerId);
          const start = map(e.clientX, e.clientY);
          drag.current = { map, start };
          set({ x: start.x, y: start.y, w: 0, h: 0 });
        }}
        onPointerMove={(e) => {
          const g = drag.current;
          if (!g) return;
          const s = g.start,
            q = g.map(e.clientX, e.clientY);
          set({ x: Math.min(s.x, q.x), y: Math.min(s.y, q.y), w: Math.abs(q.x - s.x), h: Math.abs(q.y - s.y) });
        }}
        onPointerUp={() => {
          const d = drag.current && draft.current;
          end();
          if (d && d.w > 4 && d.h > 4)
            onDone({ x: Math.round(d.x), y: Math.round(d.y), w: Math.round(d.w), h: Math.round(d.h) });
        }}
        onPointerCancel={end}
      />
      <rect
        ref={box}
        style={{ display: "none" }}
        fill="none"
        stroke={color}
        strokeWidth={2}
        strokeDasharray="4 3"
        vectorEffect="non-scaling-stroke"
        pointerEvents="none"
      />
    </>
  );
});
