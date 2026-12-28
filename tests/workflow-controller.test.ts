import assert from "node:assert/strict";
import { test } from "node:test";
import { WorkflowController } from "../src/client/components/workflowApi.js";

class LocalDraftStorage {
  private values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
}

interface TestDocument { value: string; generationToken?: string | null }
interface FakeServer { revision: number; blueprint: TestDocument; versions: never[]; activeScriptId?: string }
function response(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }); }

function environment() {
  const storage = new LocalDraftStorage();
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const previousSessionStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const previousFetch = globalThis.fetch;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: undefined });
  const server: FakeServer = { revision: 0, blueprint: { value: "saved" }, versions: [] };
  const controllers: Array<WorkflowController<TestDocument, never>> = [];
  return {
    storage, server,
    useWindowSession(storage: LocalDraftStorage) { Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: storage }); },
    createController(journalKey?: string) { const controller = new WorkflowController<TestDocument, never>(journalKey); controllers.push(controller); return controller; },
    cleanup() {
      for (const controller of controllers) controller.discardDrafts();
      globalThis.fetch = previousFetch;
      if (previousStorage) Object.defineProperty(globalThis, "localStorage", previousStorage);
      else Reflect.deleteProperty(globalThis, "localStorage");
      if (previousSessionStorage) Object.defineProperty(globalThis, "sessionStorage", previousSessionStorage);
      else Reflect.deleteProperty(globalThis, "sessionStorage");
    },
  };
}

test("recovered drafts cannot be applied to a different script even after reloading", async (context) => {
  const env = environment(); context.after(env.cleanup);
  env.server.activeScriptId = "script-a";
  let writes = 0;
  globalThis.fetch = async (_url, init) => {
    if (init?.method) { writes++; return response(env.server); }
    return response(env.server);
  };
  const original = env.createController(); await original.initialize();
  original.setDraft("value", { type: "edit", value: "only for script a" });
  env.server.activeScriptId = "script-b";
  env.server.revision = 1;
  const recovered = env.createController(); await recovered.initialize();
  await recovered.reloadKeepingDrafts();
  await assert.rejects(async () => recovered.applyRecoveredDrafts(), /剧本/);
  assert.equal(writes, 0);
  assert.equal(recovered.getSnapshot().saveState, "conflict");
  assert.equal(recovered.getSnapshot().pending[0].command.value, "only for script a");
});

test("a clean second window switching scripts cannot delete the first window's recoverable draft", async (context) => {
  const env = environment(); context.after(env.cleanup);
  env.server.activeScriptId = "script-a";
  globalThis.fetch = async (_url, init) => {
    if (init?.method) { env.server.activeScriptId = "script-b"; env.server.revision++; }
    return response(env.server);
  };
  const windowA = env.createController("window-a"); await windowA.initialize();
  const windowB = env.createController("window-b"); await windowB.initialize();
  windowA.setDraft("value", { type: "edit", value: "first window draft" });
  await windowB.openScript("script-b");
  const refreshedA = env.createController("window-a"); await refreshedA.initialize();
  assert.equal(refreshedA.getSnapshot().pending[0]?.command.value, "first window draft");
  assert.equal(refreshedA.getSnapshot().saveState, "conflict");
  assert.equal(refreshedA.hasForeignDrafts(), true);
});

test("two editing windows recover their own drafts without overwriting each other's backup", async (context) => {
  const env = environment(); context.after(env.cleanup);
  globalThis.fetch = async () => response(env.server);
  const windowA = env.createController("window-a"); await windowA.initialize();
  const windowB = env.createController("window-b"); await windowB.initialize();
  windowA.setDraft("value", { type: "edit", value: "draft a" });
  windowB.setDraft("value", { type: "edit", value: "draft b" });
  const refreshedA = env.createController("window-a"); await refreshedA.initialize();
  const refreshedB = env.createController("window-b"); await refreshedB.initialize();
  assert.equal(refreshedA.getSnapshot().pending[0]?.command.value, "draft a");
  assert.equal(refreshedB.getSnapshot().pending[0]?.command.value, "draft b");
  windowB.discardDrafts();
  const refreshedAgainA = env.createController("window-a"); await refreshedAgainA.initialize();
  assert.equal(refreshedAgainA.getSnapshot().pending[0]?.command.value, "draft a");
});

