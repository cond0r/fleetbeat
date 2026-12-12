import { QueryClient } from "@tanstack/react-query";
import { createTRPCClient, httpLink, TRPCClientError } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { createStore } from "jotai";
import { queryClientAtom } from "jotai-tanstack-query";
import type { AppRouter } from "@fleetbeat/central/router";
import { createClientReporter } from "../lib/report.ts";
import { demoFetch } from "../demo/answer.ts";
import { isDemo } from "../demo/step.ts";

export const refused = (err: unknown) => err instanceof TRPCClientError && err.data?.code === "UNAUTHORIZED";
let sessionId: string | null = null;
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { refetchInterval: 3000, retry: (n, err) => n < 1 && !refused(err) && sessionId !== null },
  },
});
export const store = createStore();
store.set(queryClientAtom, queryClient);

let known = () => {};
const sessionKnown = new Promise<void>((resolve) => (known = resolve));
export const currentSessionId = () => sessionId;
export const setSessionId = (sid: string | null) => {
  sessionId = sid;
  known();
};

const hex = (n: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("");
export const client = createTRPCClient<AppRouter>({
  links: [
    httpLink({
      url: "/trpc",
      fetch: (url, init) => (isDemo() ? demoFetch(url) : fetch(url, init)),
      headers: async (): Promise<Record<string, string>> => {
        // the dashboard shell mounts its query atoms before central has answered who is signed in
        await sessionKnown;
        if (!sessionId) throw new Error("Signed out");
        return { "x-session": sessionId, traceparent: `00-${hex(16)}-${hex(8)}-01` };
      },
    }),
  ],
});
export const trpc = createTRPCOptionsProxy<AppRouter>({ client, queryClient });

export const reportClientError = createClientReporter(
  (e) => client.clientError.mutate(e),
  () => sessionId !== null,
);
export const reportRenderError = (err: unknown) => {
  console.error(err);
  reportClientError(err, "render");
};
