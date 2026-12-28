import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { waitForLocalApi } from "../scripts/dev-api-readiness.mjs";
import { assertApiPortAvailable } from "../scripts/dev-api.mjs";

test("frontend readiness waits through refused startup connections and wrong health identity", async () => {
  let ready = false;
  const api = createServer((_request, response) => {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ status: "ok", service: ready ? "project-chronicle-local" : "other-local-service" }));
  });
  const reserve = createServer();
  await new Promise<void>((done) => reserve.listen(0, "127.0.0.1", done));
  const address = reserve.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  await new Promise<void>((done) => reserve.close(() => done()));
  let resolved = false;
  const waiting = waitForLocalApi(port, { timeoutMs: 2_000, pollIntervalMs: 10 }).then(() => { resolved = true; });
  try {
    await delay(40);
    assert.equal(resolved, false, "Vite must not start during connection refusal");
    await new Promise<void>((done) => api.listen(port, "127.0.0.1", done));
    await delay(40);
    assert.equal(resolved, false, "another application's socket cannot satisfy readiness");
    ready = true;
    await waiting;
    assert.equal(resolved, true);
  } finally { await new Promise<void>((done) => api.close(() => done())); }
});

test("readiness times out or cancels instead of launching the frontend against unavailable API", async () => {
  const api = createServer((_request, response) => { response.writeHead(503); response.end(); });
  await new Promise<void>((done) => api.listen(0, "127.0.0.1", done));
  const address = api.address();
  assert.ok(address && typeof address === "object");
  try {
    await assert.rejects(waitForLocalApi(address.port, { timeoutMs: 60, pollIntervalMs: 10 }), /未就绪/);
    const controller = new AbortController();
    const waiting = waitForLocalApi(address.port, { timeoutMs: 2_000, pollIntervalMs: 10, signal: controller.signal });
    controller.abort();
    await assert.rejects(waiting, { name: "AbortError" });
    await assert.rejects(waitForLocalApi(0), /API_PORT/);
  } finally { await new Promise<void>((done) => api.close(() => done())); }
});

test("occupied API ports fail before a watcher can wait indefinitely behind an old service", async () => {
  const api = createServer((_request, response) => { response.end(); });
  await new Promise<void>((done) => api.listen(0, "127.0.0.1", done));
  const address = api.address();
  assert.ok(address && typeof address === "object");
  try { await assert.rejects(assertApiPortAvailable(address.port), /已被占用/); }
  finally { await new Promise<void>((done) => api.close(() => done())); }
  await assert.doesNotReject(assertApiPortAvailable(address.port));
  await assert.rejects(assertApiPortAvailable(0), /API_PORT/);
});
