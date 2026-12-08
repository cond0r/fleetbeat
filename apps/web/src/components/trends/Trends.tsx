import { memo, useEffect, useMemo, type MouseEvent } from "react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { atom, useAtom, useAtomValue, useSetAtom } from "jotai";
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { queryClient } from "../../atoms/client.ts";
import { seriesRangeAtom } from "../../atoms/history.ts";
import { siteSeriesQuery } from "../../atoms/site-queries.ts";
import { dayTone, fillSeries, linePath, niceMax, type SeriesPoint, type Slot } from "../../lib/history.ts";
import { fmtTime } from "../../lib/format.ts";
import { Boundary } from "../boundary/Boundary.tsx";

const hoverSlotAtom = atom<number | null>(null);
const METRICS: { key: keyof SeriesPoint; title: string; unit: string; digits: number; fixedMax?: number }[] = [
  { key: "load", title: "CPU load, average", unit: "", digits: 2 },
  { key: "mem", title: "Memory used, highest", unit: "%", digits: 0, fixedMax: 100 },
  { key: "disk", title: "Disk used, highest", unit: "%", digits: 0, fixedMax: 100 },
  { key: "deviceP95", title: "Device response, p95", unit: "ms", digits: 0 },
  { key: "delayP95", title: "Heartbeat delay, p95", unit: "s", digits: 1 },
];
const CW = 600,
  CH = 90;

export function Trends({ id }: { id: string }) {
  const [range, setRange] = useAtom(seriesRangeAtom);
  const setHover = useSetAtom(hoverSlotAtom);
  useEffect(() => {
    setHover(null);
    return () => setHover(null);
  }, [id, setHover]);
  const pickRange = (v: "24h" | "7d" | null) => {
    if (!v) return;
    setHover(null);
    setRange(v);
  };
  return (
    <div className="trends">
      <div className="trends-head">
        <h3>
          Host and site trends{" "}
          <span className="muted">
            {range === "24h" ? "5-minute" : "hourly"} buckets from stored heartbeats; gaps are times with no heartbeat
          </span>
        </h3>
        <SegmentedControl aria-label="Range" value={range} onValueChange={pickRange}>
          <SegmentedControlIndicator />
          <SegmentedControlItem value="24h">24 h</SegmentedControlItem>
          <SegmentedControlItem value="7d">7 days</SegmentedControlItem>
        </SegmentedControl>
      </div>
      <Boundary key={range} queryKeys={[siteSeriesQuery(id, range).queryKey]} box="tab">
        <TrendsBody id={id} />
      </Boundary>
    </div>
  );
}

function TrendsBody({ id }: { id: string }) {
  const range = useAtomValue(seriesRangeAtom);
  const { data: series } = useSuspenseQuery(siteSeriesQuery(id, range), queryClient);
  const setHover = useSetAtom(hoverSlotAtom);
  const long = range === "7d";
  const slots = useMemo(() => fillSeries(series.points, series.bucketS, long ? 168 : 24), [series, long]);
  return (
    <>
      <StatusStrip slots={slots} long={long} />
      <div className="charts" onMouseLeave={() => setHover(null)}>
        {METRICS.map((m) => (
          <Chart key={m.key} metric={m} slots={slots} />
        ))}
      </div>
      <div className="axis muted">
        <span>{slots[0] && fmtTime(slots[0].at, long)}</span>
        <span>now</span>
      </div>
    </>
  );
}

const slotTip = (s: Slot, long: boolean) =>
  `${fmtTime(s.at, long)}: ${s.point ? `${s.point.okPct} % ok of ${s.point.beats} heartbeats` : "no heartbeats"}`;

const StatusStrip = memo(function StatusStrip({ slots, long }: { slots: Slot[]; long: boolean }) {
  const setHover = useSetAtom(hoverSlotAtom);
  return (
    <div className="strip-wrap">
      <span className="muted">Healthy heartbeats</span>
      <div
        className="strip"
        role="img"
        aria-label="Share of healthy heartbeats per bucket"
        onMouseLeave={() => setHover(null)}
      >
        {slots.map((s, i) => (
          <span
            key={s.at}
            className={`seg ${dayTone(s.point?.okPct)}`}
            onMouseEnter={() => setHover(i)}
            title={slotTip(s, long)}
          />
        ))}
      </div>
      <span className="legend muted">
        <i className="green" />
        ok <i className="yellow" />
        some degraded <i className="red" />
        mostly degraded <i className="none" />
        silent
      </span>
    </div>
  );
});

const Chart = memo(function Chart({ metric, slots }: { metric: (typeof METRICS)[number]; slots: Slot[] }) {
  const values = useMemo(
    () => slots.map((s) => (s.point?.[metric.key] as number | null | undefined) ?? null),
    [slots, metric.key],
  );
  const max = useMemo(
    () => metric.fixedMax ?? niceMax(values.filter((v): v is number => v !== null)),
    [values, metric.fixedMax],
  );
  const d = useMemo(() => linePath(values, max, CW, CH), [values, max]);
  const latest = values.findLast((v) => v !== null) ?? null;
  const fmt = (v: number | null) =>
    v === null ? "no data" : `${v.toFixed(metric.digits)}${metric.unit ? ` ${metric.unit}` : ""}`;
  return (
    <figure className="chart">
      <figcaption>
        <span>{metric.title}</span>
        <Readout values={values} slots={slots} fmt={fmt} latest={latest} />
      </figcaption>
      <div className="plot">
        <span className="ymax muted">
          {max}
          {metric.unit ? ` ${metric.unit}` : ""}
        </span>
        <svg viewBox={`0 0 ${CW} ${CH}`} preserveAspectRatio="none" aria-hidden="true">
          <line x1="0" x2={CW} y1={CH / 2} y2={CH / 2} className="grid" vectorEffect="non-scaling-stroke" />
          <line x1="0" x2={CW} y1={CH} y2={CH} className="base" vectorEffect="non-scaling-stroke" />
          <path d={d} className="line" vectorEffect="non-scaling-stroke" />
          <Crosshair n={slots.length} />
        </svg>
        <HitArea n={slots.length} />
      </div>
    </figure>
  );
});

function Readout({
  values,
  slots,
  fmt,
  latest,
}: {
  values: (number | null)[];
  slots: Slot[];
  fmt: (v: number | null) => string;
  latest: number | null;
}) {
  const i = useAtomValue(hoverSlotAtom);
  if (i === null || !slots[i])
    return (
      <b>
        {fmt(latest)} <span className="muted">latest</span>
      </b>
    );
  return (
    <b>
      {fmt(values[i])} <span className="muted">{fmtTime(slots[i].at, slots.length > 288)}</span>
    </b>
  );
}

function Crosshair({ n }: { n: number }) {
  const i = useAtomValue(hoverSlotAtom);
  if (i === null || n < 2) return null;
  const x = (i / (n - 1)) * CW;
  return <line x1={x} x2={x} y1="0" y2={CH} className="cross" vectorEffect="non-scaling-stroke" />;
}

function HitArea({ n }: { n: number }) {
  const setHover = useSetAtom(hoverSlotAtom);
  const track = (e: MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setHover(Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1)))));
  };
  return <div className="hit" onMouseMove={track} />;
}
