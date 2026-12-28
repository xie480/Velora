/** Refresh fixtures use a temporary vault/database and mocked fetch; no real credentials or network. */
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import type { ChatGPTTokenErrorReason } from "../src/server/services/chatgptOAuth.js";

const tokenEndpoint = "https://auth.openai.com/api/accounts/oauth/token";
const discoveryEndpoint = "https://auth.openai.com/.well-known/openid-configuration";
const jwksEndpoint = "https://auth.openai.com/fixture-jwks";
const secretMarker = "DO_NOT_EXPOSE_PROVIDER_PAYLOAD";
let directory: string;
let database: typeof import("../src/server/db/index.js");
let vault: typeof import("../src/server/services/secretVault.js");
let oauth: typeof import("../src/server/services/chatgptOAuth.js");
let sequence = 0;
const previousDatabaseFile = process.env.DATABASE_FILE;
const previousFetch = globalThis.fetch;
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const publicJwk = { ...publicKey.export({ format: "jwk" }), kid: "fixture-key", use: "sig", alg: "RS256" };

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "velora-chatgpt-refresh-"));
  process.env.DATABASE_FILE = join(directory, "refresh.sqlite");
  // Any omitted fetch fixture fails locally instead of reaching an OAuth endpoint.
  globalThis.fetch = async () => { throw new Error("External fetch forbidden in refresh tests"); };
  database = await import("../src/server/db/index.js");
  vault = await import("../src/server/services/secretVault.js");
  oauth = await import("../src/server/services/chatgptOAuth.js");
});

after(async () => {
  globalThis.fetch = previousFetch;
  database?.closeDatabase();
  if (previousDatabaseFile === undefined) delete process.env.DATABASE_FILE;
  else process.env.DATABASE_FILE = previousDatabaseFile;
  if (directory && dirname(resolve(directory)) === resolve(tmpdir()) && basename(directory).startsWith("velora-chatgpt-refresh-")) {
    await rm(directory, { recursive: true, force: true });
  }
});

