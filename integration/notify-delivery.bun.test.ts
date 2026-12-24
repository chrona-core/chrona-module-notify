import { expect, test } from "bun:test";
import fc from "fast-check";
import type { Settings } from "../budget";
import { notifyDeliveryFixture } from "./notify-delivery.fixture";

const kernel = { kind: "kernel" } as const;
const settings: Settings = { dailyCap: 1, quietHours: null, timezone: "America/New_York", digestAt: "23:59" };
const at = new Date("2026-11-01T05:30:00Z");

function configure(fixture: Awaited<ReturnType<typeof notifyDeliveryFixture>>, now: Date, patch: Partial<Settings> = {}) {
  const value = { ...settings, ...patch };
  expect(fixture.notify.handle("settings", { settings: JSON.stringify(value) }, kernel, now)).toEqual({ settings: value });
}

test('[NOTIFY-023] the transport receives absolute question and Chat links once', async () => {
  const fixture = await notifyDeliveryFixture(at, 'https://chrona.example');
  try {
    configure(fixture, at, { dailyCap: 5 });
    const chat = { kind: 'module', module: 'chat', moduleId: 'chat-id', hash: 'h' } as const;
    const notice = { level: 'now', title: 'Action required', body: 'Open Chat' };
    fixture.notify.handle('send', { ...notice, key: 'input', run: 'a/b', questionId: 'q&1', responds: true }, kernel, at);
    fixture.notify.handle('send', { ...notice, key: 'error', session: 'c/d' }, chat, at);
    await fixture.notify.tick(at);
    expect(fixture.received).toHaveLength(2);
    expect(fixture.received).toContainEqual(expect.objectContaining({ link: 'https://chrona.example/chat?noticeRun=a%2Fb&question=q%261' }));
    expect(fixture.received).toContainEqual(expect.objectContaining({ link: 'https://chrona.example/chat?conversation=c%2Fd' }));
  } finally { await fixture.close(); }
});

test.each([
  { season: "spring forward", first: "2026-03-08T06:59:59Z", sameDay: "2026-03-08T07:00:00Z", midnight: "2026-03-09T04:00:00Z" },
  { season: "fall back", first: "2026-11-01T05:30:00Z", sameDay: "2026-11-01T06:30:00Z", midnight: "2026-11-02T05:00:00Z" },
])("proactive delivery resets at local midnight through $season", async ({ first, sameDay, midnight }) => {
  const start = new Date(first), transition = new Date(sameDay), next = new Date(midnight), before = new Date(next.getTime() - 1);
  const fixture = await notifyDeliveryFixture(start);
  try {
    configure(fixture, start);
    expect(fixture.send("first", start)).toMatchObject({ status: "queued", duplicate: false });
    await fixture.notify.tick(start);
    for (const [key, time] of [["after-transition", transition], ["before-midnight", before]] as const) {
      expect(fixture.send(key, time)).toMatchObject({ status: "folded", duplicate: false });
      expect(fixture.notify.handle("status", {}, kernel, time)).toMatchObject({ chat: { sentToday: 1 } });
    }
    expect(fixture.received.map(delivery => delivery.key)).toEqual(["first"]);
    fixture.restart();
    await fixture.notify.refresh();
    expect(fixture.notify.handle("status", {}, kernel, next)).toMatchObject({ chat: { channel: "transport", sentToday: 0 } });
    expect(fixture.send("next-day", next)).toMatchObject({ status: "queued", duplicate: false });
    expect(fixture.send("next-day-over-cap", next)).toMatchObject({ status: "folded", duplicate: false });
    await fixture.notify.tick(next);
    expect(fixture.received.map(delivery => delivery.key)).toEqual(["first", "next-day"]);
    expect(fixture.notify.handle("status", {}, kernel, next)).toMatchObject({ chat: { sentToday: 1 } });
  } finally { await fixture.close(); }
});

