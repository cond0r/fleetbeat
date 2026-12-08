import { memo } from "react";
import { useAtomValue } from "jotai";
import { HoverCardTrigger } from "@ui-sdk/react/hover-card";
import { MenuTrigger } from "@ui-sdk/react/menu";
import { Meter, MeterIndicator, MeterTrack, MeterValue } from "@ui-sdk/react/meter";
import { TooltipTrigger } from "@ui-sdk/react/tooltip";
import { siteAtom, type Check, type HostField } from "../../atoms/sites.ts";
import { outsideSiteAtom } from "../../atoms/central.ts";
import { levelOf } from "../../lib/gauges.ts";
import { ago } from "../../lib/format.ts";
import { checkText, checkTip, rowMenu, seenCard } from "./cellParts.ts";

export const NameCell = memo(function NameCell({ id, name }: { id: string; name: string }) {
  return (
    <td className="part">
      <span className="sitecell">
        <span className="name">{name}</span>
        <span className="sitecell-sub">
          <span className="muted mono">{id}</span>
          <OutsideBadge id={id} />
        </span>
      </span>
    </td>
  );
});
export const ReleaseCell = memo(function ReleaseCell({ release }: { release: string | null }) {
  return <td className="part muted">{release ?? "none"}</td>;
});
export const SeenCell = memo(function SeenCell({ id, at }: { id: string; at: string | null }) {
  return (
    <td className="part muted">
      {at ? (
        <HoverCardTrigger controller={seenCard} payload={id} render={<button type="button" className="seen" />}>
          {new Date(at).toLocaleTimeString()}
        </HoverCardTrigger>
      ) : (
        "never"
      )}
    </td>
  );
});
export function SeenDetail({ id }: { id: string }) {
  const at = useAtomValue(siteAtom(id))?.lastSeen ?? null;
  if (!at) return null;
  return (
    <p>
      {new Date(at).toLocaleString(undefined, { dateStyle: "full", timeStyle: "long" })}
      <br />
      <span className="muted">{ago(at)}</span>
    </p>
  );
}
const GAUGE_LABEL: Record<HostField, string> = { load1: "CPU load", memPct: "Memory used", diskPct: "Disk used" };
const LOAD_FORMAT = { style: "decimal", minimumFractionDigits: 2, maximumFractionDigits: 2 } as const;
type HostProps = { field: HostField; value: number | null; cpus: number | null };
export const HostCell = memo(function HostCell({ field, value, cpus }: HostProps) {
  return (
    <td className="part">
      <HostValue field={field} value={value} cpus={cpus} />
    </td>
  );
});
function HostValue({ field, value, cpus }: HostProps) {
  if (value === null) return "–";
  const level = levelOf(field, value, cpus);
  if (level === null) return Number(value).toFixed(2);
  return (
    <Meter
      className="gauge"
      value={value}
      max={field === "load1" && cpus ? cpus : 100}
      format={field === "load1" ? LOAD_FORMAT : undefined}
      aria-label={GAUGE_LABEL[field]}
      getValueLabel={(_, d) => `${d.formatted}, ${level}`}
    >
      <MeterTrack>
        <MeterIndicator data-level={level} />
      </MeterTrack>
      <MeterValue />
    </Meter>
  );
}
function checkDetail(c: Check) {
  if (c.pct !== undefined) return `${c.pct}%`;
  if (c.latencyMs !== undefined) return `${c.latencyMs}ms`;
  return c.oldestS ? `${c.oldestS}s` : "";
}
export const CheckPill = memo(function CheckPill({ id, name, c }: { id: string; name: string; c: Check | undefined }) {
  if (!c) return null;
  const extra = c.ok ? "" : checkDetail(c);
  return (
    <TooltipTrigger
      controller={checkTip}
      payload={`${id}\n${name}`}
      render={<button type="button" />}
      className={`part ${c.ok ? "ok" : "bad"}`}
    >
      {!c.ok && (
        <>
          <b>failing</b>{" "}
        </>
      )}
      {name}
      {extra && ` ${extra}`}
    </TooltipTrigger>
  );
});
export function CheckTip({ k }: { k: string }) {
  const [id = "", name = ""] = k.split("\n");
  const c = useAtomValue(siteAtom(id))?.health?.checks[name] as Check | undefined;
  return c ? <>{checkText(name, c)}</> : null;
}

const OutsideBadge = memo(function OutsideBadge({ id }: { id: string }) {
  const v = useAtomValue(outsideSiteAtom(id));
  if (!v || v.up === null) return null;
  const day = v.uptime1d === null ? "" : `, ${(v.uptime1d * 100).toFixed(1)} % in 24 h`;
  return (
    <span
      className={`outside ${v.up ? "up" : "down"}`}
      title={`Uptime Kuma, independent of central: ${v.up ? "pushes arriving" : "no push received"}${day}`}
    >
      {v.up ? "outside ✓" : "outside ✗"}
    </span>
  );
});

export const ActionsCell = memo(function ActionsCell({ id }: { id: string }) {
  return (
    <td className="part actions-cell" onClick={(e) => e.stopPropagation()}>
      <MenuTrigger controller={rowMenu} payload={id} className="row-actions" aria-label={`Actions for ${id}`}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <circle cx="3" cy="8" r="1.4" />
          <circle cx="8" cy="8" r="1.4" />
          <circle cx="13" cy="8" r="1.4" />
        </svg>
      </MenuTrigger>
    </td>
  );
});
