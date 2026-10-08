import assert from "node:assert/strict";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const deadlineMs = 15_000;
async function freePort() {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  await new Promise<void>((done) => server.close(() => done()));
  return address.port;
}
async function stopTree(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    await new Promise<void>((done) => execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, () => done()));
  } else child.kill("SIGTERM");
}

test("API dev watcher ignores vendor/data writes and still reloads actual shared/server source", { timeout: 30_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "velora-dev-watch-"));
  const port = await freePort();
  const serverPath = join(directory, "src/server/index.ts");
  let child: ChildProcess | undefined;
  let output = "";
  try {
    for (const path of ["src/server", "src/shared", "src/client", "node_modules/mock-vendor", ".data"]) await mkdir(join(directory, path), { recursive: true });
    await writeFile(join(directory, "package.json"), '{"type":"module"}');
    await writeFile(join(directory, "src/shared/contract.ts"), 'export const version = 1;');
    await writeFile(join(directory, "node_modules/mock-vendor/index.mjs"), 'export const vendor = 1;');
    const entry = `import {createServer} from 'node:http'; import {version} from '../shared/contract.js'; import {vendor} from '../../node_modules/mock-vendor/index.mjs'; createServer((req,res)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({pid:process.pid,version,vendor}));}).listen(Number(process.env.API_PORT),'127.0.0.1',()=>console.info('FIXTURE_READY'));`;
    await writeFile(serverPath, entry);
    child = spawn(process.execPath, [resolve("scripts/dev-api.mjs")], { cwd: directory, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NODE_OPTIONS: "", API_PORT: String(port) } });
    child.stdout!.on("data", (chunk) => { output += chunk.toString(); });
    child.stderr!.on("data", (chunk) => { output += chunk.toString(); });
    async function state(expectedVersion: number, oldPid?: number) {
      const until = Date.now() + deadlineMs;
      while (Date.now() < until) {
        assert.equal(child!.exitCode, null, output);
        try {
          const result = await (await fetch(`http://127.0.0.1:${port}`)).json() as { pid: number; version: number; vendor: number };
          if (result.version === expectedVersion && (!oldPid || result.pid !== oldPid)) return result;
        } catch { /* A real source reload briefly releases the socket. */ }
        await delay(25);
      }
      assert.fail(`watcher did not become ready: ${output}`);
    }
    const first = await state(1);
    await writeFile(join(directory, ".data/working.sqlite"), "isolated data write");
    await writeFile(join(directory, "src/client/view.ts"), "export const unrelated = 1;");
    await writeFile(join(directory, "node_modules/mock-vendor/index.mjs"), 'export const vendor = 2;');
    await delay(700);
    const unchanged = await state(1);
    assert.equal(unchanged.pid, first.pid, "database, frontend and vendor changes must not interrupt AI workers");
    assert.equal(unchanged.vendor, 1);
    await writeFile(join(directory, "src/shared/contract.ts"), 'export const version = 2;');
    const sharedReload = await state(2, first.pid);
    await writeFile(serverPath, `${entry}\n// real server source edit\n`);
    const serverReload = await state(2, sharedReload.pid);
    assert.notEqual(serverReload.pid, sharedReload.pid);
  } finally {
    if (child) await stopTree(child);
    if (dirname(resolve(directory)) === resolve(tmpdir()) && basename(directory).startsWith("velora-dev-watch-")) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("API launcher exits on an occupied port instead of keeping a watcher behind the old API", { timeout: deadlineMs }, async () => {
  const occupied = createServer();
  await new Promise<void>((done) => occupied.listen(0, "127.0.0.1", done));
  const address = occupied.address();
  assert.ok(address && typeof address === "object");
  const child = spawn(process.execPath, [resolve("scripts/dev-api.mjs")], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NODE_OPTIONS: "", API_PORT: String(address.port) } });
  let output = "";
  child.stderr!.on("data", (chunk) => { output += chunk.toString(); });
  try {
    const code = await new Promise<number | null>((done) => child.once("exit", done));
    assert.equal(code, 1);
    assert.match(output, /已被占用/);
  } finally { await stopTree(child); await new Promise<void>((done) => occupied.close(() => done())); }
});
