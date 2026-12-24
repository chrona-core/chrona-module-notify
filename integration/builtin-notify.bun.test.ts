import { expect, test } from "bun:test";
import "../../Chrona/packages/kernel/src/modules/module-effects";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { moduleManifestSchema } from "../../Chrona/packages/contracts/src/steward";
import { createScriptSandbox } from "../../Chrona/packages/host/src/runtime/script-sandbox";
import { createModulePackages } from "../../Chrona/packages/host/src/packages/module-packages";
import { moduleSupervisor } from "../../Chrona/packages/kernel/src/modules/module-supervisor";
import { callSync, kernelOrigin, drainCalls } from "../../Chrona/packages/kernel/src/modules/module-calls";
import { selectFactConsumer } from "../../Chrona/packages/kernel/src/notification-facts";
import { moduleContext } from "../../Chrona/packages/kernel/src/modules/module-context";
import { detachModule } from "../../Chrona/packages/kernel/src/modules/module-remove";
import { buildManagedChange, currentRelease } from "../../Chrona/packages/kernel/src/modules/generation-store";
import { activateGeneration } from "../../Chrona/packages/kernel/src/modules/module-generation";
import { requestStatus } from "../../Chrona/packages/kernel/src/modules/module-status";
import { checkoutModule } from "../../Chrona/packages/kernel/src/modules/module-files";
import { seedTestModuleRelease, selectTestVersion, installTestModuleVersion, storeTestModuleMaterial } from "../../Chrona/packages/kernel/src/__testing__/module-release-test-fixture";
import { snapshotModuleMaterial, storeVersionMaterial } from "../../Chrona/packages/kernel/src/modules/module-artifacts";
import { resolveExternalRelease } from "../../Chrona/packages/kernel/src/modules/module-release";
import { testDb } from "../../Chrona/packages/kernel/src/__testing__/test-db";
import { registerModuleCallbacks } from "../../Chrona/packages/kernel/src/modules/module-callbacks";
import { registerSystemModules } from "../../Chrona/packages/kernel/src/system/system-modules";
import type { StewardPorts } from "../../Chrona/packages/kernel/src/ports";

const transportManifest = (name: string) => moduleManifestSchema.parse({ manifestVersion: 1, version: "0.1.0", name, entry: "index.ts", keepAlive: true, effects: [], uses: ["notify.channel", "module-callback.mount"], tests: ["test.ts"],
  tools: [{ name: "deliver", description: "Offline delivery", visibility: ["modules"], parameters: { type: "object", required: ["key", "title", "body"], properties: {
    key: { type: "string" }, title: { type: "string" }, body: { type: "string" }, format: { type: "string", enum: ["text", "markdown"] }, link: { type: "string" }, recipient: { type: "string" }, approval: { type: "string" }, scoped: { type: "boolean" } } },
  output: { type: "object", properties: { outcome: { const: "accepted" }, receiptRef: { type: "string" } }, required: ["outcome", "receiptRef"], additionalProperties: false } },
  { name: "delivery-status", description: "Read offline delivery evidence", visibility: ["modules"], readOnly: true,
    parameters: { type: "object", properties: { key: { type: "string" } }, required: ["key"] },
    output: { type: "object", properties: { receipt: { type: "string" } }, required: ["receipt"], additionalProperties: false } }] });

