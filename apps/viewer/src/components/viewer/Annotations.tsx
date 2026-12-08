import { memo } from "react";
import { useAtomValue } from "jotai";
import { annotationAtom, annotationIdsAtom } from "../../atoms/annotations.ts";
import { isHoveredAtom } from "../../atoms/hover.ts";

export const Annotations = memo(function Annotations() {
  const ids = useAtomValue(annotationIdsAtom);
  return (
    <>
      {ids.map((id) => (
        <AnnotationShape key={id} id={id} />
      ))}
    </>
  );
});

function AnnotationShape({ id }: { id: string }) {
  const a = useAtomValue(annotationAtom(id));
  const hovered = useAtomValue(isHoveredAtom(id));
  if (!a) return null;
  return (
    <g>
      <rect
        x={a.x}
        y={a.y}
        width={a.w}
        height={a.h}
        fill={a.color}
        fillOpacity={hovered ? 0.22 : 0.08}
        stroke={a.color}
        strokeWidth={hovered ? 4 : 2.5}
        vectorEffect="non-scaling-stroke"
      />
      <g transform={`translate(${a.x} ${a.y})`}>
        <g className="unscale">
          <text x={4} y={-6} fill={a.color} className="tag">
            {a.label} · {a.author}
          </text>
        </g>
      </g>
    </g>
  );
}
