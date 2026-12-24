import { applicationCall, chrona, ModelError, on, readItems } from "chrona";
import { storage } from "chrona/storage";
import { openStore } from "./store";
import { createNotify, type Caller, type CallResult } from "./notify";
import { activityView } from "./activity";
import { callbackReady } from "./registry";
import { tickNotify } from "./facts";

const store = openStore(storage.resource("notifications", "sqlite")());
const notify = createNotify({ store, publicUrl: process.env.CHRONA_PUBLIC_URL ?? null,
  mounted: true,
  call: (_target, args, { callbackId, key }) => applicationCall("module-callback.enqueue", { callbackId, args, key }), status: callId => chrona.callStatus(callId),
  requestChannelAccess: (key, channel) => chrona.call('approvals.request', {
    title: `允许 ${channel.module} 接收通知并处理审批`,
    detail: `允许当前绑定（${channel.binding?.slice(0, 12)}）接收 Chrona 通知，并从该账号逐项批准或拒绝 Chrona 审批。`,
  }, { mode: 'async', key, reply: true }),
  async channelAccessStatus(key) {
    try { return await chrona.callStatus({ target: 'approvals.request', key }); }
    catch (error) { if (error instanceof ModelError && error.code === 'not_found') return undefined; throw error; }
  },
  async withdrawChannelAccess(approval, reason) { await chrona.call('approvals.withdraw', { approval, reason }); },
  authorizeFollowUp: async (moduleId, key, session) => {
    const result = await applicationCall<{ allowed?: boolean }>({ moduleId, tool: 'follow-up-authorized' }, { key, session });
    return result?.allowed === true;
  },
  listModules: () => readItems(applicationCall, "modules.list", {}),
  describeTools: async () => [] });


// Deliveries run beside events; one pass at a time.
let busy = false, again = false;
async function tick() {
  if (busy) { again = true; return; }
  busy = true;
  const pass = async () => {
    again = false;
    const now = new Date();
    await tickNotify(store, notify, (target, args) => applicationCall(target, args), now);
    return again;
  };
  try {
    let rerun = await pass();
    while (rerun) rerun = await pass();
  } catch (error) { console.error(JSON.stringify({ component: "notify", event: "tick_failed", error: String(error).slice(0, 500) })); }
  finally { busy = false; }
}
on("tool", async (event: { id: string; args: Record<string, unknown>; caller?: Caller; now: string }) => {
  const caller = event.caller ?? { kind: 'kernel' as const };
  if (event.id === "receipt-status") return { result: notify.receiptStatus(event.args, caller) };
  if (event.id === "activity") return { result: await activityView((target, args) => applicationCall(target, args), event.args) };
  if (["channel", "routing", "approval-access", "approval-decision", "status"].includes(event.id) || event.id === 'send' && event.args.followUpSource !== undefined) {
    try { await notify.refresh(); }
    catch (error) {
      console.error(JSON.stringify({ component: 'notify', event: 'channel_directory_unavailable', error: String(error) }));
      return { result: { error: "unavailable", message: "Could not check current channels; try again when the module directory is available" } };
    }
  }
  const now = new Date(event.now);
  if (event.id === 'channel' && caller.kind === 'module') {
    try {
      type Mount = { moduleId: string; hash: string; tool: string; input: Record<string, unknown>; output: unknown; readOnly: boolean };
      const describe = (callbackId: unknown) => applicationCall<Mount>('module-callback.describe', { callbackId });
      const delivery = await describe(event.args.callbackId);
      const metadata = { id: caller.moduleId, name: caller.module, activeHash: caller.hash, status: 'active' };
      const own = (mount: Mount) => mount.moduleId === caller.moduleId && mount.hash === caller.hash;
      if (!own(delivery) || delivery.tool !== event.args.tool || !callbackReady({ modules: [metadata], tools: [{
        target: `${caller.module}.${delivery.tool}`, moduleId: delivery.moduleId, inputSchema: delivery.input, outputSchema: delivery.output,
      }] }, caller.moduleId, caller.module, delivery.tool)) throw new ModelError('forbidden', 'Expected the registering application’s mounted delivery callback');
      if (event.args.statusCallbackId !== undefined) {
        const status = await describe(event.args.statusCallbackId);
        if (!own(status) || !status.readOnly || status.tool === delivery.tool) throw new ModelError('forbidden', 'Expected the registering application’s mounted status callback');
      } else if (event.args.followUpCapable === true) throw new ModelError('invalid', 'Follow-up requires a mounted status callback');
    } catch (error) {
      console.error(JSON.stringify({ component: 'notify', event: 'registration_callback_invalid', moduleId: caller.moduleId, error: String(error) }));
      return { result: { error: 'forbidden', message: 'Registration requires callbacks mounted by the registering channel' } };
    }
  }
  if (event.id === 'follow-up-access') return { result: notify.followUpAccess(event.args, caller) };
  if (event.id === 'follow-up-status') {
    const { status, key, route } = notify.followUpStatus(event.args, caller);
    const empty = { receipt: null, acceptedAt: null, reply: null, coveredThrough: null };
    if (!route || !key || !['sent', 'uncertain'].includes(status)) return { result: { ...empty, status } };
    try {
      const proof = await applicationCall<typeof empty>('module-callback.invoke', { callbackId: route.statusCallbackId, args: { key } });
      const current = notify.followUpStatus(event.args, caller);
      return { result: { ...(current.route ? proof : empty), status: current.status } };
    } catch (error) {
      console.error(JSON.stringify({ component: 'notify', event: 'follow_up_status_unavailable', error: String(error) }));
      return { result: { ...empty, status } };
    }
  }
  if (event.id === 'approval-decision') {
    const access = notify.handle('approval-access', event.args, caller, now) as { allowed: boolean };
    if (!access.allowed) return { result: { status: 'forbidden' } };
    const { approval, decision } = event.args;
    if (decision !== 'approve' && decision !== 'deny') throw new ModelError('invalid', 'Invalid approval decision');
    if (typeof approval !== 'string' || !/^[a-f0-9-]{6,36}$/i.test(approval)) return { result: { status: 'missing' } };
    const pending = await readItems<{ id: string; title: string }>(applicationCall, 'approvals.list', { status: 'open' });
    const matches = pending.filter(item => item.id.startsWith(approval));
    if (matches.length !== 1) return { result: { status: matches.length ? 'ambiguous' : 'missing' } };
    await notify.refresh();
    const current = notify.handle('approval-access', event.args, caller, now) as { allowed: boolean };
    if (!current.allowed) return { result: { status: 'forbidden' } };
    const target = matches[0]!;
    await applicationCall('approvals.resolve', { approval: target.id, decision });
    return { result: { status: 'resolved', title: target.title } };
  }
  const result = notify.handle(event.id, event.args, caller, now);
  if (["send", "approval", "lifecycle", "channel", "retry"].includes(event.id) || event.id === 'routing' && event.args.retryAccess !== undefined) setTimeout(() => void tick(), 0);
  return { result };
});
on("call_result", async (event: CallResult & { target?: unknown }) => {
  if (event.target === 'approvals.request') setTimeout(() => void tick(), 0);
  else notify.result(event, new Date());
  return {};
});
setInterval(() => void tick(), 15_000);
void tick();
