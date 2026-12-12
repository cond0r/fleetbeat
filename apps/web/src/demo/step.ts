import { STEPS } from "./model.ts";

const asked = (key: string) => typeof location !== "undefined" && new URLSearchParams(location.search).has(key);
let demo = asked("demo") || import.meta.env.VITE_DEMO === "1";
export const isDemo = () => demo;
export const wantsSignIn = () => asked("signin");
export const hasServer = import.meta.env.VITE_DEMO !== "1";
export const enterDemo = () => void (demo = true);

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
