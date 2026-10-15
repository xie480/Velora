import assert from "node:assert/strict";
import test from "node:test";
import { emptyContent, validateBlueprintStructure } from "../src/shared/workflow.js";
import type { Blueprint, OutlineItem } from "../src/shared/workflow.js";
import { applyWorkflowCommand, createBlueprint } from "../src/shared/workflowEngine.js";

function configured(counts = [2, 1]): Blueprint {
  return applyWorkflowCommand(createBlueprint(), { type: "configureChapters", counts });
}
function item(id: string, kind: OutlineItem["kind"] = "criticalBranch", relatedIds: string[] = []): OutlineItem {
  return { id, kind, name: "保留的创作规划", source: "USER", purpose: "推进已确定的调查方向", required: true, enabled: true, relatedIds, userModified: true };
}

test("卷章结构可追加及删除空白末尾，保留原有 ID、内容和其他卷的章节", () => {
  const initial = configured();
  const authored = applyWorkflowCommand(initial, { type: "updateEntity", entityId: initial.chapters[0].id, name: "调查起点", content: { ...initial.chapters[0].content, summary: "从旧照片开始调查" } });
  const expanded = applyWorkflowCommand(authored, { type: "configureChapters", counts: [3, 1, 2] });
  assert.deepEqual(expanded.chapters[0].content, authored.chapters[0].content);
  assert.equal(expanded.chapters[0].id, authored.chapters[0].id);
  assert.equal(expanded.chapters[0].status, "NEEDS_REVIEW");
  assert.equal(expanded.chapters.find((row) => row.parentId === expanded.volumes[1].id)?.id, initial.chapters[2].id);
  assert.deepEqual(expanded.storyInput.volumeChapterCounts, [3, 1, 2]);
  assert.deepEqual(validateBlueprintStructure(expanded), []);

  const selected = applyWorkflowCommand(expanded, { type: "select", stageId: "chapters", objectId: expanded.chapters.at(-1)!.id });
  const reduced = applyWorkflowCommand(selected, { type: "configureChapters", counts: [1, 1] });
  assert.deepEqual(reduced.chapters[0].content, authored.chapters[0].content);
  assert.equal(reduced.chapters[0].name, "调查起点");
  assert.equal(reduced.chapters[1].id, initial.chapters[2].id);
  assert.equal(reduced.workflowState.selectedObjectId, null);
  assert.equal(reduced.chapterCharacterPlans.length, 2);
  assert.equal(reduced.workflowState.outlinePlans.filter((plan) => plan.stageId === "branches").length, 2);
  assert.deepEqual(validateBlueprintStructure(reduced), []);
  assert.deepEqual(initial.storyInput.volumeChapterCounts, [2, 1]);
});

test("缩减卷章保护已填写的章节分支规划，即使详情尚未生成", () => {
  const initial = configured([2]);
  const outlineId = `outline-branches-${initial.chapters[1].id}`;
  const edited = applyWorkflowCommand(initial, { type: "updateOutline", outlineId, items: [item("planned-choice")] });
  const before = JSON.stringify(edited);
  assert.throws(() => applyWorkflowCommand(edited, { type: "configureChapters", counts: [1] }), /缩减卷章.*分支规划/);
  assert.equal(JSON.stringify(edited), before);
});

test("缩减卷章保护草稿中已写入但没有 revision 记录的创作内容", () => {
  const initial = configured([2]);
  initial.chapters[1].content.summary = "导入草稿保留的调查进展";
  assert.equal(initial.chapters[1].status, "DRAFT");
  assert.equal(initial.chapters[1].revision, 0);
  assert.deepEqual(validateBlueprintStructure(initial), []);
  assert.throws(() => applyWorkflowCommand(initial, { type: "configureChapters", counts: [1] }), /缩减卷章.*创作内容/);
});

test("缩减卷章保护尚未采用的分支新增建议和其所属清单", () => {
  const initial = configured([2]);
  initial.workflowState.additionSuggestions.push({ id: "pending-branch-addition", outlineId: `outline-branches-${initial.chapters[1].id}`, item: { ...item("suggested-choice"), source: "AI", userModified: false }, status: "PENDING_REVIEW" });
  assert.deepEqual(validateBlueprintStructure(initial), []);
  assert.throws(() => applyWorkflowCommand(initial, { type: "configureChapters", counts: [1] }), /缩减卷章.*新增建议/);
  assert.equal(initial.workflowState.additionSuggestions.length, 1);
});

test("缩减卷章在移除对象仍被保留的清单正式引用时明确拒绝", () => {
  const initial = configured([2]);
  initial.workflowState.outlinePlans.find((plan) => plan.id === "outline-systems")!.items.push(item("planned-system", "gameSystem", [initial.chapters[1].id]));
  assert.deepEqual(validateBlueprintStructure(initial), []);
  assert.throws(() => applyWorkflowCommand(initial, { type: "configureChapters", counts: [1] }), /缩减卷章.*引用/);
});

test("缩减卷章在移除对象仍被保留的实体内容引用时明确拒绝", () => {
  const initial = configured([2]);
  initial.workflowState.outlinePlans.find((plan) => plan.id === "outline-systems")!.items.push(item("planned-system", "gameSystem"));
  initial.gameSystems.push({ ...initial.storyBible, id: "planned-system", kind: "gameSystem", name: "调查系统", content: { ...emptyContent("gameSystem"), chapterIds: [initial.chapters[1].id] } });
  assert.deepEqual(validateBlueprintStructure(initial), []);
  assert.throws(() => applyWorkflowCommand(initial, { type: "configureChapters", counts: [1] }), /缩减卷章.*引用/);
});
