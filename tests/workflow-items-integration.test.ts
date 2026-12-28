import assert from "node:assert/strict";
import { test } from "node:test";
import { BLUEPRINT_SCHEMA_VERSION, emptyContent, entityApprovalErrors, migrateBlueprint, stageIds, validateBlueprintStructure } from "../src/shared/workflow.js";
import { applyWorkflowCommand, createBlueprint } from "../src/shared/workflowEngine.js";
import { entityRuleErrors, runRuleChecks } from "../src/shared/workflowRuleChecks.js";
import type { Blueprint } from "../src/shared/workflow.js";

test("道具位于人物和结局之间的独立审批阶段", () => {
  assert.equal(BLUEPRINT_SCHEMA_VERSION, 6);
  assert.deepEqual(stageIds, ["story", "characters", "items", "endings", "chapters", "branches", "systems", "review"]);
  const bp = createBlueprint();
  assert.equal((bp as Blueprint & { itemCatalog?: { kind: string } }).itemCatalog?.kind, "itemCatalog");
});

test("v5迁移保留道具ID与数量，新字段待补全且下游复审，不修改原始快照", () => {
  const old = createBlueprint() as unknown as Record<string, any>;
  old.schemaVersion = 5;
  delete old.itemCatalog;
  delete old.workflowState.stageConfirmations.items;
  old.relationships = { ...old.storyBible, id: "relationships", kind: "relationships", status: "APPROVED", content: { summary: "旧关系", relationships: [], ruleCatalog: { playerAttributes: [], relationshipMetrics: [], flags: [], events: [], items: [{ id: "key", name: "旧钥匙", description: "调查关键", unique: true, consumable: false, stackable: false, initialOwners: [{ ownerId: "player", quantity: 1 }] }] } } };
  old.workflowState.stageConfirmations.characters = true;
  old.workflowState.stageConfirmations.endings = true;
  const before = JSON.stringify(old);
  const next = migrateBlueprint(old) as Blueprint & { itemCatalog: { content: { items: Array<Record<string, unknown>> }; status: string } };
  const item = next.itemCatalog.content.items[0];
  assert.equal(item.id, "key");
  assert.deepEqual(item.initialOwners, [{ ownerId: "player", quantity: 1 }]);
  assert.equal(item.unique, true);
  assert.equal(item.worldQuantity, null);
  assert.equal(Object.hasOwn(next.relationships!.content.ruleCatalog as object, "items"), false);
  assert.equal(next.workflowState.stageConfirmations.endings, false);
  assert.notEqual(next.itemCatalog.status, "APPROVED");
  assert.equal(JSON.stringify(old), before);
  assert.ok(entityApprovalErrors(next, next.itemCatalog as never).some((error) => /总量|路径|用途/.test(error)));
});

test("迁移不静默丢弃非法旧道具，当前文档也不能删除固定审批单元", () => {
  const bp = createBlueprint();
  bp.itemCatalog = null;
  assert.ok(validateBlueprintStructure(bp).some((error) => /道具与获取路径/.test(error)));
  const old = createBlueprint() as unknown as Record<string, any>;
  old.schemaVersion = 5;
  old.relationships = { ...old.storyBible, kind: "relationships", id: "relationships", content: { summary: "旧目录", relationships: [], ruleCatalog: { playerAttributes: [], relationshipMetrics: [], items: "非法内容", flags: [], events: [] } } };
  const bytes = JSON.stringify(old);
  assert.throws(() => migrateBlueprint(old), /旧道具目录格式无效/);
  assert.equal(JSON.stringify(old), bytes);
});

