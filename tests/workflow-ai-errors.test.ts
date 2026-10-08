import assert from "node:assert/strict";
import { before, after, test, mock } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { APIConnectionError, APIConnectionTimeoutError, APIError } from "openai/core/error";
import { createBlueprint } from "../src/shared/workflowEngine.js";
import type { WorkflowResponse } from "../src/shared/workflow.js";

let directory: string;
let runtime: typeof import("../src/server/db/index.js");
let ai: typeof import("../src/server/services/workflowAI.js");
let routesModule: typeof import("../src/server/routes/workflow.js");
let store: typeof import("../src/server/services/workflowStore.js");
let auth: typeof import("../src/server/services/chatgptOAuth.js");
before(async () => {
  directory = await mkdtemp(join(tmpdir(), "velora-ai-errors-"));
  process.env.DATABASE_FILE = join(directory, "errors.sqlite");
  runtime = await import("../src/server/db/index.js");
  ai = await import("../src/server/services/workflowAI.js");
  routesModule = await import("../src/server/routes/workflow.js");
  store = await import("../src/server/services/workflowStore.js");
  auth = await import("../src/server/services/chatgptOAuth.js");
  runtime.sqlite.prepare(`INSERT INTO provider_profiles
    (id,name,provider_type,base_url,model_small,model_medium,model_large,temperature,is_active,created_at,updated_at)
    VALUES ('error-fixture','isolated','openai_compatible','http://127.0.0.1:1/v1','mock','mock','mock',0.7,1,1,1)`).run();
});
after(async () => {
  mock.restoreAll();
  runtime?.closeDatabase();
  if (directory && dirname(resolve(directory)) === resolve(tmpdir()) && basename(directory).startsWith("velora-ai-errors-")) {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("provider failures produce actionable categories without revealing messages, headers or credentials", () => {
  const secret = "sk-fixture-never-render";
  const cases = [
    { error: new APIError(401, { message: secret }, secret, new Headers({ authorization: secret })), kind: "AUTH", text: /API 密钥/ },
    { error: { status: 403, message: secret }, kind: "PERMISSION", text: /权限/ },
    { error: { status: 404, message: secret }, kind: "MODEL", text: /模型列表/ },
    { error: { status: 429, code: "insufficient_quota", message: secret }, kind: "LIMIT", text: /额度.*用尽/ },
    { error: { status: 429, code: "rate_limit_exceeded", message: secret }, kind: "LIMIT", text: /稍后重试/ },
    { error: { status: 429, code: "subscription_sharing_usage_limit_exceeded", message: secret }, kind: "LIMIT", text: /应用限制/ },
    { error: { status: 403, code: "subscription_sharing_user_not_eligible", message: secret }, kind: "PERMISSION", text: /账号或工作区/ },
    { error: { status: 503, code: "subscription_sharing_usage_unavailable", message: secret }, kind: "SERVER", text: /登录信息已保留/ },
    { error: { status: 503, message: secret }, kind: "SERVER", text: /HTTP 503/ },
    { error: { status: 400, message: secret }, kind: "PARAMETERS", text: /生成参数/ },
    { error: new APIConnectionTimeoutError({ message: secret }), kind: "TIMEOUT", text: /超时/ },
    { error: new APIConnectionError({ message: secret, cause: Object.assign(new Error(secret), { code: "ENOTFOUND" }) }), kind: "NETWORK_DNS", text: /DNS/ },
    { error: new APIConnectionError({ message: secret, cause: Object.assign(new Error(secret), { code: "ECONNREFUSED" }) }), kind: "NETWORK_REFUSED", text: /代理端口/ },
    { error: new APIConnectionError({ message: secret, cause: Object.assign(new Error(secret), { code: "ECONNRESET" }) }), kind: "NETWORK_RESET", text: /被重置/ },
    { error: new APIConnectionError({ message: secret, cause: Object.assign(new Error(secret), { code: "CERT_HAS_EXPIRED" }) }), kind: "NETWORK_TLS", text: /证书/ },
    { error: new APIConnectionError({ message: secret }), kind: "NETWORK", text: /无法连接/ },
    { error: new Error(secret), kind: "UNKNOWN", text: /未知错误/ },
    { error: { status: Infinity, code: secret, message: secret }, kind: "UNKNOWN", text: /未知错误/ },
  ];
  for (const item of cases) {
    const failure = ai.classifyWorkflowAIError(item.error, "openai_compatible");
    assert.equal(failure.kind, item.kind);
    assert.match(failure.message, item.text);
    assert.doesNotMatch(JSON.stringify(failure), /sk-fixture-never-render|authorization/);
    assert.doesNotMatch(failure.message, /sk-fixture-never-render/);
  }
  assert.match(ai.classifyWorkflowAIError({ status: 401 }, "chatgpt_plan").message, /重新登录/);
  for (const [reason, kind] of [
    ["REFRESH_TIMEOUT", "TIMEOUT"], ["REFRESH_NETWORK", "NETWORK"],
    ["REFRESH_RATE_LIMITED", "LIMIT"], ["REFRESH_UNAVAILABLE", "SERVER"],
    ["REFRESH_REJECTED", "AUTH"], ["INVALID_CLIENT", "CONFIGURATION"],
    ["CREDENTIALS_UNREADABLE", "CREDENTIALS"], ["SCOPE_MISSING", "PERMISSION"],
    ["REFRESH_RESPONSE_INVALID", "RESPONSE"],
  ] as const) {
    assert.equal(ai.classifyWorkflowAIError(new auth.ChatGPTTokenError(reason), "chatgpt_plan").kind, kind);
  }
  const cyclic: { cause?: unknown } = {};
  cyclic.cause = cyclic;
  assert.equal(ai.classifyWorkflowAIError(cyclic, "chatgpt_plan").kind, "UNKNOWN");
});

test("real SDK failures persist a safe reason, preserve content and clear on selected-field retry", async () => {
  const initial = createBlueprint();
  initial.storyInput.name = "已有名称";
  initial.storyInput.notes = "保留的手写说明";
  let state = store.saveWorkingBlueprint(store.getWorkingBlueprint().revision, initial);
  let failing = true;
  const fetchMock = mock.method(globalThis, "fetch", async () => {
    if (failing) throw Object.assign(new Error("fixture-private-network-info"), { code: "ECONNRESET" });
    return new Response(JSON.stringify({ id: "fixture", object: "chat.completion", created: 1, model: "mock", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: '{"name":"重试成功"}' } }] }), { headers: { "Content-Type": "application/json" } });
  });
  const routes = routesModule.createWorkflowRoutes();
  const fill = (revision: number) => routes.request("/fill", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision, targetId: "story-input", fields: ["name"], prompt: "生成名称" }) });
  async function finished() {
    for (let attempt = 0; attempt < 100; attempt++) {
      const current = await (await routes.request("/")).json() as WorkflowResponse;
      if (!current.blueprint.workflowState.activeGeneration) return current;
      await delay(10);
    }
    assert.fail("the isolated generation did not terminate");
  }
  try {
    assert.equal((await fill(state.revision)).status, 202);
    state = await finished();
    assert.match(state.blueprint.workflowState.generationError ?? "", /连接被重置/);
    assert.doesNotMatch(state.blueprint.workflowState.generationError ?? "", /fixture-private/);
    assert.equal(state.blueprint.storyInput.name, initial.storyInput.name);
    assert.equal(state.blueprint.storyInput.notes, initial.storyInput.notes);
    assert.equal(state.blueprint.storyBible.status, initial.storyBible.status);
    failing = false;
    const restarted = await fill(state.revision);
    assert.equal(restarted.status, 202);
    assert.equal((await restarted.json() as WorkflowResponse).blueprint.workflowState.generationError, null);
    state = await finished();
    assert.equal(state.blueprint.storyInput.name, "重试成功");
    assert.equal(state.blueprint.storyInput.notes, initial.storyInput.notes);
    assert.equal(state.blueprint.workflowState.generationError, null);
    assert.equal(fetchMock.mock.callCount(), 2, "failed model calls must not be replayed automatically");
  } finally { fetchMock.mock.restore(); }
});

test("malformed successful provider responses give a response error instead of a network/login hint", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async () => new Response('{"private":"never-render"}', { headers: { "Content-Type": "application/json" } }));
  try {
    await assert.rejects(ai.requestStructuredWorkflowOutput("isolated"), (error: unknown) => {
      assert.ok(error instanceof ai.WorkflowAIError);
      assert.equal(error.kind, "RESPONSE");
      assert.match(error.message, /无效的生成响应/);
      assert.doesNotMatch(error.message, /never-render/);
      return true;
    });
  } finally { fetchMock.mock.restore(); }
});
