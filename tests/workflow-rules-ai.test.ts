import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { emptyContent, entityFields } from "../src/shared/workflow.js";
import type { WorkflowEntity } from "../src/shared/workflow.js";
import { applyWorkflowCommand, createBlueprint, getGenerationTarget } from "../src/shared/workflowEngine.js";
import { BRANCH_DETAIL_GUIDANCE, BRANCH_PLANNING_GUIDANCE, RULE_AUTHORING_GUIDANCE } from "../src/shared/workflowAuthoringAI.js";
import { ruleAuthoringContext } from "../src/shared/workflowContext.js";
import { completeFormFill, findEmptyFormFillFields, getFormFillFields, getFormFillTarget, getMissingFormFillFields } from "../src/shared/workflowFormAI.js";

function fixture() {
  const blueprint = applyWorkflowCommand(createBlueprint(), { type: "configureChapters", counts: [1] });
  function entity(kind: WorkflowEntity["kind"], id: string): WorkflowEntity {
    const content = emptyContent(kind);
    if (kind === "character" || kind === "relationships") for (const field of entityFields[kind].filter((field) => field.required)) {
      if (field.type === "text") content[field.key] = "已确定的人物设定";
      if (field.type === "textList") content[field.key] = ["重视承诺"];
    }
    return { ...blueprint.storyBible, id, name: id, kind, status: "APPROVED", content };
  }
  blueprint.characters = [entity("character", "lin"), entity("character", "unused")];
  blueprint.workflowState.outlinePlans.find((plan) => plan.stageId === "characters")!.items = blueprint.characters.map((row) => ({ id: row.id, name: row.name, kind: "character", source: "USER", purpose: "人物设定", required: true, enabled: true, relatedIds: [], userModified: false }));
  blueprint.characters[0].content.dynamicAttributes = [{ key: "courage", label: "勇气", min: 0, max: 100, initial: 40 }];
  blueprint.characters[1].status = "PENDING_REVIEW";
  blueprint.relationships = entity("relationships", "relationships");
  blueprint.relationships.content.ruleCatalog = {
    playerAttributes: [], relationshipMetrics: [],

    flags: [{ key: "door_open", label: "门已开启", type: "boolean", initial: false }], events: [{ id: "read_register", name: "读过登记", initial: false }],
  };
  blueprint.itemCatalog = entity("itemCatalog", "item-catalog");
  blueprint.itemCatalog.content = { summary: "七把不同钥匙", items: Array.from({ length: 7 }, (_, index) => ({ id: `key_${index}`, name: `钥匙 ${index}`, description: "开门凭证", purpose: "开启各自档案柜", keyItem: false, worldQuantity: 1, unique: true, consumable: false, stackable: false, initialOwners: [], initialLocations: [], characterLinks: [], acquisitionPaths: [] })) };
  const ending = entity("ending", "ending-home");
  ending.status = "PENDING_REVIEW";
  blueprint.endings = [ending];
  blueprint.workflowState.outlinePlans.find((plan) => plan.stageId === "endings")!.items = [{ id: ending.id, name: ending.name, kind: "ending", source: "USER", purpose: "回到故乡", required: true, enabled: true, relatedIds: [], userModified: false }];
  return { blueprint, ending, entity };
}

test("AI rule context retains the complete approved rule catalog and exact character attribute definitions", () => {
  const { blueprint, ending } = fixture();
  const context = ruleAuthoringContext(blueprint, ending)!;
  assert.deepEqual(context.ruleCatalog, { ...(blueprint.relationships!.content.ruleCatalog as object), items: blueprint.itemCatalog!.content.items });
  assert.deepEqual(context.characters.map((row) => row.id), ["lin"]);
  assert.deepEqual(context.characters[0].dynamicAttributes, blueprint.characters[0].content.dynamicAttributes);
  assert.equal(ruleAuthoringContext(blueprint, blueprint.storyBible), undefined);
  blueprint.relationships!.status = "NEEDS_REVIEW";
  assert.equal(ruleAuthoringContext(blueprint, ending)!.ruleCatalog, null);
});

test("full generation and selected-field fill share rule guidance and catalog context", () => {
  const { blueprint, ending } = fixture();
  for (const target of [getGenerationTarget(blueprint, ending.id), getFormFillTarget(blueprint, ending.id, ["eligibilityRule"])]) {
    assert.match(target.prompt, /eligibilityRule/);
    assert.match(target.prompt, /narrative/);
    assert.match(target.prompt, /always/);
    assert.match(target.prompt, /不得凭空/);
    assert.match(JSON.stringify(target.context), /key_6/);
    assert.match(JSON.stringify(target.context), /courage/);
  }
  assert.match(RULE_AUTHORING_GUIDANCE, /stateEffects/);
  assert.match(RULE_AUTHORING_GUIDANCE, /resolutionPoint/);
  assert.match(BRANCH_PLANNING_GUIDANCE, /triggerRule/);
  assert.match(BRANCH_DETAIL_GUIDANCE, /visibilityRule.*unlockRule/);
});

