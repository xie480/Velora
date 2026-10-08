/** Real API processes use isolated SQLite files and never load .env or model credentials. */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import Database from "better-sqlite3";
import { databaseMigrations } from "../src/server/db/migrations.js";
import type { Blueprint, WorkflowResponse } from "../src/shared/workflow.js";
import { createBlueprint } from "../src/shared/workflowEngine.js";
import { beginFormFill } from "../src/shared/workflowFormAI.js";

const host = "127.0.0.1";
const startupTimeoutMs = 15_000;
interface WorkingRow { revision: number; blueprint_json: string; updated_at: number }
interface APIProcess { child: ChildProcess; output: () => string; exited: Promise<number | null> }

function launchAPI(databaseFile: string, port: number, onReady?: () => void): APIProcess {
  const child = spawn(process.execPath, ["--import", "tsx", resolve("src/server/index.ts")], {
    cwd: process.cwd(), windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NODE_OPTIONS: "", DATABASE_FILE: databaseFile, API_PORT: String(port), EMBEDDING_LOCAL_ENABLED: "false" },
  });
  let output = "";
  let reportedReady = false;
  const append = (data: Buffer) => {
    output += data.toString();
    if (!reportedReady && output.includes("local API listening at")) { reportedReady = true; onReady?.(); }
  };
  child.stdout!.on("data", append);
  child.stderr!.on("data", append);
  const exited = new Promise<number | null>((done, reject) => { child.once("exit", done); child.once("error", reject); });
  return { child, output: () => output, exited };
}

async function stopAPI(api: APIProcess): Promise<void> {
  if (api.child.exitCode !== null || api.child.signalCode !== null) return;
  api.child.kill("SIGTERM");
  await api.exited;
}

async function ready(api: APIProcess): Promise<void> {
  const deadline = Date.now() + startupTimeoutMs;
  while (!api.output().includes("local API listening at")) {
    assert.equal(api.child.exitCode, null, `API exited before listening: ${api.output()}`);
    assert.ok(Date.now() < deadline, `API did not become ready: ${api.output()}`);
    await delay(20);
  }
}

async function reservePort(): Promise<{ server: Server; port: number }> {
  const server = createServer();
  await new Promise<void>((done, reject) => { server.once("error", reject); server.listen(0, host, done); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { server, port: address.port };
}

async function closePort(server: Server): Promise<void> {
  if (server.listening) await new Promise<void>((done, reject) => server.close((error) => error ? reject(error) : done()));
}

async function environment(context: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "velora-workflow-startup-"));
  const processes: APIProcess[] = [];
  const servers: Server[] = [];
  context.after(async () => {
    await Promise.all(processes.map(stopAPI));
    await Promise.all(servers.map(closePort));
    // Delete only the verified mkdtemp child created by this test.
    if (dirname(resolve(directory)) === resolve(tmpdir()) && basename(directory).startsWith("velora-workflow-startup-")) {
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
  return {
    directory, databaseFile: join(directory, "startup.sqlite"),
    launch(databaseFile: string, port: number, onReady?: () => void) { const api = launchAPI(databaseFile, port, onReady); processes.push(api); return api; },
    async reserve() { const reserved = await reservePort(); servers.push(reserved.server); return reserved; },
  };
}

function seedWorking(databaseFile: string, blueprint: unknown): WorkingRow {
  const database = new Database(databaseFile);
  try {
    database.pragma("journal_mode = WAL");
    for (const migration of databaseMigrations) database.exec(migration.sql);
    const row: WorkingRow = { revision: 7, blueprint_json: JSON.stringify(blueprint), updated_at: 42 };
    database.prepare("INSERT INTO workflow_working (id, revision, blueprint_json, updated_at) VALUES (?, ?, ?, ?)")
      .run("working", row.revision, row.blueprint_json, row.updated_at);
    return row;
  } finally { database.close(); }
}

function readWorking(databaseFile: string): WorkingRow {
  const database = new Database(databaseFile, { readonly: true });
  try {
    return database.prepare("SELECT revision, blueprint_json, updated_at FROM workflow_working WHERE id = ?").get("working") as WorkingRow;
  } finally { database.close(); }
}

test("a rejected port bind preserves another process's active generation; a real startup recovers before reporting readiness", { timeout: startupTimeoutMs }, async (context) => {
  const env = await environment(context);
  const active = beginFormFill(createBlueprint(), "story-input", "existing-generation-token", ["name"]);
  const original = seedWorking(env.databaseFile, active);
  const reserved = await env.reserve();
  const rejected = env.launch(env.databaseFile, reserved.port);
  assert.equal(await rejected.exited, 1, "a port conflict must fail startup");
  assert.match(rejected.output(), /cannot bind/);
  assert.doesNotMatch(rejected.output(), /local API listening at/);
  assert.deepEqual(readWorking(env.databaseFile), original, "a process without the API port must not recover another process's task");

  await closePort(reserved.server);
  let atReady: WorkingRow | undefined;
  const restarted = env.launch(env.databaseFile, reserved.port, () => { atReady = readWorking(env.databaseFile); });
  await ready(restarted);
  assert.ok(atReady, "the readiness message must be observed after startup recovery");
  const recovered = JSON.parse(atReady.blueprint_json) as Blueprint;
  assert.equal(atReady.revision, original.revision + 1);
  assert.equal(recovered.workflowState.activeGeneration, null);
  assert.match(recovered.workflowState.generationError ?? "", /重启/);
  assert.deepEqual(recovered.storyInput, active.storyInput);
  assert.deepEqual(recovered.storyBible, active.storyBible);
  const response = await fetch(`http://${host}:${reserved.port}/api/workflow`);
  assert.equal(response.status, 200);
  const state = await response.json() as WorkflowResponse;
  assert.equal(state.revision, atReady.revision);
  assert.equal(state.blueprint.workflowState.activeGeneration, null);
  assert.equal(restarted.output().match(/local API listening at/g)?.length, 1);
});

test("startup recovery failure keeps Workflow unavailable while health remains reachable", { timeout: startupTimeoutMs }, async (context) => {
  const env = await environment(context);
  const original = seedWorking(env.databaseFile, {});
  const reserved = await env.reserve();
  await closePort(reserved.server);
  const api = env.launch(env.databaseFile, reserved.port);
  await ready(api);
  assert.equal((await fetch(`http://${host}:${reserved.port}/api/health`)).status, 200);
  const unavailable = await fetch(`http://${host}:${reserved.port}/api/workflow`);
  assert.equal(unavailable.status, 503);
  assert.match((await unavailable.json() as { error: string }).error, /未能初始化/);
  assert.deepEqual(readWorking(env.databaseFile), original, "invalid saved data must remain unchanged");
});

test("database initialization failure keeps the local health API and Workflow 503 fallback", { timeout: startupTimeoutMs }, async (context) => {
  const env = await environment(context);
  const reserved = await env.reserve();
  await closePort(reserved.server);
  const api = env.launch(env.directory, reserved.port);
  await ready(api);
  assert.equal((await fetch(`http://${host}:${reserved.port}/api/health`)).status, 200);
  assert.equal((await fetch(`http://${host}:${reserved.port}/api/workflow`)).status, 503);
});
