import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startModule } from "chrona/testing";

async function startNotify(options: Parameters<typeof startModule>[1]) {
  const previous = process.env.CHRONA_MODULE;
  process.env.CHRONA_MODULE = join(import.meta.dir, "../release/notify");
  try { return await startModule("index.ts", options); }
  finally {
    if (previous === undefined) delete process.env.CHRONA_MODULE;
    else process.env.CHRONA_MODULE = previous;
  }
}
import { openStore } from "./test-storage";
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
  { name: "older than the recent list", statuses: [...Array(51).fill("sent"), "failed", "uncertain"], queued: 0, failed: 2 },
  { name: "mixed", statuses: ["queued", "sending", "failed", "uncertain", "sent", "folded", "suppressed"], queued: 2, failed: 2 },
])("[NOTIFY-012] counts and status use the same queue semantics: $name", async ({ statuses, queued, failed }) => {
  const dir = await mkdtemp("/tmp/chrona-notify-counts-"), store = openStore(dir);
  let directoryCalls = 0;
  const notify = createNotify({ store, publicUrl: null,
    listModules: async () => { directoryCalls++; throw new Error("Directory unavailable"); },
    enqueue: async () => { throw new Error("Counts must not dispatch"); },
    status: async () => { throw new Error("Counts must not check delivery receipts"); },
  });
  try {
    for (const [i, status] of statuses.entries()) store.insert({ key: `count-${i}`, module_id: i % 2 ? "module-id" : null,
      app: null, session_id: null, approval_id: null, scoped: i % 2, level: i % 2 ? "now" : "web", web: i % 2, responds: i % 2,
      status, title: "Count", body: "Body", recipient: null, link: null, created_at: at.getTime() - i * 86_400_000,
      channel: i % 2 ? "transport" : "in_app" });
    const before = store.rows("SELECT * FROM notifications ORDER BY key");
    const issues = notify.handle("list", { failedOnly: true, limit: 50 }, kernel, at) as { items: { status: string }[] };
    expect(issues.items.map(item => item.status)).toEqual(statuses.filter(status => status === "failed" || status === "uncertain").slice(0, 50));
    for (let i = 0; i < 2; i++) expect(notify.handle("counts", {}, kernel, at)).toEqual({ queued, failed });
    expect(notify.handle("status", {}, kernel, at)).toEqual({ chat: { channel: "in_app", bound: false, sentToday: 0 }, queued, failed });
    expect(directoryCalls).toBe(0);
    expect(store.rows("SELECT * FROM notifications ORDER BY key")).toEqual(before);
    expect(store.db.query("SELECT * FROM kv").all()).toEqual([]);
  } finally { store.close(); await rm(dir, { recursive: true, force: true }); }
});

test("[NOTIFY-022] receipt-status reads current delivery status only for the sending module", async () => {
  const dir = await mkdtemp(join(tmpdir(), "notify-receipt-status-")), store = openStore(dir);
  const unexpected = () => { throw new Error("Receipt status must not call the host"); };
  const notify = createNotify({ store, publicUrl: null, listModules: unexpected, enqueue: unexpected, status: unexpected });
  const key = "same-key";
  const args = { key, level: "web", title: "Notice", body: "Body" };
  const other: Caller = { ...owner, moduleId: "other-id" };
  const missing = { id: null, status: "missing", sentAt: null, lastError: null };
  let module: Awaited<ReturnType<typeof startModule>> | undefined;
  try {
    const { id } = notify.handle("send", args, owner, at) as { id: string };
    const { id: otherId } = notify.handle("send", args, other, at) as { id: string };
    const conflictingKey = `module:${owner.moduleId}:other-owner`;
    notify.handle("send", { ...args, key: conflictingKey, module: other.moduleId }, kernel, at);

    const changes = store.db.query("SELECT total_changes() AS changes");
    const before = changes.get();
    expect(notify.receiptStatus({ key }, owner)).toEqual({ id, status: "queued", sentAt: null, lastError: null });
    expect(notify.receiptStatus({ key }, other)).toEqual({ id: otherId, status: "queued", sentAt: null, lastError: null });
    expect(notify.receiptStatus({ key, id }, other)).toEqual(missing);
    expect(notify.receiptStatus({ key, id: "" }, owner)).toEqual(missing);
    expect(notify.receiptStatus({ key: "unknown" }, owner)).toEqual(missing);
    expect(notify.receiptStatus({ key: "other-owner" }, owner)).toEqual(missing);
    for (const caller of [kernel, { kind: "owner", via: null } as const]) {
      expect(notify.receiptStatus({ key: `module:${owner.moduleId}:${key}`, id }, caller)).toEqual(missing);
    }
    expect(changes.get()).toEqual(before);

    for (const [stored, status, sentAt, lastError] of [
      ["sending", "queued", null, null],
      ["failed", "failed", null, "Channel rejected delivery"],
      ["uncertain", "uncertain", null, "Delivery result lost"],
      ["folded", "folded", null, null],
      ["sent", "sent", at.toISOString(), null],
    ] as const) {
      store.update(id, { status: stored, sent_at: sentAt === null ? null : at.getTime(), last_error: lastError });
      const beforeStatus = changes.get();
      expect(notify.receiptStatus({ key, id }, owner)).toEqual({ id, status, sentAt, lastError });
      expect(changes.get()).toEqual(beforeStatus);
    }

    const oldData = process.env.CHRONA_DATA;
    process.env.CHRONA_DATA = dir;
    try {
      module = await startNotify({ stubs: { "modules.list": unexpected } });
    } finally {
      if (oldData === undefined) delete process.env.CHRONA_DATA;
      else process.env.CHRONA_DATA = oldData;
    }
    const routed = async (caller: Caller) => (await module!.send({
      trigger: { kind: "tool", id: "receipt-status", args: { key, id }, caller, firedAt: at.toISOString() },
      now: at.toISOString(), params: { "daily-cap": 5, timezone: "UTC", "digest-at": "09:00", "quiet-start": "", "quiet-end": "" },
    })).result?.result;
    expect(await routed(owner)).toEqual({ id, status: "sent", sentAt: at.toISOString(), lastError: null });
    expect(await routed(other)).toEqual(missing);
  } finally { await module?.stop(); store.close(); await rm(dir, { recursive: true, force: true }); }
});

