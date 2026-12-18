import { composeDigest, deliveryStatus, foldedBeforeDigest, isDigestDue, localDayKey, RESPONSE_KEY_PREFIX, retryDelayMs, notificationRoute, routeNotification, validSettings, type DeliveryOutcome, type Level, type Settings } from "./budget";
import type { Format, Row, Store } from "./store";
import { createHash, randomUUID } from "node:crypto";
import { callbackReady, type Directory, type ModuleIdentity, type Callback } from "./registry";
import { approvalNoticeBody } from "./approval";
import { lifecycleNotice } from "./lifecycle";
import { parseSettingsForm, settingsForm } from "./settings-form";

// Built-in modules run standalone: these mirror Chrona's contract (caller, call replies).
export type Caller = { kind: "module"; module: string; moduleId: string; hash: string } | { kind: "owner"; via: string | null } | { kind: "kernel" };
type CallReply = { callId: string; status: string; output?: unknown; error?: string };
export type CallResult = { callId: string; status: "succeeded" | "failed" | "unknown"; output?: unknown; error?: string };
type Ports = {
  store: Store; publicUrl: string | null;
  listModules(): Promise<ModuleIdentity[]>;
  mounted?: true;
  describeTools(): Promise<Callback[]>;
  call(target: string, args: Record<string, unknown>, options: { mode: "async"; key: string; reply: boolean; expectedTarget: { moduleId: string; hash?: string }; callbackId?: string }): Promise<CallReply>;
  status(callId: string): Promise<CallReply>;
  authorizeFollowUp?(moduleId: string, key: string, session: string): Promise<boolean>;
  requestChannelAccess?(key: string, channel: RegisteredChannel): Promise<CallReply>;
  channelAccessStatus?(key: string): Promise<CallReply | undefined>;
  withdrawChannelAccess?(approval: string, reason: string): Promise<void>;
};
type Args = Record<string, unknown>;
type ImportedArgs = Args & { idempotencyKey: string; title: string };
type Channel = { callbackId?: string; statusCallbackId?: string; module: string; moduleId: string; tool: string; ready: boolean; at: number; revision: string; approvalCapable?: boolean; requestAccess?: boolean; followUpCapable?: boolean; binding?: string; hash?: string; invalid?: boolean };
type RegisteredChannel = Channel & { name: string };
type Attempt = RegisteredChannel & { includeApproval?: boolean };
type FollowUpRoute = RegisteredChannel & { hours: number; receiving: string };
type PendingChannelAccess = { key: string; version: string; requestKey?: string; expiresAt?: string; callId?: string };
const text = (value: unknown) => typeof value === "string" && value.length ? value : null;
const iso = (ms: number | null) => ms === null ? null : new Date(ms).toISOString();
const DAY = 86_400_000;
// Only omission defaults to text; explicit unknown formats never downgrade.
function formatOf(value: unknown): Format | null {
  return value === undefined ? "text" : value === "text" || value === "markdown" ? value : null;
}
function formatError(args: Args) {
  const format = formatOf(args.format);
  if (!format) return { error: "invalid", message: "format must be text or markdown" };
  if (String(args.body ?? "").length > 4000 || String(args.title ?? "").length > 200)
    return { error: "invalid", message: "Notification exceeds storage limit (body 4000, title 200 UTF-16 code units); send a complete shorter message" };
  return null;
}

function validOutcome(value: unknown): value is DeliveryOutcome {
  if (!value || typeof value !== "object") return false;
  const output = value as Record<string, unknown>;
  switch (output.outcome) {
    case "accepted": return output.receiptRef === null || typeof output.receiptRef === "string";
    case "rejected": return typeof output.retryable === "boolean" && typeof output.error === "string";
    case "uncertain": return typeof output.error === "string";
    default: return false;
  }
}

