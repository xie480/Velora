import {
  createHash,
  createPublicKey,
  randomBytes,
  randomUUID,
  verify,
  constants,
  type JsonWebKey,
} from "node:crypto";
import { sqlite } from "../db/index.js";
import { decryptSecret, encryptSecret } from "./secretVault.js";
import { getProviderProfileRow, type ProviderProfileRow } from "./providerProfiles.js";
import { localApiPort } from "./config.js";

const openAIssuer = "https://auth.openai.com";
const authorizeEndpoint = `${openAIssuer}/api/accounts/authorize`;
const tokenEndpoint = `${openAIssuer}/api/accounts/oauth/token`;
const resource = "https://api.openai.com/v1";
const callbackUri = `http://127.0.0.1:${localApiPort}/api/providers/chatgpt/callback`;
const requiredScopes = [
  "openid",
  "profile",
  "email",
  "offline_access",
  "resource.invoke",
  "chatgpt.tokens.use.direct",
].join(" ");
const initialClientId = "dynamic_agent_client";
const allowedReturnOrigins = new Set([
  "http://127.0.0.1:5173",
  "http://localhost:5173",
  `http://127.0.0.1:${localApiPort}`,
  `http://localhost:${localApiPort}`,
]);

interface PendingAuthorization {
  state: string;
  nonce: string;
  codeVerifier: string;
  profileId: string;
  clientId: string;
  hostId: string;
  returnOrigin: string;
  startedAt: number;
}

interface OidcDiscovery {
  issuer: string;
  jwks_uri: string;
}

interface JwkSet {
  keys: Array<JsonWebKey & { kid?: string; alg?: string; use?: string }>;
}

interface IdentityClaims {
  iss?: string;
  aud?: string | string[];
  azp?: string;
  exp?: number;
  nonce?: string;
  sub?: string;
  email?: string;
}

interface OAuthTokenResponse {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number;
  scope?: string;
}

const tokenErrorMessages = {
  NOT_AUTHORIZED: "当前 ChatGPT 配置尚未完成登录，请先登录并授权计划额度使用。",
  REFRESH_TOKEN_MISSING: "ChatGPT 登录已到期且没有刷新凭据，请重新登录。",
  CREDENTIALS_UNREADABLE: "本机 ChatGPT 登录凭据无法解密，请保留数据库和密钥文件并重新登录。",
  REFRESH_TIMEOUT: "ChatGPT 登录刷新超时，旧凭据已保留，请稍后重试。",
  REFRESH_NETWORK: "无法连接 ChatGPT 登录刷新服务，旧凭据已保留，请检查本机网络后重试。",
  REFRESH_REJECTED: "ChatGPT 刷新凭据已失效，请重新登录。",
  INVALID_CLIENT: "ChatGPT 客户端配置未被接受，请检查该账号保存的客户端配置。",
  REFRESH_RATE_LIMITED: "ChatGPT 登录刷新请求受限，旧凭据已保留，请稍后重试。",
  REFRESH_UNAVAILABLE: "ChatGPT 登录刷新服务暂不可用，旧凭据已保留，请稍后重试。",
  REFRESH_HTTP: "ChatGPT 登录刷新请求未成功，旧凭据已保留，请检查登录配置后重试。",
  REFRESH_RESPONSE_INVALID: "ChatGPT 登录刷新返回了无效数据，未覆盖原有凭据，请稍后重试。",
  SCOPE_MISSING: "当前 ChatGPT 登录未授予计划额度使用权限，请重新授权后再生成。",
  IDENTITY_INVALID: "ChatGPT 登录刷新身份校验未通过，未覆盖原有凭据，请重新登录。",
  ACCOUNT_CHANGED: "ChatGPT 登录状态或账号已变化，未覆盖现有凭据，请确认当前账号后重试。",
  TOKEN_SAVE_FAILED: "本机 ChatGPT 登录数据无法读取或保存，旧凭据已保留，请检查本机数据库。",
} as const;

