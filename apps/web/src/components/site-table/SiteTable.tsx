import type { ReactNode } from "react";
import { useAtom, useAtomValue } from "jotai";
import { Input, InputClear, InputGroup } from "@ui-sdk/react/input";
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { fleetSummaryAtom, sitesQueryAtom, noSitesAtom } from "../../atoms/sites.ts";
import { sitesQuery } from "../../atoms/fleet-queries.ts";
import {
  checkNamesAtom,
  failingCheckAtom,
  searchAtom,
  statusFilterAtom,
  type StatusFilter,
} from "../../atoms/filters.ts";
import { SiteDetail } from "../site-detail/SiteDetail.tsx";
import { panelOpenAtom } from "../../atoms/detail.ts";
import { FleetHeadline } from "../dashboard/Headline.tsx";
import { Boundary } from "../boundary/Boundary.tsx";
import { StripLegend } from "./StripCell.tsx";

const ANY = "any";
function Filters() {
  const [status, setStatus] = useAtom(statusFilterAtom);
  const [search, setSearch] = useAtom(searchAtom);
  const [failing, setFailing] = useAtom(failingCheckAtom);
  const names = useAtomValue(checkNamesAtom);
  const c = useAtomValue(fleetSummaryAtom);
  const options: [StatusFilter, string, number][] = [
    ["all", "All", c.green + c.yellow + c.red],
    ["green", "Green", c.green],
    ["yellow", "Yellow", c.yellow],
    ["red", "Red", c.red],
  ];
  return (
    <div className="filters">
      <InputGroup className="search">
        <Input
          type="search"
          placeholder="Search name or id"
          aria-label="Search sites"
          value={search}
          onValueChange={setSearch}
        />
        <InputClear aria-label="Clear search">×</InputClear>
      </InputGroup>
      <SegmentedControl
        aria-label="Status"
        value={status}
        onValueChange={(v) => setStatus((v ?? "all") as StatusFilter)}
      >
        <SegmentedControlIndicator />
        {options.map(([value, label, n]) => (
          <SegmentedControlItem key={value} value={value} className={value}>
            {value !== "all" && <span className="dot" />}
            {label}
            <span className="n">{n}</span>
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      <Select value={failing || ANY} onValueChange={(v) => setFailing(v === ANY || !v ? "" : String(v))}>
        <SelectTrigger aria-label="Failing check">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ANY}>Any checks</SelectItem>
          {names.map((n) => (
            <SelectItem key={n} value={n}>
              {n} failing
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

const SITES_KEYS = [sitesQuery().queryKey];
const SITES_ATOMS = [sitesQueryAtom];
function NoSites() {
  return useAtomValue(noSitesAtom) && <p className="muted">No sites yet. Add them with the SITES setting.</p>;
}

export function SiteTable({ children, shown, total }: { children: ReactNode; shown: number; total: number }) {
  const narrow = useAtomValue(panelOpenAtom);
  return (
    <section className="panel">
      <div className="panelhead">
        <div>
          <h2>
            <FleetHeadline />
          </h2>
          <p className="muted">
            {shown === total ? `${total} sites` : `Showing ${shown} of ${total}`} · open one for warnings, logs,
            commands and uptime
          </p>
        </div>
        <Filters />
      </div>
      <Boundary queryKeys={SITES_KEYS} atoms={SITES_ATOMS} box="table">
        <div className="tablewrap">
          <table className={narrow ? "sitetable narrow" : "sitetable"}>
            <colgroup>
              <col className="c-status" />
              <col className="c-site" />
              <col className="c-rel" />
              <col className="c-seen" />
              {!narrow && <col className="c-checks" />}
              <col className="c-gauge" />
              <col className="c-gauge" />
              <col className="c-gauge" />
              <col className="c-actions" />
            </colgroup>
            <thead>
              <tr>
                <th>
                  <span className="sr">Status</span>
                </th>
                <th>Site</th>
                <th>Release</th>
                <th>Heartbeats, last 12 min</th>
                {!narrow && <th>Checks</th>}
                <th>Load</th>
                <th>Mem</th>
                <th>Disk</th>
                <th>
                  <span className="sr">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>{children}</tbody>
          </table>
        </div>
        <StripLegend />
        <NoSites />
      </Boundary>
    </section>
  );
}

type RowProps = { id: string; status: string; active: boolean; onSelect: (id: string) => void; children: ReactNode };
export function Row({ id, status, active, onSelect, children }: RowProps) {
  const narrow = useAtomValue(panelOpenAtom);
  return (
    <>
      <tr
        className={`${status} ${active ? "on" : ""}`}
        tabIndex={0}
        aria-expanded={active}
        onClick={() => onSelect(id)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
          e.preventDefault();
          onSelect(id);
        }}
      >
        <td className="part status-cell" title={status}>
          <span className="status-wrap">
            <svg className="chevron" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path
                d="M4.5 2.5L8 6L4.5 9.5"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span className="dot" />
          </span>
          <span className="sr">{status}</span>
        </td>
        {children}
      </tr>
      {active && (
        <tr className="detail">
          <td colSpan={narrow ? 8 : 9}>
            <SiteDetail id={id} />
          </td>
        </tr>
      )}
    </>
  );
}
