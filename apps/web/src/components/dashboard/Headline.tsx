import { useAtomValue } from "jotai";
import { fleetSummaryAtom } from "../../atoms/sites.ts";
import { selectedSiteIdAtom } from "../../atoms/detail.ts";
import { headline } from "../../lib/headline.ts";
import { unsteadyAtom } from "../../atoms/strip.ts";

export function FleetHeadline() {
  return <>{headline(useAtomValue(fleetSummaryAtom), useAtomValue(unsteadyAtom))}</>;
}

export function Crumbs() {
  const id = useAtomValue(selectedSiteIdAtom);
  return (
    <nav className="crumbs" aria-label="Breadcrumb">
      <span className="sep">/</span>
      <span>Fleet</span>
      {id && (
        <>
          <span className="sep">/</span>
          <span className="here">{id}</span>
        </>
      )}
    </nav>
  );
}

export function Mark() {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
      <path
        d="M1 12h5l2-6 4 11 3-8 2 3h4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
