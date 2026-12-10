import { expect, test } from "bun:test";
import { approvalNoticeBody } from "./approval";

const section = (app: string, intent: string) => `【${app}】\n状态：待激活\n意图：${intent}\n--- active\n+++ candidate\n+${app} private diff`;

test("activation approval summarizes each module without the diff", () => {
  const first = section("notify", '{"changes":["更新渠道","保留收据"]}');
  const second = section("remind", '{"changes":["更新提醒"]}');
  expect(approvalNoticeBody({ action: "activate_module", detail: "发布审批", preview: `${first}\n\n${second}` })).toBe([
    "发布审批",
    first.split("\n--- active")[0] + "\n改动：\n• 更新渠道\n• 保留收据",
    second.split("\n--- active")[0] + "\n改动：\n• 更新提醒",
    "完整差异、测试结果和 hash 请在网页「待你决定」中查看。",
  ].join("\n\n"));
});

test.each(["not JSON", '{"changes":["valid",3]}'])("activation approval tolerates unreadable changes: %s", intent => {
  const preview = section("notify", intent);
  expect(approvalNoticeBody({ action: "activate_module", detail: null, preview })).toBe(
    `${preview.split("\n--- active")[0]}\n\n完整差异、测试结果和 hash 请在网页「待你决定」中查看。`,
  );
});

test("plain and incomplete activation previews preserve available text within the notice limit", () => {
  const preview = `${section("notify", "{}")}\n\n【remind】\nNo diff`;
  expect(approvalNoticeBody({ action: "activate_module", detail: "Detail", preview })).toBe(`Detail\n\n${preview}`);
  expect(approvalNoticeBody({ action: "activate_module", detail: "Detail", preview: null })).toBe("Detail");
  expect(approvalNoticeBody({ action: "modify_external", detail: "Detail", preview: "x".repeat(1600) })).toBe(`Detail\n\n${"x".repeat(1492)}`);
});
