import assert from "node:assert/strict";
import test from "node:test";
import { emptyContent, entityApprovalErrors } from "../src/shared/workflow.js";
import type { Blueprint, WorkflowEntity } from "../src/shared/workflow.js";
import { createBlueprint, getGenerationTarget } from "../src/shared/workflowEngine.js";
import { findEmptyFormFillFields, getFormFillTarget, getMissingFormFillFields } from "../src/shared/workflowFormAI.js";
import { endingDesignContext, endingTypesForTarget, hasUncertainAuthoringValue } from "../src/shared/workflowAuthoringAI.js";

function endingDrafts(): Blueprint {
  const bp = createBlueprint();
  const plan = bp.workflowState.outlinePlans.find((row) => row.stageId === "endings")!;
  plan.items = ["余生", "真相", "沉没"].map((name, index) => ({ id: `ending-${index}`, kind: "ending", name, source: "AI", purpose: `独立路线${index}`, required: true, enabled: true, relatedIds: [], userModified: false }));
  bp.endings = plan.items.map((item) => ({ ...bp.storyBible, id: item.id, name: item.name, kind: "ending", content: emptyContent("ending") }));
  return bp;
}

test("Ending drafts stay unclassified after editing other fields and AI still requires a concrete type", () => {
  const bp = endingDrafts();
  const row = bp.endings[0];
  row.content.outcome = "救出同伴，离开港口";
  row.revision = 1; row.userModified = true;
  assert.equal(row.content.endingType, "");
  assert.deepEqual(getMissingFormFillFields(bp, row.id, ["endingType", "outcome"]), ["endingType"]);
  assert.equal(getFormFillTarget(bp, row.id, ["endingType"]).schema.safeParse({ content: { endingType: "" } }).success, false);
  assert.equal(getFormFillTarget(bp, row.id, ["endingType"]).schema.safeParse({ content: { endingType: "HAPPY" } }).success, true);
  assert.equal(entityApprovalErrors(bp, row).some((message) => message.includes("类型")), true);
  row.content.endingType = "NORMAL";
  assert.deepEqual(getMissingFormFillFields(bp, row.id, ["endingType", "outcome"]), []);
});

test("Ending planning and fill see peer design proposals without treating blank defaults as authored types", () => {
  const bp = endingDrafts();
  bp.endings[0].revision = 1;
  bp.endings[0].content = { ...bp.endings[0].content, endingType: "NORMAL", outcome: "找到证据但同伴离散" };
  const context = endingDesignContext(bp) as { alternatives: Array<{ endingType?: string; designState: string }> };
  assert.equal(context.alternatives[0].endingType, "NORMAL");
  assert.equal(context.alternatives[1].designState, "UNWRITTEN");
  assert.equal(Object.hasOwn(context.alternatives[1], "endingType"), false);
  for (const target of [getGenerationTarget(bp, "outline-endings"), getGenerationTarget(bp, bp.endings[1].id), getFormFillTarget(bp, bp.endings[1].id, ["endingType"])]) {
    assert.match(target.prompt, /HAPPY=.*BAD=.*FAKE=.*TRUE=.*SECRET=.*SPECIAL=/);
    assert.match(JSON.stringify(target.context), /找到证据但同伴离散/);
  }
});

test("The last AI ending cannot collapse the complete design set to one type; mixed sets and single endings retain valid options", () => {
  const bp = endingDrafts();
  for (const row of bp.endings.slice(0, 2)) { row.revision = 1; row.content.endingType = "NORMAL"; }
  const row = bp.endings[2];
  const fill = getFormFillTarget(bp, row.id, ["endingType"]).schema;
  assert.equal(fill.safeParse({ content: { endingType: "NORMAL" } }).success, false);
  assert.equal(fill.safeParse({ content: { endingType: "TRUE" } }).success, true);
  const generated = getGenerationTarget(bp, row.id).schema;
  row.content.eligibilityRule = { kind: "always" };
  assert.equal(generated.safeParse({ content: { ...row.content, endingType: "NORMAL" } }).success, false);
  assert.equal(generated.safeParse({ content: { ...row.content, endingType: "BAD" } }).success, true);
  bp.endings[1].content.endingType = "TRUE";
  assert.equal(endingTypesForTarget(bp, row.id).includes("NORMAL"), true);
  bp.workflowState.outlinePlans.find((plan) => plan.stageId === "endings")!.items = bp.workflowState.outlinePlans.find((plan) => plan.stageId === "endings")!.items.slice(2);
  assert.equal(endingTypesForTarget(bp, row.id).includes("NORMAL"), true);
});

test("Undecided placeholders and nested empty text are invalid, while explicit absence and concrete negative facts are valid", () => {
  for (const value of ["尚未明确", "家庭：未提供", "待补充", ["待确认"], { goal: "TBD" }]) assert.equal(hasUncertainAuthoringValue(value), true);
  for (const value of ["无", [], {}, false, 0, "村长未提供证词，所以主角转查档案并取得关键证据。", "调查者不知道凶手是村长，只有管家掌握真相。"] ) assert.equal(hasUncertainAuthoringValue(value), false);
  const bp = createBlueprint();
  const row: WorkflowEntity = { ...bp.storyBible, id: "plan-a", kind: "chapterCharacterPlan", content: emptyContent("chapterCharacterPlan") };
  bp.chapterCharacterPlans = [row];
  const missing = findEmptyFormFillFields(bp, row.id, { content: { characters: [{ characterId: "cast-a", startState: "谨慎", goal: "  ", endState: "信任" }] } }, ["characters"]);
  assert.deepEqual(missing.map((field) => field.field), ["characters"]);
});