test("selected rule schemas accept nested deterministic conditions and refuse unknown condition types", () => {
  const { blueprint, ending } = fixture();
  const target = getFormFillTarget(blueprint, ending.id, ["eligibilityRule"]);
  const rule = { kind: "all", conditions: [{ kind: "attribute", subjectId: "lin", key: "courage", op: "gte", value: 60 }, { kind: "item", ownerId: "player", itemId: "key_0", op: "gte", value: 1 }] };
  assert.equal(target.schema.safeParse({ content: { eligibilityRule: rule } }).success, true);
  assert.equal(target.schema.safeParse({ content: { eligibilityRule: { kind: "custom_javascript", code: "true" } } }).success, false);
  assert.equal(target.schema.safeParse({ content: { eligibilityRule: rule, priority: 1 } }).success, false);
  assert.equal(target.schema.safeParse({ content: { eligibilityRule: null } }).success, false);
  const jsonSchema = JSON.stringify(z.toJSONSchema(target.schema, { unrepresentable: "any" }));
  assert.match(jsonSchema, /subjectId/);
  assert.match(jsonSchema, /itemId/);
});

test("AI option schemas require every rule key and accept explicit unused rules without hiding real missing gates", () => {
  const { blueprint, entity } = fixture();
  const branch = entity("criticalBranch", "branch-schema");
  branch.content.triggerMode = "ALWAYS";
  branch.content.triggerTiming = "走出门口时";
  blueprint.criticalBranches.push(branch);
  const choice = { id: "leave", label: "直接离开", description: "返回街道", hidden: false, unlockConditions: [], effects: [], relationshipEffects: [], futureChapterEffects: [], opensRoutes: [], closesRoutes: [], endingIds: [], visibilityRule: null, unlockRule: { kind: "always" }, stateEffects: [] };
  const schema = getFormFillTarget(blueprint, branch.id, ["choices"]).schema;
  assert.equal(schema.safeParse({ content: { choices: [choice] } }).success, true);
  const { visibilityRule: _visibility, ...omitted } = choice;
  assert.equal(schema.safeParse({ content: { choices: [omitted] } }).success, false);
  const fullSchema = getGenerationTarget(blueprint, branch.id).schema;
  assert.equal(fullSchema.safeParse({ content: { ...branch.content, choices: [choice] } }).success, true);
  assert.equal(fullSchema.safeParse({ content: { ...branch.content, choices: [omitted] } }).success, false);
  assert.deepEqual(findEmptyFormFillFields(blueprint, branch.id, { content: { choices: [choice] } }, ["choices"]), []);
  assert.equal(findEmptyFormFillFields(blueprint, branch.id, { content: { choices: [{ ...choice, hidden: true }] } }, ["choices"]).length, 1);
  assert.equal(findEmptyFormFillFields(blueprint, branch.id, { content: { choices: [{ ...choice, unlockRule: null }] } }, ["choices"]).length, 1);
});

