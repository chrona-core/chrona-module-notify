import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { openStore } from "./store";
import { composeDigest } from "./budget";
import { createNotify, type Caller } from "./notify";
import { testDirectory } from "./test-directory";

test.each([
  ["  Gmail 重要邮件  \r\n\r\n1. ETH AI Center", "1. ETH AI Center"],
  ["Gmail 重要邮件", ""],
  ["Gmail 重要邮件已有更新\n详情", "Gmail 重要邮件已有更新\n详情"],
  ["独立正文\n详情", "独立正文\n详情"],
])("digest removes only a repeated title line: %s", (body, expected) => {
  expect(composeDigest([{ moduleTitle: "gmail", title: "Gmail 重要邮件", body }], { dayLabel: "今日" })).toEqual({ title: "今日日报", body: `gmail\n- Gmail 重要邮件：${expected}` });
});

const kernel: Caller = { kind: "kernel" };
const owner: Caller = { kind: "module", module: "transport", moduleId: "transport-id", hash: "h" };
const at = new Date("2026-11-02T04:00:00Z");
test.each([
  { name: "empty", statuses: [], queued: 0, failed: 0 },
  { name: "queued", statuses: ["queued", "queued"], queued: 2, failed: 0 },
  { name: "sending", statuses: ["sending", "sending"], queued: 2, failed: 0 },
  { name: "failed", statuses: ["failed", "failed"], queued: 0, failed: 2 },
  { name: "uncertain", statuses: ["uncertain", "uncertain"], queued: 0, failed: 2 },
  { name: "other statuses", statuses: ["sent", "folded", "suppressed"], queued: 0, failed: 0 },
  { name: "mixed", statuses: ["queued", "sending", "failed", "uncertain", "sent", "folded", "suppressed"], queued: 2, failed: 2 },
])("counts and status use the same queue semantics: $name", async ({ statuses, queued, failed }) => {
  const dir = await mkdtemp("/tmp/chrona-notify-counts-"), store = openStore(dir);
  let directoryCalls = 0;
  const notify = createNotify({ store, publicUrl: null,
    listModules: async () => { directoryCalls++; throw new Error("Directory unavailable"); },
    describeTools: async () => { throw new Error("Directory unavailable"); },
    call: async () => { throw new Error("Counts must not dispatch"); },
    status: async () => { throw new Error("Counts must not check delivery receipts"); },
  });
  try {
    for (const [i, status] of statuses.entries()) store.insert({ key: `count-${i}`, module_id: i % 2 ? "module-id" : null,
      app: null, session_id: null, approval_id: null, scoped: i % 2, level: i % 2 ? "now" : "web", web: i % 2, responds: i % 2,
      status, title: "Count", body: "Body", recipient: null, link: null, created_at: at.getTime() - i * 86_400_000,
      channel: i % 2 ? "transport" : "in_app" });
    const before = store.rows("SELECT * FROM notifications ORDER BY key");
    for (let i = 0; i < 2; i++) expect(notify.handle("counts", {}, kernel, at)).toEqual({ queued, failed });
    expect(notify.handle("status", {}, kernel, at)).toEqual({ chat: { channel: "in_app", bound: false, sentToday: 0 }, queued, failed });
    expect(directoryCalls).toBe(0);
    expect(store.rows("SELECT * FROM notifications ORDER BY key")).toEqual(before);
    expect(store.db.query("SELECT * FROM kv").all()).toEqual([]);
  } finally { store.close(); await rm(dir, { recursive: true, force: true }); }
});

