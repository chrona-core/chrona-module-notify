import { expect, test } from "bun:test";
import { callbackReady, type Mount } from "./registry";
import { testDirectory } from "./test-directory";

const output = { type: "object", required: ["outcome", "receiptRef"], properties: { outcome: { const: "accepted" }, receiptRef: { type: ["string", "null"] } } };
const input = { type: "object", properties: { key: { type: "string" }, title: { type: "string" }, body: { type: "string" } }, required: ["key", "title", "body"] };
function ready(inputSchema: Mount["input"], outputSchema: unknown) {
  const owner = { moduleId: "id", hash: "code" };
  return callbackReady({ ...owner, tool: "deliver", input: inputSchema, output: outputSchema, readOnly: false }, owner, "deliver");
}
test("delivery schema guards retain missing property rejection", () => {
  expect(ready(input, output)).toBe(true);
  for (const properties of [undefined, {}, { outcome: { const: "accepted" } }, { receiptRef: { type: "string" } }]) {
    expect(ready(input, { ...output, properties })).toBe(false);
  }
  expect(ready({ ...input, properties: { key: { type: "string" }, title: { type: "string" } } }, output)).toBe(false);
  expect(ready(input, { ...output, properties: { outcome: { const: "rejected" }, error: { type: "string" } }, required: ["outcome", "retryable", "error"] })).toBe(false);
});

test("[NOTIFY-024] delivery requires the registering module's own mounted tool and version", () => {
  const owner = { moduleId: "id", hash: "code" };
  const mount = { ...owner, tool: "deliver", input, output, readOnly: false };
  expect(callbackReady(mount, owner, "deliver")).toBe(true);
  for (const type of ["null", "number"]) {
    const receiptRef = { anyOf: [{ type: "string" }, { type }] };
    expect(ready(input, { ...output, properties: { ...output.properties, receiptRef } })).toBe(type === "null");
  }
  expect(callbackReady(mount, { ...owner, moduleId: "other" }, "deliver")).toBe(false);
  expect(callbackReady(mount, { ...owner, hash: "old" }, "deliver")).toBe(false);
  expect(callbackReady(mount, owner, "wrong-tool")).toBe(false);
  expect(ready({ ...input, description: "Updated documentation" }, { ...output, description: "Updated" })).toBe(true);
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
  const schema = testDirectory().delivery.input;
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
