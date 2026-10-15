import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyBranchPlan, emptyContent } from "../src/shared/workflow.js";
import type { BranchPlan } from "../src/shared/workflow.js";
import { applyWorkflowCommand, createBlueprint } from "../src/shared/workflowEngine.js";
import {
  completeFormFill, findEmptyFormFillFields, getFormFillFields, getFormFillTarget,
  getMissingFormFillFields, mergeFormFillRepairOutput,
} from "../src/shared/workflowFormAI.js";

function fixture(branchPlan: BranchPlan = emptyBranchPlan()) {
  const blueprint = applyWorkflowCommand(createBlueprint(), { type: "configureChapters", counts: [1] });
  const plan = blueprint.workflowState.outlinePlans.find((row) => row.stageId === "branches")!;
  plan.items = [{ id: "branch-investigation", kind: "criticalBranch", name: "调查顺序", source: "USER", purpose: "决定先问询还是先查痕迹", enabled: true, required: true, relatedIds: [], userModified: true, branchPlan }];
  plan.status = "GENERATING";
  blueprint.workflowState.activeGeneration = { token: "branch-fill", targetId: plan.id, startedAt: new Date().toISOString(), previousStatus: "PENDING_REVIEW", providerContext: null };
  return { blueprint, plan };
}

function proposal(): BranchPlan {
  return {
    triggerMode: "CONDITIONAL", triggerTiming: "在旧书店发现归还登记后", triggerConditions: ["已阅读归还登记"],
    triggerRule: { kind: "narrative", text: "已阅读归还登记" },
    options: [{ id: "ask", label: "询问周叔", description: "先确认旧书来历" }, { id: "trace", label: "检查书页痕迹", description: "先比对缺失页的线索" }],
  };
}

test("branch planning is an explicit selected form field restricted to branch outlines", () => {
  const { blueprint, plan } = fixture();
  assert.ok(getFormFillFields(blueprint, plan.id).some((field) => field.key === "branchPlan"));
  const characterPlan = blueprint.workflowState.outlinePlans.find((row) => row.stageId === "characters")!;
  characterPlan.items = [{ ...plan.items[0], kind: "character" }];
  assert.ok(!getFormFillFields(blueprint, characterPlan.id).some((field) => field.key === "branchPlan"));
  const target = getFormFillTarget(blueprint, plan.id, ["branchPlan"]);
  assert.equal(target.schema.safeParse({ items: [{ id: plan.items[0].id }] }).success, false);
  assert.equal(target.schema.safeParse({ items: [{ id: plan.items[0].id, branchPlan: proposal() }] }).success, true);
  assert.match(target.prompt, /ALWAYS/);
  assert.match(target.prompt, /CONDITIONAL/);
});

test("a structured empty branch plan and a conditional plan without conditions are fillable", () => {
  const { blueprint, plan } = fixture();
  assert.deepEqual(getMissingFormFillFields(blueprint, plan.id, ["branchPlan"]), ["branchPlan"]);
  plan.items[0].branchPlan = { ...proposal(), triggerConditions: [], triggerRule: null };
  assert.deepEqual(getMissingFormFillFields(blueprint, plan.id, ["branchPlan"]), ["branchPlan"]);
  const output = { items: [{ id: plan.items[0].id, branchPlan: { ...proposal(), triggerConditions: [], triggerRule: null } }] };
  assert.equal(findEmptyFormFillFields(blueprint, plan.id, output, ["branchPlan"]).length, 1);
});

test("fillMissing preserves authored branch cells and option identities while completing blank cells", () => {
  const original: BranchPlan = {
    triggerMode: "CONDITIONAL", triggerTiming: "作者指定：关店前", triggerConditions: [],
    triggerRule: null,
    options: [{ id: "ask", label: "作者写的询问选项", description: "" }, { id: "trace", label: "", description: "作者写的痕迹影响" }],
  };
  const { blueprint, plan } = fixture(original);
  const incoming = proposal();
  incoming.triggerMode = "ALWAYS";
  incoming.options.reverse();
  const completed = completeFormFill(blueprint, plan.id, { items: [{ id: plan.items[0].id, branchPlan: incoming }] }, ["branchPlan"], "branch-fill", true);
  const accepted = completed.workflowState.outlinePlans.find((row) => row.id === plan.id)!.items[0].branchPlan!;
  assert.equal(accepted.triggerMode, original.triggerMode);
  assert.equal(accepted.triggerTiming, original.triggerTiming);
  assert.deepEqual(accepted.triggerConditions, incoming.triggerConditions);
  assert.deepEqual(accepted.options, [
    { id: "ask", label: "作者写的询问选项", description: "先确认旧书来历" },
    { id: "trace", label: "检查书页痕迹", description: "作者写的痕迹影响" },
  ]);
  assert.deepEqual(plan.items[0].branchPlan, original, "input document stays immutable");
});

