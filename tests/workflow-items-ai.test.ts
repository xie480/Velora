import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { emptyContent, entityFields, storyInputSchema } from "../src/shared/workflow.js";
import type { Blueprint, WorkflowEntity } from "../src/shared/workflow.js";
import { applyWorkflowCommand, completeGeneration, createBlueprint, getGenerationTarget } from "../src/shared/workflowEngine.js";
import { ITEM_AUTHORING_GUIDANCE } from "../src/shared/workflowAuthoringAI.js";
import { referenceContext, ruleAuthoringContext } from "../src/shared/workflowContext.js";
import { completeFormFill, findEmptyFormFillFields, getFormFillTarget } from "../src/shared/workflowFormAI.js";
import type { ItemDefinition } from "../src/shared/workflowItems.js";

function fixture() {
  const blueprint = applyWorkflowCommand(createBlueprint(), { type: "configureChapters", counts: [1] });
  function entity(kind: WorkflowEntity["kind"], id: string): WorkflowEntity {
    const content = emptyContent(kind);
    for (const field of entityFields[kind].filter((field) => field.required)) {
      if (field.type === "text") content[field.key] = "已确定的人物与故事设定";
      if (field.type === "textList") content[field.key] = ["坚持调查真相"];
    }
    return { ...blueprint.storyBible, id, name: id, kind, status: "APPROVED", content };
  }
  blueprint.storyInput = storyInputSchema.parse({ ...blueprint.storyInput, name: "道具调查", genre: "悬疑", outline: "调查档案馆失踪事件" });
  blueprint.storyBible = entity("storyBible", "story-bible");
  blueprint.storyBible.content.locations = ["档案馆", "工坊"];
  blueprint.characters = [entity("character", "lin"), entity("character", "mei")];
  blueprint.characters[0].content.dynamicAttributes = [{ key: "courage", label: "勇气", min: 0, max: 100, initial: 40 }];
  blueprint.workflowState.outlinePlans.find((plan) => plan.stageId === "characters")!.items = blueprint.characters.map((row) => ({ id: row.id, name: row.name, kind: "character", source: "USER", purpose: "参与调查", required: true, enabled: true, relatedIds: [], userModified: false }));
  blueprint.relationships = entity("relationships", "relationships");
  blueprint.relationships.content = { summary: "已确认规则", relationships: [], ruleCatalog: {
    playerAttributes: [], relationshipMetrics: [{ fromId: "lin", toId: "mei", key: "trust", label: "信任", min: 0, max: 100, initial: 10 }],
    flags: [{ key: "ready", label: "准备完毕", type: "boolean", initial: false }], events: [{ id: "read_register", name: "读过登记", initial: false }],
  } };
  const item: ItemDefinition = {
    id: "pass", name: "通行证", description: "进入档案室的凭证", purpose: "解锁档案室", keyItem: true, worldQuantity: 1,
    unique: true, consumable: false, stackable: false, initialOwners: [], initialLocations: [{ location: "档案馆", quantity: 1 }],
    characterLinks: [{ characterId: "lin", role: "creator", notes: "" }],
    acquisitionPaths: [{ id: "find_pass", name: "探索档案馆", kind: "explore", source: { kind: "location", location: "档案馆" }, recipientId: "player", quantity: 1,
      condition: { kind: "all", conditions: [{ kind: "attribute", subjectId: "lin", key: "courage", op: "gte", value: 50 }, { kind: "flag", key: "ready", op: "eq", value: true }] },
      once: true, missable: true, eventIds: ["read_register"], notes: "" }],
  };
  blueprint.itemCatalog = entity("itemCatalog", "item-catalog");
  blueprint.itemCatalog.content = { summary: "已确定的道具与获取方式", items: [item] };
  const ending = entity("ending", "ending-item");
  ending.status = "DRAFT";
  blueprint.endings.push(ending);
  blueprint.workflowState.outlinePlans.find((plan) => plan.stageId === "endings")!.items = [{ id: ending.id, name: ending.name, kind: "ending", source: "USER", purpose: "追查真相", required: true, enabled: true, relatedIds: [], userModified: false }];
  return { blueprint, item, ending, entity };
}

function generating(blueprint: Blueprint, targetId: string, token = "items-fill"): Blueprint {
  const next = structuredClone(blueprint);
  const row = [next.itemCatalog, ...next.chapters, ...next.criticalBranches].find((candidate) => candidate?.id === targetId)!;
  row.status = "GENERATING";
  next.workflowState.activeGeneration = { token, targetId, startedAt: new Date().toISOString(), previousStatus: "PENDING_REVIEW", providerContext: null };
  return next;
}

