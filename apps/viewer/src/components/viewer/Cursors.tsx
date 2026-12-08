import { memo } from "react";
import { useAtomValue } from "jotai";
import { peerCursorAtom, peerIdsAtom, peerUserAtom } from "../../atoms/peers.ts";

export const Cursors = memo(function Cursors() {
  const ids = useAtomValue(peerIdsAtom);
  return (
    <>
      {ids.map((id) => (
        <Cursor key={id} id={id} />
      ))}
    </>
  );
});

function Cursor({ id }: { id: number }) {
  const at = useAtomValue(peerCursorAtom(id));
  const user = useAtomValue(peerUserAtom(id));
  if (!at || !user) return null;
  const pillW = Math.max(36, user.name.length * 7.2 + 14);
  return (
    <g transform={`translate(${at.x} ${at.y})`}>
      <g className="unscale">
        <path
          d="M0 0 L0 16 L4.5 12 L8 19 L10.5 18 L7 11 L13 11 Z"
          fill={user.color}
          stroke="#fff"
          strokeWidth={1.5}
          strokeLinejoin="round"
        />
        <rect x={12} y={13} width={pillW} height={20} rx={10} fill={user.color} stroke="#fff" strokeWidth={1.2} />
        <text x={19} y={26.5} className="cursor-name" fill="#fff">
          {user.name}
        </text>
      </g>
    </g>
  );
}