test("fillMissing adds a second concrete option without replacing the existing option", () => {
  const original = { ...proposal(), options: [{ id: "ask", label: "作者的唯一选项", description: "作者的影响" }] };
  const { blueprint, plan } = fixture(original);
  const completed = completeFormFill(blueprint, plan.id, { items: [{ id: plan.items[0].id, branchPlan: proposal() }] }, ["branchPlan"], "branch-fill", true);
  const accepted = completed.workflowState.outlinePlans.find((row) => row.id === plan.id)!.items[0].branchPlan!;
  assert.deepEqual(accepted.options[0], original.options[0]);
  assert.equal(accepted.options.length, 2);
  assert.equal(accepted.options[1].id, "trace");
});

test("ALWAYS accepts empty conditions and keeps inactive authored conditions", () => {
  const always: BranchPlan = { ...proposal(), triggerMode: "ALWAYS", triggerConditions: [] };
  const { blueprint, plan } = fixture(always);
  assert.deepEqual(getMissingFormFillFields(blueprint, plan.id, ["branchPlan"]), []);
  const output = { items: [{ id: plan.items[0].id, branchPlan: always }] };
  assert.deepEqual(findEmptyFormFillFields(blueprint, plan.id, output, ["branchPlan"]), []);
  plan.items[0].branchPlan = { ...always, triggerTiming: "", triggerConditions: ["作者保留的旧条件"] };
  const completed = completeFormFill(blueprint, plan.id, output, ["branchPlan"], "branch-fill", true);
  const accepted = completed.workflowState.outlinePlans.find((row) => row.id === plan.id)!.items[0].branchPlan!;
  assert.deepEqual(accepted.triggerConditions, ["作者保留的旧条件"]);
});

test("repair fills incomplete branch cells without rewriting valid first-pass planning", () => {
  const { blueprint, plan } = fixture();
  const firstPlan = { ...proposal(), triggerTiming: "", options: [{ id: "ask", label: "首轮已确定选项", description: "首轮影响" }, { id: "trace", label: "", description: "" }] };
  const first = { items: [{ id: plan.items[0].id, branchPlan: firstPlan }] };
  const missing = findEmptyFormFillFields(blueprint, plan.id, first, ["branchPlan"]);
  const repaired = mergeFormFillRepairOutput(plan.id, first, { items: [{ id: plan.items[0].id, branchPlan: proposal() }] }, missing) as typeof first;
  assert.equal(repaired.items[0].branchPlan.options[0].label, "首轮已确定选项");
  assert.equal(repaired.items[0].branchPlan.options[0].description, "首轮影响");
  assert.equal(repaired.items[0].branchPlan.triggerTiming, proposal().triggerTiming);
  assert.equal(repaired.items[0].branchPlan.options[1].label, proposal().options[1].label);
  assert.equal(findEmptyFormFillFields(blueprint, plan.id, repaired, ["branchPlan"]).length, 0);
});

test("branch detail fill requires selected conditional conditions and skips inactive ALWAYS conditions", () => {
  const { blueprint, plan } = fixture(proposal());
  const row = { ...blueprint.storyBible, id: plan.items[0].id, name: plan.items[0].name, kind: "criticalBranch" as const, parentId: plan.parentId, content: { ...emptyContent("criticalBranch"), triggerMode: "CONDITIONAL", triggerTiming: "归还登记后" } };
  blueprint.criticalBranches.push(row);
  assert.equal(findEmptyFormFillFields(blueprint, row.id, { content: { triggerConditions: [] } }, ["triggerConditions"]).length, 1);
  assert.equal(findEmptyFormFillFields(blueprint, row.id, { content: { triggerConditions: ["已查阅归还登记"] } }, ["triggerConditions"]).length, 0);
  row.content.triggerMode = "ALWAYS";
  assert.deepEqual(getMissingFormFillFields(blueprint, row.id, ["triggerConditions"]), []);
  assert.deepEqual(findEmptyFormFillFields(blueprint, row.id, { content: { triggerConditions: [] } }, ["triggerConditions"]), []);
  assert.match(getFormFillTarget(blueprint, row.id, ["triggerConditions"]).prompt, /CONDITIONAL/);
});

test("repair replaces AI undecided branch cells while preserving neighboring concrete values", () => {
  const { blueprint, plan } = fixture();
  const first = { items: [{ id: plan.items[0].id, branchPlan: { ...proposal(), triggerTiming: "待定", options: [{ id: "ask", label: "首轮确定选项", description: "" }, { id: "trace", label: "待定", description: "" }] } }] };
  const missing = findEmptyFormFillFields(blueprint, plan.id, first, ["branchPlan"]);
  const repaired = mergeFormFillRepairOutput(plan.id, first, { items: [{ id: plan.items[0].id, branchPlan: proposal() }] }, missing) as typeof first;
  assert.equal(findEmptyFormFillFields(blueprint, plan.id, repaired, ["branchPlan"]).length, 0);
  assert.equal(repaired.items[0].branchPlan.options[0].label, "首轮确定选项");
  assert.equal(repaired.items[0].branchPlan.options[1].label, "检查书页痕迹");
});
