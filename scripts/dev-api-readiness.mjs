import { setTimeout as delay } from "node:timers/promises";

const DEFAULT_STARTUP_TIMEOUT_MS = 30_000;
const DEFAULT_POLL_INTERVAL_MS = 100;
const HEALTH_REQUEST_TIMEOUT_MS = 1_000;

/** A listening socket alone is insufficient: only the expected local API health response is ready. */
export async function waitForLocalApi(port, {
  timeoutMs = DEFAULT_STARTUP_TIMEOUT_MS,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  signal,
} = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("API_PORT must be an integer between 1 and 65535.");
  }
  const deadline = Date.now() + timeoutMs;
  const healthUrl = `http://127.0.0.1:${port}/api/health`;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    const requestTimeout = AbortSignal.timeout(Math.max(1, Math.min(HEALTH_REQUEST_TIMEOUT_MS, deadline - Date.now())));
    try {
      const response = await fetch(healthUrl, {
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, requestTimeout]) : requestTimeout,
      });
      const result = response.ok ? await response.json() : null;
      if (result?.status === "ok" && result?.service === "project-chronicle-local") return;
    } catch {
      // Refused connections during startup are expected; never turn them into Vite proxy failures.
      signal?.throwIfAborted();
    }
    await delay(Math.min(pollIntervalMs, Math.max(1, deadline - Date.now())), undefined, { signal });
  }
  throw new Error(`本机 API 在 ${Math.round(timeoutMs / 1_000)} 秒内未就绪（127.0.0.1:${port}）。请检查 [api] 日志和 API_PORT 配置。`);
}
