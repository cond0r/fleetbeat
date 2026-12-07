import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MAX_BODY, MAX_SOURCE, openOutbox, type Result } from "../src/outbox.ts";

const file = () => join(mkdtempSync(join(tmpdir(), "outbox-")), "outbox.sqlite");

test("items come out in the order they went in, and ack removes up to a number", () => {
  const box = openOutbox(file(), 1e9);
  for (const n of [1, 2, 3]) box.add("log", "agent", `line ${n}`);
  box.add("heartbeat", "agent", "{}");
  const items = box.next(10);
  assert.deepEqual(
    items.map((i) => i.body),
    ["line 1", "line 2", "line 3", "{}"],
  );
  box.ack(items[1].seq);
  assert.deepEqual(
    box.next(10).map((i) => i.body),
    ["line 3", "{}"],
  );
});

test("the outbox survives a restart, keeps its stream and never reuses a number", () => {
  const path = file();
  const first = openOutbox(path, 1e9);
  first.add("log", "agent", "before");
  const [item] = first.next(1);
  first.ack(item.seq);
  first.add("log", "agent", "kept");
  first.close();
  const again = openOutbox(path, 1e9);
  assert.equal(again.stream, first.stream);
  const [kept] = again.next(10);
  assert.equal(kept.body, "kept");
  again.add("log", "agent", "after");
  const seqs = again.next(10).map((i) => i.seq);
  assert.ok(seqs.every((s) => s > item.seq));
  assert.ok(seqs[1] > seqs[0]);
});

test("over the size cap the oldest items go first and a dropped notice is added", () => {
  const box = openOutbox(file(), 10_000);
  box.tx(() => {
    for (let n = 0; n < 2000; n++) box.add("log", "appserver", `${n}`.padStart(100, "x"));
  });
  const dropped = box.trim();
  assert.ok(dropped > 0);
  const items = box.next(5000, 1e9);
  assert.ok(box.size().bytes <= 10_000 + 200);
  assert.equal(items.at(-2)!.body, "1999".padStart(100, "x"));
  assert.deepEqual(JSON.parse(items.at(-1)!.body), { level: 40, event: "outbox.dropped", count: dropped });
});

test("a batch stops at its byte limit but always carries at least one item", () => {
  const box = openOutbox(file(), 1e9);
  box.add("log", "agent", "a".repeat(600));
  box.add("log", "agent", "b".repeat(600));
  assert.equal(box.next(10, 1000).length, 1);
  assert.equal(box.next(10, 100).length, 1);
});

test("a failed transaction leaves nothing behind", () => {
  const box = openOutbox(file(), 1e9);
  assert.throws(() =>
    box.tx(() => {
      box.add("log", "appserver", "half");
      box.setMeta("cursor:appserver", "1");
      throw new Error("crash");
    }),
  );
  assert.equal(box.next(10).length, 0);
  assert.equal(box.meta("cursor:appserver"), undefined);
});

test("an oversized item is cut to what central accepts, so it can never block the queue", () => {
  const box = openOutbox(file(), 1e9);
  box.add("log", "s".repeat(100), "b".repeat(20_000));
  const [item] = box.next(1, 1e9);
  assert.equal(item.body.length, MAX_BODY);
  assert.equal(item.source.length, MAX_SOURCE);
});

test("a command result is kept across a restart until central takes it or no longer knows the command, and a refused one holds back no other", async () => {
  const path = file();
  openOutbox(path, 1e9).keepResult({ id: 7, ok: true, output: "restarted appserver", traceId: "t7" });
  openOutbox(path, 1e9).keepResult({ id: 8, ok: false, output: "refused", traceId: null });
  const box = openOutbox(path, 1e9);
  const sent: number[] = [];
  const traces: (string | null)[] = [];
  const cut = async () => {
    throw new Error("fetch failed");
  };
  await assert.rejects(
    box.deliver(cut, () => false),
    /fetch failed/,
  );
  await assert.rejects(
    box.deliver(
      async (r) => {
        sent.push(r.id);
        traces.push(r.traceId);
        if (r.id === 7) throw new Error("INTERNAL_SERVER_ERROR");
      },
      () => false,
    ),
    /INTERNAL/,
  );
  await box.deliver(
    async (r) => {
      sent.push(r.id);
      if (r.id === 7) throw new Error("NOT_FOUND");
    },
    (e) => e instanceof Error && e.message === "NOT_FOUND",
  );
  assert.deepEqual(sent, [7, 8, 7]);
  assert.deepEqual(traces, ["t7", null]);
  await box.deliver(cut, () => false);
});

