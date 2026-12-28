/** Context guards and feedback use an isolated working copy and deterministic model boundary. */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { storyInputSchema } from "../src/shared/workflow.js";
import type { Blueprint, WorkflowResponse } from "../src/shared/workflow.js";
import { applyWorkflowCommand, createBlueprint } from "../src/shared/workflowEngine.js";

let directory: string;
let database: typeof import("../src/server/db/index.js");
let api: typeof import("../src/server/routes/workflow.js");
let store: typeof import("../src/server/services/workflowStore.js");

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "velora-context-api-"));
  process.env.DATABASE_FILE = join(directory, "context.sqlite");
  database = await import("../src/server/db/index.js");
  api = await import("../src/server/routes/workflow.js");
  store = await import("../src/server/services/workflowStore.js");
});
after(async () => {
  database?.closeDatabase();
  if (directory && dirname(resolve(directory)) === resolve(tmpdir()) && basename(directory).startsWith("velora-context-api-")) await rm(directory, { recursive: true, force: true });
});

function initialBlueprint(): Blueprint {
  return applyWorkflowCommand(createBlueprint(), { type: "updateStoryInput", input: storyInputSchema.parse({ name: "保留名称", genre: "悬疑", outline: "港口失踪案" }) });
}
function post(body: unknown): RequestInit {
  return { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}
async function finished(routes: ReturnType<typeof api.createWorkflowRoutes>): Promise<WorkflowResponse> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const state = await (await routes.request("/")).json() as WorkflowResponse;
    if (!state.blueprint.workflowState.activeGeneration) return state;
    await delay(10);
  }
  throw new Error("Context fixture did not terminate");
}

test("Generation and fill reject application-budget overflow before persistence or any model request", async () => {
  const previousBudget = process.env.WORKFLOW_INPUT_TOKEN_BUDGET;
  let calls = 0;
  const routes = api.createWorkflowRoutes(async () => { calls++; return {}; });
  const state = store.saveWorkingBlueprint(store.getWorkingBlueprint().revision, initialBlueprint());
  try {
    process.env.WORKFLOW_INPUT_TOKEN_BUDGET = "1";
    for (const [path, body] of [
      ["/generate", { revision: state.revision, targetId: "story-bible" }],
      ["/fill", { revision: state.revision, targetId: "story-input", fields: ["name"], prompt: "补充名称" }],
    ] as const) {
      const response = await routes.request(path, post(body));
      assert.equal(response.status, 413);
      const result = await response.json() as { errorCode: string; error: string; contextBudget: { estimatedInputTokens: number; inputTokenBudget: number; estimateMethod: string } };
      assert.equal(result.errorCode, "WORKFLOW_CONTEXT_LIMIT");
      assert.equal(result.contextBudget.inputTokenBudget, 1);
      assert.ok(result.contextBudget.estimatedInputTokens > 1);
      assert.equal(result.contextBudget.estimateMethod, "utf8-bytes-plus-envelope");
      assert.match(result.error, /估算|预算/);
      assert.equal(store.getWorkingBlueprint().revision, state.revision);
      assert.deepEqual(store.getWorkingBlueprint().blueprint, state.blueprint);
    }
    process.env.WORKFLOW_INPUT_TOKEN_BUDGET = "secret-invalid-config";
    const invalid = await routes.request("/generate", post({ revision: state.revision, targetId: "story-bible" }));
    assert.equal(invalid.status, 500);
    assert.doesNotMatch(await invalid.text(), /secret-invalid-config/);
    assert.equal(calls, 0);
    assert.equal(store.getWorkingBlueprint().revision, state.revision);
  } finally {
    if (previousBudget === undefined) delete process.env.WORKFLOW_INPUT_TOKEN_BUDGET;
    else process.env.WORKFLOW_INPUT_TOKEN_BUDGET = previousBudget;
  }
});

test("Asynchronous Schema feedback persists safe field paths and codes without echoing generated content", async () => {
  let calls = 0;
  const routes = api.createWorkflowRoutes(async () => {
    calls++;
    return { name: 17, "secret-unknown-field": "secret-provider-output" };
  });
  const state = store.saveWorkingBlueprint(store.getWorkingBlueprint().revision, initialBlueprint());
  const response = await routes.request("/fill", post({ revision: state.revision, targetId: "story-input", fields: ["name"], prompt: "更换名称" }));
  assert.equal(response.status, 202);
  const failed = await finished(routes);
  assert.equal(failed.blueprint.storyInput.name, state.blueprint.storyInput.name);
  assert.equal(failed.blueprint.workflowState.activeGeneration, null);
  assert.match(failed.blueprint.workflowState.generationError ?? "", /name:invalid_type/);
  assert.match(failed.blueprint.workflowState.generationError ?? "", /unrecognized_keys/);
  assert.doesNotMatch(JSON.stringify(failed), /secret-unknown-field|secret-provider-output/);
  const saved = database.sqlite.prepare("SELECT blueprint_json AS json FROM workflow_working WHERE id = 'working'").get() as { json: string };
  assert.match(saved.json, /name:invalid_type/);
  assert.doesNotMatch(saved.json, /secret-unknown-field|secret-provider-output/);
  assert.equal(calls, 1, "validation failure must not automatically replay a model request");
});

test("Cancelled late invalid output cannot replace the cancellation or create diagnostics for an expired task", async () => {
  let calls = 0;
  let resolveOutput: (value: unknown) => void = () => { throw new Error("No pending model request"); };
  const routes = api.createWorkflowRoutes(async () => {
    calls++;
    return new Promise((resolveResult) => { resolveOutput = resolveResult; });
  });
  const state = store.saveWorkingBlueprint(store.getWorkingBlueprint().revision, initialBlueprint());
  const started = await (await routes.request("/fill", post({ revision: state.revision, targetId: "story-input", fields: ["name"], prompt: "更换名称" }))).json() as WorkflowResponse;
  const cancelled = await (await routes.request("/cancel", post({ revision: started.revision }))).json() as WorkflowResponse;
  resolveOutput({ name: 17, "secret-late-field": "secret-late-value" });
  await delay(20);
  const final = await (await routes.request("/")).json() as WorkflowResponse;
  assert.deepEqual(final, cancelled);
  assert.match(final.blueprint.workflowState.generationError ?? "", /取消/);
  assert.doesNotMatch(JSON.stringify(final), /invalid_type|secret-late/);
  assert.equal(calls, 1);
});