test('a recovered channel access receipt authorizes approvals independently of ordinary routing', async () => {
  const dir = await mkdtemp('/tmp/notify-channel-access-'), store = openStore(dir);
  const directory = testDirectory('transport');
  directory.modules.push({ id: 'notify-id', name: 'notify', status: 'active', activeHash: 'notify-hash' });
  const requests: string[] = [];
  let approved = false;
  const deliveries: Record<string, unknown>[] = [];
  const ports = { store, publicUrl: null, listModules: async () => directory.modules, describeTools: async () => directory.tools,
    requestChannelAccess: async (key: string) => {
      requests.push(key);
      if (requests.length === 1) throw Error('Enqueue response lost');
      return { callId: 'access', status: 'waiting' };
    },
    status: async (callId: string) => approved
      ? { callId, status: 'succeeded', output: { decision: 'approved' } }
      : { callId, status: 'waiting', output: { approval: 'original-approval' } },
    call: async (_target: string, args: Record<string, unknown>) => {
      deliveries.push(args);
      return { callId: 'delivery', status: 'succeeded', output: { outcome: 'accepted', receiptRef: 'receipt' } };
    },
  };
  try {
    let notify = createNotify(ports);
    await notify.refresh();
    const channel = { channel: 'transport', binding: 'bound-account' };
    notify.handle('channel', { ...channel, tool: 'deliver', ready: true, at: at.toISOString(), approvalCapable: true, requestAccess: true }, owner, at);
    await notify.tick(at);
    expect(notify.handle('approval-access', channel, owner, at)).toEqual({ allowed: false });
    notify = createNotify(ports);
    await notify.tick(new Date(at.getTime() + 1000));
    expect(requests).toEqual([requests[0]!, requests[0]!]);
    const later = new Date(at.getTime() + 7 * 86_400_000);
    await notify.tick(later);
    expect(notify.handle('approval-access', channel, owner, later)).toEqual({ allowed: false });
    approved = true;
    await notify.tick(later);
    expect(requests).toHaveLength(2);
    expect(notify.handle('approval-access', channel, owner, at)).toEqual({ allowed: true });
    const ordinary = notify.handle('send', { key: 'ordinary', level: 'now', title: 'Ordinary', body: 'Body', responds: true }, kernel, at) as { id: string };
    notify.handle('approval', { approval: 'pending-approval', title: 'Permission', action: 'modify_external' }, kernel, at);
    await notify.tick(later);
    expect(store.byId(ordinary.id)).toMatchObject({ status: 'sent', channel: 'in_app' });
    expect(deliveries).toEqual([expect.objectContaining({ approval: 'pending-approval', binding: 'bound-account' })]);
  } finally { store.close(); await rm(dir, { recursive: true, force: true }); }
});

