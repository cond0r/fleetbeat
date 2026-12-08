import { memo } from "react";
import { useAtomValue, useSetAtom, useStore } from "jotai";
import {
  followIdAtom,
  isFollowedAtom,
  peerFocusAtom,
  peerHasViewAtom,
  peerIdsAtom,
  peerPresentingAtom,
  peerUserAtom,
  peerViewAtom,
} from "../atoms/peers.ts";
import type { GoTo } from "./Room.tsx";

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

export const People = memo(function People({
  me,
  color,
  presenting,
  onGoTo,
}: {
  me: string;
  color: string;
  presenting: boolean;
  onGoTo: GoTo;
}) {
  const ids = useAtomValue(peerIdsAtom);
  return (
    <section className="card">
      <h2>
        People <span className="count">{ids.length + 1}</span>
      </h2>
      <ul className="people">
        <li>
          <span className={`avatar ${presenting ? "presenting" : ""}`} style={{ background: color }}>
            {initials(me)}
          </span>
          <span className="grow">
            <span>
              <b>{me}</b> <span className="muted">you</span>
              {presenting ? <span className="tag-live">presenting</span> : null}
            </span>
          </span>
        </li>
        {ids.map((id) => (
          <PeerRow key={id} id={id} onGoTo={onGoTo} />
        ))}
      </ul>
    </section>
  );
});

function PeerRow({ id, onGoTo }: { id: number; onGoTo: GoTo }) {
  const store = useStore();
  const user = useAtomValue(peerUserAtom(id));
  const presenting = useAtomValue(peerPresentingAtom(id));
  const hasView = useAtomValue(peerHasViewAtom(id));
  const focus = useAtomValue(peerFocusAtom(id));
  const following = useAtomValue(isFollowedAtom(id));
  const setFollow = useSetAtom(followIdAtom);
  if (!user) return null;
  return (
    <li>
      <span className={`avatar ${presenting ? "presenting" : ""}`} style={{ background: user.color }}>
        {initials(user.name)}
      </span>
      <span className="grow">
        <span>
          <b>{user.name}</b>
          {user.role === "view" ? <span className="muted"> · read-only</span> : null}
          {presenting ? <span className="tag-live">presenting</span> : null}
        </span>
        <span className="muted sub">{focus ? `looking at ${focus}` : hasView ? "on the map" : "joining…"}</span>
      </span>
      {hasView && (
        <button
          className="small ghost"
          onClick={() => {
            const v = store.get(peerViewAtom(id));
            if (v) onGoTo(v);
          }}
        >
          Go to
        </button>
      )}
      <button className="small" aria-pressed={following} onClick={() => setFollow(following ? null : id)}>
        {following ? "Following" : "Follow"}
      </button>
    </li>
  );
}