test("full and selected item authoring receive complete approved prerequisites and the independent-stage contract", () => {
  const { blueprint, item } = fixture();
  const row = blueprint.itemCatalog!;
  for (const target of [getGenerationTarget(blueprint, row.id), getFormFillTarget(blueprint, row.id, ["items"])]) {
    assert.match(target.prompt, /道具与获取路径/);
    assert.match(target.prompt, /acquisitionPathId/);
    const serialized = JSON.stringify(target.context);
    for (const token of ["courage", "trust", "read_register", "档案馆", "find_pass"]) assert.ok(serialized.includes(token), token);
    const content = "kind" in target ? row.content : { items: [item] };
    assert.equal(target.schema.safeParse({ content }).success, true);
    assert.match(JSON.stringify(z.toJSONSchema(target.schema, { unrepresentable: "any" })), /acquisitionPaths/);
  }
  assert.match(ITEM_AUTHORING_GUIDANCE, /同一批.*稳定道具 ID/);
  assert.match(ITEM_AUTHORING_GUIDANCE, /null.*不能.*无条件/);
});

test("earlier character and base targets cannot see future items while later targets retain exact paths and approval sources", () => {
  const { blueprint, item, ending } = fixture();
  for (const owner of [blueprint.characters[0], blueprint.relationships!]) {
    const context = ruleAuthoringContext(blueprint, owner)!;
    assert.ok(!JSON.stringify(context).includes("find_pass"));
    assert.deepEqual(context.ruleCatalog?.items, []);
    assert.equal(Object.hasOwn(context, "itemCatalog"), false);
    assert.deepEqual(referenceContext(blueprint, owner, [blueprint.itemCatalog!]), []);
    for (const target of [getGenerationTarget(blueprint, owner.id), getFormFillTarget(blueprint, owner.id, [owner.kind === "character" ? "dynamicAttributes" : "ruleCatalog"])]) assert.ok(!JSON.stringify(target.context).includes("find_pass"));
  }
  const context = ruleAuthoringContext(blueprint, ending)!;
  assert.deepEqual(context.itemCatalog?.content?.items, [item]);
  assert.deepEqual(context.catalogSources.items, { stageId: "items", entityId: "item-catalog", status: "APPROVED", approved: true });
  assert.equal(referenceContext(blueprint, ending, [blueprint.itemCatalog!])[0].detail, "full");
  blueprint.itemCatalog!.status = "NEEDS_REVIEW";
  const unapproved = ruleAuthoringContext(blueprint, ending)!;
  assert.deepEqual(unapproved.ruleCatalog?.items, []);
  assert.equal(unapproved.itemCatalog?.content, null);
  assert.equal(unapproved.catalogSources.items?.approved, false);
});

test("item AI schemas preserve explicit unresolved values and require all nested path keys", () => {
  const { blueprint, item } = fixture();
  const row = blueprint.itemCatalog!;
  const unresolved = { ...item, worldQuantity: null, acquisitionPaths: [{ ...item.acquisitionPaths[0], condition: null }] };
  for (const target of [getGenerationTarget(blueprint, row.id), getFormFillTarget(blueprint, row.id, ["items"])]) {
    const output = { content: "kind" in target ? { ...row.content, items: [unresolved] } : { items: [unresolved] } };
    const parsed = target.schema.parse(output) as { content: { items: ItemDefinition[] } };
    assert.equal(parsed.content.items[0].worldQuantity, null);
    assert.equal(parsed.content.items[0].acquisitionPaths[0].condition, null);
    const { condition: _condition, ...omitted } = item.acquisitionPaths[0];
    assert.equal(target.schema.safeParse({ content: { ...output.content, items: [{ ...item, acquisitionPaths: [omitted] }] } }).success, false);
    assert.equal(target.schema.safeParse({ content: { ...output.content, items: [{ ...item, acquisitionPaths: [{ ...item.acquisitionPaths[0], chapterIds: [blueprint.chapters[0].id] }] }] } }).success, false);
  }
  assert.deepEqual(findEmptyFormFillFields(blueprint, row.id, { content: { items: [item] } }, ["items"]), [], "empty notes are intentional typed values");
  assert.equal(findEmptyFormFillFields(blueprint, row.id, { content: { items: [unresolved] } }, ["items"]).length, 1);
  assert.throws(() => completeFormFill(generating(blueprint, row.id), row.id, { content: { items: [unresolved] } }, ["items"], "items-fill"), /空白|不确定|待补全/);
  assert.deepEqual(blueprint.itemCatalog!.content.items, [item]);
});

