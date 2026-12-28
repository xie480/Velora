import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { allEntities, emptyContent, entityFields } from "../src/shared/workflow.js";
import { audit, replay, type Game } from "../src/shared/runtime.js";
import { itemPathBindings } from "../src/shared/workflowItems.js";
import { applyRuleEffects, buildInitialRuleState, getRuleCatalog, type RuleEffect } from "../src/shared/workflowRules.js";
import type { Blueprint, Content, WorkflowCommand, WorkflowEntity, WorkflowResponse } from "../src/shared/workflow.js";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "velora-workflow-lifecycle-"));
process.env.DATABASE_FILE = join(temporaryDirectory, "blueprint.sqlite");
const runtime = await import("../src/server/db/index.js");
const store = await import("../src/server/services/workflowStore.js");
const { createWorkflowRoutes } = await import("../src/server/routes/workflow.js");
after(() => {
  runtime.closeDatabase();
  // Only the exact directory created for this test is disposable; no user project data is touched.
  assert.equal(dirname(resolve(temporaryDirectory)), resolve(tmpdir()));
  rmSync(temporaryDirectory, { recursive: true, force: true });
});

function fixtureContent(blueprint: Blueprint, entity: WorkflowEntity): Content {
  const content = emptyContent(entity.kind);
  for (const field of entityFields[entity.kind]) {
    if (field.type === "text") content[field.key] = `${field.label}：围绕校园照片调查展开`;
    if (field.type === "textList") content[field.key] = field.required ? ["调查线"] : [];
    if (field.type === "referenceList") content[field.key] = allEntities(blueprint).filter((row) => row.kind === field.referenceKind).map((row) => row.id);
    if (field.type === "number") content[field.key] = entity.content[field.key];
  }
  if (entity.kind === "storyBible") content.locations = ["学院", "档案室"];
  if (entity.kind === "character") content.dynamicAttributes = [{ key: "trust", label: "信任", min: 0, max: 100, initial: 20 }];
  if (entity.kind === "relationships") content.relationships = [{ fromCharacterId: blueprint.characters[0].id, toCharacterId: blueprint.characters[1].id, relationship: "合作调查，尚未完全信任" }];
  if (entity.kind === "relationships") content.ruleCatalog = { playerAttributes: [], relationshipMetrics: [], flags: [{ key: "promise", label: "保密承诺", type: "boolean", initial: false }], events: [{ id: "noteFound", name: "发现档案笔记", initial: false }] };
  if (entity.kind === "itemCatalog") content.items = [
    { id: "photo", name: "旧照片", description: "调查起点", purpose: "触发照片调查和分支", keyItem: true, unique: true, consumable: false, stackable: false, worldQuantity: 1, initialOwners: [{ ownerId: "player", quantity: 1 }], initialLocations: [], characterLinks: [], acquisitionPaths: [{ id: "initial-photo", name: "开局持有照片", kind: "initial", source: { kind: "world", description: "故事开始前收到的旧照片" }, recipientId: "player", quantity: 1, condition: { kind: "always" }, once: true, missable: false, eventIds: [], notes: "通过开局分配持有，不需要剧情获得效果" }] },
    { id: "archive-note", name: "档案笔记", description: "档案室保留的调查笔记", purpose: "发现后交给同伴核对照片来源", keyItem: true, unique: true, consumable: false, stackable: false, worldQuantity: 1, initialOwners: [], initialLocations: [{ location: "档案室", quantity: 1 }], characterLinks: [{ characterId: blueprint.characters[0].id, role: "related", notes: "负责核对笔记，不代表开局持有" }], acquisitionPaths: [
      { id: "find-note", name: "探索档案室", kind: "explore", source: { kind: "location", location: "档案室" }, recipientId: "player", quantity: 1, condition: { kind: "item", ownerId: "player", itemId: "photo", op: "gte", value: 1 }, once: true, missable: false, eventIds: ["noteFound"], notes: "在第一章找到笔记" },
      { id: "share-note", name: "交给同伴", kind: "gift", source: { kind: "character", characterId: "player" }, recipientId: blueprint.characters[0].id, quantity: 1, condition: { kind: "item", ownerId: "player", itemId: "archive-note", op: "gte", value: 1 }, once: true, missable: true, eventIds: [], notes: "第一章公开照片选项中转交" },
    ] },
  ];
  if (entity.kind === "ending") { content.endingType = "NORMAL"; content.eligibilityRule = { kind: "flag", key: "promise", op: "eq", value: true }; }
  if (entity.kind === "chapterCharacterPlan") content.characters = blueprint.characters.map((character) => ({ characterId: character.id, startState: "谨慎", goal: "找到照片来源", mentalChange: "建立信任", relationshipChange: "愿意合作", knownInformation: ["照片存在"], forbiddenInformation: ["旧案真相"], attributeChanges: [{ key: "trust", delta: 5 }], endState: "愿意共享线索" }));
  if (entity.kind === "chapter" && entity.id === blueprint.chapters[0].id) content.stateEffects = [{ kind: "transferItem", fromId: "location:档案室", toId: "player", itemId: "archive-note", quantity: 1, acquisitionPathId: "find-note" }, { kind: "recordEvent", eventId: "noteFound" }];
  if (entity.kind === "criticalBranch") {
    const plan = blueprint.workflowState.outlinePlans.flatMap((plan) => plan.items).find((item) => item.id === entity.id)!.branchPlan!;
    content.triggerMode = plan.triggerMode; content.triggerTiming = plan.triggerTiming; content.triggerConditions = plan.triggerConditions; content.triggerRule = plan.triggerRule ?? null;
    content.choices = plan.options.map((option, index) => ({ ...option, hidden: index === 1, unlockConditions: index === 1 ? ["获得保密承诺"] : [], effects: [option.label], relationshipEffects: ["影响信任"], futureChapterEffects: ["改变第二章调查方式"], opensRoutes: ["调查线"], closesRoutes: [], endingIds: blueprint.endings.map((ending) => ending.id), visibilityRule: index === 1 ? { kind: "flag", key: "promise", op: "eq", value: true } : null, unlockRule: index === 1 ? { kind: "flag", key: "promise", op: "eq", value: true } : { kind: "always" }, stateEffects: [{ kind: "setFlag", key: "promise", value: true }] }));
    if (entity.parentId === blueprint.chapters[0].id) {
      const choices = content.choices as Array<Record<string, any>>;
      choices[0].unlockRule = { kind: "item", ownerId: "player", itemId: "archive-note", op: "gte", value: 1 };
      choices[0].stateEffects.push({ kind: "transferItem", fromId: "player", toId: blueprint.characters[0].id, itemId: "archive-note", quantity: 1, acquisitionPathId: "share-note" });
    }
  }
  if (entity.kind === "gameSystem") content.configuration = { clueVisibility: "公开或仅本人可见" };
  if (entity.kind === "initialWorldState") {
    content.initialLocation = "学院"; content.accessibleLocations = ["学院", "档案室"];
    content.characterLocations = Object.fromEntries(blueprint.characters.map((character) => [character.id, "学院"]));
    content.characterAttributes = Object.fromEntries(blueprint.characters.map((character) => [character.id, { trust: 20 }]));
  }
  return content;
}

