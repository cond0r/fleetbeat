import { memo } from "react";
import { useAtomValue } from "jotai";
import { HoverCardTrigger } from "@ui-sdk/react/hover-card";
import { stripAtom } from "../../atoms/strip.ts";
import { seenCard } from "./cellParts.ts";

const noteTone = (note: string) => (note === "All on time" ? "muted" : note.startsWith("No contact") ? "bad" : "warn");

export const StripCell = memo(function StripCell({ id, at }: { id: string; at: string | null }) {
  const s = useAtomValue(stripAtom(id));
  return (
    <td className="part beat-cell">
      {s && (
        <span className="strip" role="img" aria-label={`Heartbeats, last 12 minutes: ${s.note}`}>
          {s.ticks.map((t, i) => (
            <span key={i} className={`tick ${t}`} />
          ))}
        </span>
      )}
      <span className="beat-sub">
        {at ? (
          <HoverCardTrigger controller={seenCard} payload={id} render={<button type="button" className="seen" />}>
            {new Date(at).toLocaleTimeString()}
          </HoverCardTrigger>
        ) : (
          "never"
        )}
        {s && <span className={noteTone(s.note)}>{s.note}</span>}
      </span>
    </td>
  );
});

export function StripLegend() {
  const items: [string, string][] = [
    ["ok", "on time"],
    ["late", "arrived late, original time kept"],
    ["warn", "degraded"],
    ["down", "app down"],
    ["gap", "no contact"],
  ];
  return (
    <p className="strip-legend muted">
      {items.map(([k, label]) => (
        <span key={k}>
          <span className={`tick ${k}`} aria-hidden="true" />
          {label}
        </span>
      ))}
    </p>
  );
}