test("channel registration is owned, idempotent and calls only the registering module; without a ready channel notifications go to the web", async () => {
  const dir = await mkdtemp("/tmp/chrona-notify-channels-"), store = openStore(dir);
  const calls: { target: string; args: Record<string, unknown> }[] = [];
  const directory = testDirectory("transport");
  let failOnce = false;
  const ports = { store, publicUrl: null, listModules: async () => directory.modules, describeTools: async () => directory.tools, call: async (target: string, args: Record<string, unknown>) => {
    calls.push({ target, args });
    const output = failOnce ? { outcome: 'rejected', retryable: true, error: 'temporary' } : { outcome: 'accepted', receiptRef: 'receipt' };
    failOnce = false;
    return { callId: `c${calls.length}`, status: 'succeeded', output };
  }, status: async () => ({ callId: "unused", status: "pending" }) };
  let notify = createNotify(ports);
  await notify.refresh();
  const handle = (tool: string, args: Record<string, unknown>, caller: Caller = kernel) => notify.handle(tool, args, caller, at);
  const registration = { channel: "chrona_qqbot", tool: "deliver", ready: true, at: at.toISOString(), approvalCapable: true, binding: "bound-owner" };
  try {
    // An old readiness-only record is not a registration: the web takes it until the channel registers.
    store.set("channel:chrona_qqbot", JSON.stringify({ ready: true, at: at.getTime() }));
    handle("send", { key: "early", level: "now", title: "Early", body: "Body", responds: true });
    await notify.tick(at);
    expect(calls).toHaveLength(0);
    expect(store.byKey("early")).toMatchObject({ status: "sent", channel: "in_app" });
    expect(handle("channel", registration)).toEqual({ ignored: true });
    expect(handle("channel", { ...registration, tool: "other.deliver" }, owner)).toMatchObject({ error: "invalid" });
    expect(handle("channel", registration, owner)).toEqual({ ready: true });
    expect(handle("channel", registration, owner)).toEqual({ ready: true });
    expect(handle("channel", registration, { ...owner, module: "imposter", moduleId: "other" })).toMatchObject({ error: "forbidden" });
    expect(handle("channel", { ...registration, ready: false, at: "2026-01-01T00:00:00Z" }, owner)).toEqual({ ignored: true });
    const user = { kind: 'owner', via: null } as const;
    handle('send', { key: 'web-by-default', level: 'now', title: 'Default', body: 'Body', responds: true });
    await notify.tick(at);
    expect(calls).toHaveLength(0);
    expect(store.byKey('web-by-default')).toMatchObject({ channel: 'in_app', status: 'sent' });
    const channel = (handle('routing', {}, user) as { channels: { receiveRevision: string }[] }).channels[0]!;
    expect(handle('routing', { primary: 'chrona_qqbot' }, user)).toMatchObject({ error: 'invalid' });
    handle('routing', { receiveChannel: 'chrona_qqbot', allowReceiving: true, receiveRevision: channel.receiveRevision }, user);
    const route = handle('routing', { primary: 'chrona_qqbot' }, user) as { approvalRevision: string };
    expect(route).toMatchObject({ primary: 'chrona_qqbot', approvalsAllowed: false });
    const access = { channel: 'chrona_qqbot', binding: registration.binding };
    expect(handle('approval-access', access, owner)).toEqual({ allowed: false });
    expect(handle('routing', { allowApprovals: true, approvalRevision: route.approvalRevision }, user)).toMatchObject({ approvalsAllowed: true });
    expect(handle('approval-access', access, owner)).toEqual({ allowed: true });
    expect(handle('approval-access', access, { ...owner, hash: 'stale' })).toEqual({ allowed: false });
    expect(handle('approval-access', { ...access, binding: 'replacement-owner' }, owner)).toEqual({ allowed: false });
    // Durable registration and preference survive a Notify process restart.
    handle("import", { rows: JSON.stringify([{ id: "legacy", idempotencyKey: "old", title: "Old", level: "now", status: "queued", channel: "chrona_qqbot", createdAt: at.toISOString() }]) });
    notify = createNotify(ports);
    await notify.tick(at);
    expect(calls.map(call => call.target)).toEqual(["transport.deliver"]);
    expect(store.byKey("old")).toMatchObject({ status: "sent", channel: "chrona_qqbot", attempts: 1 });
    expect(handle("status", {})).toMatchObject({ chat: { channel: "chrona_qqbot", bound: true } });
    handle("channel", { ...registration, ready: false }, owner);
    expect(handle('approval-access', access, owner)).toEqual({ allowed: false });
    handle("send", { key: "unready", level: "now", title: "Wait", body: "Body", responds: true });
    await notify.tick(at);
    expect(calls).toHaveLength(1);
    expect(store.byKey("unready")).toMatchObject({ status: "sent", channel: "in_app" });
    handle('channel', registration, owner);
    failOnce = true;
    handle('send', { key: 'failed-on-original-binding', level: 'now', title: 'Original', body: 'Body', responds: true });
    await notify.tick(at);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.args).toMatchObject({ binding: registration.binding });
    const later = new Date(at.getTime() + 60_000);
    handle('channel', { ...registration, binding: 'rebound', at: later.toISOString() }, owner);
    await notify.tick(later);
    expect(calls).toHaveLength(2);
    expect(store.byKey('failed-on-original-binding')).toMatchObject({ status: 'sent', channel: 'in_app' });
  } finally { store.close(); await rm(dir, { recursive: true, force: true }); }
});
