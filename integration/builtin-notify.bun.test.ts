import { expect, test } from "bun:test";
import "../../Chrona/packages/kernel/src/modules/module-effects";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { moduleManifestSchema } from "@chrona/contracts/steward";
import { createScriptSandbox } from "../../Chrona/packages/host/src/runtime/script-sandbox";
import { moduleSupervisor } from "../../Chrona/packages/kernel/src/modules/module-supervisor";
import { callSync, kernelOrigin, drainCalls } from "../../Chrona/packages/kernel/src/modules/module-calls";
import { selectFactConsumer } from "../../Chrona/packages/kernel/src/notification-facts";
import { seedTestModuleRelease } from "../../Chrona/packages/kernel/src/__testing__/module-release-test-fixture";
import { snapshotModuleMaterial, storeVersionMaterial } from "../../Chrona/packages/kernel/src/modules/module-artifacts";
import { resolveExternalRelease } from "../../Chrona/packages/kernel/src/modules/module-release";
import { testDb } from "../../Chrona/packages/kernel/src/__testing__/test-db";
import { registerSystemModules } from "../../Chrona/packages/kernel/src/system/system-modules";
import type { StewardPorts } from "../../Chrona/packages/kernel/src/ports";

const transportManifest = (name: string) => moduleManifestSchema.parse({ name, entry: "index.ts", keepAlive: true, effects: [], uses: ["notify.channel"], tests: ["test.ts"],
  tools: [{ name: "deliver", description: "Offline delivery", visibility: ["modules"], parameters: { type: "object", required: ["key", "title", "body"], properties: {
    key: { type: "string" }, title: { type: "string" }, body: { type: "string" }, format: { type: "string", enum: ["text", "markdown"] }, link: { type: "string" }, recipient: { type: "string" }, approval: { type: "string" }, scoped: { type: "boolean" } } },
  output: { type: "object", properties: { outcome: { const: "accepted" }, receiptRef: { type: "string" } }, required: ["outcome", "receiptRef"], additionalProperties: false } }] });

test("real notify SDK uses two external callbacks, retains module bindings through contract changes and isolates a paused owner", async () => {
  registerSystemModules();
  const dataDir = await mkdtemp("/tmp/chrona-notify-routed-"), resources = join(dataDir, "platform/external"), db = testDb();
  const runtime = createScriptSandbox({ dataDir, executionMode: "trusted-local", moduleSdk: join(import.meta.dirname, "../../Chrona/packages/app-sdk") });
  const ports: StewardPorts = { db, dataDir, now: () => new Date(), publicUrl: null, moduleExternalResources: resources, sandbox: { ...runtime.health, runModule: runtime.runModule, startModule: runtime.startModule } };
  try {
    await mkdir(resources, { recursive: true }); const source = join(import.meta.dirname, ".."), destination = join(resources, "notify");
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
    await selectFactConsumer(db, workspaceId, notify.id, ports.now());
    await db.moduleVersion.create({ data: { moduleId: notify.id, hash: release.hash, manifest: release.manifest, source: "user", status: "approved", intent: {}, report: {} } });
    expect(await storeVersionMaterial(join(dataDir, "platform"), await snapshotModuleMaterial(resources, "notify"))).toBe(release.hash);
    async function transport(name: string) {
      const manifest = transportManifest(name), code = join(resources, name);
      await mkdir(code, { recursive: true }); await writeFile(join(code, "module.json"), JSON.stringify(manifest));
      await writeFile(join(code, "index.ts"), `import {on,chrona} from "chrona"; import {appendFileSync} from "node:fs"; import {join} from "node:path";
on("tool",async ev=>{appendFileSync(join(chrona.paths.data,"sent.jsonl"),JSON.stringify({args:ev.args,caller:ev.caller})+"\\n");return {result:{outcome:"accepted",receiptRef:ev.args.key}};});`);
      await writeFile(join(code, "test.ts"), "export {};");
      await seedTestModuleRelease(resources, name);
      const hash = await storeVersionMaterial(join(dataDir, "platform"), await snapshotModuleMaterial(resources, name));
      const row = await db.module.create({ data: { workspaceId, name, activeHash: hash } });
      await db.moduleVersion.create({ data: { moduleId: row.id, hash, manifest, source: "user", status: "approved", intent: {}, report: {} } });
      return row;
    }
    const alpha = await transport("alpha"), beta = await transport("beta");
    for (const row of [alpha, beta, alpha]) {
      const origin = { workspaceId, caller: { kind: "module" as const, module: row.name, moduleId: row.id, hash: row.activeHash! }, chain: [], path: [] };
      expect((await callSync(ports, origin, "notify.channel", { channel: row.name, tool: "deliver", ready: true, at: new Date().toISOString() })).output).toEqual({ ready: true });
    }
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
        const output = (await callSync(ports, kernel, "notify.list", {})).output as { items: { title: string; status: string }[] };
        if (output.items.some(item => item.title === key && item.status === "sent")) return;
        await Bun.sleep(20);
      }
      throw new Error(`notification not settled: ${key}`);
    }
    for (const row of [alpha, beta]) {
      const changed = transportManifest(row.name);
      changed.tools[0]!.description = "Updated offline delivery description";
      (changed.tools[0]!.output as { properties: { receiptRef: { type: string; description?: string } } }).properties.receiptRef = { type: "string", description: "Transport receipt" };
      await db.moduleVersion.update({ where: { moduleId_hash: { moduleId: row.id, hash: row.activeHash! } }, data: { manifest: changed } });
    }
    await send("one"); await send("one");
    const sent = async (row: typeof alpha) => { try { return (await readFile(join(dataDir, "platform/data", row.id, "sent.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line)); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; } };
    expect((await sent(alpha)).map(item => item.args.title)).toEqual(["one"]); expect(await sent(beta)).toEqual([]);
    await db.module.update({ where: { id: alpha.id }, data: { status: "paused" } });
    await send("while-paused");
    expect(await sent(beta)).toEqual([]);
    await routing({ primary: beta.name });
    await send("two");
    expect((await sent(beta)).map(item => item.args.title)).toEqual(["two"]);
    expect((await sent(alpha))).toHaveLength(1);
    expect((await sent(beta))[0].caller).toMatchObject({ kind: "module", module: "notify", moduleId: notify.id });
    const calls = await db.moduleInvocation.findMany({ where: { workspaceId, tool: "deliver" } });
    expect(calls).toHaveLength(2);
    for (const invocation of calls) expect(await db.moduleInvocation.findUnique({ where: { id: invocation.id } })).toMatchObject({ targetModuleId: invocation.target === "alpha" ? alpha.id : beta.id, targetContractHash: null });
  } finally { await moduleSupervisor(ports).stop(); await db.$disconnect(); await rm(dataDir, { recursive: true, force: true }); }
}, 60_000);