export type ChatGPTTokenErrorReason = keyof typeof tokenErrorMessages;

/** Only these locally authored messages and an HTTP status may cross the model boundary. */
export class ChatGPTTokenError extends Error {
  readonly status?: number;

  constructor(readonly reason: ChatGPTTokenErrorReason, status?: number) {
    super(tokenErrorMessages[reason]);
    this.name = "ChatGPTTokenError";
    if (status !== undefined && Number.isInteger(status) && status >= 100 && status <= 599) this.status = status;
  }
}

export type ChatGPTAuthError =
  | "access_denied"
  | "authorization_failed"
  | "invalid_state"
  | "scope_missing"
  | "account_mismatch";

export interface ChatGPTCallbackResult {
  profileId: string | null;
  returnOrigin: string | null;
  error: ChatGPTAuthError | null;
}

const pendingAuthorizations = new Map<string, PendingAuthorization>();
let discoveryPromise: Promise<OidcDiscovery> | undefined;
const tokenRefreshes = new Map<string, Promise<string>>();

function getOrCreateHostId(): string {
  const key = "chatgpt_ext_agent_host_id";
  const existing = sqlite.prepare("SELECT value FROM app_meta WHERE key = ?").get(key) as { value: string } | undefined;
  if (existing) return existing.value;
  const created = `urn:uuid:${randomUUID()}`;
  sqlite.prepare("INSERT OR IGNORE INTO app_meta (key, value) VALUES (?, ?)").run(key, created);
  const saved = sqlite.prepare("SELECT value FROM app_meta WHERE key = ?").get(key) as { value: string };
  return saved.value;
}

function safeReturnOrigin(value: string | undefined): string {
  return value && allowedReturnOrigins.has(value) ? value : `http://127.0.0.1:${localApiPort}`;
}

function encodeBase64Url(value: Buffer): string {
  return value.toString("base64url");
}

function makeAuthorizeUrl(input: PendingAuthorization, agentNameHint: string | null, idTokenHint: string | null, loginHint: string | null): string {
  const url = new URL(authorizeEndpoint);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", callbackUri);
  url.searchParams.set("scope", requiredScopes);
  url.searchParams.set("resource", resource);
  url.searchParams.set("state", input.state);
  url.searchParams.set("nonce", input.nonce);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set(
    "code_challenge",
    encodeBase64Url(createHash("sha256").update(input.codeVerifier).digest()),
  );
  url.searchParams.set("ext_agent_host_id", input.hostId);
  if (input.clientId === initialClientId && agentNameHint) {
    url.searchParams.set("agent_name_hint", agentNameHint);
  }
  if (idTokenHint) url.searchParams.set("id_token_hint", idTokenHint);
  if (loginHint) url.searchParams.set("login_hint", loginHint);
  return url.toString();
}

export function beginChatGPTAuthorization(profileId: string, origin: string | undefined): string {
  const profile = getProviderProfileRow(profileId);
  if (!profile || profile.providerType !== "chatgpt_plan") {
    throw new Error("ChatGPT configuration not found.");
  }

  const now = Date.now();
  for (const [state, pending] of pendingAuthorizations) {
    if (now - pending.startedAt > 10 * 60_000) pendingAuthorizations.delete(state);
  }

  const pending: PendingAuthorization = {
    state: encodeBase64Url(randomBytes(32)),
    nonce: encodeBase64Url(randomBytes(32)),
    codeVerifier: encodeBase64Url(randomBytes(32)),
    profileId,
    clientId: profile.chatgptClientId ?? initialClientId,
    hostId: getOrCreateHostId(),
    returnOrigin: safeReturnOrigin(origin),
    startedAt: now,
  };
  pendingAuthorizations.set(pending.state, pending);

  let idTokenHint: string | null = null;
  if (profile.chatgptIdTokenCiphertext) {
    try {
      idTokenHint = decryptSecret(profile.chatgptIdTokenCiphertext);
    } catch {
      idTokenHint = null;
    }
  }
  return makeAuthorizeUrl(pending, "Project Chronicle", idTokenHint, profile.chatgptEmail);
}

