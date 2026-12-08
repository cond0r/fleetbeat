import { useAtomValue } from "jotai";
import { areaAtom, builtShareAtom, kindCountsAtom, pendingAtom } from "../atoms/regions.ts";

export function SurveySummary() {
  const builtShare = useAtomValue(builtShareAtom);
  const area = useAtomValue(areaAtom);
  const kinds = useAtomValue(kindCountsAtom);
  const pending = useAtomValue(pendingAtom);
  return (
    <section className="card summary">
      <h2>Survey summary</h2>
      <div className="figures">
        <div>
          <span className="muted">Built-up share</span>
          <b>{builtShare === null ? "–" : `${builtShare} %`}</b>
        </div>
        <div>
          <span className="muted">Annotated</span>
          <b>{area} km²</b>
        </div>
      </div>
      <p className="muted sub">
        {kinds || "Draw regions to build the summary."}
        {pending ? ` · analysing ${pending}…` : ""}
      </p>
    </section>
  );
}