const refused = (e: unknown) => e instanceof Error && e.message === "BAD_REQUEST";

test("a batch central refuses is split until the refused item is set aside and logged, and the items after it still go out", async () => {
  const warned: unknown[] = [];
  const box = openOutbox(file(), 1e9, undefined, (event, fields) => {
    warned.push({ event, ...fields });
  });
  for (const n of [1, 2, 3, 4, 5]) box.add("log", "agent", `line ${n}`);
  await assert.rejects(
    box.push(async () => {
      throw new Error("fetch failed");
    }, refused),
    /fetch failed/,
  );
  const sent: string[] = [];
  const [, , bad] = box.next(10);
  assert.ok(
    await box.push(async (items) => {
      if (items.some((i) => i.seq === bad.seq)) throw new Error("BAD_REQUEST");
      sent.push(...items.map((i) => i.body));
    }, refused),
  );
  assert.deepEqual(sent, ["line 1", "line 2", "line 4", "line 5"]);
  assert.deepEqual(warned, [{ event: "outbox.set_aside", count: 1, error: "BAD_REQUEST" }]);
  assert.equal(box.size().count, 0);
});

test("when central refuses every item, each sync sets aside more than it logs and later syncs send one item at a time", async () => {
  const warned: { count?: unknown }[] = [];
  const box = openOutbox(file(), 1e9, undefined, (event, fields) => {
    warned.push(fields);
  });
  for (let n = 0; n < 100; n++) box.add("log", "agent", `line ${n}`);
  const sizes: number[] = [];
  const left: number[] = [];
  for (let sync = 0; sync < 3; sync++) {
    assert.equal(
      await box.push(async (items) => {
        sizes.push(items.length);
        throw new Error("BAD_REQUEST");
      }, refused),
      0,
    );
    left.push(box.size().count);
  }
  assert.deepEqual(left, [87, 67, 47]);
  assert.deepEqual(
    warned.map((w) => w.count),
    [13, 20, 20],
  );
  assert.deepEqual(new Set(sizes.slice(7)), new Set([1]));
});

test("a kept result for a command id central hands out again belongs to an earlier command and never finishes the new one", async () => {
  const box = openOutbox(file(), 1e9);
  box.keepResult({ id: 5, ok: true, output: "stale", traceId: null });
  assert.equal(box.picked([5, 6]), 1);
  box.keepResult({ id: 5, ok: false, output: "fresh", traceId: null });
  const sent: string[] = [];
  await box.deliver(
    async (r) => {
      sent.push(r.output);
    },
    () => false,
  );
  assert.deepEqual(sent, ["fresh"]);
});

test("a result central keeps failing is kept while young, then dropped and logged once older than the bound, also from an outbox made before the bound", async () => {
  const path = file();
  const old = new DatabaseSync(path);
  old.exec(
    "CREATE TABLE results (id INTEGER PRIMARY KEY, ok INTEGER NOT NULL, output TEXT NOT NULL); INSERT INTO results VALUES (9, 1, 'done')",
  );
  old.close();
  const refuse = async (r: Result) => {
    assert.equal(r.traceId, null);
    throw new Error("BAD_REQUEST");
  };
  await assert.rejects(
    openOutbox(path, 1e9).deliver(refuse, () => false),
    /BAD_REQUEST/,
  );
  const box = openOutbox(path, 1e9, 0);
  await box.deliver(refuse, () => false);
  await box.deliver(
    async () => assert.fail("dropped result sent"),
    () => false,
  );
  assert.deepEqual(JSON.parse(box.next(1)[0].body), {
    level: 40,
    event: "command.result_dropped",
    commandId: 9,
    error: "BAD_REQUEST",
  });
});

test("an upgrade that stops halfway leaves the old schema, so the next start redoes it and old results keep their grace", () => {
  const path = file(),
    old = new DatabaseSync(path);
  old.exec(
    "CREATE TABLE results (id INTEGER PRIMARY KEY, ok INTEGER NOT NULL, output TEXT NOT NULL); INSERT INTO results VALUES (1, 1, 'out'); CREATE TRIGGER stop BEFORE UPDATE ON results BEGIN SELECT RAISE(ABORT, 'crash'); END;",
  );
  assert.throws(() => openOutbox(path, 1e9));
  old.exec("DROP TRIGGER stop");
  openOutbox(path, 1e9).close();
  assert.ok((old.prepare("SELECT kept_at FROM results").get() as { kept_at: number }).kept_at > 0);
});