async function fetchIdentityMetadata(url: string): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(8_000);
  let response: Response;
  try { response = await fetch(url, { redirect: "error", signal: timeoutSignal }); }
  catch (error) { throw refreshTransportError(error, timeoutSignal); }
  if (!response.ok) {
    const reason = response.status === 429 ? "REFRESH_RATE_LIMITED" : response.status >= 500 ? "REFRESH_UNAVAILABLE" : "REFRESH_HTTP";
    throw new ChatGPTTokenError(reason, response.status);
  }
  return response;
}

async function getOidcDiscovery(): Promise<OidcDiscovery> {
  if (!discoveryPromise) {
    discoveryPromise = (async () => {
      const response = await fetchIdentityMetadata(`${openAIssuer}/.well-known/openid-configuration`);
      const discovery = (await response.json()) as OidcDiscovery;
      if (
        discovery.issuer !== openAIssuer ||
        !discovery.jwks_uri ||
        new URL(discovery.jwks_uri).origin !== openAIssuer
      ) {
        throw new Error("OpenID discovery metadata is invalid.");
      }
      return discovery;
    })().catch((error) => {
      discoveryPromise = undefined;
      throw error;
    });
  }
  return discoveryPromise;
}

async function verifyIdentityToken(token: string, clientId: string, expectedNonce?: string): Promise<IdentityClaims> {
  if (token.length > 16_384) throw new Error("ID token is too large.");
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("ID token format is invalid.");

  const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as {
    alg?: string;
    kid?: string;
  };
  const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as IdentityClaims;
  if (!header.kid || (header.alg !== "RS256" && header.alg !== "PS256")) {
    throw new Error("ID token signing algorithm is not supported.");
  }

  const discovery = await getOidcDiscovery();
  const response = await fetchIdentityMetadata(discovery.jwks_uri);
  const jwks = (await response.json()) as JwkSet;
  const jwk = jwks.keys.find((key) => key.kid === header.kid && (!key.use || key.use === "sig"));
  if (!jwk) throw new Error("ID token signing key was not found.");

  const publicKey = createPublicKey({ key: jwk, format: "jwk" });
  const signature = Buffer.from(parts[2], "base64url");
  const signedPayload = `${parts[0]}.${parts[1]}`;
  const validSignature = header.alg === "PS256"
    ? verify("RSA-SHA256", Buffer.from(signedPayload), {
        key: publicKey,
        padding: constants.RSA_PKCS1_PSS_PADDING,
        saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
      }, signature)
    : verify("RSA-SHA256", Buffer.from(signedPayload), publicKey, signature);
  if (!validSignature) throw new Error("ID token signature is invalid.");

  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (
    claims.iss !== openAIssuer ||
    !audience.includes(clientId) ||
    (audience.length > 1 && !claims.azp) ||
    (claims.azp !== undefined && claims.azp !== clientId) ||
    typeof claims.exp !== "number" || claims.exp <= Math.floor(Date.now() / 1000) ||
    (expectedNonce !== undefined && claims.nonce !== expectedNonce) ||
    !claims.sub
  ) {
    throw new Error("ID token claims are invalid.");
  }
  return claims;
}

function makeSettingsReturn(origin: string, profileId: string | null, error: ChatGPTAuthError | null): string {
  const url = new URL("/", origin);
  url.searchParams.set("view", "providers");
  if (profileId) url.searchParams.set("profile", profileId);
  if (error) url.searchParams.set("chatgpt_auth", error);
  else url.searchParams.set("chatgpt_auth", "connected");
  return url.toString();
}

export function invalidChatGPTCallback(): ChatGPTCallbackResult {
  return { profileId: null, returnOrigin: null, error: "invalid_state" };
}