test("shared-key fallback refuses to overwrite or remove a newer backup owned by another window", async (context) => {
  const env = environment(); context.after(env.cleanup);
  globalThis.fetch = async () => response(env.server);
  const windowA = env.createController("shared-fallback"); await windowA.initialize();
  const windowB = env.createController("shared-fallback"); await windowB.initialize();
  windowA.setDraft("value", { type: "edit", value: "protected draft" });
  windowB.discardDrafts();
  windowB.setDraft("value", { type: "edit", value: "second draft stays in memory" });
  assert.match(windowB.getSnapshot().error ?? "", /备份/);
  assert.equal(windowB.getSnapshot().pending[0]?.command.value, "second draft stays in memory");
  const reopened = env.createController("shared-fallback"); await reopened.initialize();
  assert.equal(reopened.getSnapshot().pending[0]?.command.value, "protected draft");
});

test("window sessions persist separate recovery journals across refreshes", async (context) => {
  const env = environment(); context.after(env.cleanup);
  globalThis.fetch = async () => response(env.server);
  const sessionA = new LocalDraftStorage();
  const sessionB = new LocalDraftStorage();
  env.useWindowSession(sessionA);
  const windowA = env.createController(); await windowA.initialize();
  env.useWindowSession(sessionB);
  const windowB = env.createController(); await windowB.initialize();
  windowA.setDraft("value", { type: "edit", value: "session a draft" });
  windowB.setDraft("value", { type: "edit", value: "session b draft" });
  env.useWindowSession(sessionA);
  const refreshedA = env.createController(); await refreshedA.initialize();
  env.useWindowSession(sessionB);
  const refreshedB = env.createController(); await refreshedB.initialize();
  assert.equal(refreshedA.getSnapshot().pending[0]?.command.value, "session a draft");
  assert.equal(refreshedB.getSnapshot().pending[0]?.command.value, "session b draft");
});

test("legacy global recovery data migrates once without another window claiming or deleting it", async (context) => {
  const env = environment(); context.after(env.cleanup);
  env.server.activeScriptId = "script-a";
  globalThis.fetch = async () => response(env.server);
  env.storage.setItem("chronicle.workflow.unsaved.v1", JSON.stringify({ revision: 0, scriptId: "script-a", pending: [{ key: "value", command: { type: "edit", value: "legacy preserved" }, sequence: 1 }], conflict: true }));
  const originalSession = new LocalDraftStorage();
  env.useWindowSession(originalSession);
  const original = env.createController(); await original.initialize();
  assert.equal(original.getSnapshot().pending[0]?.command.value, "legacy preserved");
  env.useWindowSession(new LocalDraftStorage());
  const another = env.createController(); await another.initialize();
  assert.equal(another.getSnapshot().pending.length, 0);
  another.discardDrafts();
  env.useWindowSession(originalSession);
  const refreshed = env.createController(); await refreshed.initialize();
  assert.equal(refreshed.getSnapshot().pending[0]?.command.value, "legacy preserved");
  assert.equal(refreshed.getSnapshot().saveState, "conflict");
});

test("opening the original script preserves recovered drafts until explicitly applied", async (context) => {
  const env = environment(); context.after(env.cleanup);
  env.server.activeScriptId = "script-a";
  const writes: string[] = [];
  globalThis.fetch = async (url, init) => {
    if (!init?.method) return response(env.server);
    writes.push(String(url));
    const body = JSON.parse(String(init.body));
    assert.equal(body.revision, env.server.revision);
    if (String(url).endsWith("/open")) env.server.activeScriptId = "script-a";
    else env.server.blueprint.value = body.command.value;
    env.server.revision++;
    return response(env.server);
  };
  const original = env.createController(); await original.initialize();
  original.setDraft("value", { type: "edit", value: "original script draft" });
  env.server.activeScriptId = "script-b"; env.server.revision = 2;
  const recovered = env.createController(); await recovered.initialize();
  await recovered.openScript("script-a");
  assert.equal(recovered.getSnapshot().response?.activeScriptId, "script-a");
  assert.equal(recovered.getSnapshot().pending.length, 1);
  assert.equal(recovered.getSnapshot().saveState, "conflict");
  assert.deepEqual(writes, ["/api/workflow/scripts/script-a/open"]);
  await recovered.applyRecoveredDrafts();
  assert.equal(recovered.getSnapshot().pending.length, 0);
  assert.equal(recovered.getSnapshot().response?.blueprint.value, "original script draft");
});