test("non-hidden option visibility drafts retain undecided text during AI field filling and become mandatory when enabled", () => {
  const { blueprint, entity } = fixture();
  const plan = blueprint.workflowState.outlinePlans.find((row) => row.stageId === "branches")!;
  const branch = entity("criticalBranch", "branch-inactive-visibility");
  branch.parentId = plan.parentId;
  branch.status = "GENERATING";
  branch.content.triggerMode = "ALWAYS";
  branch.content.triggerTiming = "走出门口时";
  const first = { id: "leave", label: "直接离开", description: "返回街道", hidden: false, unlockConditions: [], effects: ["返回街道"], relationshipEffects: [], futureChapterEffects: [], opensRoutes: [], closesRoutes: [], endingIds: [], visibilityRule: { kind: "narrative", text: "待定" }, unlockRule: { kind: "always" }, stateEffects: [] };
  const choices = [first, { ...first, id: "stay", label: "留在门口", description: "继续等待" }];
  branch.content.choices = structuredClone(choices);
  blueprint.criticalBranches.push(branch);
  plan.items = [{ id: branch.id, name: branch.name, kind: "criticalBranch", source: "USER", purpose: "决定去留", required: true, enabled: true, relatedIds: [], userModified: true, branchPlan: { triggerMode: "ALWAYS", triggerTiming: "走出门口时", triggerConditions: [], triggerRule: null, options: choices.map(({ id, label, description }) => ({ id, label, description })) } }];
  plan.status = "APPROVED";
  blueprint.workflowState.activeGeneration = { token: "visibility-fill", targetId: branch.id, startedAt: new Date().toISOString(), previousStatus: "PENDING_REVIEW", providerContext: null };
  const output = { content: { choices } };
  assert.deepEqual(findEmptyFormFillFields(blueprint, branch.id, output, ["choices"]), []);
  const completed = completeFormFill(blueprint, branch.id, output, ["choices"], "visibility-fill");
  assert.deepEqual(completed.criticalBranches[0].content.choices, choices);
  assert.deepEqual(branch.content.choices, choices, "input drafts remain untouched");
  const enabled = { content: { choices: [{ ...first, hidden: true }, choices[1]] } };
  assert.equal(findEmptyFormFillFields(blueprint, branch.id, enabled, ["choices"]).length, 1);
  assert.throws(() => completeFormFill(blueprint, branch.id, enabled, ["choices"], "visibility-fill"), /空白|不确定/);
  assert.match(BRANCH_DETAIL_GUIDANCE, /hidden=false.*保留.*不生效/);
  assert.match(RULE_AUTHORING_GUIDANCE, /hidden=true.*visibilityRule.*必填/);
});

test("AI rule fill rejects invented definitions and preserves the original draft", () => {
  const { blueprint, ending } = fixture();
  const before = structuredClone(ending.content);
  ending.status = "GENERATING";
  blueprint.workflowState.activeGeneration = { token: "rule-fill", targetId: ending.id, startedAt: new Date().toISOString(), previousStatus: "PENDING_REVIEW", providerContext: null };
  assert.throws(() => completeFormFill(blueprint, ending.id, { content: { eligibilityRule: { kind: "item", ownerId: "player", itemId: "invented_key", op: "gte", value: 1 } } }, ["eligibilityRule"], "rule-fill"), /规则|道具|定义/);
  assert.deepEqual(ending.content, before);
});

test("initial rule projections cannot be selected for AI field filling", () => {
  const { blueprint, entity } = fixture();
  const row = entity("initialWorldState", "initial-world-state");
  blueprint.initialWorldState = row;
  const fields = getFormFillFields(blueprint, row.id).map((field) => field.key);
  for (const key of ["characterAttributes", "playerAttributes", "inventory", "itemInventory", "flags", "historicalEvents"]) {
    assert.equal(fields.includes(key), false, key);
    assert.throws(() => getFormFillTarget(blueprint, row.id, [key]), /字段|结构/);
  }
  assert.equal(fields.includes("characterRelationships"), true);
});

test("fill missing completes a branch trigger rule while preserving existing timing and options", () => {
  const { blueprint } = fixture();
  const plan = blueprint.workflowState.outlinePlans.find((row) => row.stageId === "branches")!;
  const branchPlan = { triggerMode: "CONDITIONAL" as const, triggerTiming: "作者指定：读完登记后", triggerConditions: ["读过登记"], triggerRule: null, options: [{ id: "ask", label: "询问", description: "询问门卫" }, { id: "leave", label: "离开", description: "直接离开" }] };
  plan.items = [{ id: "branch-a", name: "登记之后", kind: "criticalBranch", source: "USER", required: true, enabled: true, relatedIds: [], userModified: true, purpose: "决定下一步", branchPlan }];
  plan.status = "GENERATING";
  blueprint.workflowState.activeGeneration = { token: "branch-fill-rule", targetId: plan.id, startedAt: new Date().toISOString(), previousStatus: "PENDING_REVIEW", providerContext: null };
  assert.deepEqual(getMissingFormFillFields(blueprint, plan.id, ["branchPlan"]), ["branchPlan"]);
  const proposed = { ...branchPlan, triggerTiming: "AI 试图改写时机", triggerRule: { kind: "event", eventId: "read_register", occurred: true } };
  const completed = completeFormFill(blueprint, plan.id, { items: [{ id: "branch-a", branchPlan: proposed }] }, ["branchPlan"], "branch-fill-rule", true);
  const accepted = completed.workflowState.outlinePlans.find((row) => row.id === plan.id)!.items[0].branchPlan!;
  assert.deepEqual(accepted.triggerRule, proposed.triggerRule);
  assert.equal(accepted.triggerTiming, branchPlan.triggerTiming);
  assert.deepEqual(accepted.options, branchPlan.options);
});