export async function completeChatGPTAuthorization(url: URL): Promise<ChatGPTCallbackResult> {
  const state = url.searchParams.get("state");
  const pending = state ? pendingAuthorizations.get(state) : undefined;
  if (!state || !pending || Date.now() - pending.startedAt > 10 * 60_000) {
    if (state) pendingAuthorizations.delete(state);
    return invalidChatGPTCallback();
  }
  pendingAuthorizations.delete(state);

  const profile = getProviderProfileRow(pending.profileId);
  if (!profile || profile.providerType !== "chatgpt_plan") {
    return { profileId: pending.profileId, returnOrigin: pending.returnOrigin, error: "authorization_failed" };
  }

  const oauthError = url.searchParams.get("error");
  if (oauthError) {
    return {
      profileId: pending.profileId,
      returnOrigin: pending.returnOrigin,
      error: oauthError === "access_denied" ? "access_denied" : "authorization_failed",
    };
  }

  const code = url.searchParams.get("code");
  const callbackClientId = url.searchParams.get("client_id");
  if (!code || code.length > 4_096) {
    return { profileId: pending.profileId, returnOrigin: pending.returnOrigin, error: "authorization_failed" };
  }
  let clientId = pending.clientId;
  if (clientId === initialClientId) {
    if (!callbackClientId || callbackClientId.length > 300) {
      return { profileId: pending.profileId, returnOrigin: pending.returnOrigin, error: "authorization_failed" };
    }
    clientId = callbackClientId;
  } else if (callbackClientId && callbackClientId !== clientId) {
    return { profileId: pending.profileId, returnOrigin: pending.returnOrigin, error: "authorization_failed" };
  }

  try {
    const tokenForm = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: callbackUri,
      code_verifier: pending.codeVerifier,
      resource,
    });
    const tokenResponse = await fetch(tokenEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: tokenForm,
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!tokenResponse.ok) {
      return { profileId: pending.profileId, returnOrigin: pending.returnOrigin, error: "authorization_failed" };
    }
    const tokens = (await tokenResponse.json()) as OAuthTokenResponse;
    if (!tokens.access_token || !tokens.id_token || !Number.isFinite(tokens.expires_in) || !tokens.expires_in) {
      return { profileId: pending.profileId, returnOrigin: pending.returnOrigin, error: "authorization_failed" };
    }

    const claims = await verifyIdentityToken(tokens.id_token, clientId, pending.nonce);
    if (profile.chatgptSubject && profile.chatgptSubject !== claims.sub) {
      return { profileId: pending.profileId, returnOrigin: pending.returnOrigin, error: "account_mismatch" };
    }

    // Plan-usage authorization must come from the token endpoint's granted scopes.
    // A scope echoed by the browser callback is not proof that the token exchange granted it.
    const scopes = (tokens.scope ?? "").split(/\s+/).filter(Boolean);
    const refreshToken = tokens.refresh_token
      ? encryptSecret(tokens.refresh_token)
      : profile.chatgptRefreshTokenCiphertext;
    sqlite.prepare(`
      UPDATE provider_profiles
      SET chatgpt_client_id = ?, chatgpt_email = ?, chatgpt_subject = ?, chatgpt_scopes = ?,
          chatgpt_id_token_ciphertext = ?, chatgpt_access_token_ciphertext = ?,
          chatgpt_refresh_token_ciphertext = ?, chatgpt_expires_at = ?, updated_at = ?
      WHERE id = ?
    `).run(
      clientId,
      claims.email ?? null,
      claims.sub,
      scopes.join(" "),
      encryptSecret(tokens.id_token),
      encryptSecret(tokens.access_token),
      refreshToken,
      Date.now() + Math.min(tokens.expires_in, 86_400) * 1_000,
      Date.now(),
      pending.profileId,
    );

    const error: ChatGPTAuthError | null = scopes.includes("chatgpt.tokens.use.direct")
      ? null
      : "scope_missing";
    return { profileId: pending.profileId, returnOrigin: pending.returnOrigin, error };
  } catch {
    return { profileId: pending.profileId, returnOrigin: pending.returnOrigin, error: "authorization_failed" };
  }
}