test("item replacements preserve existing item and acquisition path identities but new catalogs may propose stable ids", () => {
  const { blueprint, item } = fixture();
  const row = blueprint.itemCatalog!;
  for (const target of [getGenerationTarget(blueprint, row.id), getFormFillTarget(blueprint, row.id, ["items"])]) {
    const content = "kind" in target ? row.content : { items: [item] };
    assert.equal(target.schema.safeParse({ content: { ...content, items: [{ ...item, id: "replacement" }] } }).success, false);
    assert.equal(target.schema.safeParse({ content: { ...content, items: [{ ...item, acquisitionPaths: [{ ...item.acquisitionPaths[0], id: "replacement_path" }] }] } }).success, false);
  }
  row.content.items = [];
  assert.equal(getGenerationTarget(blueprint, row.id).schema.safeParse({ content: { ...row.content, items: [item] } }).success, true);
});

test("item AI fill validates same-batch references and rejects invented people, locations and rules without mutating drafts", () => {
  const { blueprint, item } = fixture();
  const row = blueprint.itemCatalog!;
  const token: ItemDefinition = { ...item, id: "token", name: "筹码", keyItem: false, acquisitionPaths: [], initialLocations: [], characterLinks: [] };
  const pass = { ...item, acquisitionPaths: [{ ...item.acquisitionPaths[0], condition: { kind: "item" as const, ownerId: "player", itemId: "token", op: "gte" as const, value: 1 } }] };
  const filled = completeFormFill(generating(blueprint, row.id), row.id, { content: { items: [pass, token] } }, ["items"], "items-fill");
  assert.equal((filled.itemCatalog!.content.items as ItemDefinition[])[0].acquisitionPaths[0].condition?.kind, "item");
  const generated = completeGeneration(generating(blueprint, row.id, "items-full"), row.id, { content: { ...row.content, items: [pass, token] } }, "items-full");
  assert.equal((generated.itemCatalog!.content.items as ItemDefinition[]).length, 2);
  const invalid: ItemDefinition[] = [
    { ...item, characterLinks: [{ characterId: "invented", role: "creator", notes: "" }] },
    { ...item, acquisitionPaths: [{ ...item.acquisitionPaths[0], source: { kind: "location", location: "未定义地点" } }] },
    { ...item, acquisitionPaths: [{ ...item.acquisitionPaths[0], condition: { kind: "flag", key: "invented", op: "eq", value: true } }] },
    { ...item, acquisitionPaths: [{ ...item.acquisitionPaths[0], eventIds: ["invented"] }] },
  ];
  for (const changed of invalid) {
    assert.throws(() => completeFormFill(generating(blueprint, row.id), row.id, { content: { items: [changed] } }, ["items"], "items-fill"), /道具|规则|人物|地点|事件/);
    assert.throws(() => completeGeneration(generating(blueprint, row.id, "invalid-full"), row.id, { content: { ...row.content, items: [changed] } }, "invalid-full"), /道具|规则|人物|地点|事件/);
    assert.deepEqual(row.content.items, [item]);
  }
});

test("chapter and nested choice effect schemas require explicit acquisition path bindings", () => {
  const { blueprint, entity } = fixture();
  const chapter = blueprint.chapters[0];
  const branch = entity("criticalBranch", "branch-path-schema");
  blueprint.criticalBranches.push(branch);
  const grant = { kind: "grantItem", ownerId: "player", itemId: "pass", quantity: 1, acquisitionPathId: "find_pass" };
  const { acquisitionPathId: _path, ...missing } = grant;
  const chapterSchema = getFormFillTarget(blueprint, chapter.id, ["stateEffects"]).schema;
  assert.equal(chapterSchema.safeParse({ content: { stateEffects: [grant] } }).success, true);
  assert.equal(chapterSchema.safeParse({ content: { stateEffects: [missing] } }).success, false);
  assert.equal(chapterSchema.safeParse({ content: { stateEffects: [{ kind: "consumeItem", ownerId: "player", itemId: "pass", quantity: 1 }] } }).success, true);
  const choice = { id: "enter", label: "进入", description: "进入档案室", hidden: false, unlockConditions: [], effects: [], relationshipEffects: [], futureChapterEffects: [], opensRoutes: [], closesRoutes: [], endingIds: [], visibilityRule: null, unlockRule: { kind: "always" }, stateEffects: [grant] };
  const choiceSchema = getFormFillTarget(blueprint, branch.id, ["choices"]).schema;
  assert.equal(choiceSchema.safeParse({ content: { choices: [choice] } }).success, true);
  assert.equal(choiceSchema.safeParse({ content: { choices: [{ ...choice, stateEffects: [missing] }] } }).success, false);
  const transfer = { kind: "transferItem", fromId: "lin", toId: "player", itemId: "pass", quantity: 1 };
  assert.equal(choiceSchema.safeParse({ content: { choices: [{ ...choice, stateEffects: [transfer] }] } }).success, false);
});
