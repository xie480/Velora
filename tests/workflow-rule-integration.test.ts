import assert from "node:assert/strict";
import { test } from "node:test";
import { BLUEPRINT_SCHEMA_VERSION, emptyContent, entityApprovalErrors, migrateBlueprint, stages, validateBlueprintStructure } from "../src/shared/workflow.js";
import { applyWorkflowCommand, createBlueprint } from "../src/shared/workflowEngine.js";
import { runRuleChecks } from "../src/shared/workflowRuleChecks.js";
import { emptyRuleCatalog } from "../src/shared/workflowRules.js";
import type { Blueprint, WorkflowEntity } from "../src/shared/workflow.js";

function row(kind: WorkflowEntity["kind"], id: string): WorkflowEntity {
  return { id, kind, parentId: null, name: id, status: "PENDING_REVIEW", source: "USER", userModified: false, revision: 1, dependencies: [], reviewReasons: [], content: emptyContent(kind) };
}
function fixture(): Blueprint {
  const bp = createBlueprint();
  bp.characters = [row("character", "alice")];
  bp.characters[0].status = "APPROVED";
  bp.characters[0].content.dynamicAttributes = [{ key: "courage", label: "勇气", min: 0, max: 100, initial: 20 }];
  bp.relationships = row("relationships", "relationships");
  bp.itemCatalog!.status = "APPROVED";
  bp.itemCatalog!.content.summary = "本故事不使用道具";
  return bp;
}

test("规则底座位于第二阶段，Schema v6保留旧文本并撤销过期审批", () => {
  assert.equal(BLUEPRINT_SCHEMA_VERSION, 6);
  assert.match(stages[1].name, /规则/);
  const old = fixture() as unknown as Record<string, unknown>;
  old.schemaVersion = 4;
  const bp = old as unknown as Blueprint;
  delete bp.relationships!.content.ruleCatalog;
  bp.relationships!.status = "APPROVED";
  bp.workflowState.stageConfirmations.characters = true;
  const ending = row("ending", "ending-1");
  ending.status = "APPROVED";
  ending.content.itemRequirements = ["需要旧钥匙"];
  delete ending.content.eligibilityRule;
  bp.endings.push(ending);
  const migrated = migrateBlueprint(old) as Blueprint;
  assert.equal(migrated.schemaVersion, 6);
  assert.deepEqual(migrated.endings[0].content.itemRequirements, ["需要旧钥匙"]);
  assert.equal(migrated.relationships!.status, "NEEDS_REVIEW");
  assert.equal(migrated.endings[0].status, "NEEDS_REVIEW");
  assert.equal(migrated.workflowState.stageConfirmations.characters, false);
  assert.equal((old as unknown as Blueprint).relationships!.status, "APPROVED", "迁移不得修改原始历史快照");
});

test("人物属性与道具条件必须引用既有定义，文本条件不能默认通过", () => {
  const bp = fixture();
  const ending = row("ending", "ending-1");
  ending.content.prerequisites = ["勇气足够且拿到钥匙"];
  assert.ok(entityApprovalErrors(bp, ending).some((message) => /映射|结构化/.test(message)));
  ending.content.eligibilityRule = { kind: "attribute", subjectId: "alice", key: "missing", op: "gte", value: 60 };
  assert.ok(entityApprovalErrors(bp, ending).some((message) => /missing|未定义/.test(message)));
});

test("初始世界不会允许绕过前置属性定义的另一份开局值", () => {
  const bp = fixture();
  const initial = row("initialWorldState", "initial-world");
  initial.content.characterAttributes = { alice: { courage: 90 } };
  initial.content.characterLocations = { alice: "学院" };
  initial.content.initialLocation = "学院";
  initial.content.accessibleLocations = ["学院"];
  assert.ok(entityApprovalErrors(bp, initial).some((message) => /前置|基线|同步/.test(message)));
});

