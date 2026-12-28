import assert from "node:assert/strict";
import { test } from "node:test";
import { LatestRequest, nextWorkflowTab, readAISettings, visibleWorkflowNotice, writeAISettings } from "../src/client/components/workflowViewState.js";

function localStorageFixture() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
}

test("AI input recovers per blueprint and object, including an intentionally empty field selection", () => {
  const storage = localStorageFixture();
  writeAISettings("blueprint-a:character-a", { instructions: "保留旧友的背景", selectedFields: [] }, storage);
  writeAISettings("blueprint-a:character-b", { instructions: "补全目标", selectedFields: ["goal", "deleted-field", "goal"] }, storage);
  assert.deepEqual(readAISettings("blueprint-a:character-a", ["goal", "background"], storage), { instructions: "保留旧友的背景", selectedFields: [] });
  assert.deepEqual(readAISettings("blueprint-a:character-b", ["goal", "background"], storage), { instructions: "补全目标", selectedFields: ["goal"] });
  assert.deepEqual(readAISettings("blueprint-b:character-a", ["goal", "background"], storage), { instructions: "", selectedFields: ["goal", "background"] });
});

test("switching the comparison back to Working rejects a delayed historic response without interrupting the main version", async () => {
  const version = new LatestRequest(); const comparison = new LatestRequest();
  const mainRequest = version.begin();
  const historicComparison = comparison.begin();
  let selected: string = "historic";
  const delayedResponse = Promise.resolve().then(() => { if (comparison.isCurrent(historicComparison)) selected = "historic"; });
  comparison.invalidate(); selected = "working";
  await delayedResponse;
  assert.equal(selected, "working");
  assert.equal(version.isCurrent(mainRequest), true);
});

test("save errors replace older success messages and tabs wrap using standard keyboard commands", () => {
  assert.deepEqual(visibleWorkflowNotice("草稿保存失败", { kind: "success", text: "已保存" }), { kind: "error", text: "草稿保存失败" });
  assert.equal(nextWorkflowTab(0, "ArrowLeft", 2), 1);
  assert.equal(nextWorkflowTab(1, "ArrowRight", 2), 0);
  assert.equal(nextWorkflowTab(0, "End", 2), 1);
  assert.equal(nextWorkflowTab(1, "Home", 2), 0);
  assert.equal(nextWorkflowTab(0, "ArrowRight", 1), 0);
  assert.equal(nextWorkflowTab(0, "Tab", 2), null, "Tab keeps its native browser navigation");
});