// A queued reservation is dated at admission while a successful delivery is counted on settlement.
// Run with --todo to reproduce two proactive receipts on the new local day with a cap of one.
test("pending delivery from the previous local day shares the new day's proactive cap", async () => {
  const before = new Date("2026-11-02T04:59:59Z"), midnight = new Date("2026-11-02T05:00:00Z");
  const fixture = await notifyDeliveryFixture(before);
  try {
    configure(fixture, before);
    fixture.send("before-midnight", before);
    fixture.send("after-midnight", midnight);
    expect(fixture.received).toHaveLength(0);
    await fixture.notify.tick(midnight);
    expect(fixture.received.map(item => item.key)).toEqual(['before-midnight']);
    expect(fixture.store.byKey('after-midnight')?.status).toBe('folded');
  } finally { await fixture.close(); }
});

test("local receipt counts stay unchanged through midnight and both quiet-hours instances of 01:30", async () => {
  const beforeQuiet = new Date("2026-11-01T02:59:59Z");
  const fixture = await notifyDeliveryFixture(beforeQuiet);
  try {
    configure(fixture, beforeQuiet, { dailyCap: 5, quietHours: { start: "23:00", end: "08:00" } });
    expect(fixture.send("before-quiet", beforeQuiet)).toMatchObject({ status: "queued" });
    await fixture.notify.tick(beforeQuiet);
    for (const [key, utc] of [
      ["quiet-start", "2026-11-01T03:00:00Z"], ["midnight", "2026-11-01T04:00:00Z"],
      ["first-0130", "2026-11-01T05:30:00Z"], ["second-0130", "2026-11-01T06:30:00Z"],
    ] as const) {
      const now = new Date(utc);
      expect(fixture.send(key, now)).toMatchObject({ status: "folded" });
      await fixture.notify.tick(now);
      expect(fixture.received.map(delivery => delivery.key)).toEqual(["before-quiet"]);
    }
    const end = new Date("2026-11-01T13:00:00Z");
    expect(fixture.send("quiet-end", end)).toMatchObject({ status: "queued" });
    await fixture.notify.tick(end);
    expect(fixture.received.map(delivery => delivery.key)).toEqual(["before-quiet", "quiet-end"]);
    expect(fixture.list(end).items.filter(item => item.status === "folded")).toHaveLength(4);
  } finally { await fixture.close(); }
});

test("same-instance keys reserve the proactive budget once and send each admitted key once", async () => {
  const requests = fc.array(fc.record({ key: fc.integer({ min: 0, max: 7 }), responds: fc.boolean() }), { minLength: 2, maxLength: 30 });
  await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 5 }), requests, async (dailyCap, sequence) => {
    const fixture = await notifyDeliveryFixture(at);
    try {
      configure(fixture, at, { dailyCap });
      let reserved = 0;
      const expected = new Map<string, { id: string; status: "queued" | "folded"; title: string }>();
      for (const [index, request] of sequence.entries()) {
        const key = `case-${request.key}`, title = `submission-${index}`;
        const time = new Date(at.getTime() + index * 1000);
        const actual = fixture.send(key, time, { title, responds: request.responds }) as { id: string; status: string; duplicate: boolean };
        const first = expected.get(key);
        if (first) {
          expect(actual).toEqual({ id: first.id, status: first.status, duplicate: true });
          continue;
        }
        const status = request.responds || reserved < dailyCap ? "queued" : "folded";
        if (!request.responds && status === "queued") reserved++;
        expect(actual).toEqual({ id: expect.any(String), status, duplicate: false });
        expected.set(key, { id: actual.id, status, title });
      }
      expect(fixture.received).toEqual([]);
      const settle = new Date(at.getTime() + sequence.length * 1000);
      await fixture.notify.tick(settle);
      for (const [key, first] of expected) {
        const sent = first.status === "queued";
        expect(fixture.send(key, settle)).toEqual({ id: first.id, status: sent ? "sent" : "folded", duplicate: true });
      }
      await fixture.notify.tick(settle);
      const visible = fixture.list(settle).items;
      expect(visible).toHaveLength(expected.size);
      for (const first of expected.values()) {
        expect(visible.find(item => item.id === first.id)).toMatchObject({ title: first.title, attempts: first.status === "queued" ? 1 : 0 });
      }
      expect(fixture.received.map(delivery => [delivery.key, delivery.title])).toEqual(
        [...expected].filter(([, first]) => first.status === "queued").map(([key, first]) => [key, first.title]),
      );
      expect(fixture.notify.handle("status", {}, kernel, settle)).toMatchObject({ chat: { sentToday: reserved } });
    } finally { await fixture.close(); }
  }), { numRuns: 35 });
});