export function chatGPTCallbackRedirect(result: ChatGPTCallbackResult): string | null {
  if (!result.returnOrigin) return null;
  return makeSettingsReturn(result.returnOrigin, result.profileId, result.error);
}

function decryptStoredToken(ciphertext: string): string {
  try { return decryptSecret(ciphertext); }
  catch { throw new ChatGPTTokenError("CREDENTIALS_UNREADABLE"); }
}

function refreshTransportError(error: unknown, signal?: AbortSignal): ChatGPTTokenError {
  const timeout = signal?.aborted || (error instanceof Error && error.name === "TimeoutError");
  return new ChatGPTTokenError(timeout ? "REFRESH_TIMEOUT" : "REFRESH_NETWORK");
}

async function refreshHTTPError(response: Response): Promise<ChatGPTTokenError> {
  if (response.status === 429) return new ChatGPTTokenError("REFRESH_RATE_LIMITED", response.status);
  if (response.status >= 500) return new ChatGPTTokenError("REFRESH_UNAVAILABLE", response.status);
  // OAuth descriptions can echo credentials. Read only known machine codes and discard the body.
  let code: unknown;
  try {
    const body = await response.json() as { error?: unknown };
    code = typeof body?.error === "string" ? body.error
      : body?.error && typeof body.error === "object" && "code" in body.error ? body.error.code : undefined;
  } catch { /* Non-JSON responses still retain their safe HTTP classification. */ }
  if (code === "invalid_client") return new ChatGPTTokenError("INVALID_CLIENT", response.status);
  if (typeof code === "string" && ["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"].includes(code)) {
    return new ChatGPTTokenError("REFRESH_REJECTED", response.status);
  }
  return new ChatGPTTokenError("REFRESH_HTTP", response.status);
}

