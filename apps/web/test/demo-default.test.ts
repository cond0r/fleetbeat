// @vitest-environment happy-dom
import { test } from "vite-plus/test";
import assert from "node:assert/strict";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const sent: string[] = [];
globalThis.fetch = async (input) => {
  sent.push((input instanceof Request ? input.url : input.toString()).split("?")[0] ?? "");
  return new Response(null, { status: 401 });
};
const { act, createElement: h } = await import("react");
const { createRoot } = await import("react-dom/client");
const { Provider } = await import("jotai");
const { store } = await import("../src/atoms/client.ts");
const { App } = await import("../src/App.tsx");

test("a visitor without a session lands in the simulation, with a sign-in link and no call to central past the session check", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(h(Provider, { store }, h(App))));
  for (let i = 0; !document.querySelector(".demobar") && i < 50; i++)
    await act(() => new Promise((r) => setTimeout(r, 10)));
  for (let i = 0; !document.querySelector(".sitetable tbody tr") && i < 50; i++)
    await act(() => new Promise((r) => setTimeout(r, 10)));
  assert.deepEqual(
    [document.querySelector(".login"), document.querySelector(".demo-signin")?.getAttribute("href"), sent],
    [null, "/?signin", ["/api/session"]],
  );
  assert.ok(document.querySelectorAll(".sitetable tbody tr").length >= 2);
});
