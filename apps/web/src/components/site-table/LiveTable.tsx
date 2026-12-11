import { memo } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { siteAtom, siteIdsAtom, type Check, type HostField } from "../../atoms/sites.ts";
import { visibleSiteIdsAtom } from "../../atoms/filters.ts";
import { isActiveAtom, panelOpenAtom, selectSiteAtom } from "../../atoms/detail.ts";
import { SiteTable, Row } from "./SiteTable.tsx";
import { ActionsCell, CheckPill, HostCell, NameCell, ReleaseCell } from "./cells.tsx";
import { StripCell } from "./StripCell.tsx";

const HOST_FIELDS: HostField[] = ["load1", "memPct", "diskPct"];

export function LiveTable() {
  const ids = useAtomValue(visibleSiteIdsAtom);
  const total = useAtomValue(siteIdsAtom).length;
  return (
    <SiteTable shown={ids.length} total={total}>
      {ids.map((id) => (
        <SiteRow key={id} id={id} />
      ))}
    </SiteTable>
  );
}

const SiteRow = memo(function SiteRow({ id }: { id: string }) {
  const site = useAtomValue(siteAtom(id));
  const active = useAtomValue(isActiveAtom(id));
  const narrow = useAtomValue(panelOpenAtom);
  const select = useSetAtom(selectSiteAtom);
  if (!site) return null;
  const checks = Object.entries(site.health?.checks ?? {});
  return (
    <Row id={id} status={site.status} active={active} onSelect={(l) => select(active ? null : l)}>
      <NameCell id={id} name={site.name} />
      <ReleaseCell release={site.release} />
      <StripCell id={id} at={site.lastSeen} />
      {!narrow && (
        <td>
          <span className="checks">
            {checks.map(([name, c]) => (
              <CheckPill key={name} id={id} name={name} c={c as Check} />
            ))}
          </span>
        </td>
      )}
      {HOST_FIELDS.map((field) => (
        <HostCell key={field} field={field} value={site.host?.[field] ?? null} cpus={site.host?.cpus ?? null} />
      ))}
      <ActionsCell id={id} />
    </Row>
  );
});
