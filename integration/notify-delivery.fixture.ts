import { expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNotify, type Caller, type CallResult } from "../notify";
import { openStore } from "../test-storage";
import { testDirectory } from "../test-directory";

const channel = "transport";
const transport: Caller = { kind: "module", module: channel, moduleId: "transport-id", hash: "h" };
const owner: Caller = { kind: "owner", via: null };
const kernel: Caller = { kind: "kernel" };

type Delivery = { key: string; title: string; callbackId: string; attemptKey: string; approval?: string };
type Routing = {
  primary: string;
  approvalRevision: string | null;
  channels: { name: string; receiving: boolean; ready: boolean; receiveRevision: string }[];
};

export async function notifyDeliveryFixture(now: Date, publicUrl: string | null = null) {
  const dir = await mkdtemp(join(tmpdir(), "chrona-notify-delivery-"));
  let store = openStore(dir);
  const directory = testDirectory(channel);
  const received: Delivery[] = [];
  const held = new Set<string>();
  const receipts = new Map<string, CallResult>();
  const receiptReads: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const delivery = await request.json() as Delivery;
      received.push(delivery);
      const callId = `call-${received.length}`;
      const receipt: CallResult = { callId, status: "succeeded", output: { outcome: "accepted", receiptRef: `local-${received.length}` } };
      receipts.set(delivery.key, receipt);
      return Response.json(held.has(delivery.key) ? { callId, status: "running" } : receipt);
    },
  });
  const create = () => createNotify({
    store, publicUrl,
    listModules: async () => directory.modules,
    async enqueue(callbackId, args, key) {
      const response = await fetch(server.url, { method: "POST", body: JSON.stringify({ ...args, callbackId, attemptKey: key }) });
      if (!response.ok) throw new Error(`Local receiver returned HTTP ${response.status}`);
      return await response.json() as { callId: string; status: string; output?: unknown };
    },
    async status(callId) {
      receiptReads.push(callId);
      return { callId, status: "unknown", error: "Local receiver reply was lost" };
    },
  });
  let notify = create();
  const close = async () => {
    try { await server.stop(true); }
    finally {
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  };
  const routing = (args: Record<string, unknown> = {}) => notify.handle("routing", args, owner, now) as Routing;
  const allowReceiving = (allowed: boolean) => routing({ receiveChannel: channel, receiveRevision: routing().channels[0]!.receiveRevision, allowReceiving: allowed });
  try {
    await notify.refresh();
    expect(notify.handle("channel", { channel, tool: "deliver", callbackId: "transport-mounted", ready: true, at: now.toISOString(), approvalCapable: true, binding: "local" }, transport, now)).toEqual({ ready: true });
    expect(allowReceiving(true).channels[0]).toMatchObject({ name: channel, ready: true, receiving: true });
    const route = routing({ primary: channel });
    expect(route.primary).toBe(channel);
    expect(routing({ allowApprovals: true, approvalRevision: route.approvalRevision })).toMatchObject({ approvalsAllowed: true });
  } catch (error) {
    await close();
    throw error;
  }
  return {
    get store() { return store; },
    get notify() { return notify; },
    directory, received, receiptReads, receipts, held, routing, allowReceiving, close,
    restart() {
      const settings = store.settings();
      store.close();
      store = openStore(dir);
      store.applySettings(settings);
      notify = create();
    },
    send(key: string, at: Date, { title = key, responds = false } = {}) {
      return notify.handle("send", { key, title, body: "Fixture notice", level: "now", responds }, kernel, at);
    },
    list(at: Date) {
      return notify.handle("list", { limit: 50 }, owner, at) as { items: { id: string; title: string; status: string; channel: string; attempts: number }[] };
    },
  };
}
