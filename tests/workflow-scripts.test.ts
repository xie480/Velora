import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import { databaseMigrations } from "../src/server/db/migrations.js";
import { createBlueprint } from "../src/shared/workflowEngine.js";
import { beginFormFill } from "../src/shared/workflowFormAI.js";
import type { WorkflowResponse } from "../src/shared/workflow.js";

const directory = mkdtempSync(join(tmpdir(), "velora-scripts-"));
process.env.DATABASE_FILE = join(directory, "scripts.sqlite");
const legacy = createBlueprint("保留的旧剧本");
legacy.storyInput.name = "保留的旧剧本";
legacy.storyInput.outline = "旧工作副本的未提交创作";
const legacyJson = JSON.stringify(legacy);
const seed = new Database(process.env.DATABASE_FILE);
for (const migration of databaseMigrations.slice(0, 3)) seed.exec(migration.sql);
seed.prepare("INSERT INTO workflow_working (id, revision, blueprint_json, updated_at) VALUES ('working', 9, ?, 100)").run(legacyJson);
seed.prepare("INSERT INTO workflow_versions (version, parent_version, created_at, description, user_note, workflow_state_json, blueprint_json) VALUES (1, NULL, 80, '旧版本', '', ?, ?)")
  .run(JSON.stringify(legacy.workflowState), legacyJson);
seed.close();
const runtime = await import("../src/server/db/index.js");
const store = await import("../src/server/services/workflowStore.js");
const { createWorkflowRoutes } = await import("../src/server/routes/workflow.js");
const routes = createWorkflowRoutes();
after(() => {
  runtime.closeDatabase();
  assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
  rmSync(directory, { recursive: true, force: true });
});
const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
type ScriptList = { activeScriptId: string; scripts: Array<{ id: string; title: string; versionCount: number; currentStage: string }> };

test("旧工作和历史迁入剧本中心时保留原始快照与 CAS revision", async () => {
  const result = await routes.request("/scripts");
  assert.equal(result.status, 200);
  const library = await result.json() as ScriptList;
  assert.equal(library.activeScriptId, "script-legacy");
  assert.deepEqual(library.scripts.map(({ title, versionCount, currentStage }) => ({ title, versionCount, currentStage })), [{ title: "保留的旧剧本", versionCount: 1, currentStage: "story" }]);
  const state = await (await routes.request("/")).json() as WorkflowResponse;
  assert.equal(state.revision, 9);
  assert.equal(state.blueprint.storyInput.outline, "旧工作副本的未提交创作");
  assert.equal((runtime.sqlite.prepare("SELECT blueprint_json AS json FROM workflow_versions WHERE version = 1").get() as { json: string }).json, legacyJson);
  assert.throws(() => runtime.sqlite.prepare("UPDATE workflow_versions SET description = '改写' WHERE version = 1").run(), /immutable/);
});