test.each(["disabled", "paused", "replaced version"])("a %s channel falls back to Web without another local delivery", async cause => {
  const fixture = await notifyDeliveryFixture(at);
  try {
    fixture.send("baseline", at, { responds: true });
    await fixture.notify.tick(at);
    expect(fixture.received.map(delivery => delivery.key)).toEqual(["baseline"]);
    fixture.send("queued-before-change", at, { responds: true });
    if (cause === "disabled") {
      expect(fixture.allowReceiving(false)).toMatchObject({ primary: "in_app", channels: [{ ready: true, receiving: false }] });
    } else if (cause === "paused") {
      fixture.directory.modules[0]!.status = "paused";
    } else {
      fixture.directory.modules[0]!.activeHash = "replacement";
      await fixture.notify.refresh();
    }
    await fixture.notify.tick(at);
    if (cause !== "disabled") expect(fixture.routing().channels[0]).toMatchObject({ ready: false, receiving: true });
    expect(fixture.list(at).items.find(item => item.title === "queued-before-change")).toMatchObject({ status: "sent", channel: "in_app", attempts: 1 });
    expect(fixture.received.map(delivery => delivery.key)).toEqual(["baseline"]);
  } finally { await fixture.close(); }
});

test("unknown delivery rereads the same key after restart and requires an explicit new key", async () => {
  const fixture = await notifyDeliveryFixture(at);
  const beforePoll = new Date(at.getTime() + 59_999), poll = new Date(at.getTime() + 60_000);
  try {
    fixture.held.add("original");
    const first = fixture.send("original", at, { responds: true }) as { id: string };
    await fixture.notify.tick(at);
    expect(fixture.received).toMatchObject([{ key: "original", callbackId: "transport-mounted", attemptKey: `deliver:${first.id}:1` }]);
    const originalReceipt = fixture.receipts.get("original")!;
    fixture.restart();
    await fixture.notify.tick(beforePoll);
    expect(fixture.receiptReads).toEqual([]);
    expect(fixture.send("original", beforePoll, { responds: true })).toEqual({ id: first.id, status: "queued", duplicate: true });
    await fixture.notify.tick(poll);
    expect(fixture.receiptReads).toEqual([originalReceipt.callId]);
    expect(fixture.send("original", poll, { responds: true })).toEqual({ id: first.id, status: "uncertain", duplicate: true });
    expect(fixture.notify.handle("retry", { id: first.id }, kernel, poll)).toMatchObject({ error: "conflict" });
    const later = new Date(poll.getTime() + 120_000);
    fixture.notify.result(originalReceipt, later);
    await fixture.notify.tick(later);
    expect(fixture.received.map(delivery => delivery.key)).toEqual(["original"]);
    expect(fixture.list(later).items).toMatchObject([{ id: first.id, status: "uncertain", attempts: 1 }]);

    const explicit = fixture.send("explicit-retry", later, { title: "original", responds: true }) as { id: string };
    expect(explicit).toMatchObject({ duplicate: false, status: "queued" });
    expect(explicit.id).not.toBe(first.id);
    await fixture.notify.tick(later);
    expect(fixture.send("explicit-retry", later, { responds: true })).toEqual({ id: explicit.id, status: "sent", duplicate: true });
    await fixture.notify.tick(later);
    expect(fixture.received.map(delivery => [delivery.key, delivery.attemptKey])).toEqual([
      ["original", `deliver:${first.id}:1`], ["explicit-retry", `deliver:${explicit.id}:1`],
    ]);
    expect(fixture.receiptReads).toEqual([originalReceipt.callId]);
    expect(fixture.list(later).items).toMatchObject([
      { id: explicit.id, status: "sent", channel: "transport", attempts: 1 },
      { id: first.id, status: "uncertain", channel: "transport", attempts: 1 },
    ]);
  } finally { await fixture.close(); }
});
