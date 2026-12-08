import { useEffect, useMemo } from "react";
import { useSuspenseQuery } from "@tanstack/react-query";
import type { inferOutput } from "@trpc/tanstack-react-query";
import { useAtomValue, useStore } from "jotai";
import { queryClient, type trpc } from "../../atoms/client.ts";
import { fetchBeats, lastHourAtom, startFeed } from "../../atoms/history.ts";
import { siteHistoryQuery } from "../../atoms/site-queries.ts";
import { dayTone } from "../../lib/history.ts";
import { fmtPct, fmtSpread } from "../../lib/format.ts";
import { Boundary } from "../boundary/Boundary.tsx";

type Day = inferOutput<typeof trpc.siteHistory>["days"][number];

const GRID_WEEKS = 12;
const WINDOWS = [
  ["24h", "24 h"],
  ["7d", "7 days"],
  ["30d", "30 days"],
] as const;

function gridDays() {
  const today = new Date();
  const total = GRID_WEEKS * 7 + ((today.getDay() + 6) % 7) + 1;
  return Array.from({ length: total }, (_, i) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (total - 1 - i));
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  });
}

function dayTip(day: string, d: Day | undefined) {
  if (!d) return `${day}: no data`;
  const shares = `up ${fmtPct(d.uptimePct)}, degraded ${fmtPct(d.degradedPct)}, down ${fmtPct(d.downPct)}, silent ${fmtPct(d.silentPct)}`;
  const host = `load ${d.load?.toFixed(2) ?? "–"}, mem max ${d.mem ?? "–"} %, disk max ${d.disk ?? "–"} %`;
  return `${day}: ${shares}; device ${fmtSpread(d.device, "ms")}; delay ${fmtSpread(d.delay, "s", 1)}; ${host}`;
}

const otherStatuses = (byStatus: Record<string, number>) =>
  Object.entries(byStatus)
    .filter(([k]) => k !== "ok")
    .map(([k, n]) => `, ${n} ${k}`)
    .join("");

export function Uptime({ id }: { id: string }) {
  const store = useStore();
  useEffect(() => startFeed(store, id, fetchBeats(id)), [store, id]);
  return (
    <div className="uptime">
      <h3>
        Uptime and performance{" "}
        <span className="muted">from stored heartbeats; heartbeats sent late after an outage count as up</span>
      </h3>
      <Boundary queryKeys={[siteHistoryQuery(id).queryKey]} box="uptime">
        <DayGrid id={id} />
      </Boundary>
      <LiveHour id={id} />
    </div>
  );
}

function DayGrid({ id }: { id: string }) {
  const { data: history } = useSuspenseQuery(siteHistoryQuery(id), queryClient);
  const days = useMemo(() => new Map(history.days.map((d) => [d.day, d])), [history]);
  const cells = useMemo(gridDays, []);
  const w = history.windows;
  return (
    <>
      <div className="windows">
        {WINDOWS.map(([k, label]) => (
          <div key={k}>
            <span className="muted">{label}</span>
            <b>{fmtPct(w[k].uptimePct)}</b>
          </div>
        ))}
        <div>
          <span className="muted">device p50 / p95 / p99, 30 days</span>
          <b>{fmtSpread(w["30d"].device, "ms")}</b>
        </div>
        <div>
          <span className="muted">heartbeat delay p50 / p95 / p99, 30 days</span>
          <b>{fmtSpread(w["30d"].delay, "s", 1)}</b>
        </div>
      </div>
      <div className="daygrid-box">
        <ul className="daygrid" aria-label="Uptime per day, last 13 weeks, Monday to Sunday">
          {cells.map((day) => {
            const d = days.get(day);
            const tip = dayTip(day, d);
            return <li key={day} className={`day ${dayTone(d?.uptimePct)}`} title={tip} aria-label={tip} />;
          })}
        </ul>
      </div>
    </>
  );
}

function LiveHour({ id }: { id: string }) {
  const hour = useAtomValue(lastHourAtom(id));
  return (
    <p className="live">
      <b>Last hour, live</b> · up {fmtPct(hour.uptimePct)} ({hour.ok} of {hour.expected} heartbeats ok
      {otherStatuses(hour.byStatus)}) · device {fmtSpread(hour.device, "ms")} · delay {fmtSpread(hour.delay, "s", 1)}
      <span className="muted">
        {" "}
        · {hour.count} rows held in the browser, each poll fetches only rows newer than the last
      </span>
    </p>
  );
}
