// @vitest-environment happy-dom
import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { useUndoKeys } from "../src/components/undoKeys.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test("Ctrl+Z undoes, Ctrl+Shift+Z redoes, typing in a field and plain Z do neither", async () => {
  const calls: string[] = [];
  const c = { undo: { undo: () => calls.push("undo"), redo: () => calls.push("redo") } } as never;
  const Probe = () => (useUndoKeys(c), null);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(createElement(Probe)));
  const input = document.body.appendChild(document.createElement("input"));
  const press = (target: EventTarget, init: KeyboardEventInit) =>
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "z", bubbles: true, ...init }));
  press(window, { ctrlKey: true });
  press(window, { metaKey: true, shiftKey: true, key: "Z" });
  press(input, { ctrlKey: true });
  press(window, {});
  assert.deepEqual(calls, ["undo", "redo"]);
  await act(async () => root.unmount());
  press(window, { ctrlKey: true });
  assert.deepEqual(calls, ["undo", "redo"]);
});