async function loadChatGPTAccessToken(profileId: string): Promise<string> {
  let profile: ProviderProfileRow | undefined;
  try { profile = getProviderProfileRow(profileId); }
  catch { throw new ChatGPTTokenError("TOKEN_SAVE_FAILED"); }
  const scopes = new Set((profile?.chatgptScopes ?? "").split(/\s+/).filter(Boolean));
  if (
    !profile || profile.providerType !== "chatgpt_plan" ||
    !profile.chatgptClientId || !profile.chatgptAccessTokenCiphertext
  ) {
    throw new ChatGPTTokenError("NOT_AUTHORIZED");
  }
  if (!scopes.has("chatgpt.tokens.use.direct")) throw new ChatGPTTokenError("SCOPE_MISSING");

  if (profile.chatgptExpiresAt && profile.chatgptExpiresAt > Date.now() + 60_000) {
    return decryptStoredToken(profile.chatgptAccessTokenCiphertext);
  }
  if (!profile.chatgptRefreshTokenCiphertext) {
    throw new ChatGPTTokenError("REFRESH_TOKEN_MISSING");
  }

  const tokenForm = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: profile.chatgptClientId,
    refresh_token: decryptStoredToken(profile.chatgptRefreshTokenCiphertext),
    resource,
  });
  const timeoutSignal = AbortSignal.timeout(10_000);
  let response: Response;
  try {
    response = await fetch(tokenEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: tokenForm,
      redirect: "error",
      signal: timeoutSignal,
    });
  } catch (error) { throw refreshTransportError(error, timeoutSignal); }
  if (!response.ok) throw await refreshHTTPError(response);

  let payload: unknown;
  try { payload = await response.json(); }
  catch (error) {
    if (timeoutSignal.aborted || (error instanceof Error && error.name === "TimeoutError")) throw refreshTransportError(error, timeoutSignal);
    throw new ChatGPTTokenError("REFRESH_RESPONSE_INVALID");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new ChatGPTTokenError("REFRESH_RESPONSE_INVALID");
  const tokens = payload as OAuthTokenResponse;
  if (typeof tokens.access_token !== "string" || !tokens.access_token.trim() || typeof tokens.expires_in !== "number" || !Number.isFinite(tokens.expires_in) || tokens.expires_in <= 0 ||
    (tokens.scope !== undefined && typeof tokens.scope !== "string") ||
    (tokens.refresh_token !== undefined && (typeof tokens.refresh_token !== "string" || !tokens.refresh_token.trim())) ||
    (tokens.id_token !== undefined && (typeof tokens.id_token !== "string" || !tokens.id_token.trim()))) {
    throw new ChatGPTTokenError("REFRESH_RESPONSE_INVALID");
  }
  const refreshedScopes = (tokens.scope ?? profile.chatgptScopes ?? "").split(/\s+/).filter(Boolean);
  if (!refreshedScopes.includes("chatgpt.tokens.use.direct")) {
    throw new ChatGPTTokenError("SCOPE_MISSING");
  }

  let idTokenCiphertext = profile.chatgptIdTokenCiphertext;
  if (tokens.id_token) {
    let claims: IdentityClaims;
    try { claims = await verifyIdentityToken(tokens.id_token, profile.chatgptClientId); }
    catch (error) {
      if (error instanceof ChatGPTTokenError) throw error;
      if (error instanceof Error && error.name === "TimeoutError") throw refreshTransportError(error);
      throw new ChatGPTTokenError("IDENTITY_INVALID");
    }
    if (claims.sub !== profile.chatgptSubject) {
      throw new ChatGPTTokenError("ACCOUNT_CHANGED");
    }
    try { idTokenCiphertext = encryptSecret(tokens.id_token); }
    catch { throw new ChatGPTTokenError("CREDENTIALS_UNREADABLE"); }
  }
  let refreshTokenCiphertext: string;
  let accessTokenCiphertext: string;
  try {
    refreshTokenCiphertext = tokens.refresh_token ? encryptSecret(tokens.refresh_token) : profile.chatgptRefreshTokenCiphertext;
    accessTokenCiphertext = encryptSecret(tokens.access_token);
  } catch { throw new ChatGPTTokenError("CREDENTIALS_UNREADABLE"); }

  let changes: number;
  try {
    const saved = sqlite.prepare(`
      UPDATE provider_profiles
      SET chatgpt_scopes = ?, chatgpt_id_token_ciphertext = ?,
          chatgpt_access_token_ciphertext = ?, chatgpt_refresh_token_ciphertext = ?,
          chatgpt_expires_at = ?, updated_at = ?
      WHERE id = ? AND provider_type = 'chatgpt_plan' AND chatgpt_client_id = ?
        AND chatgpt_subject IS ? AND chatgpt_refresh_token_ciphertext = ?
        AND chatgpt_access_token_ciphertext = ?
    `).run(
      refreshedScopes.join(" "),
      idTokenCiphertext,
      accessTokenCiphertext,
      refreshTokenCiphertext,
      Date.now() + Math.min(tokens.expires_in, 86_400) * 1_000,
      Date.now(),
      profileId,
      profile.chatgptClientId,
      profile.chatgptSubject,
      profile.chatgptRefreshTokenCiphertext,
      profile.chatgptAccessTokenCiphertext,
    );
    changes = saved.changes;
  } catch { throw new ChatGPTTokenError("TOKEN_SAVE_FAILED"); }
  // A logout, new sign-in or another process's rotation supersedes this captured session.
  if (changes !== 1) throw new ChatGPTTokenError("ACCOUNT_CHANGED");
  return tokens.access_token;
}

/** Share one refresh within this API process so a rotating token is never used twice concurrently. */
export function getChatGPTAccessToken(profileId: string): Promise<string> {
  const pending = tokenRefreshes.get(profileId);
  if (pending) return pending;
  const task = Promise.resolve().then(() => loadChatGPTAccessToken(profileId)).finally(() => {
    if (tokenRefreshes.get(profileId) === task) tokenRefreshes.delete(profileId);
  });
  tokenRefreshes.set(profileId, task);
  return task;
}