test("revision conflict remains explicit after reloading latest data and reopening the page", async (context) => {
  const env = environment(); context.after(env.cleanup);
  let writes = 0;
  globalThis.fetch = async (_url, init) => {
    if (!init?.method) return response(env.server);
    writes += 1;
    return response({ error: "服务器已有新版本", errorCode: "REVISION_CONFLICT" }, 409);
  };
  const original = env.createController();
  await original.initialize();
  original.setDraft("value", { type: "edit", value: "retained draft" });
  env.server.revision = 1;
  await assert.rejects(original.flush());
  assert.equal(original.getSnapshot().saveState, "conflict");
  await original.reloadKeepingDrafts();
  assert.equal(original.getSnapshot().response?.revision, 1);
  const reopened = env.createController();
  await reopened.initialize();
  assert.equal(reopened.getSnapshot().saveState, "conflict", "refresh must not authorize replaying a previously conflicted draft");
  await assert.rejects(reopened.flush());
  assert.equal(writes, 1, "no recovery write is allowed without an explicit user decision");
  assert.equal(reopened.getSnapshot().pending[0].command.value, "retained draft");
});

test("workflow validation errors do not masquerade as storage revision conflicts", async (context) => {
  const env = environment(); context.after(env.cleanup);
  globalThis.fetch = async (_url, init) => init?.method
    ? response({ error: "请先审批之前的必需项目", errorCode: "WORKFLOW_CONSTRAINT" }, 409)
    : response(env.server);
  const controller = env.createController(); await controller.initialize();
  await assert.rejects(controller.command({ type: "approveEntity", entityId: "later" }));
  assert.equal(controller.getSnapshot().saveState, "saved");
  assert.equal(controller.getSnapshot().pending.length, 0);
  assert.match(controller.getSnapshot().error ?? "", /审批/);
  const actionError = controller.getSnapshot().error;
  await controller.poll();
  assert.equal(controller.getSnapshot().error, actionError, "successful reads must not erase an action validation error");
});

test("typing during an in-flight autosave retains the newer edit and advances revisions serially", async (context) => {
  const env = environment(); context.after(env.cleanup);
  let releaseFirst: (() => void) | undefined;
  let reportStarted: (() => void) | undefined;
  const started = new Promise<void>((resolve) => { reportStarted = resolve; });
  const firstRelease = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const writtenRevisions: number[] = [];
  globalThis.fetch = async (_url, init) => {
    if (!init?.method) return response(env.server);
    const body = JSON.parse(String(init.body)) as { revision: number; command: { value: string } };
    writtenRevisions.push(body.revision);
    if (writtenRevisions.length === 1) { reportStarted!(); await firstRelease; }
    assert.equal(body.revision, env.server.revision);
    env.server.blueprint = { value: body.command.value }; env.server.revision += 1;
    return response(env.server);
  };
  const controller = env.createController(); await controller.initialize();
  controller.setDraft("value", { type: "edit", value: "first" });
  const saving = controller.flush(); await started;
  controller.setDraft("value", { type: "edit", value: "second" }); releaseFirst!();
  await saving;
  assert.equal(controller.getSnapshot().response?.blueprint.value, "second");
  assert.equal(controller.getSnapshot().pending.length, 0);
  assert.equal(controller.getSnapshot().saveState, "saved");
  assert.deepEqual(writtenRevisions, [0, 1]);
});

test("actions flush dirty fields before using the next authoritative revision", async (context) => {
  const env = environment(); context.after(env.cleanup);
  const commands: string[] = [];
  globalThis.fetch = async (_url, init) => {
    if (!init?.method) return response(env.server);
    const body = JSON.parse(String(init.body)) as { revision: number; command: { type: string; value?: string } };
    assert.equal(body.revision, env.server.revision);
    commands.push(body.command.type);
    if (body.command.type === "edit") env.server.blueprint = { value: body.command.value! };
    env.server.revision += 1;
    return response(env.server);
  };
  const controller = env.createController(); await controller.initialize();
  controller.setDraft("value", { type: "edit", value: "draft before selection" });
  await controller.command({ type: "select", stageId: "characters", objectId: null });
  assert.deepEqual(commands, ["edit", "select"]);
  assert.equal(controller.getSnapshot().response?.blueprint.value, "draft before selection");
  assert.equal(controller.getSnapshot().response?.revision, 2);
});