test("[NOTIFY-024] real Notify routes mounted channels across restart, pause, replacement and rollback", async () => {
  registerSystemModules();
  registerModuleCallbacks();
  const dataDir = await mkdtemp("/tmp/chrona-notify-routed-"), resources = join(dataDir, "platform/external"), db = testDb();
  const runtime = createScriptSandbox({ dataDir, executionMode: "trusted-local", moduleSdk: join(import.meta.dirname, "../../Chrona/packages/app-sdk") });
  const ports: StewardPorts = { db, dataDir, now: () => new Date(), publicUrl: null, moduleExternalResources: resources,
    packages: createModulePackages({ dataDir }), sandbox: { ...runtime.health, runModule: runtime.runModule, startModule: runtime.startModule } };
  try {
    await mkdir(resources, { recursive: true }); const source = join(import.meta.dirname, "../../release/notify"), destination = join(resources, "notify");
    const material = await Bun.file(join(source, "chrona-material.json")).json() as { source: string[]; artifacts: { path: string }[] };
    for (const path of ["chrona-material.json", ...material.source, ...material.artifacts.map(item => item.path)]) {
      const target = join(destination, path);
      await mkdir(dirname(target), { recursive: true });
      await cp(join(source, path), target);
    }
    await seedTestModuleRelease(resources, "notify");
    const release = await resolveExternalRelease(ports, "notify");
    const workspaceId = (await db.workspace.create({ data: { name: "notify-routed" } })).id;
    const notify = await db.module.create({ data: { workspaceId, name: "notify", activeHash: release.hash } });
    await db.moduleVersion.create({ data: { moduleId: notify.id, hash: release.hash, manifest: release.manifest, source: "user", status: "approved", intent: {}, report: {} } });
    const files = await snapshotModuleMaterial(resources, "notify");
    expect(await storeVersionMaterial(join(dataDir, "platform"), files)).toBe(release.hash);
    await checkoutModule(join(dataDir, "platform"), "store/" + release.hash, files);
    await selectTestVersion(ports, notify.id, release.hash);
    await selectFactConsumer(db, workspaceId, notify.id, ports.now());
    const context = moduleContext(ports, workspaceId);
    async function transport(name: string) {
      const row = await db.module.create({ data: { workspaceId, name } });
      const code = `import {on,chrona} from "chrona"; import {appendFileSync} from "node:fs"; import {join} from "node:path";
on("tool",async ev=>{if(ev.id==="delivery-status")return {result:{receipt:ev.args.key}};appendFileSync(join(chrona.paths.data,"sent.jsonl"),JSON.stringify({args:ev.args,caller:ev.caller})+"\\n");return {result:{outcome:"accepted",receiptRef:ev.args.key}};});`;
      const activeHash = await installTestModuleVersion(ports, row, transportManifest(name), "transport", code);
      return { ...row, activeHash, code };
    }
    const alpha = await transport("alpha"), beta = await transport("beta");
    const originFor = (row: Pick<typeof alpha, "id" | "name" | "activeHash">) => ({ workspaceId, caller: { kind: "module" as const, module: row.name, moduleId: row.id, hash: row.activeHash! }, chain: [], path: [] });
    const mount = async (row: typeof alpha, tool = "deliver") => (await callSync(ports, originFor(row), "module-callback.mount", { recipientId: notify.id, tool })).output as { callbackId: string };
    const [alphaMount, betaMount] = await Promise.all([mount(alpha), mount(beta)]);
    expect(await mount(alpha)).toEqual(alphaMount);
    const { callbackId: statusCallbackId } = await mount(alpha, "delivery-status");
    const register = async (row: typeof alpha, callbackId: string, statusId?: string) => (await callSync(ports, originFor(row), "notify.channel",
      { channel: row.name, tool: "deliver", callbackId, ...(statusId ? { statusCallbackId: statusId } : {}), ready: true, at: new Date().toISOString() })).output;
    expect(await register(alpha, betaMount.callbackId)).toMatchObject({ error: "forbidden" });
    expect(await register(alpha, alphaMount.callbackId, betaMount.callbackId)).toMatchObject({ error: "forbidden" });
    expect(await register(alpha, crypto.randomUUID())).toMatchObject({ error: "forbidden" });
    await expect(callSync(ports, originFor(alpha), "module-callback.mount", { recipientId: notify.id, tool: "beta.deliver" })).rejects.toMatchObject({ code: "invalid" });
    await expect(callSync(ports, originFor(beta), "alpha.deliver", { key: "no-route", title: "no", body: "no" })).rejects.toMatchObject({ code: "forbidden" });
    expect(await register(alpha, alphaMount.callbackId, statusCallbackId)).toEqual({ ready: true });
    expect(await register(beta, betaMount.callbackId)).toEqual({ ready: true });
    expect(await register(alpha, alphaMount.callbackId, statusCallbackId)).toEqual({ ready: true });
    const notifyOrigin = originFor(notify);
    const status = () => callSync(ports, notifyOrigin, "module-callback.invoke", { callbackId: statusCallbackId, args: { key: "offline-receipt" } });
    expect((await status()).output).toEqual({ receipt: "offline-receipt" });
    await expect(callSync(ports, notifyOrigin, "module-callback.enqueue", { callbackId: crypto.randomUUID(), args: {}, key: "unmounted" })).rejects.toMatchObject({ code: "forbidden" });
    const owner = { workspaceId, caller: { kind: "owner" as const, via: null }, chain: [], path: [] };
    const routing = async (args: Record<string, unknown>) => (await callSync(ports, owner, "notify.routing", args)).output;
    for (const row of [alpha, beta]) {
      const { channels } = await routing({}) as { channels: { name: string; receiveRevision: string }[] };
      const channel = channels.find(channel => channel.name === row.name)!;
      await routing({ receiveChannel: row.name, allowReceiving: true, receiveRevision: channel.receiveRevision });
    }
    await routing({ primary: alpha.name });
    const kernel = kernelOrigin(workspaceId);
    async function send(key: string) {
      await callSync(ports, kernel, "notify.send", { key, title: key, body: "body", level: "now", responds: true });
      for (let i = 0; i < 150; i++) {
        await drainCalls(ports, workspaceId);
        const output = (await callSync(ports, kernel, "notify.list", {})).output as { items: { title: string; status: string; channel: string }[] };
        const sent = output.items.find(item => item.title === key && item.status === "sent");
        if (sent) return sent.channel;
        await Bun.sleep(20);
      }
      throw new Error(`notification not settled: ${key}`);
    }
    await send("one"); await send("one");
    await moduleSupervisor(ports).settleModule(notify.id);
    await send("after-restart");
    const sent = async (row: typeof alpha) => { try { return (await readFile(join(dataDir, "platform/data", row.id, "sent.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line)); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; } };
    expect((await sent(alpha)).map(item => item.args.title)).toEqual(["one", "after-restart"]); expect(await sent(beta)).toEqual([]);
    await requestStatus(context, alpha.id, "paused", "Pause the primary channel");
    expect(await send("while-paused")).toBe("in_app");
    await expect(status()).rejects.toMatchObject({ code: "forbidden" });
    expect(await sent(beta)).toEqual([]);
    await routing({ primary: beta.name });
    await send("two");
    expect((await sent(beta)).map(item => item.args.title)).toEqual(["two"]);
    expect((await sent(alpha))).toHaveLength(2);
    const original = (await currentRelease(db, workspaceId))!;
    const changed = transportManifest(beta.name);
    changed.tools[0]!.description = "Updated offline delivery description";
    const hash = await storeTestModuleMaterial(context.platform, changed, "updated", beta.code);
    await db.moduleVersion.create({ data: { moduleId: beta.id, hash, manifest: changed, source: "user", status: "approved", intent: {}, report: {} } });
    const next = await buildManagedChange(context, db, beta.name, { hash });
    await activateGeneration(context, next.id);
    await send("new-version-unregistered");
    expect((await sent(beta))).toHaveLength(1);
    await activateGeneration(context, original.id);
    await send("rollback");
    expect((await sent(beta)).map(item => item.args.title)).toEqual(["two", "rollback"]);
    await detachModule(context, alpha.id);
    await db.module.delete({ where: { id: alpha.id } });
    const replacement = await transport(alpha.name);
    expect(replacement.id).not.toBe(alpha.id);
    expect(await register(replacement, alphaMount.callbackId)).toMatchObject({ error: "forbidden" });
    expect(await register(replacement, (await mount(replacement)).callbackId)).toEqual({ ready: true });
    const replacementChannel = (await routing({}) as { channels: { name: string; receiveRevision: string }[] }).channels.find(channel => channel.name === replacement.name)!;
    await routing({ receiveChannel: replacement.name, allowReceiving: true, receiveRevision: replacementChannel.receiveRevision });
    await routing({ primary: replacement.name });
    await send("replacement");
    expect((await sent(replacement)).map(item => item.args.title)).toEqual(["replacement"]);
    expect((await sent(beta))[0].caller).toMatchObject({ kind: "module", module: "notify", moduleId: notify.id });
    const calls = await db.moduleInvocation.findMany({ where: { workspaceId, tool: "deliver" } });
    expect(calls).toHaveLength(5);
    const recipients = new Map([["one", alpha.id], ["after-restart", alpha.id], ["two", beta.id], ["rollback", beta.id], ["replacement", replacement.id]]);
    for (const invocation of calls) expect(invocation).toMatchObject({ targetModuleId: recipients.get((invocation.args as { title: string }).title) });
  } finally { await moduleSupervisor(ports).stop(); await db.$disconnect(); await rm(dataDir, { recursive: true, force: true }); }
}, 60_000);