test("新建空白剧本与切换原子保留各自草稿、隔离历史并拒绝跨剧本陈旧写入", async () => {
  const before = store.getWorkflowResponse();
  const created = await routes.request("/scripts", post({ revision: before.revision, title: "第二个剧本" }));
  assert.equal(created.status, 201);
  let fresh = await created.json() as WorkflowResponse & { activeScriptId: string };
  const newId = fresh.activeScriptId;
  assert.notEqual(newId, "script-legacy");
  assert.equal(fresh.revision, before.revision + 1);
  assert.equal(fresh.blueprint.metadata.title, "第二个剧本");
  assert.equal(fresh.blueprint.storyInput.name, "第二个剧本", "创建时的名称应进入基础表单，后续编辑不能重置为未命名");
  assert.notEqual(fresh.blueprint.metadata.id, before.blueprint.metadata.id);
  assert.equal(fresh.blueprint.storyInput.outline, "");
  assert.equal(fresh.blueprint.blueprintVersion, 0);
  assert.equal(fresh.blueprint.metadata.parentVersion, null);
  assert.equal(fresh.blueprint.workflowState.activeGeneration, null);
  assert.ok(Object.values(fresh.blueprint.workflowState.stageConfirmations).every((value) => !value));
  assert.deepEqual(fresh.blueprint.characters, []);
  assert.deepEqual(fresh.versions, []);
  assert.equal((await routes.request("/commands", post({ revision: before.revision, command: { type: "select", stageId: "story", objectId: "story-input" } }))).status, 409);
  assert.equal((await routes.request("/versions/1")).status, 404);
  assert.equal((await routes.request("/versions/1/restore", post({ revision: fresh.revision, confirmed: true }))).status, 404);

  fresh = await (await routes.request("/commands", post({ revision: fresh.revision, command: { type: "updateStoryInput", input: { ...fresh.blueprint.storyInput, name: "新剧本草稿", outline: "独立的新草稿" } } }))).json() as typeof fresh;
  const saved = await routes.request("/versions", post({ revision: fresh.revision, description: "新剧本版本" }));
  assert.equal(saved.status, 201);
  fresh = await saved.json() as typeof fresh;
  assert.deepEqual(fresh.versions.map((item) => item.version), [2]);
  assert.equal(fresh.versions[0].parentVersion, null);
  const opened = await routes.request("/scripts/script-legacy/open", post({ revision: fresh.revision }));
  assert.equal(opened.status, 200);
  const original = await opened.json() as WorkflowResponse & { activeScriptId: string };
  assert.equal(original.activeScriptId, "script-legacy");
  assert.equal(original.blueprint.storyInput.outline, "旧工作副本的未提交创作");
  assert.deepEqual(original.versions.map((item) => item.version), [1]);
  assert.equal((await routes.request("/versions/2")).status, 404);
  assert.equal((await routes.request(`/versions/1?scriptId=${newId}`)).status, 409);
  assert.equal((await routes.request(`/export?scriptId=${newId}`)).status, 409);
  assert.equal((await routes.request(`/scripts/${newId}/open`, post({ revision: fresh.revision }))).status, 409);
  const reopened = await (await routes.request(`/scripts/${newId}/open`, post({ revision: original.revision }))).json() as typeof fresh;
  assert.equal(reopened.blueprint.storyInput.outline, "独立的新草稿");
  assert.deepEqual(reopened.versions.map((item) => item.version), [2]);
  const library = await (await routes.request("/scripts")).json() as ScriptList;
  assert.equal(library.scripts.length, 2);
  assert.equal(library.scripts.find((script) => script.id === newId)?.title, "新剧本草稿");
});

test("名称为空或省略时仍可新建未命名的空白剧本", async () => {
  for (const input of [{ title: " " }, {}]) {
    const previous = store.getWorkflowResponse();
    const result = await routes.request("/scripts", post({ revision: previous.revision, ...input }));
    assert.equal(result.status, 201);
    const state = await result.json() as WorkflowResponse;
    assert.equal(state.blueprint.metadata.title, "未命名剧本");
    assert.equal(state.blueprint.storyInput.outline, "");
    assert.deepEqual(state.versions, []);
    assert.notEqual(state.activeScriptId, previous.activeScriptId);
  }
});

test("生成中禁止创建与切换剧本，非法参数不变更活动剧本", async () => {
  const state = store.getWorkflowResponse();
  const active = store.saveWorkingBlueprint(state.revision, beginFormFill(state.blueprint, "story-input", "script-generation", ["name"]));
  assert.equal((await routes.request("/scripts", post({ revision: active.revision, title: "禁止新建" }))).status, 409);
  assert.equal((await routes.request("/scripts/script-legacy/open", post({ revision: active.revision }))).status, 409);
  assert.equal((await routes.request("/scripts", post({ revision: active.revision, title: "长".repeat(201) }))).status, 400);
  assert.equal(store.getWorkflowResponse().revision, active.revision);
  assert.equal(store.getWorkflowResponse().blueprint.workflowState.activeGeneration?.token, "script-generation");
});