function profile() {
  const id = `refresh-fixture-${++sequence}`;
  database.sqlite.prepare(`INSERT INTO provider_profiles (
    id, name, provider_type, base_url, model_small, model_medium, model_large,
    chatgpt_client_id, chatgpt_subject, chatgpt_scopes, chatgpt_access_token_ciphertext,
    chatgpt_refresh_token_ciphertext, chatgpt_expires_at, created_at, updated_at
  ) VALUES (?, ?, 'chatgpt_plan', NULL, 'fixture-small', 'fixture-medium', 'fixture-large', ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, "隔离刷新测试", "fixture-client", "fixture-subject", "openid chatgpt.tokens.use.direct",
      vault.encryptSecret("fixture-old-access"), vault.encryptSecret("fixture-old-refresh"), Date.now() - 1000, 1, 1);
  return id;
}

function snapshot(id: string): Record<string, unknown> {
  return database.sqlite.prepare("SELECT * FROM provider_profiles WHERE id = ?").get(id) as Record<string, unknown>;
}

function validResponse(extra: Record<string, unknown> = {}) {
  return { access_token: "fixture-new-access", refresh_token: "fixture-new-refresh", expires_in: 3600, scope: "openid chatgpt.tokens.use.direct", ...extra };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function errorIs(reason: ChatGPTTokenErrorReason, status?: number) {
  return (error: unknown) => {
    assert.ok(error instanceof oauth.ChatGPTTokenError);
    assert.equal(error.reason, reason);
    assert.equal(error.status, status);
    assert.ok(error.message.trim());
    assert.ok(/[\u4e00-\u9fff]/.test(error.message), "public errors need a safe Chinese explanation");
    assert.ok(!error.message.includes(secretMarker));
    assert.equal(error.cause, undefined, "raw provider causes must not be retained for serialization");
    return true;
  };
}

function signedIdentity(subject = "fixture-subject", invalidSignature = false): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", kid: "fixture-key" })).toString("base64url");
  const claims = Buffer.from(JSON.stringify({ iss: "https://auth.openai.com", aud: "fixture-client", sub: subject, exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url");
  const signature = sign("RSA-SHA256", Buffer.from(`${header}.${claims}`), privateKey);
  if (invalidSignature) signature[0] ^= 1;
  return `${header}.${claims}.${signature.toString("base64url")}`;
}

function identityFetch(context: TestContext, tokenPayload: unknown, jwksFailure?: "network" | "unavailable") {
  context.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === tokenEndpoint) return jsonResponse(tokenPayload);
    if (url === discoveryEndpoint) return jsonResponse({ issuer: "https://auth.openai.com", jwks_uri: jwksEndpoint });
    assert.equal(url, jwksEndpoint);
    if (jwksFailure === "network") throw new TypeError(secretMarker);
    if (jwksFailure === "unavailable") return jsonResponse({ description: secretMarker }, 503);
    return jsonResponse({ keys: [publicJwk] });
  });
}

test("cached tokens and local authorization/credential failures never attempt a refresh", async () => {
  const id = profile();
  database.sqlite.prepare("UPDATE provider_profiles SET chatgpt_expires_at = ? WHERE id = ?").run(Date.now() + 3_600_000, id);
  assert.equal(await oauth.getChatGPTAccessToken(id), "fixture-old-access");
  await assert.rejects(oauth.getChatGPTAccessToken("missing-profile"), errorIs("NOT_AUTHORIZED"));
  database.sqlite.prepare("UPDATE provider_profiles SET chatgpt_scopes = ? WHERE id = ?").run("openid", id);
  await assert.rejects(oauth.getChatGPTAccessToken(id), errorIs("SCOPE_MISSING"));
  database.sqlite.prepare("UPDATE provider_profiles SET chatgpt_scopes = ?, chatgpt_access_token_ciphertext = ? WHERE id = ?")
    .run("chatgpt.tokens.use.direct", "invalid-ciphertext", id);
  await assert.rejects(oauth.getChatGPTAccessToken(id), errorIs("CREDENTIALS_UNREADABLE"));
  database.sqlite.prepare("UPDATE provider_profiles SET chatgpt_access_token_ciphertext = ?, chatgpt_expires_at = ?, chatgpt_refresh_token_ciphertext = NULL WHERE id = ?")
    .run(vault.encryptSecret("fixture-old-access"), Date.now() - 1000, id);
  await assert.rejects(oauth.getChatGPTAccessToken(id), errorIs("REFRESH_TOKEN_MISSING"));
});

test("refresh HTTP errors use machine-code allowlists and preserve original credentials", async (context) => {
  const cases: Array<[number, string, ChatGPTTokenErrorReason]> = [
    [400, "invalid_client", "INVALID_CLIENT"], [401, "invalid_grant", "REFRESH_REJECTED"],
    ...["invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"].map((code): [number, string, ChatGPTTokenErrorReason] => [400, code, "REFRESH_REJECTED"]),
    [400, "unknown-code", "REFRESH_HTTP"], [401, "unknown-code", "REFRESH_HTTP"],
    [403, "unknown-code", "REFRESH_HTTP"], [429, "invalid_grant", "REFRESH_RATE_LIMITED"],
    [500, "invalid_grant", "REFRESH_UNAVAILABLE"], [503, "unknown-code", "REFRESH_UNAVAILABLE"],
  ];
  let selected: [number, string, ChatGPTTokenErrorReason] = cases[0];
  context.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    assert.equal(String(input), tokenEndpoint);
    return jsonResponse({ error: selected[1], error_description: secretMarker }, selected[0]);
  });
  for (const entry of cases) {
    selected = entry;
    const id = profile(), before = snapshot(id);
    await assert.rejects(oauth.getChatGPTAccessToken(id), errorIs(entry[2], entry[0]));
    assert.deepEqual(snapshot(id), before);
  }
});

test("refresh network and its independent 10-second timeout retain credentials and release singleflight", async (context) => {
  const id = profile(), before = snapshot(id);
  let mode: "network" | "timeout" | "success" = "network";
  let requests = 0;
  const originalTimeout = AbortSignal.timeout;
  context.mock.method(AbortSignal, "timeout", (milliseconds: number) => {
    assert.equal(milliseconds, 10_000);
    return mode === "timeout" ? AbortSignal.abort(new DOMException(secretMarker, "TimeoutError")) : originalTimeout(milliseconds);
  });
  context.mock.method(globalThis, "fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    requests += 1;
    if (mode === "network") throw new TypeError(secretMarker);
    init?.signal?.throwIfAborted();
    return jsonResponse(validResponse());
  });
  await assert.rejects(oauth.getChatGPTAccessToken(id), errorIs("REFRESH_NETWORK"));
  assert.deepEqual(snapshot(id), before);
  mode = "timeout";
  await assert.rejects(oauth.getChatGPTAccessToken(id), errorIs("REFRESH_TIMEOUT"));
  assert.deepEqual(snapshot(id), before);
  mode = "success";
  assert.equal(await oauth.getChatGPTAccessToken(id), "fixture-new-access");
  assert.equal(requests, 3, "failed requests must leave the session eligible for an explicit retry");
});

test("invalid refresh JSON, token fields and missing scope cannot overwrite the previous session", async (context) => {
  const cases: Array<[unknown, ChatGPTTokenErrorReason]> = [
    [null, "REFRESH_RESPONSE_INVALID"], [[], "REFRESH_RESPONSE_INVALID"],
    [validResponse({ access_token: 123 }), "REFRESH_RESPONSE_INVALID"],
    [validResponse({ expires_in: -1 }), "REFRESH_RESPONSE_INVALID"],
    [validResponse({ scope: [] }), "REFRESH_RESPONSE_INVALID"],
    [validResponse({ refresh_token: 123 }), "REFRESH_RESPONSE_INVALID"],
    [validResponse({ id_token: 123 }), "REFRESH_RESPONSE_INVALID"],
    [validResponse({ scope: "openid" }), "SCOPE_MISSING"],
  ];
  let payload: unknown;
  context.mock.method(globalThis, "fetch", async () => jsonResponse(payload));
  for (const [value, reason] of cases) {
    payload = value;
    const id = profile(), before = snapshot(id);
    await assert.rejects(oauth.getChatGPTAccessToken(id), errorIs(reason));
    assert.deepEqual(snapshot(id), before);
  }
  context.mock.restoreAll();
  context.mock.method(globalThis, "fetch", async () => new Response(secretMarker, { status: 200 }));
  const id = profile(), before = snapshot(id);
  await assert.rejects(oauth.getChatGPTAccessToken(id), errorIs("REFRESH_RESPONSE_INVALID"));
  assert.deepEqual(snapshot(id), before);
});

test("same-profile concurrent requests share one refresh and persist the replacement together", async (context) => {
  const id = profile();
  let release: () => void = () => {};
  const gate = new Promise<void>((done) => { release = done; });
  let requests = 0;
  context.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), tokenEndpoint);
    const body = new URLSearchParams(String(init?.body));
    assert.equal(body.get("client_id"), "fixture-client");
    assert.equal(body.get("refresh_token"), "fixture-old-refresh");
    assert.equal(body.get("resource"), "https://api.openai.com/v1");
    assert.equal(body.has("scope"), false);
    assert.equal(init?.redirect, "error");
    requests += 1;
    await gate;
    return jsonResponse(validResponse());
  });
  const first = oauth.getChatGPTAccessToken(id), second = oauth.getChatGPTAccessToken(id);
  assert.equal(first, second);
  await Promise.resolve();
  assert.equal(requests, 1);
  release();
  assert.deepEqual(await Promise.all([first, second]), ["fixture-new-access", "fixture-new-access"]);
  const saved = snapshot(id);
  assert.equal(vault.decryptSecret(saved.chatgpt_access_token_ciphertext as string), "fixture-new-access");
  assert.equal(vault.decryptSecret(saved.chatgpt_refresh_token_ciphertext as string), "fixture-new-refresh");
  assert.ok(Number(saved.chatgpt_expires_at) > Date.now() + 60_000);
  assert.equal(await oauth.getChatGPTAccessToken(id), "fixture-new-access");
  assert.equal(requests, 1);
});

test("refresh identity still verifies signatures and rejects changed subjects before saving", async (context) => {
  for (const [identity, reason] of [[signedIdentity("fixture-other"), "ACCOUNT_CHANGED"], [signedIdentity("fixture-subject", true), "IDENTITY_INVALID"]] as const) {
    const id = profile(), before = snapshot(id);
    identityFetch(context, validResponse({ id_token: identity }));
    await assert.rejects(oauth.getChatGPTAccessToken(id), errorIs(reason));
    assert.deepEqual(snapshot(id), before);
    context.mock.restoreAll();
  }
  const id = profile();
  const identity = signedIdentity();
  identityFetch(context, validResponse({ id_token: identity }));
  assert.equal(await oauth.getChatGPTAccessToken(id), "fixture-new-access");
  assert.equal(vault.decryptSecret(snapshot(id).chatgpt_id_token_ciphertext as string), identity);
});

test("transient JWKS network/503 failures keep credentials without requiring a new login", async (context) => {
  for (const [failure, reason, status] of [["network", "REFRESH_NETWORK", undefined], ["unavailable", "REFRESH_UNAVAILABLE", 503]] as const) {
    const id = profile(), before = snapshot(id);
    identityFetch(context, validResponse({ id_token: signedIdentity() }), failure);
    await assert.rejects(oauth.getChatGPTAccessToken(id), (error) => {
      errorIs(reason, status)(error);
      assert.ok(error instanceof oauth.ChatGPTTokenError && !error.message.includes("重新登录"));
      return true;
    });
    assert.deepEqual(snapshot(id), before);
    context.mock.restoreAll();
  }
});

test("logout and a replacement sign-in during refresh win over the stale network result", async (context) => {
  for (const change of ["logout", "new-sign-in"] as const) {
    const id = profile();
    let release: () => void = () => {};
    const gate = new Promise<void>((done) => { release = done; });
    context.mock.method(globalThis, "fetch", async () => { await gate; return jsonResponse(validResponse()); });
    const pending = oauth.getChatGPTAccessToken(id);
    await Promise.resolve();
    if (change === "logout") {
      database.sqlite.prepare("UPDATE provider_profiles SET chatgpt_access_token_ciphertext = NULL, chatgpt_refresh_token_ciphertext = NULL, chatgpt_scopes = NULL, chatgpt_expires_at = NULL WHERE id = ?").run(id);
    } else {
      database.sqlite.prepare("UPDATE provider_profiles SET chatgpt_client_id = ?, chatgpt_subject = ?, chatgpt_access_token_ciphertext = ?, chatgpt_refresh_token_ciphertext = ?, chatgpt_expires_at = ? WHERE id = ?")
        .run("replacement-client", "replacement-subject", vault.encryptSecret("replacement-access"), vault.encryptSecret("replacement-refresh"), Date.now() + 3_600_000, id);
    }
    const replaced = snapshot(id);
    release();
    await assert.rejects(pending, errorIs("ACCOUNT_CHANGED"));
    assert.deepEqual(snapshot(id), replaced, "the old refresh must never restore or overwrite superseding credentials");
    context.mock.restoreAll();
  }
});
