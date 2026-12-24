import type { ModuleIdentity } from "./registry";

export function testDirectory(name = "qq", id = `${name}-id`, hash = "h") {
  const modules: ModuleIdentity[] = [{ id, name, status: "active", activeHash: hash }];
  return {
    modules,
    delivery: { tool: "deliver", readOnly: false, input: {
      type: "object", properties: Object.fromEntries(["key", "title", "body", "format", "link", "recipient", "approval", "scoped"].map(key => [key, { type: key === "scoped" ? "boolean" : "string" }])), required: ["key", "title", "body"],
    }, output: { type: "object", properties: { outcome: { const: "accepted" }, receiptRef: { type: "string" } }, required: ["outcome", "receiptRef"] } },
  };
}
