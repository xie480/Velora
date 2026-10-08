import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const apiPort = Number(process.env.API_PORT?.trim() || "4310");

/** Fail before starting a persistent watcher when an existing process already owns the API port. */
export async function assertApiPortAvailable(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("API_PORT must be an integer between 1 and 65535.");
  const probe = createServer((_request, response) => { response.writeHead(503); response.end(); });
  try {
    await new Promise((done, reject) => { probe.once("error", reject); probe.listen(port, "127.0.0.1", done); });
  } catch (error) {
    if (error?.code === "EADDRINUSE") throw new Error(`本机 API 端口 ${port} 已被占用，请先停止已有开发服务或修改 API_PORT。`);
    throw error;
  } finally {
    if (probe.listening) await new Promise((done) => probe.close(done));
  }
}

// Importing the preflight in tests must never start a watcher or access the user's database.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.info(`检查本机 API 端口：127.0.0.1:${apiPort}`);
    await assertApiPortAvailable(apiPort);
    console.info("端口检查通过，启动 API 开发监听。");
    const tsxEntry = resolve(dirname(require.resolve("tsx/package.json")), "dist/cli.mjs");
    const api = spawn(process.execPath, [tsxEntry, "watch", "--clear-screen=false", "--exclude", ".data/**", "--include", "src/server/**/*.ts", "--include", "src/shared/**/*.ts", "src/server/index.ts"], {
      stdio: "inherit",
      windowsHide: true,
      env: { ...process.env, API_PORT: String(apiPort) },
    });
    const forwardSignal = (signal) => { if (!api.killed) api.kill(signal); };
    process.once("SIGINT", () => forwardSignal("SIGINT"));
    process.once("SIGTERM", () => forwardSignal("SIGTERM"));
    api.once("error", () => { console.error("API 开发监听无法启动，请检查本机 Node.js 和依赖安装。"); process.exitCode = 1; });
    api.once("exit", (code, signal) => { process.exitCode = signal ? 0 : code ?? 1; });
  } catch (error) {
    console.error(error instanceof Error ? error.message : "本机 API 无法启动。");
    process.exitCode = 1;
  }
}