class NotifyRuntime {
  private readonly store: Store;
  private readonly base: string;
  private readonly callPort: Ports["call"];
  private readonly statusPort: Ports["status"];
  private readonly authorizeFollowUp: Ports['authorizeFollowUp'];
  private readonly requestChannelAccess: Ports['requestChannelAccess'];
  private readonly channelAccessStatus: Ports['channelAccessStatus'];
  private readonly withdrawChannelAccess: Ports['withdrawChannelAccess'];
  private readonly listModules: Ports["listModules"];
  private readonly describeTools: Ports["describeTools"];
  private readonly mounted: boolean;
  private fingerprint: string | null = null;
  private directory: Directory = { modules: [], tools: [] };
  constructor({ store, publicUrl, call, mounted, status, listModules, describeTools, authorizeFollowUp, requestChannelAccess, channelAccessStatus, withdrawChannelAccess }: Ports) {
    this.mounted = mounted === true;
    this.store = store;
    this.base = (publicUrl ?? "").replace(/\/$/, "");
    this.callPort = call;
    this.statusPort = status;
    this.authorizeFollowUp = authorizeFollowUp;
    this.requestChannelAccess = requestChannelAccess;
    this.channelAccessStatus = channelAccessStatus;
    this.withdrawChannelAccess = withdrawChannelAccess;
    this.listModules = listModules;
    this.describeTools = describeTools;
  }
  async refresh(force = true) {
    const modules = await this.listModules();
    if (!Array.isArray(modules)) throw new Error("Module directory unavailable");
    const fingerprint = JSON.stringify(modules.map(module => JSON.stringify([module.id, module.status, module.activeHash])).sort());
    const tools = this.mounted ? [] : !force && fingerprint === this.fingerprint ? this.directory.tools : await this.describeTools();
    if (!Array.isArray(tools)) throw new Error("Module directory unavailable");
    const directory = { modules, tools };
    this.directory = directory;
    this.fingerprint = fingerprint;
    // Only a successful complete directory proves deletion. A paused owner keeps its registration.
    for (const channel of this.channels()) {
      const owner = directory.modules.find(module => module.id === channel.moduleId && module.name === channel.module);
      if (!owner) this.store.db.run("DELETE FROM kv WHERE key = ?", [`channel:${channel.name}`]);
      else if (!this.mounted && owner.status === "active" && !callbackReady(directory, channel.moduleId, channel.module, channel.tool))
        this.store.set(`channel:${channel.name}`, JSON.stringify({ ...channel, invalid: true }));
    }
  }
  private usable(channel: Channel) {
    if (channel.invalid || !channel.ready) return false;
    if (!this.mounted) return callbackReady(this.directory, channel.moduleId, channel.module, channel.tool);
    return !!channel.callbackId && this.directory.modules.some(module => module.id === channel.moduleId &&
      module.name === channel.module && module.status === "active" && module.activeHash === channel.hash);
  }
  /** Old readiness-only records are not registrations: wait for their owner to register again. */
  private channels() {
    return (this.store.db.query("SELECT key, value FROM kv WHERE key LIKE 'channel:%' ORDER BY key").all() as { key: string; value: string }[])
      .map(row => {
        const { module, moduleId, tool, ready, at, revision, invalid, approvalCapable, requestAccess, followUpCapable, binding, hash, callbackId, statusCallbackId } = JSON.parse(row.value) as Channel;
        return { name: row.key.slice(8), module, moduleId, tool, ready, at, revision, invalid, approvalCapable, requestAccess, followUpCapable, binding, hash, callbackId, statusCallbackId };
      })
      .filter(channel => channel.module && channel.moduleId && channel.tool);
  }
  private receiving(channel: Pick<RegisteredChannel, 'name' | 'moduleId' | 'binding'>): string | undefined {
    const stored = this.store.get(`receiving:${channel.name}`);
    if (!stored) return;
    const grant = JSON.parse(stored) as { moduleId: string; binding?: string; revision: string } | null;
    if (grant?.moduleId === channel.moduleId && grant.binding === channel.binding) return grant.revision;
  }
  private followUpReady(channel: RegisteredChannel) {
    return channel.followUpCapable && channel.binding && this.receiving(channel) && this.usable(channel) && this.directory.modules.some(module =>
      module.id === channel.moduleId && module.activeHash === channel.hash) && (this.mounted ? !!channel.statusCallbackId : this.directory.tools.some(tool =>
      tool.moduleId === channel.moduleId && (tool.label ?? tool.target) === `${channel.module}.follow-up-status`));
  }
  private primaryChannel(channels: RegisteredChannel[]) {
    const saved = this.store.get('primary-channel');
    if (!saved) return undefined;
    const selected = JSON.parse(saved) as Pick<RegisteredChannel, 'name' | 'moduleId' | 'binding'> | null;
    return selected ? channels.find(channel => channel.name === selected.name && channel.moduleId === selected.moduleId && channel.binding === selected.binding && this.receiving(channel)) : undefined;
  }
  private channelFor(row: Row) {
    const channels = this.channels().filter(channel => this.usable(channel));
    const followUp = this.store.get(`follow-up:${row.id}`);
    if (followUp) {
      const route = JSON.parse(followUp) as FollowUpRoute;
      return channels.find(channel => channel.name === route.name && channel.moduleId === route.moduleId && channel.revision === route.revision && channel.hash === route.hash && this.receiving(channel) === route.receiving && this.followUpReady(channel));
    }
    if (row.channel !== 'in_app') {
      const attempted = row.attempts ? this.store.get(`attempt:${row.id}:${row.attempts}`) : null;
      const previous = attempted ? JSON.parse(attempted) as Attempt : null;
      return channels.find(channel => channel.name === row.channel && (row.approval_id ? this.approvalAllowed(channel) : row.responds && row.recipient || this.receiving(channel)) && (!previous ||
        channel.moduleId === previous.moduleId && channel.binding === previous.binding));
    }
    if (row.recipient && row.responds && row.module_id) return channels.find(channel => channel.moduleId === row.module_id);
    if (row.approval_id) return channels.find(channel => this.approvalAllowed(channel));
    return this.primaryChannel(channels);
  }
  private routing(args: Args) {
    if ([args.primary, args.allowApprovals, args.receiveChannel, args.retryAccess].filter(value => value !== undefined).length > 1) return { error: 'invalid', message: 'Save one routing change at a time' };
    const channels = this.channels();
    if (args.retryAccess !== undefined) {
      const channel = channels.find(entry => entry.name === args.retryAccess && entry.revision === args.receiveRevision && entry.requestAccess && this.usable(entry));
      if (!channel) return { error: 'invalid', message: 'Select a current channel to request access again' };
      this.store.set(this.channelAccessKey(channel), 'null');
    }
    if (args.receiveChannel !== undefined) {
      const channel = channels.find(entry => entry.name === args.receiveChannel);
      if (!channel || typeof args.allowReceiving !== 'boolean' || channel.revision !== args.receiveRevision || args.allowReceiving && !this.usable(channel)) {
        return { error: 'invalid', message: 'Select a current channel to change receiving permission' };
      }
      this.store.db.transaction(() => {
        if (args.allowReceiving) {
          if (!this.receiving(channel)) this.store.set(`receiving:${channel.name}`, JSON.stringify({ moduleId: channel.moduleId, binding: channel.binding, revision: randomUUID() }));
        } else {
          if (this.primaryChannel(channels)?.name === channel.name) {
            this.store.set('primary-channel', 'null');
          }
          if (this.store.get('approval-channel') === JSON.stringify([channel.moduleId, channel.hash, channel.revision])) this.store.set('approval-channel', 'null');
          this.store.set(`receiving:${channel.name}`, 'null');
          this.store.set(`approval-channel:${channel.name}`, 'null');
          if (channel.requestAccess) this.store.set(this.channelAccessKey(channel), 'done');
        }
      })();
    }
    if (args.primary !== undefined) {
      const target = channels.find(channel => channel.name === args.primary && this.receiving(channel) && this.usable(channel));
      if (args.primary !== 'in_app' && !target) return { error: 'invalid', message: 'Select Web or a ready registered notification channel' };
      this.store.set('primary-channel', target ? JSON.stringify({ name: target.name, moduleId: target.moduleId, binding: target.binding }) : 'null');
    }
    if (args.allowApprovals !== undefined) {
      if (typeof args.allowApprovals !== 'boolean') return { error: 'invalid', message: 'Approval access must be enabled or disabled' };
      const channel = channels.find(entry => entry.revision === args.approvalRevision && entry.approvalCapable && entry.hash && entry.binding && this.usable(entry));
      const receiving = channel && this.receiving(channel);
      if (!channel || !receiving || args.allowApprovals && channel.requestAccess) return { error: 'invalid', message: 'Select a current channel that accepts manual approval settings' };
      this.store.db.transaction(() => {
        if (this.store.get('approval-channel') === JSON.stringify([channel.moduleId, channel.hash, channel.revision])) this.store.set('approval-channel', 'null');
        this.store.set(`approval-channel:${channel.name}`, args.allowApprovals ? JSON.stringify([channel.moduleId, channel.binding, receiving]) : 'null');
        if (!args.allowApprovals && channel.requestAccess) this.store.set(this.channelAccessKey(channel), 'done');
      })();
    }
    const primary = this.primaryChannel(channels);
    const authorized = channels.find(channel => this.approvalAllowed(channel));
    const configurable = primary?.approvalCapable && !primary.requestAccess && primary.binding && this.usable(primary) ? primary : undefined;
    return { primary: primary?.name ?? 'in_app', channels: channels.map(channel => ({ name: channel.name, moduleId: channel.moduleId, ready: this.usable(channel), receiving: !!this.receiving(channel), receiveRevision: channel.revision })),
      approvalRevision: (authorized ?? configurable)?.revision ?? null, approvalsAllowed: !!authorized };
  }
  private approvalAllowed(channel: RegisteredChannel) {
    const current = this.channels().find(entry => entry.name === channel.name);
    if (!current?.approvalCapable || !current.binding || current.binding !== channel.binding || current.hash !== channel.hash ||
      current.moduleId !== channel.moduleId || !this.usable(current) || !this.directory.modules.some(module => module.id === current.moduleId && module.activeHash === current.hash)) return false;
    const receiving = this.receiving(current);
    if (!receiving) return false;
    const grant: unknown = JSON.parse(this.store.get(`approval-channel:${current.name}`) ?? 'null');
    // Older per-channel grants included the issuing version between the module ID and binding.
    return (Array.isArray(grant) && grant[0] === current.moduleId &&
      (grant.length === 3 || grant.length === 4) && grant.at(-2) === current.binding && grant.at(-1) === receiving) ||
      this.store.get('approval-channel') === JSON.stringify([current.moduleId, current.hash, current.revision]);
  }
  private approvalAccess(args: Args, caller: Caller) {
    const channel = this.channels().find(entry => entry.name === args.channel);
    return { allowed: Boolean(channel && caller.kind === 'module' && channel.name === args.channel && channel.moduleId === caller.moduleId && channel.hash === caller.hash && channel.binding === args.binding && this.approvalAllowed(channel)) };
  }
  private view(row: Row) {
    return { id: row.id, moduleId: row.module_id, sessionId: row.session_id, level: row.level, channel: row.channel, status: row.status === "sending" ? "queued" : row.status,
      title: row.title, body: row.body, format: row.format, link: row.link, attempts: row.attempts, lastError: row.last_error, createdAt: iso(row.created_at)!, sentAt: iso(row.sent_at), feedback: row.feedback };
  }
  private sentToday(now: Date, settings: Settings, includeQueued = true) {
    const day = localDayKey(now, settings.timezone);
    return this.store.rows("SELECT * FROM notifications WHERE level = 'now' AND responds = 0 AND key NOT LIKE 'digest:%' AND (sent_at >= ? OR status IN ('queued', 'sending'))", now.getTime() - 2 * DAY)
      .filter(row => row.status === 'sending' || (includeQueued || row.status !== 'queued') &&
        localDayKey(new Date(row.sent_at ?? row.created_at), settings.timezone) === day).length;
  }
  private sendKey(args: Args, caller: Caller) { return caller.kind === "module" ? `module:${caller.moduleId}:${String(args.key)}` : String(args.key); }
  receiptStatus(args: Args, caller: Caller) {
    const row = caller.kind === "module" ? this.store.byKey(this.sendKey(args, caller)) : null;
    if (!row || caller.kind !== "module" || row.module_id !== caller.moduleId || (args.id !== undefined && args.id !== row.id)) {
      return { id: null, status: "missing", sentAt: null, lastError: null };
    }
    const { id, status, sentAt, lastError } = this.view(row);
    return { id, status, sentAt, lastError };
  }
  private sender(caller: Caller, args: Args) {
    const trusted = caller.kind === "kernel";
    return { trusted, moduleId: caller.kind === "module" ? caller.moduleId : trusted ? text(args.module) : null,
      app: caller.kind === "module" ? caller.module : trusted ? text(args.app) : null };
  }
  private requestedLevel(args: Args, moduleId: string | null, responds: boolean, settings: Settings, now: Date) {
    const negative = moduleId ? (this.store.db.query("SELECT COUNT(*) AS n FROM notifications WHERE module_id = ? AND feedback = 'not_useful' AND created_at >= ?").get(moduleId, now.getTime() - 30 * DAY) as { n: number }).n : 0;
    const requested = args.level as Level;
    const level: Level = !responds && negative >= 2 && requested === "now" ? "digest" : requested;
    return { requested, ...notificationRoute(level, { ...settings, now, urgent: args.urgent === true, sentToday: this.sentToday(now, settings), responds }) };
  }
  private send(args: Args, caller: Caller, now: Date) {
    const invalid = formatError(args);
    if (invalid) return invalid;
    // A module's keys are its own: another module cannot pre-empt or suppress them.
    const key = this.sendKey(args, caller), existing = this.store.byKey(key);
    if (existing) return { id: existing.id, status: this.view(existing).status, duplicate: true };
    const { trusted, moduleId, app } = this.sender(caller, args), responds = args.responds === true || key.startsWith(RESPONSE_KEY_PREFIX);
    const settings = this.store.settings(), { requested, route, reason } = this.requestedLevel(args, moduleId, responds, settings, now), session = text(args.session);
    const followUp = args.followUpSource !== undefined;
    const hours = Number(args.followUpHours);
    const mind = followUp && caller.kind === 'module' && this.directory.modules.some(entry =>
      entry.name === 'mind' && entry.id === caller.moduleId && entry.status === 'active' && entry.activeHash === caller.hash);
    const link = trusted && typeof args.approval === 'string' ? `/today?approval=${encodeURIComponent(args.approval)}`
      : trusted && typeof args.run === 'string' ? '/chat?' + new URLSearchParams({ noticeRun: args.run,
        ...(typeof args.questionId === 'string' && { question: args.questionId }) })
      : session ? app === 'chat' ? `/chat?conversation=${encodeURIComponent(session)}` : '/chat'
      : moduleId ? `/modules/${encodeURIComponent(moduleId)}` : null;
    const target = followUp && Number.isInteger(hours) && hours >= 1 && hours <= 168 && mind && session && !responds && args.urgent !== true && args.level === 'now' && route === 'send' && this.channels().find(channel =>
      channel.moduleId === args.followUpSource && this.followUpReady(channel));
    if (followUp && route !== 'send') return { error: 'unavailable', reason: reason ?? 'web-only', message: 'Notification preferences defer this follow-up' };
    if (followUp && !target) return { error: 'unavailable', reason: 'channel-unavailable', message: 'The original conversation channel cannot receive follow-ups' };
    const row = this.store.db.transaction(() => {
      const inserted = this.store.insert({ key, module_id: moduleId, app, session_id: session, approval_id: trusted ? text(args.approval) : null, scoped: args.scoped === true ? 1 : 0,
        level: requested, web: route === "web" ? 1 : 0, responds: responds ? 1 : 0, status: route === "fold" ? "folded" : "queued",
        title: String(args.title), body: String(args.body), format: formatOf(args.format)!, recipient: text(args.recipient),
        link: link ? this.base + link : null, created_at: now.getTime() });
      // Subject module_id and key prefixes do not establish who originated a notice.
      this.store.set(`source:${inserted.id}`, caller.kind === "module" ? "module" : "kernel");
      if (target) this.store.set(`follow-up:${inserted.id}`, JSON.stringify({ ...target, hours, receiving: this.receiving(target)! } satisfies FollowUpRoute));
      return inserted;
    })();
    return { id: row.id, status: this.view(row).status, duplicate: false };
  }
  private finish(row: Row, outcome: DeliveryOutcome, attempts: number, now: Date) {
    const next = deliveryStatus(outcome, attempts);
    this.store.db.transaction(() => {
      this.store.update(row.id, { status: next, call_id: null, sent_at: outcome.outcome === "accepted" ? now.getTime() : null, receipt_ref: outcome.outcome === "accepted" ? outcome.receiptRef : null,
        last_error: outcome.outcome === "accepted" ? null : outcome.error.slice(0, 500), next_attempt_at: next === "queued" ? now.getTime() + retryDelayMs(attempts) : null });
      // A withdrawal cannot edit an in-flight body. A confirmed rejection makes rebuilding safe.
      if (outcome.outcome === "rejected" && this.store.get(`source:${row.id}`)?.startsWith("digest:")) this.recomposeDigest(row.id);
    })();
  }
  private async dispatch(row: Row, attempts: number, now: Date) {
    const saved = this.store.get(`attempt:${row.id}:${attempts}`);
    const channel = saved ? JSON.parse(saved) as Attempt : null;
    const current = channel && this.channels().find(item => item.name === channel.name);
    // Recovery must never choose a new target after an enqueue receipt was lost.
    if (!channel || !this.usable(channel) || this.mounted && (!current?.ready || current.revision !== channel.revision)) {
      this.finish(row, { outcome: "uncertain", error: "Original delivery target is unavailable or changed; verify its receipt" }, attempts, now);
      return;
    }
    if (row.approval_id && (channel.includeApproval === undefined || channel.includeApproval && !this.approvalAllowed(channel))) {
      this.finish(row, { outcome: 'uncertain', error: 'Original approval delivery requires its existing receipt' }, attempts, now);
      return;
    }
    const followUp = this.store.get(`follow-up:${row.id}`);
    if (followUp && !this.channelFor(row)) {
      this.finish(row, { outcome: "uncertain", error: "Original follow-up route changed; verify its receipt" }, attempts, now);
      return;
    }
    const args: Args = { key: row.key, title: row.title, body: row.body, format: row.format, ...(row.link ? { link: row.link } : {}), ...(row.recipient ? { recipient: row.recipient } : {}),
      ...(channel.binding ? { binding: channel.binding } : {}),
      ...(followUp ? { followUpKey: this.followUpKey(row), followUpSession: row.session_id, followUpHours: (JSON.parse(followUp) as FollowUpRoute).hours } : {}),
      ...(row.approval_id && channel.includeApproval ? { approval: row.approval_id, scoped: row.scoped === 1 } : {}) };
    try {
      // Async with the attempt in the key: a repeat after a crash returns the same call instead of sending twice.
      const reply = await this.callPort(`${channel.module}.${channel.tool}`, args, { callbackId: channel.callbackId, mode: "async", key: `deliver:${row.id}:${attempts}`, reply: true, expectedTarget: { moduleId: channel.moduleId, ...(followUp || channel.includeApproval ? { hash: channel.hash } : {}) } });
      this.store.update(row.id, { call_id: reply.callId });
      if (["succeeded", "failed", "unknown"].includes(reply.status)) this.result({ ...reply, status: reply.status as CallResult["status"] }, now);
    } catch (error) {
      this.finish(this.store.byId(row.id)!, { outcome: "uncertain", error: `Delivery enqueue receipt unknown; verify before resending: ${error instanceof Error ? error.message : String(error)}` }, attempts, now);
    }
  }
  private digestBlocked(row: Row, settings: Settings, now: Date) {
    return row.key.startsWith("digest:") && routeNotification("now", { ...settings, dailyCap: 1, sentToday: 0, now, urgent: false }) !== "send";
  }
  private deliverInApp(row: Row, attempts: number, now: Date) {
    this.store.update(row.id, { channel: "in_app", status: "sent", attempts, sent_at: now.getTime(), receipt_ref: `in_app:${row.key}`, last_error: null, next_attempt_at: null });
  }
  private deliverable(row: Row, kernelFactsReady: boolean): boolean {
    if (kernelFactsReady) return true;
    const source = this.store.get(`source:${row.id}`);
    // A digest's marker describes its saved body, including while its call is in flight.
    return source === "module" || source === "digest:module";
  }
  private async deliverDue(now: Date, kernelFactsReady: boolean) {
    const settings = this.store.settings();
    const due = this.store.rows("SELECT * FROM notifications WHERE status = 'queued' AND next_attempt_at <= ? ORDER BY created_at, id", now.getTime())
      .filter(row => this.deliverable(row, kernelFactsReady)).slice(0, 50);
    for (const candidate of due) {
      // Earlier dispatches await routed calls; withdrawals may have changed this queued body.
      const row = this.store.byId(candidate.id);
      if (!row || row.status !== "queued" || (row.next_attempt_at ?? Infinity) > now.getTime() || !this.deliverable(row, kernelFactsReady) || this.digestBlocked(row, settings, now)) continue;
      const attempts = row.attempts + 1;
      if (this.store.get(`follow-up:${row.id}`)) {
        try {
          if (!await this.checkFollowUp(row)) {
            this.finish(row, { outcome: 'rejected', retryable: false, error: 'Mind no longer authorizes this follow-up' }, attempts, now);
            continue;
          }
        } catch (error) {
          console.error(JSON.stringify({ component: 'notify', event: 'follow_up_authorization_unavailable', id: row.id, error: String(error) }));
          this.store.db.query("UPDATE notifications SET next_attempt_at = ? WHERE id = ? AND status = 'queued'").run(now.getTime() + 60_000, row.id);
          continue;
        }
      }
      // Queued rows reserve on admission day. Check actual capacity again after midnight.
      if (row.level === 'now' && !row.responds && !row.key.startsWith('digest:') &&
          this.sentToday(now, settings, false) >= settings.dailyCap) {
        if (this.store.get(`follow-up:${row.id}`)) {
          this.finish(row, { outcome: 'rejected', retryable: false, error: 'Daily notification cap reached' }, attempts, now);
        } else this.store.update(row.id, { status: 'folded', next_attempt_at: null });
        continue;
      }
      // The channel is chosen when sending: no registered, ready channel falls back to the web.
      const channel = this.channelFor(row);
      if (row.web || !channel?.ready) {
        if (this.store.get(`follow-up:${row.id}`)) {
          this.finish(row, { outcome: 'rejected', retryable: false, error: 'Original conversation channel is unavailable' }, attempts, now);
        } else this.deliverInApp(row, attempts, now);
        continue;
      }
      this.store.db.transaction(() => {
        const attempt: Attempt = { ...channel, ...(row.approval_id ? { includeApproval: Boolean(this.approvalAllowed(channel)) } : {}) };
        this.store.set(`attempt:${row.id}:${attempts}`, JSON.stringify(attempt));
        this.store.update(row.id, { channel: channel.name, status: "sending", attempts, call_id: null, call_at: now.getTime() });
      })();
      await this.dispatch({ ...row, channel: channel.name }, attempts, now);
    }
  }
  /** A channel module's answer (or the kernel's verdict when it never answered). */
  result(event: CallResult, now: Date) {
    const row = this.store.byCall(event.callId);
    if (!row || row.status !== "sending") return;
    const output: unknown = event.output;
    // The channel may have reached the transport before failing: never resend an unknown outcome.
    this.finish(row, event.status === "succeeded" && validOutcome(output) ? output : { outcome: "uncertain", error: event.error ?? "Channel returned no delivery outcome; receipt unknown" }, row.attempts, now);
  }
  private async recover(now: Date, kernelFactsReady: boolean) {
    for (const row of this.store.rows("SELECT * FROM notifications WHERE status = 'sending' AND call_at <= ?", now.getTime() - 60_000)) {
      if (!row.call_id) {
        if (this.deliverable(row, kernelFactsReady)) await this.dispatch(row, row.attempts, now);
        continue;
      }
      try {
        const reply = await this.statusPort(row.call_id);
        if (["succeeded", "failed", "unknown"].includes(reply.status)) this.result({ ...reply, status: reply.status as CallResult["status"] }, now);
      } catch { this.finish(row, { outcome: "uncertain", error: "Delivery call lost; receipt unknown" }, row.attempts, now); }
    }
  }
  private digest(now: Date, kernelFactsReady: boolean) {
    const settings = this.store.settings(), key = `digest:${localDayKey(now, settings.timezone)}`;
    if (!isDigestDue({ ...settings, now, lastDigestDay: null }) || routeNotification("now", { ...settings, dailyCap: 1, sentToday: 0, now, urgent: false }) !== "send" || this.store.byKey(key)) return;
    const due = this.store.rows("SELECT * FROM notifications WHERE status = 'folded' AND digest_id IS NULL ORDER BY created_at, id")
      .filter(row => this.deliverable(row, kernelFactsReady) && foldedBeforeDigest(new Date(row.created_at), { ...settings, now }));
    const composed = composeDigest(due.map(row => ({ title: row.title, body: row.body, moduleTitle: row.app })), { dayLabel: localDayKey(now, settings.timezone) });
    if (!composed) return;
    this.store.db.transaction(() => {
      const row = this.store.insert({ key, module_id: null, app: null, session_id: null, approval_id: null, scoped: 0, level: "now", web: 0, responds: 0, status: "queued",
        // Digests are newly composed text, even when source records contain Markdown.
        title: composed.title, body: composed.body.slice(0, 2000), format: "text", recipient: null, link: `${this.base}/today`, created_at: now.getTime() });
      this.store.set(`source:${row.id}`, due.every(member => this.store.get(`source:${member.id}`) === "module") ? "digest:module" : "digest:kernel");
      for (const folded of due) this.store.update(folded.id, { digest_id: row.id });
    })();
  }
  private configure(args: Args) {
    const at = Date.parse(String(args.at));
    if (!Number.isFinite(at)) return { error: "invalid", message: "at must be a time" };
    if (Number(this.store.get("settings_at") ?? 0) > at) return { ignored: true };
    const settings: Settings = { dailyCap: Number(args["daily-cap"]), timezone: String(args.timezone), digestAt: String(args["digest-at"]),
      quietHours: text(args["quiet-start"]) && text(args["quiet-end"]) ? { start: String(args["quiet-start"]), end: String(args["quiet-end"]) } : null };
    if (!validSettings(settings)) return { error: "invalid", message: "Invalid notification settings" };
    this.store.set("settings", JSON.stringify(settings)); this.store.set("settings_at", String(at));
    return { settings };
  }
  private settings(args: Args, now: Date) {
    if (args.action === "read" || args.action === "write") {
      if (args.action === "write") {
        if (!args.values || typeof args.values !== "object" || Array.isArray(args.values)) return { error: "invalid", message: "通知设置格式无效" };
        const values = { ...args.values } as Args;
        const primary = values.primaryChannel;
        delete values.primaryChannel;
        const form = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, typeof value === "number" ? String(value) : value]));
        const settings = parseSettingsForm({ ...settingsForm(this.store.settings()), ...form });
        if (!settings || !validSettings(settings)) return { error: "invalid", message: "通知设置无效，请检查每日上限、时区和时间" };
        const saved = this.store.db.transaction(() => {
          if (primary !== undefined) {
            const routed = this.routing({ primary });
            if ("error" in routed) return routed;
          }
          return this.saveSettings(settings, now);
        })();
        if ("error" in saved) return saved;
      }
      const settings = this.store.settings(), routing = this.routing({});
      if ("error" in routing) return routing;
      const options = [{ value: "in_app", label: "Web" }, ...routing.channels.filter(channel => channel.ready && channel.receiving).map(channel => ({ value: channel.name, label: channel.name }))];
      return { version: 1, sections: [{ id: "delivery", title: "通知偏好", fields: [
        { key: "daily-cap", kind: "number", label: "每日通知上限", min: 0, max: 50, step: 1, required: true },
        { key: "timezone", kind: "string", label: "时区", required: true },
        { key: "digest-at", kind: "string", label: "摘要时间", placeholder: "09:00", required: true },
        { key: "quiet-start", kind: "string", label: "免打扰开始", placeholder: "23:00" },
        { key: "quiet-end", kind: "string", label: "免打扰结束", placeholder: "08:00" },
      ] }, { id: "routing", title: "发送渠道", fields: [{ key: "primaryChannel", kind: "select", label: "默认渠道", options }],
        banners: [{ tone: routing.approvalsAllowed ? "success" : "info", text: routing.approvalsAllowed ? "渠道已获审批权限" : "未授予渠道审批权限" }] }],
        values: { ...settingsForm(settings), "daily-cap": settings.dailyCap, primaryChannel: routing.primary } };
    }
    if (args.settings === undefined) return { settings: this.store.settings() };
    let value: unknown;
    try { value = JSON.parse(String(args.settings)); } catch { return { error: "invalid", message: "settings must be JSON" }; }
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join(",") !== "dailyCap,digestAt,quietHours,timezone" || !validSettings(value as Settings)) return { error: "invalid", message: "Invalid notification settings" };
    return this.saveSettings(value as Settings, now);
  }
  private saveSettings(settings: Settings, now: Date) {
    this.store.set("settings", JSON.stringify(settings));
    this.store.set("settings_at", String(now.getTime()));
    return { settings };
  }
  private uiSettings(args: Args, now: Date) {
    if (args.form !== undefined) {
      const settings = parseSettingsForm(args.form);
      if (!settings) return { error: "invalid", message: "通知设置无效，请检查每日上限、时区和时间" };
      const result = this.settings({ settings: JSON.stringify(settings) }, now);
      if ("error" in result) return { ...result, message: "通知设置无效，请检查每日上限、时区和时间" };
    }
    const settings = this.store.settings();
    return { settings, form: settingsForm(settings) };
  }
  private insertImported(raw: ImportedArgs, leased: boolean) {
    const time = (value: unknown) => typeof value === "string" ? Date.parse(value) : null;
    this.store.insert({ id: String(raw.id), key: raw.idempotencyKey, module_id: text(raw.moduleId), app: text(raw.app), session_id: text(raw.sessionId), approval_id: text(raw.approvalId), scoped: raw.moduleId && raw.approvalId ? 1 : 0,
      level: raw.level as Level, web: raw.level === "web" ? 1 : 0, responds: raw.idempotencyKey.startsWith(RESPONSE_KEY_PREFIX) ? 1 : 0, channel: String(raw.channel ?? "in_app"),
      status: leased ? "uncertain" : String(raw.status), title: raw.title, body: String(raw.body ?? ""), format: formatOf(raw.format)!, recipient: text(raw.recipient), link: text(raw.link),
      created_at: time(raw.createdAt) ?? Date.now(), attempts: Number(raw.attempts ?? 0), last_error: leased ? "Delivery lease held when notifications moved to the notify module; receipt unknown" : text(raw.lastError),
      sent_at: time(raw.sentAt), receipt_ref: text(raw.receiptRef), feedback: text(raw.feedback), next_attempt_at: time(raw.nextAttemptAt) });
  }
  private importRow(raw: Record<string, unknown>) {
    if (typeof raw.idempotencyKey !== "string") return false;
    if (typeof raw.title !== "string") return false;
    if (this.store.byKey(raw.idempotencyKey)) return false;
    // A send whose lease was still held may have reached the channel: keep it out of automatic resends.
    const imported: ImportedArgs = { ...raw, idempotencyKey: raw.idempotencyKey, title: raw.title };
    this.insertImported(imported, raw.status === "queued" && Boolean(raw.leaseToken));
    return true;
  }
  private importRows(args: Args) {
    let rows: unknown;
    try { rows = JSON.parse(String(args.rows)); } catch { return { error: "invalid", message: "rows must be a JSON array" }; }
    if (!Array.isArray(rows)) return { error: "invalid", message: "rows must be a JSON array" };
    // Validate the entire eligible batch before writing, including duplicate keys.
    const invalid = (rows as unknown[]).map(item => item && typeof item === "object" && typeof (item as Args).idempotencyKey === "string" && typeof (item as Args).title === "string" ? formatError(item as Args) : null).find(Boolean);
    if (invalid) return invalid;
    let imported = 0;
    for (const item of rows) if (item && typeof item === "object" && this.importRow(item as Record<string, unknown>)) imported++;
    return { imported };
  }
  private withdraw(args: Args, now: Date) {
    const key = String(args.key), row = this.store.byKey(key);
    // A tombstone also drops a send that arrives later with the same key.
    if (!row) this.store.insert({ key, module_id: null, app: null, session_id: null, approval_id: null, scoped: 0, level: "web", web: 1, responds: 0, status: "suppressed", title: "", body: "", recipient: null, link: null, created_at: now.getTime() });
    else if (row.status === 'sending' && !row.call_id) {
      // Without a call ID we cannot distinguish an unsent attempt from a lost receipt.
      this.store.update(row.id, { status: 'uncertain', last_error: 'Withdrawn before delivery could be confirmed' });
    } else if (["queued", "folded"].includes(row.status)) this.store.db.transaction(() => {
      this.store.update(row.id, { status: "suppressed" });
      if (row.digest_id) this.recomposeDigest(row.digest_id);
    })();
    return { withdrawn: !row || ["queued", "folded"].includes(row.status) };
  }
  private recomposeDigest(id: string) {
    const digest = this.store.byId(id);
    // A call already handed to a transport cannot be retracted or silently replayed.
    if (!digest || !["queued", "failed"].includes(digest.status)) return;
    const members = this.store.rows("SELECT * FROM notifications WHERE digest_id = ? AND status = 'folded' ORDER BY created_at, id", id);
    const composed = composeDigest(members.map(row => ({ title: row.title, body: row.body, moduleTitle: row.app })), { dayLabel: "" });
    this.store.update(id, composed ? { body: composed.body.slice(0, 2000) } : { status: "suppressed" });
    if (composed) this.store.set(`source:${id}`, members.every(member => this.store.get(`source:${member.id}`) === "module") ? "digest:module" : "digest:kernel");
  }
  // eslint-disable-next-line complexity -- Keep channel ownership, ordering and input checks together before persisting registration.
  private channel(args: Args, caller: Caller) {
    // Build smoke probes have no module caller.
    if (caller.kind !== "module") return { ignored: true };
    const name = text(args.channel), tool = text(args.tool), at = Date.parse(String(args.at));
    if (!name || name === "in_app" || !/^[a-z][a-z0-9_-]{0,119}$/.test(name) || !tool || !/^[a-z][a-z0-9-]{0,63}$/.test(tool)) return { error: "invalid", message: "channel and local delivery tool are required" };
    if (!Number.isFinite(at)) return { error: "invalid", message: "at must be a time" };
    const value = this.store.get(`channel:${name}`), previous = value ? JSON.parse(value) as Partial<Channel> : null;
    if (previous?.moduleId && previous.moduleId !== caller.moduleId) return { error: "forbidden", message: "Channel belongs to another module" };
    if (previous?.moduleId && previous.at! > at) return { ignored: true };
    const owner = this.directory.modules.find(module => module.id === caller.moduleId && module.name === caller.module);
    if (owner?.activeHash !== caller.hash || (this.mounted ? typeof args.callbackId !== "string" : !callbackReady(this.directory, caller.moduleId, caller.module, tool)))
      return { error: "forbidden", message: "Delivery tool must belong to the active caller and accept the notification protocol; register again after fixing it" };
    const unchanged = !previous?.invalid && previous?.module === caller.module && previous.moduleId === caller.moduleId
      && previous.tool === tool && previous.callbackId === args.callbackId && previous.statusCallbackId === args.statusCallbackId && previous.ready === (args.ready === true) && previous.approvalCapable === (args.approvalCapable === true || undefined)
      && previous.followUpCapable === (args.followUpCapable === true || undefined)
      && (args.approvalCapable !== true && args.followUpCapable !== true || previous.hash === caller.hash && previous.binding === args.binding);
    const revision = unchanged ? previous.revision! : randomUUID();
    this.store.db.transaction(() => {
      if (previous?.moduleId && previous.hash && previous.binding) {
        const prior = { name, moduleId: previous.moduleId, binding: previous.binding };
        const receiving = this.receiving(prior);
        if (receiving && this.store.get('approval-channel') === JSON.stringify([prior.moduleId, previous.hash, previous.revision])) {
          this.store.set(`approval-channel:${name}`, JSON.stringify([prior.moduleId, prior.binding, receiving]));
          this.store.set('approval-channel', 'null');
        }
        const key = this.channelAccessKey(prior);
        const legacyKey = this.channelAccessKey(prior, previous.hash);
        if (!this.store.get(key) && this.store.get(legacyKey) === 'done') this.store.set(key, 'done');
      }
      this.store.set(`channel:${name}`, JSON.stringify({ module: caller.module, moduleId: caller.moduleId, tool, ready: args.ready === true, at, revision, ...(this.mounted ? { callbackId: String(args.callbackId), statusCallbackId: text(args.statusCallbackId) ?? undefined, hash: caller.hash } : {}), ...(args.approvalCapable === true || args.followUpCapable === true ? { hash: caller.hash, binding: typeof args.binding === 'string' ? args.binding : undefined } : {}),
        ...(args.approvalCapable === true ? { approvalCapable: true, requestAccess: args.requestAccess === true } : {}), ...(args.followUpCapable === true ? { followUpCapable: true } : {}) } satisfies Channel));
    })();
    return { ready: args.ready === true };
  }
  private channelAccessKey(channel: Pick<RegisteredChannel, 'name' | 'moduleId' | 'binding'>, legacyHash?: string) {
    const identity = [channel.name, channel.moduleId, ...(legacyHash ? [legacyHash] : []), channel.binding];
    return `channel-access:${createHash('sha256').update(JSON.stringify(identity)).digest('hex')}`;
  }
  private channelAccessDone(channel: RegisteredChannel, key: string) {
    return (this.store.get(key) ?? this.store.get(this.channelAccessKey(channel, channel.hash))) === 'done';
  }
  private async channelAccessReceipt(pending: PendingChannelAccess) {
    if (pending.callId) return this.statusPort(pending.callId);
    return this.channelAccessStatus?.(pending.requestKey ?? `${pending.key}:${pending.version}:${pending.expiresAt}`);
  }
  private async reconcileChannelAccess() {
    if (!this.requestChannelAccess) return;
    const version = this.directory.modules.find(module => module.name === 'notify')?.activeHash;
    if (!version) return;
    const prefix = 'channel-access-pending:';
    const channels = new Map(this.channels().map(channel => [channel.name, channel]));
    const slots = this.store.db.query("SELECT key FROM kv WHERE key LIKE 'channel-access-pending:%' AND value <> 'null'").all() as { key: string }[];
    const names = new Set([...channels.keys(), ...slots.map(slot => slot.key.slice(prefix.length))]);
    for (const name of names) {
      const slot = `${prefix}${name}`, channel = channels.get(name);
      const key = channel && this.directory.modules.some(module => module.id === channel.moduleId && module.activeHash === channel.hash)
        ? this.channelAccessKey(channel) : undefined;
      let pending = JSON.parse(this.store.get(slot) ?? 'null') as PendingChannelAccess | null;
      try {
        if (pending && pending.version !== version) {
          // The kernel withdraws requests when their originating application version changes.
          this.store.set(slot, 'null');
          pending = null;
        }
        if (pending && (pending.key !== key || !channel?.requestAccess || this.store.get(pending.key) === 'done' || pending.expiresAt)) {
          let receipt = await this.channelAccessReceipt(pending);
          if (receipt && ['queued', 'running', 'unknown'].includes(receipt.status)) continue;
          if (receipt?.status === 'waiting') {
            const approval = (receipt.output as { approval?: string } | undefined)?.approval;
            if (!approval || !this.withdrawChannelAccess) continue;
            await this.withdrawChannelAccess(approval, pending.expiresAt ? 'Replaced by an access request without a deadline' : 'Original channel access request is no longer current');
            receipt = await this.channelAccessReceipt(pending);
            if (!receipt || ['queued', 'running', 'waiting', 'unknown'].includes(receipt.status)) continue;
          }
          // Carry forward an explicit decision from a legacy timed request, if it was already decided.
          const decision = (receipt?.output as { decision?: string } | undefined)?.decision;
          if (pending.expiresAt && receipt?.status === 'succeeded' && decision === 'approved' && pending.key === key && this.store.get(pending.key) !== 'done') {
            pending.callId = receipt.callId;
          } else {
            if (decision === 'denied') this.store.set(pending.key, 'done');
            this.store.set(slot, 'null');
            pending = null;
          }
        }
        if (!channel || !key || !channel.requestAccess || !channel.approvalCapable || !channel.binding || !this.usable(channel) ||
          this.approvalAllowed(channel) || this.channelAccessDone(channel, key)) continue;
        if (!pending) {
          pending = { key, version, requestKey: `${key}:${randomUUID()}` };
          // Save the request identity before enqueue so a lost reply reuses it.
          this.store.set(slot, JSON.stringify(pending));
        }
        const receipt = pending.callId ? await this.statusPort(pending.callId) : await this.requestChannelAccess(pending.requestKey!, channel);
        const call = receipt.status === 'succeeded' && receipt.output === undefined ? await this.statusPort(receipt.callId) : receipt;
        if (call.status !== 'succeeded' && call.status !== 'failed') {
          this.store.set(slot, JSON.stringify({ ...pending, callId: call.callId }));
          continue;
        }
        const decision = (call.output as { decision?: string } | undefined)?.decision;
        if (decision === 'approved') await this.refresh(false);
        const current = this.channels().find(entry => entry.name === name);
        const matches = current?.requestAccess && this.channelAccessKey(current) === key && this.store.get(key) !== 'done';
        if (decision === 'approved' && matches && !this.usable(current)) continue;
        if (call.status !== 'succeeded') console.error(JSON.stringify({ component: 'notify', event: 'channel_access_request_settled', channel: name, status: call.status, error: call.error }));
        this.store.db.transaction(() => {
          if (call.status === 'succeeded' && decision === 'approved' && matches &&
            this.directory.modules.some(module => module.id === current.moduleId && module.activeHash === current.hash)) {
            const receiving = this.receiving(current) ?? randomUUID();
            this.store.set(`receiving:${name}`, JSON.stringify({ moduleId: current.moduleId, binding: current.binding, revision: receiving }));
            this.store.set(`approval-channel:${name}`, JSON.stringify([current.moduleId, current.binding, receiving]));
          }
          this.store.set(key, 'done');
          this.store.set(slot, 'null');
        })();
      } catch (error) {
        console.error(JSON.stringify({ component: 'notify', event: 'channel_access_request_failed', channel: name, error: String(error) }));
      }
    }
  }
  private followUpKey(row: Row) { return row.key.slice(`module:${row.module_id}:`.length); }
  private async checkFollowUp(row: Row) {
    if (!row.module_id || !row.session_id) return false;
    return await this.authorizeFollowUp?.(row.module_id, this.followUpKey(row), row.session_id) === true;
  }
  followUpAccess(args: Args, caller: Caller) {
    const row = typeof args.key === 'string' ? this.store.byKey(args.key) : null;
    const channel = row && ['sending', 'sent', 'uncertain'].includes(row.status) && this.store.get(`follow-up:${row.id}`) && this.channelFor(row);
    return { allowed: caller.kind === 'module' && !!channel && caller.moduleId === channel.moduleId && caller.hash === channel.hash };
  }
  followUpStatus(args: Args, caller: Caller) {
    const row = caller.kind === 'module' ? this.store.byKey(this.sendKey(args, caller)) : null;
    const stored = row && this.store.get(`follow-up:${row.id}`);
    if (!row || !stored) return { status: 'missing', key: row?.key, route: null };
    const route = JSON.parse(stored) as FollowUpRoute;
    const current = this.channels().find(channel => channel.name === route.name && channel.moduleId === route.moduleId);
    if (!route.receiving || this.receiving(route) !== route.receiving || !current || !this.usable(current) || current.revision !== route.revision || current.hash !== route.hash) {
      return { status: 'failed', key: row.key, route: null };
    }
    return { status: this.view(row).status, key: row.key, route };
  }
  private list(args: Args) {
    const limit = Math.max(1, Math.min(50, Math.trunc(Number(args.limit)) || 20));
    const filter = args.failedOnly === true ? "status IN ('failed', 'uncertain')" : "status != 'suppressed'";
    return { items: this.store.rows(`SELECT * FROM notifications WHERE ${filter} ORDER BY created_at DESC, id DESC LIMIT ?`, limit).map(row => this.view(row)) };
  }
  private counts() {
    const count = (first: string, second: string) => (this.store.db.query("SELECT COUNT(*) AS n FROM notifications WHERE status IN (?, ?)").get(first, second) as { n: number }).n;
    return { queued: count("queued", "sending"), failed: count("failed", "uncertain") };
  }
  private status(now: Date) {
    const settings = this.store.settings(), day = localDayKey(now, settings.timezone);
    const channel = this.primaryChannel(this.channels().filter(channel => this.usable(channel)));
    const sent = this.store.rows("SELECT * FROM notifications WHERE channel = ? AND responds = 0 AND sent_at >= ?", channel?.name ?? "in_app", now.getTime() - 2 * DAY).filter(row => localDayKey(new Date(row.sent_at!), settings.timezone) === day).length;
    return { chat: { channel: channel?.name ?? "in_app", bound: channel?.ready ?? false, sentToday: sent }, ...this.counts() };
  }
  private feedback(args: Args) {
    const row = this.store.byId(String(args.id));
    if (!row || row.status === "suppressed") return { error: "not_found", message: "Notification not found" };
    this.store.update(row.id, { feedback: String(args.feedback) });
    return { notification: this.view(this.store.byId(row.id)!) };
  }
  private retry(args: Args, now: Date) {
    const row = this.store.byId(String(args.id));
    if (!row || row.status === "suppressed") return { error: "not_found", message: "Notification not found" };
    if (row.status !== "failed") return { error: "conflict", message: "Only failed notifications may be retried" };
    this.store.update(row.id, { status: "queued", next_attempt_at: now.getTime(), last_error: null, call_id: null });
    return { notification: this.view(this.store.byId(row.id)!) };
  }
  private approval(args: Args, caller: Caller, now: Date) {
    if (caller.kind !== "kernel") return { error: "forbidden", message: "Only Chrona may announce an approval" };
    return this.send({ key: `approval:${args.approval}`, approval: args.approval, module: args.module, scoped: false, level: "now", responds: true,
      title: `需要你批准：${args.title}`.slice(0, 200), body: approvalNoticeBody({ action: String(args.action), detail: args.detail as string | null, preview: args.preview as string | null }) }, caller, now);
  }
  private lifecycle(args: Args, caller: Caller, now: Date) {
    if (caller.kind !== "kernel") return { error: "forbidden", message: "Only Chrona may announce runtime facts" };
    const facts = JSON.parse(String(args.facts)) as Args;
    return this.send({ key: args.key, module: args.module, app: args.app, session: args.session, ...lifecycleNotice(String(args.kind), facts) }, caller, now);
  }
  /** One routed tool call. Business errors are results, never throws: a throw counts as a module failure. */
  handle(tool: string, args: Args, caller: Caller, now: Date) {
    const handlers: Record<string, () => unknown> = {
      send: () => this.send(args, caller, now), lifecycle: () => this.lifecycle(args, caller, now), approval: () => this.approval(args, caller, now), withdraw: () => this.withdraw(args, now), channel: () => this.channel(args, caller), routing: () => this.routing(args), 'approval-access': () => this.approvalAccess(args, caller), list: () => this.list(args),
      "ui-settings": () => this.uiSettings(args, now), settings: () => this.settings(args, now), counts: () => this.counts(), status: () => this.status(now), feedback: () => this.feedback(args), retry: () => this.retry(args, now), configure: () => this.configure(args), import: () => this.importRows(args),
    };
    if (!Object.hasOwn(handlers, tool)) throw new Error(`Unknown tool ${tool}`);
    return handlers[tool]!();
  }
  async tick(now: Date, kernelFactsReady = true) {
    await this.refresh(false);
    await this.reconcileChannelAccess();
    await this.recover(now, kernelFactsReady);
    this.digest(now, kernelFactsReady);
    await this.deliverDue(now, kernelFactsReady);
  }
}

/** Budget, registered channel callbacks and delivery receipts. */
export function createNotify(ports: Ports) {
  const runtime = new NotifyRuntime(ports);
  return { handle: runtime.handle.bind(runtime), result: runtime.result.bind(runtime), tick: runtime.tick.bind(runtime),
    refresh: runtime.refresh.bind(runtime), receiptStatus: runtime.receiptStatus.bind(runtime), followUpAccess: runtime.followUpAccess.bind(runtime), followUpStatus: runtime.followUpStatus.bind(runtime) };
}