test("[NOTIFY-002] generic settings offer eligible channels and preserve the saved values when input is invalid", async () => {
  const dir = await mkdtemp("/tmp/notify-settings-contract-"), store = openStore(dir);
  const directory = testDirectory("transport");
  const notify = createNotify({ store, publicUrl: null, listModules: async () => directory.modules,
    enqueue: async () => { throw new Error("Unexpected dispatch"); },
    status: async () => { throw new Error("Unexpected receipt lookup"); },
  });
  const user = { kind: "owner", via: null } as const;
  const settings = (args: Record<string, unknown>) => notify.handle("settings", args, user, at);
  const read = () => settings({ action: "read" });
  const validate = (values: unknown) => settings({ action: "validate", values });
  const route = (args: Record<string, unknown>) => notify.handle("routing", args, user, at);
  const channel = (ready: boolean) => notify.handle("channel", {
    channel: "transport", binding: "fixture", tool: "deliver", callbackId: "transport-mounted", ready, approvalCapable: true, at: at.toISOString(),
  }, owner, at);
  try {
    await notify.refresh();
    channel(true);
    const routing = (options: unknown[]) => ({ id: "routing", fields: [{ key: "primaryChannel", options }],
      banners: [{ text: "未授予渠道审批权限" }] });
    const web = { value: "in_app", label: "Web" };
    const transport = { value: "transport", label: "transport" };
    expect(read()).toMatchObject({ version: 1, values: { "daily-cap": 5, timezone: "Asia/Shanghai", primaryChannel: "in_app" },
      sections: [{ id: "delivery", title: "通知偏好" }, routing([web])],
    });
    const current = route({}) as { channels: { receiveRevision: string }[] };
    route({ receiveChannel: "transport", allowReceiving: true, receiveRevision: current.channels[0]?.receiveRevision });
    expect(read()).toMatchObject({ sections: [{ id: "delivery" }, routing([web, transport])] });
    const patch = { "daily-cap": 0, timezone: "UTC", "digest-at": "10:30" };
    expect(validate(patch)).toMatchObject({ values: patch });
    expect(settings({ action: "write", values: patch })).toMatchObject({ error: "invalid" });
    expect(store.settings().dailyCap).toBe(5);
    store.applySettings({ ...store.settings(), dailyCap: 0, timezone: "UTC", digestAt: "10:30" });
    const saved = settings({ action: "write", values: { primaryChannel: "transport" } });
    expect(saved).toMatchObject({ values: { "daily-cap": 0, timezone: "UTC", "digest-at": "10:30", primaryChannel: "transport" } });
    for (const values of [null, { "daily-cap": 51 }, { "digest-at": "25:00" }, { "daily-cap": 1, primaryChannel: "missing" }]) {
      expect(validate(values)).toMatchObject({ error: "invalid" });
      expect(read()).toEqual(saved);
    }
    channel(false);
    expect(read()).toMatchObject({ sections: [{ id: "delivery" }, routing([web])] });
  } finally { store.close(); await rm(dir, { recursive: true, force: true }); }
});

