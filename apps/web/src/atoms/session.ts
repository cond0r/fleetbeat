import { atom } from "jotai";
import { atomWithSuspenseQuery } from "jotai-tanstack-query";
import type { Query } from "@tanstack/react-query";
import { toast } from "@ui-sdk/react/toast";
import { currentSessionId, queryClient, refused, setSessionId, store } from "./client.ts";
import { prefetchFleet } from "./fleet-queries.ts";
import { peekData, suspendData } from "./suspense.ts";
import { enterDemo, isDemo, wantsSignIn } from "../demo/step.ts";

const DEMO_SESSION = { sid: "demo", actor: "visitor" };

type Session = { sid: string; actor: string };

for (const key of ["fb-session", "fb-actor"]) sessionStorage.removeItem(key);
export const signInErrorAtom = atom<string | null>(null);
export const sessionEpochAtom = atom(0);

export const SESSION_KEY = ["session"];
const isSession = (v: unknown): v is Session =>
  typeof v === "object" &&
  v !== null &&
  "sid" in v &&
  "actor" in v &&
  typeof v.sid === "string" &&
  typeof v.actor === "string";

const sessionCall = (init?: RequestInit) => fetch("/api/session", { ...init, signal: AbortSignal.timeout(10_000) });

async function sessionIn(res: Response): Promise<Session> {
  const body: unknown = await res.json();
  if (!isSession(body)) throw new Error("Central answered without a session");
  return body;
}

async function getSession(): Promise<Session | null> {
  if (isDemo()) return demoSession();
  const res = await sessionCall().catch((cause: unknown) => {
    throw new Error("Cannot reach central", { cause });
  });
  if (res.status === 401 && !wantsSignIn()) {
    enterDemo();
    return demoSession();
  }
  if (res.status === 401) {
    setSessionId(null);
    return null;
  }
  if (!res.ok) throw new Error(`Cannot reach central: HTTP ${res.status}`);
  const session = await sessionIn(res);
  adoptSession(session);
  prefetchFleet();
  return session;
}

function demoSession() {
  adoptSession(DEMO_SESSION);
  prefetchFleet();
  return DEMO_SESSION;
}

const sessionQuery = {
  queryKey: SESSION_KEY,
  queryFn: getSession,
  staleTime: Infinity,
  refetchInterval: false as const,
};
const sessionAtom = atomWithSuspenseQuery(() => sessionQuery);
export const hasSessionAtom = suspendData(sessionAtom, (s) => s !== null);
export const sessionStateAtom = peekData(sessionAtom, "pending" as const, (r) => (r.data ? "in" : "out"));
export const actorAtom = peekData(sessionAtom, null, (r) => r.data?.actor ?? null);

export function adoptSession(session: Session | null) {
  setSessionId(session?.sid ?? null);
  store.set(sessionEpochAtom, (n) => n + 1);
  queryClient.setQueryData(SESSION_KEY, session);
}

const notSession = (q: Query) => q.queryKey[0] !== SESSION_KEY[0];
async function dropQueries() {
  await queryClient.cancelQueries({ predicate: notSession });
  queryClient.removeQueries({ predicate: notSession });
}

export async function signIn(actor: string, token: string) {
  const res = await sessionCall({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token, actor }),
  }).catch(() => null);
  if (!res?.ok) return store.set(signInErrorAtom, res?.status === 401 ? "Admin token refused" : "Sign-in failed");
  const session = await sessionIn(res).catch(() => null);
  if (!session) return store.set(signInErrorAtom, "Sign-in failed");
  store.set(signInErrorAtom, null);
  adoptSession(session);
  prefetchFleet();
}

export async function signOut() {
  const res = await sessionCall({ method: "DELETE" }).catch(() => null);
  if (!res?.ok) return void toast.error("Sign-out failed");
  await dropQueries();
  adoptSession(null);
}

async function recheckSession() {
  const before = currentSessionId();
  await dropQueries();
  const session = await queryClient.fetchQuery({ ...sessionQuery, staleTime: 0 });
  if (!session) {
    adoptSession(null);
    store.set(signInErrorAtom, "Session ended, sign in again");
  } else if (session.sid !== before) toast(`Session changed to ${session.actor}`);
}

let rechecking: Promise<void> | null = null;
queryClient.getQueryCache().subscribe((e) => {
  if (e.type !== "updated" || e.action.type !== "error" || !refused(e.action.error)) return;
  if (rechecking || currentSessionId() === null) return;
  rechecking = recheckSession()
    .catch((err: unknown) => {
      toast.error("Cannot reach central", { description: err instanceof Error ? err.message : String(err) });
    })
    .finally(() => {
      rechecking = null;
    });
});
