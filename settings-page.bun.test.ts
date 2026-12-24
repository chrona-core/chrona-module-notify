import { expect, test } from "bun:test";
import { join } from "node:path";
import { moduleManifestSchema } from "../Chrona/packages/contracts/src/steward";
import { agentContextFixture } from "../Chrona/packages/kernel/src/__testing__/agent-context.fixture";
import { installTestModuleVersion, selectTestVersion } from "../Chrona/packages/kernel/src/__testing__/module-release-test-fixture";
import { snapshotModuleMaterial, storeVersionMaterial } from "../Chrona/packages/kernel/src/modules/module-artifacts";
import { callSync, drainCalls, kernelOrigin } from "../Chrona/packages/kernel/src/modules/module-calls";
import { admitContextPrimitive } from "../Chrona/packages/kernel/src/agent/agent-context";
import { callContextTool, contextRunTools } from "../Chrona/packages/kernel/src/agent/agent-context-tools";
import { createRuns } from "../Chrona/packages/kernel/src/execution/runs";
import manifest from "../release/notify/module.json";
import { cp } from "node:fs/promises";
import type { settingsForm } from "./settings-form";
import type { Settings } from "./budget";
type SettingsView = { settings: Settings; form: ReturnType<typeof settingsForm> };

const parsed = moduleManifestSchema.parse(manifest);
test("Notify settings page validates against its real owner tools", () => {
  expect(parsed.uses).not.toContain("web.page-set");
  expect(parsed.tools.find(tool => tool.name === "settings")!.parameters.properties.action).toMatchObject({ enum: ["read", "write"] });
  for (const name of ["settings", "ui-settings", "counts"]) expect(parsed.tools.find(tool => tool.name === name)!.visibility).toEqual(["owner"]);
  expect(parsed.tools.find(tool => tool.name === "status")!.visibility).toContain("owner");
  const counts = parsed.tools.find(tool => tool.name === "counts")!;
  expect(counts.idempotent).toBe(true);
  expect(counts.sideEffects).toEqual([]);
  expect(counts.parameters).toEqual({ type: "object", properties: {}, required: [] });
  expect(counts.output).toEqual({ type: "object", properties: { queued: { type: "integer" }, failed: { type: "integer" } }, required: ["queued", "failed"], additionalProperties: false });
});
test("routed Web owner reads and saves Notify form, rejects invalid inputs, and retains owner guards", async () => {
  const f = await agentContextFixture();
  const owner = { ...kernelOrigin(f.workspaceId), caller: { kind: "owner" as const, via: null } };
  try {
    const notify = await f.ports.db.module.create({ data: { workspaceId: f.workspaceId, name: "notify", status: "paused" } });
    const material = await snapshotModuleMaterial(join(import.meta.dir, "../release"), "notify", { verifyTree: true });
    const hash = await storeVersionMaterial(join(f.ports.dataDir, "platform"), material);
    await f.ports.db.moduleVersion.create({ data: { moduleId: notify.id, hash, manifest: parsed, source: "user", status: "approved", intent: {}, report: {} } });
    await cp(join(import.meta.dir, "../release/notify"), join(f.ports.dataDir, "platform/store", hash), { recursive: true });
    await selectTestVersion(f.ports, notify.id, hash);
    const web = await f.ports.db.module.create({ data: { workspaceId: f.workspaceId, name: "web", status: "paused" } });
    const adapter = parsed.tools.find(tool => tool.name === "ui-settings")!;
    const routing = parsed.tools.find(tool => tool.name === "routing")!;
    const webManifest = moduleManifestSchema.parse({ manifestVersion: 1, version: "0.1.0", name: "web", entry: "index.ts", tests: ["test.ts"], effects: [], uses: ["notify.ui-settings", "notify.routing", "approvals.resolve"], admin: true, tools: [{ ...adapter, name: "notify-settings" }, { ...routing, name: "notify-routing" }] });
    const webHash = await installTestModuleVersion(f.ports, web, webManifest, "notify-settings-web",
      "import {chrona,on} from 'chrona'; on('tool', async t=>({result:await chrona.call({moduleId:chrona.dependencies.notify,tool:t.id==='notify-routing'?'routing':'ui-settings'},t.args)}));");
    expect((await callSync(f.ports, owner, "web.notify-routing", { primary: "in_app" })).output).toMatchObject({ primary: "in_app", approvalsAllowed: false });
    const view = (await callSync(f.ports, owner, "web.notify-settings", {})).output as SettingsView;
    expect((await callSync(f.ports, owner, "notify.status", {})).output).toMatchObject({ chat: { channel: "in_app", bound: false } });
    expect(view.form).toEqual({ "daily-cap": "5", timezone: "Asia/Shanghai", "digest-at": "09:00", "quiet-start": "23:00", "quiet-end": "08:00" });
    const form = { ...view.form, "daily-cap": " 0 ", timezone: "UTC", "digest-at": "10:30", "quiet-start": "", "quiet-end": "" };
    const saved = (await callSync(f.ports, owner, "web.notify-settings", { form })).output as SettingsView;
    expect(saved.settings).toEqual({ dailyCap: 0, timezone: "UTC", digestAt: "10:30", quietHours: null });
    for (const invalid of [{ "daily-cap": "" }, { "daily-cap": "1.5" }, { "daily-cap": "51" }, { timezone: "invalid/timezone" }, { "digest-at": "25:00" }, { "quiet-start": "22:00" }]) {
      expect((await callSync(f.ports, owner, "web.notify-settings", { form: { ...form, ...invalid } })).output).toMatchObject({ error: "invalid" });
    }
    expect((await callSync(f.ports, owner, "notify.ui-settings", {})).output).toEqual(saved);
    expect((await callSync(f.ports, owner, "notify.settings", {})).output).toEqual({ settings: saved.settings });
    const transport = await f.ports.db.module.create({ data: { workspaceId: f.workspaceId, name: 'transport', status: 'active' } });
    const transportManifest = moduleManifestSchema.parse({ manifestVersion: 1, version: "0.1.0", name: 'transport', entry: 'index.ts', tests: ['test.ts'], effects: [], uses: ['notify.channel', 'notify.approval-decision', 'module-callback.mount'], tools: [{
      name: 'deliver', description: 'Fixture delivery', visibility: ['modules'], parameters: {
        type: 'object', required: ['key', 'title', 'body'], properties: {
          ...Object.fromEntries(['key', 'title', 'body', 'format', 'link', 'recipient', 'approval', 'binding'].map(key => [key, { type: 'string' }])), scoped: { type: 'boolean' },
        },
      },
      output: { type: 'object', properties: { outcome: { const: 'accepted' }, receiptRef: { type: 'string' } }, required: ['outcome', 'receiptRef'] },
    }] });
    const transportHash = await installTestModuleVersion(f.ports, transport, transportManifest, 'notify-approval-transport',
      "import { on } from 'chrona'; on('tool', async () => ({result:{outcome:'accepted', receiptRef:'fixture'}}));");
    const channelOrigin = { ...kernelOrigin(f.workspaceId), caller: { kind: 'module' as const, module: 'transport', moduleId: transport.id, hash: transportHash } };
    const { callbackId } = (await callSync(f.ports, channelOrigin, 'module-callback.mount', { recipientId: notify.id, tool: 'deliver' })).output as { callbackId: string };
    const channel = { channel: 'transport', binding: 'fixture-account' };
    expect((await callSync(f.ports, channelOrigin, 'notify.channel', { ...channel, tool: 'deliver', callbackId, ready: true, approvalCapable: true, at: new Date().toISOString() })).output).toEqual({ ready: true });
    const { channels } = (await callSync(f.ports, owner, 'web.notify-routing', {})).output as { channels: { receiveRevision: string }[] };
    await callSync(f.ports, owner, 'web.notify-routing', { receiveChannel: channel.channel, allowReceiving: true, receiveRevision: channels[0]!.receiveRevision });
    const route = (await callSync(f.ports, owner, 'web.notify-routing', { primary: channel.channel })).output as { approvalRevision: string };
    expect(route.approvalRevision).toBeString();
    const approval = await f.ports.db.approval.create({ data: { workspaceId: f.workspaceId, action: 'modify_external', title: 'Fixture approval', detail: '', preview: '', payload: { kind: 'fixture' } } });
    const decide = (binding: string) => callSync(f.ports, channelOrigin, 'notify.approval-decision', { ...channel, binding, approval: approval.id, decision: 'deny' });
    expect((await decide(channel.binding)).output).toEqual({ status: 'forbidden' });
    const grant = (allowApprovals: boolean) => callSync(f.ports, owner, 'web.notify-routing', { allowApprovals, approvalRevision: route.approvalRevision });
    expect((await grant(true)).output).toMatchObject({ approvalsAllowed: true });
    expect((await decide('replacement-account')).output).toEqual({ status: 'forbidden' });
    expect((await grant(false)).output).toMatchObject({ approvalsAllowed: false });
    expect((await decide(channel.binding)).output).toEqual({ status: 'forbidden' });
    expect(await f.ports.db.approval.findUnique({ where: { id: approval.id } })).toMatchObject({ status: 'open' });
    expect((await grant(true)).output).toMatchObject({ approvalsAllowed: true });
    expect((await decide(channel.binding)).output).toEqual({ status: 'resolved', title: 'Fixture approval' });
    expect(await f.ports.db.approval.findUnique({ where: { id: approval.id } })).toMatchObject({ status: 'denied' });
    const origin = { ...kernelOrigin(f.workspaceId), caller: { kind: "module" as const, module: "web", moduleId: web.id, hash: webHash } };
    await callSync(f.ports, owner, 'web.notify-routing', { primary: 'in_app' });
    const register = (binding: string) => callSync(f.ports, channelOrigin, 'notify.channel', { ...channel, binding, requestAccess: true, tool: 'deliver', callbackId, ready: true, approvalCapable: true, at: new Date().toISOString() });
    const requestTitle = 'notify：允许 transport 接收通知并处理审批';
    async function waitFor<T>(read: () => Promise<T>, accepts: (value: T) => boolean): Promise<T> {
      for (let tries = 0; tries < 40; tries++) {
        await drainCalls(f.ports, f.workspaceId);
        const value = await read();
        if (accepts(value)) return value;
        await Bun.sleep(500);
      }
      throw new Error('Channel approval did not reach the expected state');
    }
    await register('new-account');
    await register('new-account');
    const openRequests = () => f.ports.db.approval.findMany({ where: { workspaceId: f.workspaceId, title: requestTitle, status: 'open' } });
    const [access] = await waitFor(openRequests, requests => requests.length === 1);
    expect(access).toBeDefined();
    expect((await decide('new-account')).output).toEqual({ status: 'forbidden' });
    await callSync(f.ports, origin, 'approvals.resolve', { approval: access!.id, decision: 'approve' });
    const readRoute = async () => (await callSync(f.ports, owner, 'web.notify-routing', {})).output as { primary: string; approvalsAllowed: boolean; channels: { receiving: boolean; receiveRevision: string }[] };
    const granted = await waitFor(readRoute, value => value.approvalsAllowed);
    expect(granted).toMatchObject({ primary: 'in_app', channels: [{ receiving: true }] });
    const second = await f.ports.db.approval.create({ data: { workspaceId: f.workspaceId, action: 'modify_external', title: 'Second approval', detail: '', preview: '', payload: { kind: 'fixture' } } });
    expect((await callSync(f.ports, channelOrigin, 'notify.approval-decision', { ...channel, binding: 'new-account', approval: second.id, decision: 'deny' })).output).toEqual({ status: 'resolved', title: second.title });
    await callSync(f.ports, owner, 'web.notify-routing', { receiveChannel: channel.channel, allowReceiving: false, receiveRevision: granted.channels[0]!.receiveRevision });
    expect(await readRoute()).toMatchObject({ approvalsAllowed: false, channels: [{ receiving: false }] });
    await register('new-account');
    await register('replacement-account');
    const [replacement] = await waitFor(openRequests, requests => requests.length === 1);
    expect(replacement?.id).not.toBe(access?.id);
    await register('latest-account');
    expect((await callSync(f.ports, owner, 'web.notify-routing', { receiveChannel: channel.channel, allowReceiving: false, receiveRevision: granted.channels[0]!.receiveRevision })).output).toMatchObject({ error: 'invalid' });
    const [latest] = await waitFor(openRequests, requests => requests.length === 1 && requests[0]!.id !== replacement!.id);
    expect(await f.ports.db.approval.findUnique({ where: { id: replacement!.id } })).toMatchObject({ status: 'withdrawn' });
    await expect(callSync(f.ports, origin, 'approvals.resolve', { approval: replacement!.id, decision: 'approve' })).rejects.toMatchObject({ code: 'conflict' });
    expect(latest?.id).not.toBe(replacement?.id);
    await callSync(f.ports, origin, 'approvals.resolve', { approval: latest!.id, decision: 'deny' });
    expect(await readRoute()).toMatchObject({ approvalsAllowed: false, channels: [{ receiving: false }] });
    expect((await decide('latest-account')).output).toEqual({ status: 'forbidden' });
    expect((await decide('replacement-account')).output).toEqual({ status: 'forbidden' });
    const chat = await f.ports.db.module.create({ data: { workspaceId: f.workspaceId, name: 'chat', status: 'active' } });
    const chatManifest = moduleManifestSchema.parse({ manifestVersion: 1, version: "0.1.0", name: 'chat', entry: 'index.ts', tests: ['test.ts'], effects: [], keepAlive: true, uses: ['notify.routing'] });
    const chatHash = await installTestModuleVersion(f.ports, chat, chatManifest, 'notify-retry-chat');
    const principal = { workspaceId: f.workspaceId, ownerId: 'owner', caller: { kind: 'module' as const, moduleId: chat.id, hash: chatHash } };
    const { contextId } = await admitContextPrimitive(f.ports, principal, 'context', { requestKey: 'notify-retry-chat' }) as { contextId: string };
    await admitContextPrimitive(f.ports, principal, 'run', { requestKey: 'notify-retry-run', contextId,
      lane: 'background', prompt: 'Request channel access again', tools: ['notify.routing'], attachments: [] });
    const run = (await createRuns(f.ports, f.workspaceId).claimNext('background'))!;
    const runTools = (await contextRunTools(f.ports, run))!;
    const invokeRouting = (args: Record<string, unknown>) => callContextTool(f.ports, runTools, 'm_notify_routing', args, { deadline: Date.now() + 5000 });
    const { result } = await invokeRouting({});
    const retryRoute = result as { channels: { name: string; receiveRevision: string }[] };
    const current = retryRoute.channels.find(item => item.name === channel.channel)!;
    expect(await invokeRouting({ retryAccess: current.name, receiveRevision: current.receiveRevision })).toMatchObject({ result: { primary: 'in_app', approvalsAllowed: false } });
    const [beforeUpgrade] = await waitFor(openRequests, requests => requests.length === 1);
    expect(beforeUpgrade!.id).not.toBe(latest!.id);
    expect((await decide('latest-account')).output).toEqual({ status: 'forbidden' });
    await installTestModuleVersion(f.ports, transport, transportManifest, 'replacement-version');
    await waitFor(openRequests, requests => requests.length === 0);
    expect(await f.ports.db.approval.findUnique({ where: { id: beforeUpgrade!.id } })).toMatchObject({ status: 'withdrawn' });
    const ownerTools = ["ui-settings", "settings", "status", "routing"];
    await f.ports.db.moduleVersion.update({ where: { moduleId_hash: { moduleId: web.id, hash: webHash } }, data: { manifest: { ...webManifest, uses: ["approvals.resolve"] } } });
    for (const tool of ownerTools) await expect(callSync(f.ports, origin, `notify.${tool}`, {})).rejects.toMatchObject({ code: "forbidden" });
    expect(await f.ports.db.moduleCall.count({ where: { method: "model" } })).toBe(0);
  } finally { await f.close(); }
}, 85000);