test('a recovered channel access receipt authorizes approvals independently of ordinary routing', async () => {
  const dir = await mkdtemp('/tmp/notify-channel-access-'), store = openStore(dir);
  const directory = testDirectory('transport');
  directory.modules.push({ id: 'notify-id', name: 'notify', status: 'active', activeHash: 'notify-hash' });
  const requests: string[] = [];
  let approved = false;
  const deliveries: Record<string, unknown>[] = [];
  const ports = { store, publicUrl: null, listModules: async () => directory.modules,
    requestChannelAccess: async (key: string) => {
      requests.push(key);
      if (requests.length === 1) throw Error('Enqueue response lost');
      return { callId: 'access', status: 'waiting' };
    },
    status: async (callId: string) => approved
      ? { callId, status: 'succeeded', output: { decision: 'approved' } }
      : { callId, status: 'waiting', output: { approval: 'original-approval' } },
    enqueue: async (_callbackId: string, args: Record<string, unknown>) => {
      deliveries.push(args);
      return { callId: 'delivery', status: 'succeeded', output: { outcome: 'accepted', receiptRef: 'receipt' } };
    },
  };
  try {
    let notify = createNotify(ports);
    await notify.refresh();
    const channel = { channel: 'transport', binding: 'bound-account' };
    notify.handle('channel', { ...channel, tool: 'deliver', callbackId: 'transport-mounted', ready: true, at: at.toISOString(), approvalCapable: true, requestAccess: true }, owner, at);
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

test("[NOTIFY-015] ambiguous or missing approval references and a revoked channel never resolve a decision", async () => {
  const data = await mkdtemp(join(tmpdir(), "notify-approval-decision-"));
  const directory = testDirectory("transport");
  const first = { id: "abc12300-0000-4000-8000-000000000001", title: "First approval" };
  const second = { id: "abc12300-0000-4000-8000-000000000002", title: "Second approval" };
  const approvals = [first, second];
  const resolved: unknown[] = [];
  let pauseAfterLookup = false;
  const oldData = process.env.CHRONA_DATA;
  process.env.CHRONA_DATA = data;
  let module: Awaited<ReturnType<typeof startModule>> | undefined;
  try {
    try {
      module = await startNotify({ stubs: {
        "modules.list": () => ({ items: directory.modules, nextCursor: null }),
        "module-callback.describe": () => ({ moduleId: owner.moduleId, hash: owner.hash, ...directory.delivery }),
        "activity.facts": () => ({ revision: "test", facts: [] }),
        "activity.withdrawals": () => ({ withdrawn: [] }),
        "approvals.list": args => {
          expect(args).toMatchObject({ status: "open" });
          if (pauseAfterLookup) directory.modules[0]!.status = "paused";
          return { items: approvals, nextCursor: null };
        },
        "approvals.resolve": args => { resolved.push(args); return {}; },
      } });
    } finally {
      if (oldData === undefined) delete process.env.CHRONA_DATA;
      else process.env.CHRONA_DATA = oldData;
    }
    const now = new Date().toISOString();
    const user = { kind: "owner", via: null };
    const tool = async (id: string, args: Record<string, unknown>, caller: unknown = user) =>
      (await module!.send({ trigger: { kind: "tool", id, firedAt: now, args, caller }, now, params: { "daily-cap": 5, timezone: "UTC", "digest-at": "09:00", "quiet-start": "", "quiet-end": "" } })).result?.result;
    const channel = { channel: "transport", binding: "bound-account" };
    expect(await tool("channel", { ...channel, tool: "deliver", callbackId: "mounted-delivery", ready: true, approvalCapable: true, at: now }, owner)).toEqual({ ready: true });
    const { channels } = await tool("routing", {}) as { channels: { receiveRevision: string }[] };
    await tool("routing", { receiveChannel: channel.channel, allowReceiving: true, receiveRevision: channels[0]!.receiveRevision });
    const route = await tool("routing", { primary: channel.channel }) as { approvalRevision: string };
    expect(await tool("routing", { allowApprovals: true, approvalRevision: route.approvalRevision })).toMatchObject({ approvalsAllowed: true });
    const decide = (approval: string) => tool("approval-decision", { ...channel, approval, decision: "deny" }, owner);
    expect(await decide("bad")).toEqual({ status: "missing" });
    expect(await decide("def456")).toEqual({ status: "missing" });
    expect(await decide("abc123")).toEqual({ status: "ambiguous" });
    pauseAfterLookup = true;
    expect(await decide(first.id)).toEqual({ status: "forbidden" });
    expect(resolved).toEqual([]);
    pauseAfterLookup = false;
    directory.modules[0]!.status = "active";
    expect(await decide(first.id)).toEqual({ status: "resolved", title: first.title });
    expect(resolved).toEqual([{ approval: first.id, decision: "deny" }]);
  } finally { await module?.stop(); await rm(data, { recursive: true, force: true }); }
});

test.each(['per-channel', 'global'])('preserves %s approval access across channel upgrades', async legacy => {
  const dir = await mkdtemp('/tmp/notify-channel-upgrade-'), store = openStore(dir);
  const directory = testDirectory('transport');
  const module = directory.modules[0]!;
  directory.modules.push({ id: 'notify-id', name: 'notify', status: 'active', activeHash: 'notify-hash' });
  const requests: string[] = [];
  const notify = createNotify({ store, publicUrl: null, listModules: async () => directory.modules,
    requestChannelAccess: async key => {
      requests.push(key);
      return { callId: 'access', status: 'succeeded', output: { decision: 'approved' } };
    },
    enqueue: async () => { throw new Error('Unexpected delivery'); },
    status: async () => { throw new Error('Unexpected receipt lookup'); },
  });
  const channel = { channel: 'transport', binding: 'bound-account' };
  const user = { kind: 'owner', via: null } as const;
  const routing = () => notify.handle('routing', {}, user, at) as { approvalsAllowed: boolean; channels: { receiveRevision: string }[] };
  const register = (caller: Caller, binding = channel.binding) =>
    notify.handle('channel', { ...channel, binding, tool: 'deliver', callbackId: 'transport-mounted', ready: true, at: at.toISOString(), approvalCapable: true, requestAccess: true }, caller, at);
  const access = (caller: Caller, binding = channel.binding) => notify.handle('approval-access', { ...channel, binding }, caller, at);
  try {
    await notify.refresh();
    expect(register(owner)).toEqual({ ready: true });
    const { receiveRevision } = routing().channels[0]!;
    store.set('receiving:transport', JSON.stringify({ moduleId: owner.moduleId, binding: channel.binding, revision: 'receiving' }));
    if (legacy === 'global') store.set('approval-channel', JSON.stringify([owner.moduleId, owner.hash, receiveRevision]));
    else store.set('approval-channel:transport', JSON.stringify([owner.moduleId, owner.hash, channel.binding, 'receiving']));
    expect(access(owner)).toEqual({ allowed: true });

    const upgraded = { ...owner, hash: 'upgraded' };
    module.activeHash = upgraded.hash;
    await notify.refresh();
    expect(access(owner)).toEqual({ allowed: false });
    expect(register(upgraded)).toEqual({ ready: true });
    await notify.tick(at);
    expect(access(upgraded)).toEqual({ allowed: true });
    expect(access(owner)).toEqual({ allowed: false });
    expect(requests).toHaveLength(0);

    const replacement = 'replacement-account';
    expect(register(upgraded, replacement)).toEqual({ ready: true });
    expect(access(upgraded, replacement)).toEqual({ allowed: false });
    await notify.tick(at);
    expect(requests).toHaveLength(1);
    expect(access(upgraded, replacement)).toEqual({ allowed: true });

    notify.handle('routing', { receiveChannel: channel.channel, allowReceiving: false, receiveRevision: routing().channels[0]!.receiveRevision }, user, at);
    const next = { ...owner, hash: 'next' };
    module.activeHash = next.hash;
    await notify.refresh();
    expect(register(next, replacement)).toEqual({ ready: true });
    await notify.tick(at);
    expect(access(next, replacement)).toEqual({ allowed: false });
    expect(requests).toHaveLength(1);
  } finally { store.close(); await rm(dir, { recursive: true, force: true }); }
});

test("channel registration is owned, idempotent and calls only the registering module; without a ready channel notifications go to the web", async () => {
  const dir = await mkdtemp("/tmp/chrona-notify-channels-"), store = openStore(dir);
  const calls: { callbackId: string; args: Record<string, unknown> }[] = [];
  const directory = testDirectory("transport");
  let failOnce = false;
  const ports = { store, publicUrl: null, listModules: async () => directory.modules, enqueue: async (callbackId: string, args: Record<string, unknown>) => {
    calls.push({ callbackId, args });
    const output = failOnce ? { outcome: 'rejected', retryable: true, error: 'temporary' } : { outcome: 'accepted', receiptRef: 'receipt' };
    failOnce = false;
    return { callId: `c${calls.length}`, status: 'succeeded', output };
  }, status: async () => ({ callId: "unused", status: "pending" }) };
  let notify = createNotify(ports);
  await notify.refresh();
  const handle = (tool: string, args: Record<string, unknown>, caller: Caller = kernel) => notify.handle(tool, args, caller, at);
  const registration = { channel: "chrona_qqbot", tool: "deliver", callbackId: "transport-mounted", ready: true, at: at.toISOString(), approvalCapable: true, binding: "bound-owner" };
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
    expect(calls.map(call => call.callbackId)).toEqual(["transport-mounted"]);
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
