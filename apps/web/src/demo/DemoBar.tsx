import { useSyncExternalStore } from "react";
import { Button } from "@ui-sdk/react/button";
import { queryClient } from "../atoms/client.ts";
import { SESSION_KEY } from "../atoms/session.ts";
import { demoState, SEED, STEPS } from "./model.ts";
import { demoStep, hasServer, onDemoStep, setDemoStep } from "./step.ts";

const go = (n: number) => {
  setDemoStep(n);
  void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== SESSION_KEY[0] });
};

export function DemoBadge() {
  return (
    <>
      <span className="demo-badge mono">Simulation · seed {SEED}</span>
      {hasServer && (
        <a className="demo-signin" href="/?signin">
          Sign in
        </a>
      )}
    </>
  );
}

export function DemoBar() {
  const step = useSyncExternalStore(onDemoStep, demoStep);
  const [, title, detail] = STEPS[step]!;
  return (
    <footer className="demobar">
      <div className="demobar-in">
        <span className="demo-nav">
          <Button aria-label="Previous step" disabled={step === 0} onClick={() => go(step - 1)}>
            ←
          </Button>
          <Button
            aria-label="Next step"
            data-variant="solid"
            disabled={step === STEPS.length - 1}
            onClick={() => go(step + 1)}
          >
            →
          </Button>
        </span>
        <span className="demo-text">
          <b>{title}</b>
          <span className="muted">{detail}</span>
        </span>
        <span className="demo-steps">
          {STEPS.map(([name], i) => (
            <Button
              key={name}
              className={i === step ? "on" : i < step ? "done" : ""}
              aria-current={i === step ? "step" : undefined}
              onClick={() => go(i)}
            >
              {i + 1} {name}
            </Button>
          ))}
        </span>
        <span className="mono muted">sim clock {new Date(demoState(step).now).toLocaleTimeString()}</span>
      </div>
    </footer>
  );
}
