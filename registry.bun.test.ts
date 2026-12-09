import { expect, test } from "bun:test";
import { callbackReady, type Callback } from "./registry";
import { testDirectory } from "./test-directory";

const output = { type: "object", required: ["outcome", "receiptRef"], properties: { outcome: { const: "accepted" }, receiptRef: { type: ["string", "null"] } } };
const input = { type: "object", properties: { key: { type: "string" }, title: { type: "string" }, body: { type: "string" } }, required: ["key", "title", "body"] };
function ready(inputSchema: Callback["inputSchema"], outputSchema: unknown) {
  return callbackReady({ modules: [{ id: "id", name: "adapter", status: "active", activeHash: "code" }], tools: [{ target: "adapter.deliver", moduleId: "id", inputSchema, outputSchema }] }, "id", "adapter", "deliver");
}
test("delivery schema guards retain missing property rejection", () => {
  expect(ready(input, output)).toBe(true);
  for (const properties of [undefined, {}, { outcome: { const: "accepted" } }, { receiptRef: { type: "string" } }]) {
    expect(ready(input, { ...output, properties })).toBe(false);
  }
  expect(ready({ ...input, properties: { key: { type: "string" }, title: { type: "string" } } }, output)).toBe(false);
  expect(ready(input, { ...output, properties: { outcome: { const: "rejected" }, error: { type: "string" } }, required: ["outcome", "retryable", "error"] })).toBe(false);
});

test("delivery readiness requires the active owner and its own published callback", () => {
  const directory = testDirectory("adapter", "id");
  const owner = directory.modules[0]!;
  const tool = directory.tools[0]!;
  const check = () => callbackReady(directory, "id", "adapter", "deliver");
  expect(check()).toBe(true);
  expect(callbackReady(directory, "other", "adapter", "deliver")).toBe(false);
  expect(callbackReady(directory, "id", "wrong-name", "deliver")).toBe(false);
  expect(callbackReady(directory, "id", "adapter", "wrong-tool")).toBe(false);
  owner.status = "paused";
  expect(check()).toBe(false);
  owner.status = "active";
  owner.activeHash = null;
  expect(check()).toBe(false);
  owner.activeHash = "restored";
  tool.target = { moduleId: "id", tool: "deliver" };
  expect(check()).toBe(false);
  tool.label = "adapter.deliver";
  expect(check()).toBe(true);
  tool.moduleId = "other";
  expect(check()).toBe(false);
});

test("delivery readiness accepts the fixed outcome variants and rejects malformed ones", () => {
  const rejected = { type: "object", required: ["outcome", "retryable", "error"], properties: {
    outcome: { const: "rejected" }, retryable: { type: "boolean" }, error: { type: "string" },
  } };
  const uncertain = { type: "object", required: ["outcome", "error"], properties: { outcome: { const: "uncertain" }, error: { type: "string" } } };
  expect(ready(input, { anyOf: [output, rejected, uncertain] })).toBe(true);
  for (const outputSchema of [null, { anyOf: [] }, { anyOf: [output, { ...uncertain, required: ["outcome"] }] },
    { ...output, properties: { ...output.properties, receiptRef: { type: ["string", "number"] } } },
  ]) expect(ready(input, outputSchema)).toBe(false);
});

test("delivery input must accept both formats and the optional notification fields", () => {
  const schema = testDirectory().tools[0]!.inputSchema;
  const properties = schema.properties as Record<string, { type: string }>;
  expect(ready({ ...schema, additionalProperties: false }, output)).toBe(true);
  for (const inputSchema of [
    { ...schema, required: ["key", "title", "body", "recipient"] },
    { ...schema, properties: { ...properties, format: { type: "string", enum: ["text"] } } },
    { ...schema, properties: { ...properties, title: { type: "string", enum: ["only this"] } } },
    { ...schema, properties: { ...properties, scoped: { type: "string" } } },
    { ...input, additionalProperties: false },
  ]) expect(ready(inputSchema, output)).toBe(false);
});
