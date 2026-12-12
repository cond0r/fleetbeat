// @vitest-environment happy-dom
import { test } from "vite-plus/test";
import assert from "node:assert/strict";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
sessionStorage.setItem("fb-actor", JSON.stringify({ actor: "old" }));
const sent: [string, string | null][] = [];
let reply = (_path: string) => new Promise<Response>(() => {});
globalThis.fetch = async (input, init) => {
  const path = (input instanceof Request ? input.url : input.toString()).split("?")[0] ?? "";
  sent.push([path, new Headers(init?.headers).get("x-session")]);
  const aborted = new Promise<never>((_, no) => init?.signal?.addEventListener("abort", () => no(init.signal?.reason)));
  return Promise.race([reply(path), aborted]);
};
const timeout = AbortSignal.timeout.bind(AbortSignal);
const { act, createElement: h } = await import("react");
const { createRoot } = await import("react-dom/client");
const { Provider } = await import("jotai");
const { toast } = await import("@ui-sdk/react/toast");
const { queryClient, store } = await import("../src/atoms/client.ts");
const { SESSION_KEY } = await import("../src/atoms/session.ts");
const { App } = await import("../src/App.tsx");

const text = (sel: string) => [...document.querySelectorAll(sel)].map((e) => e.textContent).join("|");
const until = async (ok: () => boolean) => {
  for (let i = 0; !ok(); i++) {
    if (i > 50) throw new Error(`timed out on: ${document.body.textContent}`);
    await act(() => new Promise((r) => setTimeout(r, 10)));
  }
};
const click = (label: string) =>
  act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent === label)?.click());
const inMain = (sel: string) => document.querySelectorAll(`main ${sel}`).length;
const cached = () => queryClient.getQueryCache().findAll({ predicate: (q) => q.state.data !== undefined });
queryClient.setQueryDefaults(SESSION_KEY, { retry: false });

test("the app shows only the loading state until central answers, Cannot reach central on failure, and the read-only fleet on 401", async () => {
  let answer: (r: Response) => void = () => {};
  reply = () => new Promise((r) => (answer = r));
  const root = createRoot(document.body.appendChild(document.createElement("div")), { onCaughtError: () => {} });
  await act(async () => root.render(h(Provider, { store }, h(App))));
  await until(() => sent.length === 1);
  await act(() => new Promise((r) => setTimeout(r, 30)));
  assert.deepEqual(
    [
      text(".topbar h1"),
      text(".panel h2"),
      inMain("[aria-label=Loading]") > 0,
      inMain(".actor [role=status]"),
      [...document.querySelectorAll(".topbar button")].map((b) => b.textContent),
      sent,
    ],
    ["Fleetbeat", "Fleet", true, 1, [], [["/api/session", null]]],
  );
  await act(async () => answer(new Response(null, { status: 502 })));
  await until(() => text(".boundary-error p") === "Could not load: Cannot reach central: HTTP 502");
  reply = () => new Promise(() => {});
  AbortSignal.timeout = () => timeout(20);
  await click("Retry");
  await until(() => text(".boundary-error p") === "Could not load: Cannot reach central");
  AbortSignal.timeout = timeout;
  reply = () => Promise.resolve(new Response(null, { status: 401 }));
  await click("Retry");
  await until(() => text(".topbar .actor") === "watching read-only");
  assert.equal(document.querySelector(".central-errors"), null);
});

test("a tab with a valid cookie lands on Dashboard, fetches the fleet with its sid and keeps nothing in sessionStorage", async () => {
  reply = (path) =>
    path === "/trpc/sites"
      ? Promise.resolve(Response.json({ result: { data: [] } }))
      : path === "/api/session"
        ? Promise.resolve(Response.json({ sid: "s1", actor: "ana" }))
        : new Promise(() => {});
  sent.length = 0;
  await act(() => queryClient.resetQueries({ queryKey: SESSION_KEY }));
  await until(() => text(".topbar .actor") === "signed in as ana" && cached().length === 2);
  assert.deepEqual(
    new Set(sent.map((c) => c.join(" "))),
    new Set(["/api/session ", "/trpc/sites s1", "/trpc/centralStatus s1", "/trpc/problems s1"]),
  );
  assert.equal(sessionStorage.length, 0);
});

test("sign-out that fails stays signed in and says so; a 204 goes read-only and drops the signed-in data", async () => {
  reply = () => Promise.reject(new TypeError("Failed to fetch"));
  await click("Sign out");
  await until(() => toast.toasts()[0]?.title === "Sign-out failed");
  assert.equal(text(".topbar .muted"), "signed in as ana");
  reply = (path) =>
    path === "/api/session" ? Promise.resolve(new Response(null, { status: 204 })) : new Promise(() => {});
  await click("Sign out");
  await until(() => text(".topbar .actor") === "watching read-only");
  assert.deepEqual(
    cached().map((q) => q.queryKey),
    [SESSION_KEY],
  );
});
