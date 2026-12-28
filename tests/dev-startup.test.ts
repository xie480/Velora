import assert from "node:assert/strict";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

const host = "127.0.0.1";
const webPort = 5173;
const startupTimeoutMs = 15_000;

async function closeServer(server: Server): Promise<void> {
  if (server.listening) await new Promise<void>((done) => server.close(() => done()));
}

async function stopTree(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((done) => child.once("exit", () => done()));
  if (process.platform === "win32") {
    await new Promise<void>((done) => execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, () => done()));
  } else child.kill("SIGTERM");
  await exited;
}

test("the actual npm dev command cold-starts the real API and Vite proxy together", { timeout: 25_000 }, async (context) => {
  // The user-facing command owns Vite's strict default port. Never disturb a running workbench.
  const webProbe = createServer();
  try {
    await new Promise<void>((done, reject) => { webProbe.once("error", reject); webProbe.listen(webPort, host, done); });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") {
      context.skip("Vite port 5173 is already in use; stop the local workbench to run this smoke test.");
      return;
    }
    throw error;
  }
  await closeServer(webProbe);

  const directory = await mkdtemp(join(tmpdir(), "velora-dev-startup-"));
  const apiProbe = createServer();
  let child: ChildProcess | undefined;
  let output = "";
  try {
    await new Promise<void>((done, reject) => { apiProbe.once("error", reject); apiProbe.listen(0, host, done); });
    const address = apiProbe.address();
    assert.ok(address && typeof address === "object");
    const apiPort = address.port;
    await closeServer(apiProbe);
    const npmCli = process.env.npm_execpath ?? join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
    assert.ok(existsSync(npmCli), "npm's CLI must be available for the complete startup regression");
    child = spawn(process.execPath, [npmCli, "run", "dev"], {
      cwd: process.cwd(), windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NODE_OPTIONS: "", DATABASE_FILE: join(directory, "startup.sqlite"), API_PORT: String(apiPort), EMBEDDING_LOCAL_ENABLED: "false" },
    });
    child.stdout!.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    child.stderr!.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    let spawnError: Error | undefined;
    child.once("error", (error) => { spawnError = error; });
    const deadline = Date.now() + startupTimeoutMs;
    while (!output.includes("Local:")) {
      assert.equal(spawnError, undefined, "npm dev must spawn successfully");
      assert.equal(child.exitCode, null, output);
      assert.ok(Date.now() < deadline, `combined startup did not become ready: ${output}`);
      await delay(25);
    }
    assert.match(output, /Project Chronicle local API listening/);
    assert.doesNotMatch(output, /未就绪|unsettled top-level await/);
    const proxy = await fetch(`http://${host}:${webPort}/api/workflow`, { signal: AbortSignal.timeout(3_000) });
    assert.equal(proxy.status, 200, output);
    const state = await proxy.json() as { revision: number; blueprint: unknown };
    assert.equal(state.revision, 0);
    assert.ok(state.blueprint, "the proxy must serve the isolated real Workflow API");
  } finally {
    if (child) await stopTree(child);
    await closeServer(apiProbe);
    if (dirname(resolve(directory)) === resolve(tmpdir()) && basename(directory).startsWith("velora-dev-startup-")) {
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});