test("successful polling clears a previous network error and accepts the recovered server state", async (context) => {
  const env = environment(); context.after(env.cleanup);
  let unavailable = false;
  globalThis.fetch = async () => {
    if (unavailable) throw new Error("本机服务暂时无法连接");
    return response(env.server);
  };
  const controller = env.createController(); await controller.initialize();
  unavailable = true;
  await controller.poll();
  assert.match(controller.getSnapshot().error ?? "", /无法连接/);
  unavailable = false;
  env.server.revision = 1;
  env.server.blueprint = { value: "recovered server content" };
  await controller.poll();
  assert.equal(controller.getSnapshot().error, null);
  assert.equal(controller.getSnapshot().response?.revision, 1);
  assert.equal(controller.getSnapshot().response?.blueprint.value, "recovered server content");
  assert.equal(controller.getSnapshot().saveState, "saved");
});

test("polling preserves an unsaved draft and its save error", async (context) => {
  const env = environment(); context.after(env.cleanup);
  let reads = 0;
  globalThis.fetch = async (_url, init) => {
    if (init?.method) return response({ error: "草稿保存失败" }, 500);
    reads += 1;
    return response(env.server);
  };
  const controller = env.createController(); await controller.initialize();
  controller.setDraft("value", { type: "edit", value: "retained unsaved draft" });
  await assert.rejects(controller.flush());
  await controller.poll();
  assert.equal(reads, 1, "polling must not fetch or rebase an unsaved draft");
  assert.equal(controller.getSnapshot().saveState, "failed");
  assert.equal(controller.getSnapshot().error, "草稿保存失败");
  assert.equal(controller.getSnapshot().pending[0].command.value, "retained unsaved draft");
});

test("polling preserves a revision conflict even when no draft is pending", async (context) => {
  const env = environment(); context.after(env.cleanup);
  let reads = 0;
  globalThis.fetch = async (_url, init) => {
    if (init?.method) return response({ error: "服务器已有新版本", errorCode: "REVISION_CONFLICT" }, 409);
    reads += 1;
    return response(env.server);
  };
  const controller = env.createController(); await controller.initialize();
  await assert.rejects(controller.command({ type: "select", stageId: "characters", objectId: null }));
  assert.equal(controller.getSnapshot().pending.length, 0);
  await controller.poll();
  assert.equal(reads, 1, "polling must wait for an explicit conflict decision");
  assert.equal(controller.getSnapshot().saveState, "conflict");
  assert.equal(controller.getSnapshot().error, "服务器已有新版本");
});

test("an in-flight poll cannot clear a newly created draft backup error or rebase its revision", async (context) => {
  const env = environment(); context.after(env.cleanup);
  let releaseRead: (() => void) | undefined;
  let reportReadStarted: (() => void) | undefined;
  const readStarted = new Promise<void>((resolve) => { reportReadStarted = resolve; });
  const readRelease = new Promise<void>((resolve) => { releaseRead = resolve; });
  let reading = false;
  globalThis.fetch = async () => {
    if (reading) { reportReadStarted!(); await readRelease; }
    return response(env.server);
  };
  const controller = env.createController(); await controller.initialize();
  reading = true;
  const polling = controller.poll(); await readStarted;
  env.storage.setItem = () => { throw new Error("Fixture storage unavailable"); };
  controller.setDraft("value", { type: "edit", value: "new draft during polling" });
  const draftError = controller.getSnapshot().error;
  assert.ok(draftError);
  env.server.revision = 1;
  env.server.blueprint = { value: "another window's content" };
  releaseRead!(); await polling;
  assert.equal(controller.getSnapshot().error, draftError);
  assert.equal(controller.getSnapshot().response?.revision, 0);
  assert.equal(controller.getSnapshot().pending[0].command.value, "new draft during polling");
  assert.equal(controller.getSnapshot().saveState, "dirty");
});