test("八阶段经真实 Workflow API 与 SQLite 完成 Finalize，道具路径与数量分布导出重导入保持一致", async () => {
  let modelCalls = 0;
  const routes = createWorkflowRoutes(async (prompt) => {
    modelCalls++;
    assert.ok(prompt.includes("JSON Schema"));
    assert.ok(prompt.includes("学院照片调查"));
    const blueprint = store.getWorkingBlueprint().blueprint;
    const targetId = blueprint.workflowState.activeGeneration!.targetId;
    if (targetId === "blueprint-review") return { issues: [] };
    const plan = blueprint.workflowState.outlinePlans.find((row) => row.id === targetId);
    if (plan) {
      const kind = plan.stageId === "characters" ? "character" : plan.stageId === "endings" ? "ending" : plan.stageId === "branches" ? "criticalBranch" : "gameSystem";
      const names = kind === "character" ? ["Alice", "Bob"] : kind === "ending" ? ["Normal End"] : kind === "criticalBranch" ? ["是否公开照片"] : ["线索系统"];
      return { items: names.map((name) => ({ name, kind, source: "AI", purpose: "推进调查线并为结局提供必要依据", required: true, enabled: true, relatedIds: [], ...(kind === "criticalBranch" ? { branchPlan: { triggerMode: "CONDITIONAL", triggerTiming: "取得照片后、与同伴分别前", triggerConditions: ["已取得照片"], triggerRule: { kind: "item" as const, ownerId: "player", itemId: "photo", op: "gte" as const, value: 1 }, options: [{ id: "reveal", label: "公开照片", description: "向同伴共享调查线索" }, { id: "keep", label: "暂时保密", description: "保留照片继续独自核查" }] } } : {}) })) };
    }
    return { content: fixtureContent(blueprint, allEntities(blueprint).find((row) => row.id === targetId)!) };
  });
  let state = await (await routes.request("/")).json() as WorkflowResponse;
  async function post(path: string, data: Record<string, unknown>, expectedStatus = 200): Promise<WorkflowResponse> {
    const response = await routes.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...data, revision: state.revision }) });
    const body = await response.json();
    assert.equal(response.status, expectedStatus, JSON.stringify(body));
    state = body as WorkflowResponse;
    return state;
  }
  async function command(command: WorkflowCommand): Promise<void> { await post("/commands", { command }); }
  async function waitForGeneration(): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt++) {
      state = await (await routes.request("/")).json() as WorkflowResponse;
      if (!state.blueprint.workflowState.activeGeneration) break;
      await delay(5);
    }
    assert.equal(state.blueprint.workflowState.activeGeneration, null);
  }
  async function generate(targetId: string): Promise<void> {
    await post("/generate", { targetId }, 202);
    await waitForGeneration();
    const target = targetId === "blueprint-review" ? state.blueprint.workflowState.review : state.blueprint.workflowState.outlinePlans.find((row) => row.id === targetId) ?? allEntities(state.blueprint).find((row) => row.id === targetId)!;
    assert.equal(target.status, "PENDING_REVIEW", JSON.stringify(target));
  }
  async function approveEntity(id: string): Promise<void> { await generate(id); await command({ type: "approveEntity", entityId: id }); }
  async function approveOutline(id: string): Promise<void> {
    const plan = state.blueprint.workflowState.outlinePlans.find((row) => row.id === id)!;
    if (plan.status !== "PENDING_REVIEW") await generate(id);
    const beforeCount = allEntities(state.blueprint).length;
    const callsBeforeApproval = modelCalls;
    await command({ type: "approveOutline", outlineId: id });
    assert.equal(modelCalls, callsBeforeApproval, "确认清单不会隐式请求生成详情");
    assert.ok(allEntities(state.blueprint).length >= beforeCount);
  }
  await command({ type: "updateStoryInput", input: { ...state.blueprint.storyInput, name: "学院照片调查", genre: "悬疑", outline: "调查照片与旧校园秘密", presetCharacters: ["Alice", "Bob"] } });
  await approveEntity("story-bible");
  const callsBeforeStoryConfirmation = modelCalls;
  await post("/commands", { command: { type: "confirmStage", stageId: "story" } }, 202);
  await waitForGeneration();
  assert.equal(modelCalls, callsBeforeStoryConfirmation + 1, "首次确认基础设定会启动一次人物规划");
  await approveOutline("outline-characters");
  assert.equal(state.blueprint.characters.every((row) => row.status === "DRAFT"), true);
  for (const character of state.blueprint.characters) await approveEntity(character.id);
  await approveEntity("relationships"); await command({ type: "confirmStage", stageId: "characters" });
  assert.equal(state.blueprint.workflowState.currentStage, "items");
  assert.equal(state.blueprint.itemCatalog!.status, "DRAFT");
  await approveEntity(state.blueprint.itemCatalog!.id); await command({ type: "confirmStage", stageId: "items" });
  assert.equal(state.blueprint.workflowState.stageConfirmations.items, true);
  assert.equal(Object.hasOwn(state.blueprint.relationships!.content.ruleCatalog as object, "items"), false);
  await approveOutline("outline-endings"); for (const ending of state.blueprint.endings) await approveEntity(ending.id);
  await command({ type: "confirmStage", stageId: "endings" });
  await command({ type: "configureChapters", counts: [2] });
  assert.equal(state.blueprint.chapters.length, 2);
  for (const volume of state.blueprint.volumes) await approveEntity(volume.id);
  for (const chapter of state.blueprint.chapters) await approveEntity(chapter.id);
  await command({ type: "confirmStage", stageId: "chapters" });
  for (const chapter of state.blueprint.chapters) {
    await approveEntity(state.blueprint.chapterCharacterPlans.find((row) => row.parentId === chapter.id)!.id);
    await approveOutline(`outline-branches-${chapter.id}`);
    for (const branch of state.blueprint.criticalBranches.filter((row) => row.parentId === chapter.id)) await approveEntity(branch.id);
  }
  await command({ type: "confirmStage", stageId: "branches" });
  await approveOutline("outline-systems"); for (const system of state.blueprint.gameSystems) await approveEntity(system.id);
  await approveEntity("initial-world-state"); await command({ type: "confirmStage", stageId: "systems" });
  const baselineInventory = state.blueprint.initialWorldState!.content.itemInventory as Record<string, Record<string, number>>;
  assert.equal(baselineInventory.player.photo, 1);
  assert.equal(baselineInventory.player["archive-note"], 0);
  assert.equal(baselineInventory["location:档案室"]["archive-note"], 1);
  assert.equal(baselineInventory[state.blueprint.characters[0].id]["archive-note"], 0, "剧情人物关联不生成开局持有");
  const finding = itemPathBindings(state.blueprint, "archive-note", "find-note");
  const sharing = itemPathBindings(state.blueprint, "archive-note", "share-note");
  assert.deepEqual(finding.map((binding) => binding.entityId), [state.blueprint.chapters[0].id]);
  assert.equal(sharing[0].chapterId, state.blueprint.chapters[0].id);
  assert.equal(sharing[0].choiceId, "reveal");
  const initialState = buildInitialRuleState(state.blueprint);
  const catalog = getRuleCatalog(state.blueprint);
  const afterChapter = applyRuleEffects(state.blueprint.chapters[0].content.stateEffects as RuleEffect[], initialState, catalog, state.blueprint.characters);
  assert.equal(afterChapter.ok, true);
  if (afterChapter.ok) {
    assert.equal(afterChapter.state.inventory["location:档案室"]["archive-note"], 0);
    assert.equal(afterChapter.state.inventory.player["archive-note"], 1);
    assert.equal(afterChapter.state.events.noteFound, true);
    const branch = state.blueprint.criticalBranches.find((row) => row.parentId === state.blueprint.chapters[0].id)!;
    const reveal = (branch.content.choices as Array<{ id: string; stateEffects: RuleEffect[] }>).find((choice) => choice.id === "reveal")!;
    const afterChoice = applyRuleEffects(reveal.stateEffects, afterChapter.state, catalog, state.blueprint.characters);
    assert.equal(afterChoice.ok, true);
    if (afterChoice.ok) { assert.equal(afterChoice.state.inventory.player["archive-note"], 0); assert.equal(afterChoice.state.inventory[state.blueprint.characters[0].id]["archive-note"], 1); }
  }
  assert.equal(initialState.inventory["location:档案室"]["archive-note"], 1, "局部求值不修改前置初态，也不模拟完整剧情");
  await generate("blueprint-review");
  assert.equal(state.blueprint.workflowState.review.issues.some((issue) => issue.severity === "ERROR"), false);
  await command({ type: "approveReview" }); await command({ type: "confirmStage", stageId: "review" });
  await post("/versions", { description: "完整八阶段蓝图", userNote: "模型响应为确定性测试夹具", finalize: true }, 201);
  assert.equal(state.versions[0].finalized, true);
  // 经真实定稿读取运行图，验证道具转交、人物增量、存档和第二份快照的隔离。
  const { runtimeRoutes } = await import("../src/server/routes/runtime.js");
  // 旧引擎没有结算人物变化，不能把旧索引绑定到新场景，也不能覆盖原记录。
  runtime.sqlite.prepare("INSERT INTO runtime_save(source, slot, path) VALUES ('1', 1, '[0]')").run();
  runtime.sqlite.prepare("INSERT INTO runtime_text(source, path, body, line) VALUES ('1', '[]', '旧稿', '')").run();
  const initial = await (await runtimeRoutes.request("/1")).json();
  assert.deepEqual(initial.slots, {});
  assert.deepEqual(initial.texts, {});
  const game: Game = initial.game;
  const report = audit(game);
  assert.deepEqual(report.issues, []);
  const path = report.routes[state.blueprint.endings[0].id];
  const end = replay(game, path);
  for (const actor of state.blueprint.characters)
    assert.equal(end.rules.attributes[actor.id].trust, 30);
  assert.equal(end.rules.inventory[state.blueprint.characters[0].id]["archive-note"], 1);
  /** 将操作写入当前定稿，返回 HTTP 状态供断言。 */
  async function persist(action: object) {
    const response = await runtimeRoutes.request("/1", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(action),
    });
    return response.status;
  }
  assert.equal(await persist({ action: "save", path, slot: 1 }), 200);
  assert.equal(await persist({ action: "save", path: [0, 1], slot: 1 }), 422);
  const draft = { body: "档案室关门了。", line: "明天见。" };
  assert.equal(await persist({ action: "edit", path: [], draft }), 200);
  await post("/versions", { description: "第二份定稿", userNote: "", finalize: true }, 201);
  const second = await (await runtimeRoutes.request("/2")).json();
  assert.deepEqual(second.slots, {});
  assert.deepEqual(second.texts, {});
  const first = await (await runtimeRoutes.request("/1")).json();
  assert.deepEqual(first.texts["[]"], draft);
  assert.deepEqual(replay(first.game, first.slots[1]), end);
  await post("/versions", { description: "未定稿", userNote: "", finalize: false }, 201);
  assert.equal((await runtimeRoutes.request("/3")).status, 409);
  assert.deepEqual(runtime.sqlite.prepare("SELECT path FROM runtime_save WHERE source='1'").get(), { path: "[0]" });
  assert.deepEqual(runtime.sqlite.prepare("SELECT body FROM runtime_text WHERE source='1'").get(), { body: "旧稿" });
  const frozen = JSON.stringify((await (await routes.request("/versions/1")).json() as { blueprint: Blueprint }).blueprint);
  const exported = await (await routes.request("/export")).json() as Blueprint;
  const preview = await (await routes.request("/import/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "blueprint", data: exported }) })).json() as { valid: boolean };
  assert.equal(preview.valid, true);
  await post("/import", { kind: "blueprint", data: exported, confirmed: true });
  assert.equal(state.blueprint.workflowState.stageConfirmations.review, true);
  assert.deepEqual(state.blueprint.initialWorldState!.content.itemInventory, baselineInventory);
  assert.deepEqual(itemPathBindings(state.blueprint, "archive-note", "share-note"), sharing);
  const character = state.blueprint.characters[0];
  const chapterContent = JSON.stringify(state.blueprint.chapters.map((row) => row.content));
  await command({ type: "updateEntity", entityId: character.id, name: character.name, content: { ...character.content, desire: "寻找失踪的家人" } });
  assert.equal(state.blueprint.endings[0].status, "NEEDS_REVIEW");
  assert.equal(JSON.stringify(state.blueprint.chapters.map((row) => row.content)), chapterContent);
  const blocked = await routes.request("/versions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision: state.revision, finalize: true }) });
  assert.equal(blocked.status, 409);
  assert.equal(JSON.stringify((await (await routes.request("/versions/1")).json() as { blueprint: Blueprint }).blueprint), frozen);
  assert.equal(store.getWorkingBlueprint().revision, state.revision);
  assert.ok(modelCalls >= 19, "全流程实际请求了独立道具阶段、规划、详情和检查单元");
});
