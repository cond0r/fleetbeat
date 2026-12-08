// @vitest-environment happy-dom
import { test } from "vite-plus/test";
import assert from "node:assert/strict";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act, createElement: h } = await import("react");
const { createRoot } = await import("react-dom/client");
const { Row } = await import("../src/components/site-table/SiteTable.tsx");

test("a site row opens from the keyboard with Enter or Space, once, and not from a control inside it", async () => {
  const picked: string[] = [];
  const table = document.body.appendChild(document.createElement("table"));
  const root = createRoot(table.appendChild(document.createElement("tbody")));
  const cell = h("td", null, h("button", { type: "button", className: "pill" }, "disk"));
  await act(async () =>
    root.render(
      h(Row, {
        id: "a",
        status: "green",
        active: false,
        onSelect: (id: string) => void picked.push(id),
        children: cell,
      }),
    ),
  );
  const row = table.querySelector("tbody > tr") as HTMLTableRowElement;
  assert.equal(row.tabIndex, 0);
  const press = (el: Element, key: string) =>
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  press(row, "Enter");
  press(row, " ");
  press(row, "a");
  press(table.querySelector(".pill")!, "Enter");
  assert.deepEqual(picked, ["a", "a"]);
  await act(async () => root.unmount());
});
