/** Full AI revisions must never treat missing fields as instructions to erase authored content. */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { contentSchemas, emptyContent, entityFields, entityKinds, storyInputSchema } from "../src/shared/workflow.js";
import type { Blueprint, Content, EntityKind, WorkflowEntity, WorkflowResponse } from "../src/shared/workflow.js";
import { applyWorkflowCommand, beginGeneration, completeGeneration, createBlueprint, failGeneration, getGenerationTarget } from "../src/shared/workflowEngine.js";

let temporaryDirectory: string;
let database: typeof import("../src/server/db/index.js");
let api: typeof import("../src/server/routes/workflow.js");
let store: typeof import("../src/server/services/workflowStore.js");

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), "velora-generation-preservation-"));
  process.env.DATABASE_FILE = join(temporaryDirectory, "preservation.sqlite");
  database = await import("../src/server/db/index.js");
  api = await import("../src/server/routes/workflow.js");
  store = await import("../src/server/services/workflowStore.js");
});

after(async () => {
  database?.closeDatabase();
  if (temporaryDirectory && dirname(resolve(temporaryDirectory)) === resolve(tmpdir()) && basename(temporaryDirectory).startsWith("velora-generation-preservation-")) {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

function completeContent(kind: EntityKind): Content {
  const content = emptyContent(kind);
  for (const field of entityFields[kind]) {
    if (field.type === "text") content[field.key] = `已明确 ${field.label}`;
    if (field.type === "textList" && field.required) content[field.key] = ["已确认的前置事实"];
  }
  if (kind === "storyBible") content.locations = ["港口"];
  return content;
}

function approvedCharacter(): Blueprint {
  let blueprint = applyWorkflowCommand(createBlueprint(), {
    type: "updateStoryInput", input: storyInputSchema.parse({ name: "港口调查", genre: "悬疑", outline: "追查失踪事件" }),
  });
  blueprint = applyWorkflowCommand(blueprint, { type: "updateEntity", entityId: "story-bible", name: "Story Bible", content: completeContent("storyBible") });
  blueprint = applyWorkflowCommand(blueprint, { type: "approveEntity", entityId: "story-bible" });
  blueprint = applyWorkflowCommand(blueprint, { type: "confirmStage", stageId: "story" });
  const outlineToken = "preservation-outline";
  blueprint = completeGeneration(beginGeneration(blueprint, "outline-characters", outlineToken), "outline-characters", {
    items: [{ name: "Alice", kind: "character", source: "AI", purpose: "调查失踪事件", required: true, enabled: true, relatedIds: [] }],
  }, outlineToken);
  blueprint = applyWorkflowCommand(blueprint, { type: "approveOutline", outlineId: "outline-characters" });
  const content = { ...completeContent("character"), family: "母亲是医生", secret: "持有灯塔钥匙", likes: ["海风"] };
  blueprint = applyWorkflowCommand(blueprint, { type: "updateEntity", entityId: blueprint.characters[0].id, name: "Alice", content });
  return applyWorkflowCommand(blueprint, { type: "approveEntity", entityId: blueprint.characters[0].id });
}

function contractTarget(kind: EntityKind): { blueprint: Blueprint; row: WorkflowEntity } {
  const blueprint = createBlueprint();
  if (kind === "storyBible") return { blueprint, row: blueprint.storyBible };
  const row: WorkflowEntity = { ...blueprint.storyBible, id: `contract-${kind}`, kind, content: emptyContent(kind) };
  switch (kind) {
    case "character": blueprint.characters.push(row); break;
    case "relationships": blueprint.relationships = row; break;
    case "itemCatalog": blueprint.itemCatalog = row; break;
    case "ending": blueprint.endings.push(row); break;
    case "volume": blueprint.volumes.push(row); break;
    case "chapter": blueprint.chapters.push(row); break;
    case "chapterCharacterPlan": blueprint.chapterCharacterPlans.push(row); break;
    case "criticalBranch": blueprint.criticalBranches.push(row); break;
    case "gameSystem": blueprint.gameSystems.push(row); break;
    case "initialWorldState": blueprint.initialWorldState = row; break;
  }
  return { blueprint, row };
}

test("AI full-content contracts require every defined field while ordinary draft schemas retain defaults", () => {
  for (const kind of entityKinds) {
    const { blueprint, row } = contractTarget(kind);
    const schema = getGenerationTarget(blueprint, row.id).schema;
    const complete = emptyContent(kind);
    assert.deepEqual(contentSchemas[kind].parse({}), complete, `${kind}: manual draft defaults`);
    if (kind === "ending") {
      assert.equal(schema.safeParse({ content: complete }).success, false, "empty draft classification cannot be generated");
      complete.endingType = "TRUE";
      complete.eligibilityRule = { kind: "always" };
    }
    if (kind === "criticalBranch") {
      assert.equal(schema.safeParse({ content: complete }).success, false, "empty branch trigger cannot be generated");
      complete.triggerMode = "ALWAYS"; complete.triggerTiming = "取得照片后、离开档案室前";
    }
    assert.equal(schema.safeParse({ content: complete }).success, true, `${kind}: complete shape`);
    for (const field of entityFields[kind]) {
      const incomplete = { ...complete };
      delete incomplete[field.key];
      assert.equal(schema.safeParse({ content: incomplete }).success, false, `${kind}.${field.key}: omitted field`);
    }
    assert.equal(schema.safeParse({ content: { ...complete, unknownField: "must reject" } }).success, false, `${kind}: unknown field`);
  }
});

test("Omitted optional fields reject a revision and failure recovery preserves the authored object", () => {
  const blueprint = approvedCharacter();
  const before = structuredClone(blueprint.characters[0]);
  const token = "incomplete-revision";
  const started = beginGeneration(blueprint, before.id, token);
  const incomplete = { ...before.content, identity: "灯塔管理员" };
  delete incomplete.family;
  delete incomplete.secret;
  delete incomplete.likes;
  assert.throws(() => completeGeneration(started, before.id, { content: incomplete }, token));
  assert.deepEqual(blueprint.characters[0], before);
  const recovered = failGeneration(started, "不完整修订已拒绝");
  assert.deepEqual(recovered.characters[0].content, before.content);
  assert.equal(recovered.characters[0].status, before.status);
  assert.equal(recovered.characters[0].revision, before.revision);
  assert.equal(recovered.workflowState.activeGeneration, null);
});

test("Complete revisions preserve unrelated content and explicit optional deletions remain reviewable", () => {
  const blueprint = approvedCharacter();
  const before = blueprint.characters[0];
  const token = "complete-revision";
  const revised = completeGeneration(beginGeneration(blueprint, before.id, token), before.id, {
    content: { ...before.content, identity: "灯塔管理员" },
  }, token);
  assert.deepEqual(revised.characters[0].content, { ...before.content, identity: "灯塔管理员" });
  assert.equal(revised.characters[0].status, "PENDING_REVIEW");
  assert.equal(revised.characters[0].revision, before.revision + 1);
  const deletionToken = "explicit-deletion";
  const deleted = completeGeneration(beginGeneration(revised, before.id, deletionToken), before.id, {
    content: { ...revised.characters[0].content, family: "", likes: [] },
  }, deletionToken);
  assert.equal(deleted.characters[0].content.family, "");
  assert.deepEqual(deleted.characters[0].content.likes, []);
  assert.equal(deleted.characters[0].content.secret, before.content.secret);
  assert.equal(deleted.characters[0].status, "PENDING_REVIEW");
});

test("A failed API revision persists original optional fields and accepts a later complete retry", async () => {
  const initial = approvedCharacter();
  const before = structuredClone(initial.characters[0]);
  let output: { content: Content } = { content: { ...before.content, identity: "灯塔管理员" } };
  delete output.content.family;
  const routes = api.createWorkflowRoutes(async () => output);
  let state = store.saveWorkingBlueprint(store.getWorkingBlueprint().revision, initial);
  const revise = () => routes.request("/generate", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ revision: state.revision, targetId: before.id, mode: "revise", instructions: "只修改身份" }),
  });
  async function finished(): Promise<WorkflowResponse> {
    for (let attempt = 0; attempt < 100; attempt++) {
      const current = await (await routes.request("/")).json() as WorkflowResponse;
      if (!current.blueprint.workflowState.activeGeneration) return current;
      await delay(10);
    }
    throw new Error("Revision did not reach a terminal state");
  }
  assert.equal((await revise()).status, 202);
  state = await finished();
  assert.deepEqual(state.blueprint.characters[0].content, before.content);
  assert.equal(state.blueprint.characters[0].status, before.status);
  assert.equal(state.blueprint.characters[0].revision, before.revision);
  assert.match(state.blueprint.workflowState.generationError ?? "", /Schema/);
  const persisted = database.sqlite.prepare("SELECT blueprint_json AS json FROM workflow_working WHERE id = ?").get("working") as { json: string };
  assert.deepEqual((JSON.parse(persisted.json) as Blueprint).characters[0].content, before.content);
  output = { content: { ...before.content, identity: "灯塔管理员" } };
  assert.equal((await revise()).status, 202);
  state = await finished();
  assert.deepEqual(state.blueprint.characters[0].content, output.content);
  assert.equal(state.blueprint.characters[0].status, "PENDING_REVIEW");
  assert.equal(state.blueprint.workflowState.generationError, null);
});
