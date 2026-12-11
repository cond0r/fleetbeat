import { STEPS } from "./model.ts";

export const isDemo =
  typeof location !== "undefined" &&
  (new URLSearchParams(location.search).has("demo") || import.meta.env.VITE_DEMO === "1");

let step = 0;
const listeners = new Set<() => void>();
export const demoStep = () => step;
export const onDemoStep = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
export function setDemoStep(n: number) {
  step = Math.min(STEPS.length - 1, Math.max(0, n));
  for (const fn of listeners) fn();
}