test("未采纳可选结局不阻塞最终检查，否定道具条件不要求获得来源", () => {
  const bp = fixture();
  const catalog = emptyRuleCatalog();
  bp.itemCatalog!.content.items = [{ id: "key", name: "钥匙", description: "尚未获取", purpose: "用于调查", keyItem: false, worldQuantity: 1, unique: true, consumable: false, stackable: false, initialOwners: [], initialLocations: [], characterLinks: [], acquisitionPaths: [] }];
  bp.relationships!.status = "APPROVED";
  const { items: _items, ...base } = catalog;
  bp.relationships!.content.ruleCatalog = base;
  const ending = row("ending", "optional-ending");
  ending.status = "DRAFT";
  bp.endings.push(ending);
  bp.workflowState.outlinePlans.find((plan) => plan.stageId === "endings")!.items.push({ id: ending.id, name: ending.name, kind: "ending", source: "USER", purpose: "可选草稿", required: false, enabled: true, relatedIds: [], userModified: true });
  assert.deepEqual(runRuleChecks(bp).filter((issue) => issue.entityIds.includes(ending.id)), []);
  ending.status = "APPROVED";
  ending.content.eligibilityRule = { kind: "not", condition: { kind: "item", ownerId: "player", itemId: "key", op: "gte", value: 1 } };
  assert.equal(runRuleChecks(bp).some((issue) => issue.message.includes("获得效果")), false);
  ending.content.eligibilityRule = { kind: "any", conditions: [{ kind: "not", condition: { kind: "narrative", text: "已原谅同伴" } }] };
  assert.ok(runRuleChecks(bp).some((issue) => issue.severity === "WARNING" && issue.message.includes("已原谅同伴")), "OR/NOT 内的叙事条件也必须保留未知审核提示");
});

test("导入已确认的条件分支清单也必须校验结构化规则", () => {
  const bp = applyWorkflowCommand(createBlueprint(), { type: "configureChapters", counts: [1] });
  const plan = bp.workflowState.outlinePlans.find((plan) => plan.stageId === "branches")!;
  plan.status = "APPROVED";
  plan.items.push({ id: "branch-1", name: "选择", kind: "criticalBranch", source: "USER", purpose: "调查", required: true, enabled: true, relatedIds: [], userModified: false, branchPlan: { triggerMode: "CONDITIONAL", triggerTiming: "进入档案室时", triggerConditions: ["持有钥匙"], options: [{ id: "enter", label: "进入", description: "" }, { id: "leave", label: "离开", description: "" }] } });
  bp.criticalBranches.push({ ...row("criticalBranch", "branch-1"), parentId: bp.chapters[0].id, status: "DRAFT" });
  assert.ok(validateBlueprintStructure(bp).some((error) => /结构化规则/.test(error)));
});

test("显式同步初态前保留旧值，命令不修改输入且同步后要求重新审批", () => {
  const bp = createBlueprint();
  bp.relationships = row("relationships", "relationships");
  bp.relationships.status = "APPROVED";
  bp.relationships.content.summary = "已确认规则";
  bp.itemCatalog!.status = "APPROVED";
  bp.itemCatalog!.content.summary = "本故事不使用道具";
  const catalog = emptyRuleCatalog();
  catalog.flags.push({ key: "open", label: "门已开", type: "boolean", initial: false });
  const { items: _items, ...base } = catalog;
  bp.relationships.content.ruleCatalog = base;
  bp.initialWorldState = row("initialWorldState", "initial-world-state");
  bp.initialWorldState.content.flags = { open: true };
  const next = applyWorkflowCommand(bp, { type: "syncInitialRuleState" });
  assert.deepEqual(bp.initialWorldState.content.flags, { open: true });
  assert.deepEqual(next.initialWorldState!.content.flags, { open: false });
  assert.equal(next.initialWorldState!.status, "PENDING_REVIEW");
  assert.equal(next.workflowState.stageConfirmations.systems, false);
});
