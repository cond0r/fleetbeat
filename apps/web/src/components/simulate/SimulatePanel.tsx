import { useState, type Dispatch, type SetStateAction } from "react";
import { useAtomValue } from "jotai";
import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxGroup, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { NumberInput, NumberInputControl, NumberInputGroup } from "@ui-sdk/react/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { simulate } from "../../actions.ts";
import { sitesAtom } from "../../atoms/sites.ts";
import { centralKindsAtom } from "../../atoms/central.ts";
import { simulateAtom } from "../../atoms/simulate.ts";
import {
  amountFor,
  CENTRAL,
  inRange,
  kindsFor,
  pickTargets,
  simulatePanel,
  simulateRequest,
  simulateTargets,
  type Kind,
  type Target,
  type Unit,
} from "./targets.ts";
import { ScenarioSection } from "./ScenarioSection.tsx";

function TargetChecks({ targets, live, onPick }: { targets: Target[]; live: string[]; onPick: (v: string[]) => void }) {
  return (
    <CheckboxGroup
      aria-label="Targets"
      className="targets"
      value={live}
      onValueChange={(next) => onPick(pickTargets(live, next))}
    >
      {targets.map((t) => (
        <label key={t.value}>
          <Checkbox value={t.value}>
            <CheckboxIndicator />
          </Checkbox>
          {t.label}
        </label>
      ))}
    </CheckboxGroup>
  );
}

function AmountField({
  unit,
  kind,
  amount,
  onChange,
}: {
  unit: Unit;
  kind: Kind;
  amount: number | null;
  onChange: (n: number | null) => void;
}) {
  return (
    <Field>
      <FieldLabel>{unit.label}</FieldLabel>
      <NumberInput value={amount} onValueChange={onChange} min={1} max={unit.max}>
        <NumberInputGroup>
          <NumberInputControl />
        </NumberInputGroup>
      </NumberInput>
      {kind === "link-cut" && (
        <FieldDescription>
          A link-cut cannot be undone: sync and poll stay paused for these minutes (at most 10); only an agent restart
          ends it early.
        </FieldDescription>
      )}
    </Field>
  );
}

type State<T> = [T, Dispatch<SetStateAction<T>>];

export function SimulatePanel() {
  const picked = useState<string[]>([]);
  const chosen = useState<Kind | null>(null);
  const amount = useState<number | null>(1);
  return (
    <Dialog controller={simulatePanel}>
      <DialogBackdrop />
      <DialogContent className="simulate">
        <DialogTitle>Simulate an incident</DialogTitle>
        <SimulateForm picked={picked} chosen={chosen} amount={amount} />
      </DialogContent>
    </Dialog>
  );
}

function SimulateForm({
  picked: [picked, setPicked],
  chosen: [chosen, setChosen],
  amount: [amount, setAmount],
}: {
  picked: State<string[]>;
  chosen: State<Kind | null>;
  amount: State<number | null>;
}) {
  const sites = useAtomValue(sitesAtom);
  const central = useAtomValue(centralKindsAtom);
  const pending = useAtomValue(simulateAtom).isPending;
  const targets = simulateTargets(sites, central);
  const siteTargets = targets.filter((t) => t.value !== CENTRAL);
  const live = picked.filter((v) => targets.some((t) => t.value === v));
  const kinds = kindsFor(targets, live);
  const kind = chosen && kinds.includes(chosen) ? chosen : null;
  const unit = kind && amountFor(kind);
  const request = kind && inRange(amount, unit) ? simulateRequest(live, kind, amount) : null;
  return targets.length ? (
    <>
      <TargetChecks targets={targets} live={live} onPick={setPicked} />
      <Select value={kind} onValueChange={(v) => setChosen(v)} disabled={!kinds.length}>
        <SelectTrigger aria-label="Kind">
          <SelectValue placeholder={live.length ? "Kind" : "Pick a target first"} />
        </SelectTrigger>
        <SelectContent>
          {kinds.map((k) => (
            <SelectItem key={k} value={k}>
              {k}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {kind && unit && <AmountField unit={unit} kind={kind} amount={amount} onChange={setAmount} />}
      <div className="actions">
        <Button
          data-variant="solid"
          disabled={!request || pending}
          onClick={() => {
            if (request) void simulate(request);
          }}
        >
          Simulate
        </Button>
        {(picked.length > 0 || chosen !== null) && (
          <Button
            onClick={() => {
              setPicked([]);
              setChosen(null);
              setAmount(1);
            }}
          >
            Clear
          </Button>
        )}
        <DialogClose>Close</DialogClose>
      </div>
      {siteTargets.length > 0 && <ScenarioSection sites={siteTargets} />}
    </>
  ) : (
    <p className="muted">No site or central offers simulation (SIMULATE is empty everywhere).</p>
  );
}
