import { STALE_AFTER_S } from "./status.ts";

export type Site = {
  id: string;
  status: "green" | "yellow" | "red";
  lastSeen: string | null;
  health: { status: string; checks: Record<string, { ok: boolean }> } | null;
  fresh?: boolean;
};
export type Audit = {
  id: number;
  site_id: string | null;
  action: string;
  detail: Record<string, number>;
  trace_id: string | null;
};
export type Result = { step: string; expect: string; ok: boolean; seen: string };
export type Step = { name: string; expect: string; fn: () => Promise<string> };
export type Clock = { now: () => number; sleep: (ms: number) => Promise<void> };
export type Fault = "crash" | "hang" | "stuck" | "cut" | "reconnect";

export interface Observer {
  site(): Promise<Site | undefined>;
  audit(): Promise<Audit[]>;
  startedAt(): Promise<string>;
  inject(fault: Fault): Promise<void>;
  restart(): Promise<number>;
  commandStatus(id: number): Promise<string | undefined>;
  anyLate(): Promise<boolean>;
}

export type Report = { start?: (name: string) => void; end?: (result: Result) => void };

export const s = (n: number) => `${n.toFixed(1)} s`;

const passes = (check: () => Promise<boolean> | boolean) =>
  Promise.resolve()
    .then(check)
    .catch(() => false);

function waitsOn(clock: Clock) {
  return async (what: string, deadlineS: number, check: () => Promise<boolean> | boolean): Promise<number> => {
    const start = clock.now();
    while (clock.now() - start < deadlineS * 1000) {
      if (await passes(check)) return (clock.now() - start) / 1000;
      await clock.sleep(1000);
    }
    throw new Error(`${what} not seen within ${deadlineS} s`);
  };
}

export function scenario(observer: Observer, clock: Clock, report: Report = {}, lagS = 0) {
  const until = waitsOn(clock);
  const observed = async () => {
    const l = await observer.site();
    return l?.fresh === false ? undefined : l;
  };
  const green = async () => (await observed())?.status === "green";
  const red = async () => (await observed())?.status === "red";
  const silent = async () => {
    const l = await observer.site();
    return !!l?.lastSeen && clock.now() - Date.parse(l.lastSeen) > STALE_AFTER_S * 1000;
  };
  const failing = (check: string) => async () => (await observed())?.health?.checks[check]?.ok === false;
  const lastAuditId = async () => (await observer.audit())[0]?.id ?? 0;
  const backfillsAfter = async (id: number) =>
    (await observer.audit()).filter((a) => a.action === "backfill" && a.id > id);

  const results: Result[] = [];
  async function step({ name, expect, fn }: Step) {
    report.start?.(name);
    let result: Result;
    try {
      result = { step: name, expect, ok: true, seen: await fn() };
    } catch (err) {
      result = { step: name, expect, ok: false, seen: (err as Error).message };
    }
    results.push(result);
    report.end?.(result);
    if (!result.ok) await until("recovery to green", 120, green).catch(() => {});
  }

  const restartedThenGreen = async (fault: Fault, what: string, deadlineS: number, redFirst = false) => {
    const before = await observer.startedAt();
    await observer.inject(fault);
    const down = redFirst ? await until("red", deadlineS + lagS, red) : 0;
    const back = down + (await until(what, deadlineS + lagS, async () => (await observer.startedAt()) !== before));
    const up = back + (await until("green", 30, green));
    return `${redFirst ? `red after ${s(down)}, ` : ""}restarted after ${s(back)}, green after ${s(up)}`;
  };

  const steps = {
    crash: {
      name: "crash",
      expect: "restart policy brings the app back, green again",
      fn: () => restartedThenGreen("crash", "container restart", 10),
    },
    hang: {
      name: "hang",
      expect: "autoheal restarts the hung app, green again",
      fn: () => restartedThenGreen("hang", "autoheal restart", 45),
    },
    stuck: {
      name: "stuck queue",
      expect: "degraded on the queue check; restart from the API is audited with its trace id",
      fn: async () => {
        await observer.inject("stuck");
        const seen = await until("queue check failing", 20 + lagS, failing("queue"));
        const id = await observer.restart();
        await until("command done", 30, async () => (await observer.commandStatus(id)) === "done");
        const done = (await observer.audit()).find(
          (a) => a.action === "command.done" && a.detail.commandId === id && a.trace_id,
        );
        if (!done) throw new Error("no command.done with a trace id in the audit");
        return `degraded after ${s(seen)}, green after ${s(await until("green", 30, green))}, audited`;
      },
    },
    linkCut: {
      name: "link cut",
      expect:
        "silent while cut for 120 s; after reconnect the gap is filled (backfill with heartbeats) and lines are marked late",
      fn: async () => {
        const mark = await lastAuditId();
        const cutAt = clock.now();
        await observer.inject("cut");
        const quiet = await until("silence", 90, silent);
        await clock.sleep(Math.max(0, 120_000 - (clock.now() - cutAt)));
        await observer.inject("reconnect");
        const back = await until("green", 60, green);
        const [fill] = await backfillsAfter(mark);
        if (!fill || fill.detail.count < 3) throw new Error(`gap not filled: ${JSON.stringify(fill?.detail ?? null)}`);
        if (!(await observer.anyLate())) throw new Error("no line marked late");
        return `silent after ${s(quiet)}, green ${s(back)} after reconnect, ${fill.detail.count} heartbeats backfilled`;
      },
    },
  } satisfies Record<string, Step>;

  return { results, step, steps, until, green, silent, failing, lastAuditId, backfillsAfter, restartedThenGreen };
}
