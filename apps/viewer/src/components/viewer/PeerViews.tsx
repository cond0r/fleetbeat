import { memo } from "react";
import { useAtomValue } from "jotai";
import { peerIdsAtom, peerUserAtom, peerViewAtom } from "../../atoms/peers.ts";

export const PeerViews = memo(function PeerViews() {
  const ids = useAtomValue(peerIdsAtom);
  return (
    <>
      {ids.map((id) => (
        <PeerView key={id} id={id} />
      ))}
    </>
  );
});

function PeerView({ id }: { id: number }) {
  const view = useAtomValue(peerViewAtom(id));
  const user = useAtomValue(peerUserAtom(id));
  if (!view || !user) return null;
  return (
    <g>
      <rect
        x={view.x}
        y={view.y}
        width={view.w}
        height={view.h}
        fill="none"
        stroke={user.color}
        strokeWidth={2}
        strokeDasharray="6 4"
        vectorEffect="non-scaling-stroke"
      />
      <g transform={`translate(${view.x} ${view.y})`}>
        <g className="unscale">
          <text x={6} y={16} fill={user.color} className="tag">
            {user.name}'s view
          </text>
        </g>
      </g>
    </g>
  );
}
