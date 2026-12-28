import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { waitForLocalApi } from "./dev-api-readiness.mjs";

const require = createRequire(import.meta.url);
const apiPort = Number(process.env.API_PORT?.trim() || "4310");
const shutdown = new AbortController();
const stopWaiting = () => shutdown.abort();
process.once("SIGINT", stopWaiting);
process.once("SIGTERM", stopWaiting);

try {
  console.info(`等待本机 API 就绪：http://127.0.0.1:${apiPort}`);
  await waitForLocalApi(apiPort, { signal: shutdown.signal });
  process.removeListener("SIGINT", stopWaiting);
  process.removeListener("SIGTERM", stopWaiting);
  const viteEntry = resolve(dirname(require.resolve("vite/package.json")), "bin/vite.js");
  const web = spawn(process.execPath, [viteEntry, "--host", "127.0.0.1", "--strictPort", ...process.argv.slice(2)], {
    stdio: "inherit",
    windowsHide: true,
    // Vite also reads .env.local/.env.development; pin the port used by this API/readiness process.
    env: { ...process.env, API_PORT: String(apiPort) },
  });
  const forwardSignal = (signal) => { if (!web.killed) web.kill(signal); };
  process.once("SIGINT", () => forwardSignal("SIGINT"));
  process.once("SIGTERM", () => forwardSignal("SIGTERM"));
  web.once("error", () => { console.error("Vite 无法启动，请检查本机 Node.js 和依赖安装。"); process.exitCode = 1; });
  web.once("exit", (code, signal) => { process.exitCode = signal ? 0 : code ?? 1; });
} catch (error) {
  if (!shutdown.signal.aborted) {
    console.error(error instanceof Error ? error.message : "本机 API 未就绪，前端未启动。");
    process.exitCode = 1;
  }
}