test("修改道具使后续结局与分支复审并保留剧情内容和道具ID", () => {
  const bp = createBlueprint();
  bp.itemCatalog!.content.summary = "原目录";
  bp.itemCatalog!.status = "PENDING_REVIEW";
  bp.endings.push({ ...bp.itemCatalog!, id: "ending", kind: "ending", content: { ...emptyContent("ending"), eligibilityRule: { kind: "always" } } });
  bp.workflowState.outlinePlans.find((plan) => plan.stageId === "endings")!.items.push({ id: "ending", name: "道具与获取路径", kind: "ending", source: "USER", purpose: "结局草稿", required: true, enabled: true, relatedIds: [], userModified: true });
  const configured = applyWorkflowCommand(bp, { type: "configureChapters", counts: [1] });
  configured.criticalBranches.push({ ...bp.itemCatalog!, id: "branch", kind: "criticalBranch", parentId: configured.chapters[0].id, content: emptyContent("criticalBranch") });
  configured.workflowState.outlinePlans.find((plan) => plan.stageId === "branches")!.items.push({ id: "branch", name: "道具与获取路径", kind: "criticalBranch", source: "USER", purpose: "剧情草稿", required: true, enabled: true, relatedIds: [], userModified: true });
  const before = JSON.stringify([configured.endings[0].content, configured.criticalBranches[0].content]);
  const next = applyWorkflowCommand(configured, { type: "updateEntity", entityId: "item-catalog", name: "道具与获取路径", content: { ...configured.itemCatalog!.content, summary: "修订目录" } });
  assert.equal(next.endings[0].status, "NEEDS_REVIEW");
  assert.equal(next.criticalBranches[0].status, "NEEDS_REVIEW");
  assert.equal(JSON.stringify([next.endings[0].content, next.criticalBranches[0].content]), before);
  assert.equal(configured.itemCatalog!.content.summary, "原目录");
  assert.equal(next.workflowState.stageConfirmations.items, false);
});

test("下游道具条件需要已审批目录且地点必须真实定义", () => {
  const bp = createBlueprint();
  bp.storyBible.status = "APPROVED";
  bp.storyBible.content.locations = ["档案室"];
  bp.relationships = { ...bp.storyBible, id: "relationships", kind: "relationships", content: emptyContent("relationships") };
  bp.itemCatalog!.content = { summary: "调查道具", items: [{ id: "key", name: "钥匙", description: "旧钥匙", purpose: "进入档案室", keyItem: true, unique: true, stackable: false, consumable: false, worldQuantity: 1, initialOwners: [], initialLocations: [{ location: "档案室", quantity: 1 }], characterLinks: [], acquisitionPaths: [{ id: "find", name: "探索发现", kind: "explore", source: { kind: "location", location: "档案室" }, recipientId: "player", quantity: 1, condition: { kind: "always" }, once: true, missable: true, eventIds: [], notes: "" }] }] };
  const ending = { ...bp.storyBible, id: "ending", kind: "ending" as const, content: { ...emptyContent("ending"), eligibilityRule: { kind: "item", ownerId: "location:不存在", itemId: "key", op: "gte", value: 1 } } };
  assert.match(entityRuleErrors(bp, ending).join("；"), /先审批道具/);
  bp.itemCatalog!.status = "APPROVED";
  assert.match(entityRuleErrors(bp, ending).join("；"), /未定义或未审批地点/);
  assert.ok(runRuleChecks(bp).some((issue) => /探索发现.*尚未关联/.test(issue.message)));
  bp.relationships.status = "DRAFT";
  bp.relationships.content.ruleCatalog = { playerAttributes: [], relationshipMetrics: [], flags: [{ key: "ready", label: "准备完成", type: "boolean", initial: false }], events: [] };
  const item = (bp.itemCatalog!.content.items as Array<{ acquisitionPaths: Array<{ condition: unknown }> }>)[0];
  item.acquisitionPaths[0].condition = { kind: "flag", key: "ready", op: "eq", value: true };
  assert.match(entityRuleErrors(bp, bp.itemCatalog!).join("；"), /必须先审批人物关系与规则底座/, "导入的已审批元数据也不能信任草稿规则定义");
});