test("cancelling uses the server revision without submitting or authorizing conflicted drafts", async (context) => {
  const env = environment(); context.after(env.cleanup);
  env.server.blueprint.generationToken = "task-a";
  const writes: string[] = [];
  globalThis.fetch = async (url, init) => {
    if (!init?.method) return response(env.server);
    writes.push(String(url));
    assert.equal(url, "/api/workflow/cancel", "even invalid pending commands must never be flushed before cancellation");
    assert.deepEqual(JSON.parse(String(init.body)), { revision: 3 });
    env.server.revision += 1;
    env.server.blueprint.generationToken = null;
    return response(env.server);
  };
  const controller = env.createController(); await controller.initialize();
  controller.setDraft("value", { type: "invalid-draft", value: "local draft" });
  env.server.revision = 3;
  env.server.blueprint.value = "another window's content";
  await controller.cancelGeneration("task-a", (document) => document.generationToken ?? null);
  assert.equal(controller.getSnapshot().response?.revision, 4);
  assert.equal(controller.getSnapshot().response?.blueprint.value, "another window's content");
  assert.equal(controller.getSnapshot().pending[0].command.value, "local draft");
  assert.equal(controller.getSnapshot().saveState, "conflict");
  await assert.rejects(controller.flush(), /冲突/);
  const reopened = env.createController(); await reopened.initialize();
  assert.equal(reopened.getSnapshot().saveState, "conflict", "refresh must not authorize replay after cancellation");
  assert.deepEqual(writes, ["/api/workflow/cancel"]);
});

test("cancelling an older task never cancels a replacement task", async (context) => {
  const env = environment(); context.after(env.cleanup);
  env.server.blueprint.generationToken = "task-a";
  let writes = 0;
  globalThis.fetch = async (_url, init) => {
    if (init?.method) { writes += 1; assert.fail("the replacement task must not be cancelled"); }
    return response(env.server);
  };
  const controller = env.createController(); await controller.initialize();
  env.server.revision = 2; env.server.blueprint.generationToken = "task-b";
  await assert.rejects(controller.cancelGeneration("task-a", (document) => document.generationToken ?? null), /已结束或被替换/);
  assert.equal(writes, 0);
  assert.equal(controller.getSnapshot().response?.blueprint.generationToken, "task-b");
  assert.equal(controller.getSnapshot().busy, false);
});

test("a cancellation revision race preserves drafts and requires an explicit conflict decision", async (context) => {
  const env = environment(); context.after(env.cleanup);
  env.server.blueprint.generationToken = "task-a";
  globalThis.fetch = async (_url, init) => init?.method
    ? response({ error: "生成状态已有新修改", errorCode: "REVISION_CONFLICT" }, 409)
    : response(env.server);
  const controller = env.createController(); await controller.initialize();
  controller.setDraft("value", { type: "edit", value: "retained draft" });
  await assert.rejects(controller.cancelGeneration("task-a", (document) => document.generationToken ?? null), /新修改/);
  assert.equal(controller.getSnapshot().saveState, "conflict");
  assert.equal(controller.getSnapshot().pending[0].command.value, "retained draft");
  assert.equal(controller.getSnapshot().busy, false);
});

test("editing a conflicted draft stays local until the user explicitly applies the repaired content", async (context) => {
  const env = environment(); context.after(env.cleanup);
  let writes = 0; let allowApply = false;
  globalThis.fetch = async (_url, init) => {
    if (!init?.method) return response(env.server);
    writes += 1;
    if (!allowApply) return response({ error: "服务器已有新版本", errorCode: "REVISION_CONFLICT" }, 409);
    const body = JSON.parse(String(init.body)) as { revision: number; command: { value: string } };
    assert.equal(body.revision, env.server.revision);
    env.server.blueprint.value = body.command.value; env.server.revision += 1;
    return response(env.server);
  };
  const controller = env.createController(); await controller.initialize();
  controller.setDraft("value", { type: "edit", value: "invalid draft" });
  env.server.revision = 1;
  await assert.rejects(controller.flush());
  await controller.reloadKeepingDrafts();
  controller.setDraft("value", { type: "edit", value: "repaired draft" });
  assert.equal(controller.getSnapshot().saveState, "conflict");
  assert.equal(controller.getSnapshot().pending[0].command.value, "repaired draft");
  await new Promise((resolve) => setTimeout(resolve, 750));
  await assert.rejects(controller.flush(), /冲突/);
  assert.equal(writes, 1, "repairing fields must not schedule or authorize another POST");
  assert.equal(env.server.blueprint.value, "saved");
  allowApply = true;
  await controller.applyRecoveredDrafts();
  assert.equal(writes, 2);
  assert.equal(env.server.blueprint.value, "repaired draft");
  assert.equal(controller.getSnapshot().saveState, "saved");
  assert.equal(controller.getSnapshot().pending.length, 0);
});
