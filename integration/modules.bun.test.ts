import { afterEach, expect, test } from "bun:test";

import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStewardService } from "../../Chrona/packages/kernel/src/runtime/service";

import { buildPending } from "../../Chrona/packages/kernel/src/modules/module-build";





import type { StewardPorts } from "../../Chrona/packages/kernel/src/ports";
import type { ApprovedAction } from "../../Chrona/packages/kernel/src/ports";
import { testDb } from "../../Chrona/packages/kernel/src/__testing__/test-db";
import { testModuleSandbox } from "../../Chrona/packages/kernel/src/__testing__/module-test-process";
import { moduleSupervisor } from "../../Chrona/packages/kernel/src/modules/module-supervisor";
import { notice} from "../../Chrona/packages/kernel/src/__testing__/test-notices";




import { approvalNoticeBody } from "../approval";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const intent = { changes: ["Track the price"], preserves: ["Keep existing data"] };
async function fixture(credentials = true) {
  const db = testDb(), dataDir = await mkdtemp(join(tmpdir(), "chrona-modules-"));
  cleanups.push(async () => { await db.$disconnect(); await rm(dataDir, { recursive: true, force: true }); });
  const workspace = await db.workspace.create({ data: { name: "test" } });
  const calls: Parameters<NonNullable<NonNullable<StewardPorts["sandbox"]>["runModule"]>>[0][] = [];
  const forwarded: ApprovedAction[] = [];
  let fail = false;
  const ports: StewardPorts = { db, dataDir, now: () => new Date("2026-10-20T04:00:00Z"), publicUrl: null,
    onApproved: async action => { forwarded.push(action); },
    sandbox: { available: true, isolated: true, async runModule(input) {
      if (/chrona-module-(probe|smoke)-/.test(input.dataDir)) return { status: "succeeded", exitCode: 0, output: '{"effects":[]}', error: null }; // key probe: module-probe.bun.test.ts
      calls.push(input);
      expect(input.network).toBe(false);
      if (!(await stat(join(input.dataDir, "nested")).catch(() => null))) expect(await readdir(input.dataDir)).toEqual([]);
      expect(await readFile(join(input.codeDir, "module.json"), "utf8")).toContain("price-watch");
      return { status: fail ? "failed" : "succeeded", output: "public stdout", error: fail ? "public stderr" : null, exitCode: fail ? 1 : 0 };
    } },
  };
  ports.sandbox!.startModule = testModuleSandbox(input => ports.sandbox!.runModule!(input)).startModule;
  cleanups.push(() => moduleSupervisor(ports).stop());
  const service = createStewardService(ports).forWorkspace(workspace.id);
  const root = join(dataDir, "sessions", "test"), dir = join(root, "price-watch");
  await mkdir(dir, { recursive: true });
  const manifest = { manifestVersion: 1, version: "0.1.0", name: "price-watch", entry: "index.ts", tools: [{ name: "inspect", description: "Inspect price state", visibility: ["owner", "modules"], output: {}, parameters: { type: "object", properties: {} } }], effects: [], uses: ["notify.send"], tests: ["test.ts"] };
  async function write(value = 1) {
    await writeFile(join(dir, "module.json"), JSON.stringify({ ...manifest, ...(credentials ? { secrets: [`credential_${value}`] } : {}), params: { threshold: { type: "number", value } } }));
    await writeFile(join(dir, "index.ts"), `console.log(${value})`);
    await writeFile(join(dir, "test.ts"), "process.exit(0)");
    await writeFile(join(dir, "chrona-material.json"), JSON.stringify({ schema: 1, source: ["module.json", "index.ts", "test.ts"], artifacts: [], build: { commands: [], toolchain: "Bun", target: "trusted-local host" } }));
  }
  await write();
  const submit = () => service.modules.propose({ root, dir: "price-watch", intent }, "provider");
  const propose = async () => {
    const result = await submit();
    if (result.status !== "building") return result;
    await service.modules.buildPending();
    const version = await db.moduleVersion.findUniqueOrThrow({ where: { moduleId_hash: { moduleId: result.moduleId!, hash: result.hash } } });
    const approval = await db.approval.findFirst({ where: { workspaceId: workspace.id, status: "open" } });
    return { ...result, status: version.status, report: version.report, approvalId: approval?.id };
  };
  const approve = (id: string) => service.approvals.resolve(id, { decision: "approve", scope: "once" }, "web");
  return { db, dataDir, workspace, ports, service, root, dir, calls, forwarded, write, submit, propose, approve, fail: (value = true) => { fail = value; } };
}

test("the chat notice shows detail and intent; the full diff stays on the page", async () => {
  const f = await fixture(), result = await f.propose();
  const row = await f.db.approval.findUniqueOrThrow({ where: { id: result.approvalId! } });
  const body = approvalNoticeBody(row);
  expect(body).toContain(row.detail);
  expect(body).toContain("Track the price");
  expect(body).not.toContain("--- active");
  expect(body).not.toContain(result.hash);
  const restore = { action: "activate_module", detail: "恢复旧版本的数据快照", preview: "将恢复 2026-10-20 的数据，此后写入的数据会丢失" };
  expect(approvalNoticeBody(restore)).toBe("恢复旧版本的数据快照\n\n将恢复 2026-10-20 的数据，此后写入的数据会丢失");
});
