/** Capacity checks use only an isolated SQLite database and never invoke a provider. */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import {
  allEntities, blueprintForExchange, blueprintSchema, contentSchemas, emptyContent,
  MAX_IMPORT_BYTES, outlineItemSchema, previewImport,
} from "../src/shared/workflow.js";
import type { Blueprint, EntityKind, WorkflowEntity, WorkflowResponse } from "../src/shared/workflow.js";
import { createBlueprint } from "../src/shared/workflowEngine.js";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "velora-workflow-capacity-"));
process.env.DATABASE_FILE = join(temporaryDirectory, "blueprint.sqlite");
const runtime = await import("../src/server/db/index.js");
const store = await import("../src/server/services/workflowStore.js");
const { createWorkflowRoutes } = await import("../src/server/routes/workflow.js");
after(() => {
  runtime.closeDatabase();
  assert.equal(dirname(resolve(temporaryDirectory)), resolve(tmpdir()));
  rmSync(temporaryDirectory, { recursive: true, force: true });
});

function draft(kind: EntityKind, id: string): WorkflowEntity {
  return { ...createBlueprint().storyBible, id, kind, name: id, content: emptyContent(kind) };
}

function request(body: unknown): RequestInit {
  return { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

test("derived dependency limits cover every schema entity while authored reference lists stay capped at 500", () => {
  const blueprint = createBlueprint();
  blueprint.characters = Array.from({ length: 100 }, (_, index) => draft("character", `character-${index}`));
  blueprint.endings = Array.from({ length: 100 }, (_, index) => draft("ending", `ending-${index}`));
  blueprint.volumes = Array.from({ length: 30 }, (_, index) => draft("volume", `volume-${index}`));
  blueprint.chapters = Array.from({ length: 500 }, (_, index) => draft("chapter", `chapter-${index}`));
  blueprint.chapterCharacterPlans = Array.from({ length: 500 }, (_, index) => draft("chapterCharacterPlan", `chapter-plan-${index}`));
  blueprint.criticalBranches = Array.from({ length: 5000 }, (_, index) => draft("criticalBranch", `branch-${index}`));
  blueprint.gameSystems = Array.from({ length: 100 }, (_, index) => draft("gameSystem", `system-${index}`));
  blueprint.relationships = draft("relationships", "relationships");
  blueprint.initialWorldState = draft("initialWorldState", "initial-world-state");
  const entityIds = allEntities(blueprint).map((row) => row.id);
  assert.equal(entityIds.length, 6334);
  const plan = blueprint.workflowState.outlinePlans[0];
  plan.dependencies = entityIds;
  blueprint.initialWorldState.dependencies = entityIds.filter((id) => id !== blueprint.initialWorldState!.id);
  assert.equal(blueprintSchema.safeParse(blueprint).success, true, "all collection maxima fit the dependency cache schema");
  plan.dependencies = [...entityIds, "outside-schema-capacity"];
  assert.equal(blueprintSchema.safeParse(blueprint).success, false, "derived caches remain strictly bounded");
  const references = Array.from({ length: 501 }, (_, index) => `reference-${index}`);
  assert.equal(contentSchemas.volume.safeParse({ ...emptyContent("volume"), characterIds: references }).success, false);
  assert.equal(outlineItemSchema.safeParse({ id: "item", name: "item", kind: "character", source: "USER", purpose: "fixture", required: true, enabled: true, relatedIds: references, userModified: true }).success, false);
});

test("500 chapters persist through the Workflow API, SQLite, snapshots and export/import with rebuilt dependencies", async () => {
  const routes = createWorkflowRoutes(async () => { throw new Error("Capacity checks must not request AI output"); });
  const initial = store.getWorkflowResponse();
  const configured = await routes.request("/commands", request({ revision: initial.revision, command: { type: "configureChapters", counts: [100, 100, 100, 100, 100] } }));
  assert.equal(configured.status, 200, await configured.clone().text());
  let state = await configured.json() as WorkflowResponse;
  assert.equal(state.blueprint.chapters.length, 500);
  const dependencies = state.blueprint.workflowState.outlinePlans.find((plan) => plan.stageId === "systems")!.dependencies;
  assert.equal(dependencies.length, 1007);
  const stored = runtime.sqlite.prepare("SELECT blueprint_json AS json FROM workflow_working WHERE id = ?").get("working") as { json: string };
  assert.ok(Buffer.byteLength(stored.json, "utf8") < MAX_IMPORT_BYTES);
  const portable = JSON.parse(stored.json) as Blueprint;
  assert.ok([...allEntities(portable), ...portable.workflowState.outlinePlans].every((row) => row.dependencies.length === 0));
  assert.deepEqual(store.getWorkingBlueprint().blueprint, state.blueprint, "SQLite restores the full conservative dependency cache");
  state = store.createBlueprintVersion(state.revision, "500 chapter capacity", "deterministic fixture", false);
  assert.deepEqual(store.getBlueprintVersion(1).blueprint.chapters, state.blueprint.chapters);
  const frozen = runtime.sqlite.prepare("SELECT blueprint_json AS json, workflow_state_json AS state FROM workflow_versions WHERE version = 1").get() as { json: string; state: string };
  assert.ok(Buffer.byteLength(frozen.json, "utf8") < MAX_IMPORT_BYTES);
  assert.ok((JSON.parse(frozen.state) as Blueprint["workflowState"]).outlinePlans.every((plan) => !plan.dependencies.length));
  const exported = await routes.request("/export");
  assert.equal(exported.status, 200);
  const exportedJSON = await exported.text();
  assert.ok(Buffer.byteLength(exportedJSON, "utf8") < MAX_IMPORT_BYTES);
  const exchanged = JSON.parse(exportedJSON) as Blueprint;
  const preview = await routes.request("/import/preview", request({ kind: "blueprint", data: exchanged }));
  assert.equal(preview.status, 200);
  assert.equal((await preview.json() as { valid: boolean }).valid, true);
  const imported = await routes.request("/import", request({ revision: state.revision, kind: "blueprint", data: exchanged, confirmed: true }));
  assert.equal(imported.status, 200, await imported.clone().text());
  const restored = await imported.json() as WorkflowResponse;
  assert.deepEqual(restored.blueprint.chapters, state.blueprint.chapters);
  assert.deepEqual(restored.blueprint.workflowState.outlinePlans, state.blueprint.workflowState.outlinePlans);
  assert.equal(restored.blueprint.metadata.parentVersion, null, "external imports retain the existing local-parent boundary");
  assert.equal((runtime.sqlite.prepare("SELECT blueprint_json AS json FROM workflow_versions WHERE version = 1").get() as { json: string }).json, frozen.json, "import never rewrites history");
});

test("portable projection preserves authoring state, rejects malformed supplied caches and keeps the 5 MiB content limit", () => {
  const initial = createBlueprint();
  initial.storyInput.notes = "作者原文和审批状态应当完整保留";
  const portable = blueprintForExchange(initial);
  assert.deepEqual(portable.storyInput, initial.storyInput);
  assert.deepEqual(portable.workflowState.stageConfirmations, initial.workflowState.stageConfirmations);
  const invalid = blueprintForExchange(initial);
  invalid.storyBible.dependencies = ["missing"];
  assert.equal(previewImport("blueprint", invalid).valid, false, "rebuilding must not hide invalid nonempty imported caches");
  const oversized = createBlueprint();
  const prose = Array.from({ length: 500 }, () => "x".repeat(5000));
  oversized.storyBible.content.worldRules = prose;
  oversized.storyBible.content.locations = prose;
  oversized.storyBible.content.themes = prose;
  assert.equal(blueprintSchema.safeParse(oversized).success, true);
  const current = store.getWorkflowResponse();
  assert.throws(() => store.saveWorkingBlueprint(current.revision, oversized), (error: unknown) => error instanceof store.WorkflowStoreError && error.status === 413);
  assert.equal(store.getWorkflowResponse().revision, current.revision);
});
