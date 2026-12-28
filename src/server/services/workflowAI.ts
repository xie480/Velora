/**
 * Server-only model bridge for a single Workflow outline, entity, or review request.
 * Credentials stay in the existing local vault; this bridge never approves content or expands an outline.
 */
import { getActiveProviderProfileRow } from "./providerProfiles.js";
import type { ProviderProfileRow } from "./providerProfiles.js";
import { decryptSecret } from "./secretVault.js";
import { ChatGPTTokenError, getChatGPTAccessToken } from "./chatgptOAuth.js";
import { normalizeProviderBaseUrl } from "./openAICompatible.js";
import { APIConnectionError, APIConnectionTimeoutError, APIUserAbortError } from "openai/core/error";
import type { ProviderModels, ProviderType } from "../../shared/providers.js";

const generationTimeoutMs = 120_000;
const maxOutputCharacters = 2_000_000;
const officialResponsesBaseUrl = "https://api.openai.com/v1";
type FailureKind = "AUTH" | "PERMISSION" | "MODEL" | "LIMIT" | "SERVER" | "PARAMETERS" | "TIMEOUT" | "NETWORK_DNS" | "NETWORK_REFUSED" | "NETWORK_RESET" | "NETWORK_TLS" | "NETWORK" | "CREDENTIALS" | "RESPONSE" | "UNKNOWN" | "CANCELLED" | "CONFIGURATION";

/** Only safe, actionable messages cross the API boundary; provider error bodies may contain secrets. */
export class WorkflowAIError extends Error {
  constructor(message: string, readonly kind: FailureKind = "RESPONSE", readonly status?: number) {
    super(message);
    this.name = "WorkflowAIError";
  }
}

/** Classify only known metadata. Arbitrary provider messages, bodies and headers never leave this boundary. */
export function classifyWorkflowAIError(error: unknown, providerType: ProviderType): WorkflowAIError {
  if (error instanceof WorkflowAIError) return error;
  if (error instanceof ChatGPTTokenError) {
    const tokenKinds: Partial<Record<ChatGPTTokenError["reason"], FailureKind>> = {
      REFRESH_TIMEOUT: "TIMEOUT", REFRESH_NETWORK: "NETWORK", REFRESH_RATE_LIMITED: "LIMIT",
      REFRESH_UNAVAILABLE: "SERVER", CREDENTIALS_UNREADABLE: "CREDENTIALS", TOKEN_SAVE_FAILED: "CREDENTIALS",
      INVALID_CLIENT: "CONFIGURATION", NOT_AUTHORIZED: "PERMISSION", SCOPE_MISSING: "PERMISSION",
      REFRESH_RESPONSE_INVALID: "RESPONSE",
    };
    return new WorkflowAIError(error.message, tokenKinds[error.reason] ?? "AUTH", error.status);
  }
  const data = typeof error === "object" && error !== null ? error as { status?: unknown; code?: unknown; error?: { code?: unknown } } : null;
  const status = typeof data?.status === "number" && Number.isInteger(data.status) && data.status >= 400 && data.status <= 599 ? data.status : undefined;
  const candidateCode = data?.code ?? data?.error?.code;
  const code = typeof candidateCode === "string" ? candidateCode : "";
  if (code === "subscription_sharing_usage_limit_exceeded") return new WorkflowAIError("当前应用的 ChatGPT 使用已达到限制，请到 ChatGPT 设置 → 使用情况查看应用限制后重试。", "LIMIT", status);
  if (code === "subscription_sharing_user_not_eligible") return new WorkflowAIError("当前账号或工作区暂不支持 ChatGPT 计划使用，请在模型与 API 设置中选择具有权限的账号或其他模型服务。", "PERMISSION", status);
  if (["subscription_sharing_usage_unavailable", "subscription_sharing_user_unavailable"].includes(code)) return new WorkflowAIError("ChatGPT 暂时无法确认账号或用量状态，登录信息已保留，请稍后重试。", "SERVER", status);
  if (["chatpass_v2_scope_not_authorized", "chatpass_v2_invalid_authorization_context", "subscription_sharing_invalid_user"].includes(code)) return new WorkflowAIError("ChatGPT 未接受当前账号的计划授权，请在模型与 API 设置中检查所选账号与授权状态。", "PERMISSION", status);
  if (["subscription_sharing_unsupported_capability", "subscription_sharing_route_not_supported"].includes(code)) return new WorkflowAIError("ChatGPT 计划不支持当前请求的模型、参数或 API 路径，请检查模型与服务配置。", "PARAMETERS", status);
  if (status === 401) return new WorkflowAIError(providerType === "chatgpt_plan"
    ? "ChatGPT 登录凭据已失效（HTTP 401），请在模型与 API 设置中重新登录后重试。"
    : "模型服务拒绝了 API 密钥（HTTP 401），请在模型与 API 设置中检查并重新保存密钥。", "AUTH", status);
  if (status === 403) return new WorkflowAIError("模型服务拒绝了本次请求（HTTP 403），请检查当前账号的计划使用权限及所选模型是否可用。", "PERMISSION", status);
  if (status === 404 || code === "model_not_found") return new WorkflowAIError("当前模型或 API 端点不可用，请在模型与 API 设置中重新获取模型列表并检查服务地址。", "MODEL", status);
  if (status === 429 || ["insufficient_quota", "usage_limit_reached", "rate_limit_exceeded"].includes(code)) {
    return new WorkflowAIError(["insufficient_quota", "usage_limit_reached"].includes(code)
      ? "当前账号的可用额度或使用上限已用尽，请在服务商的用量设置中查看恢复时间或调整额度后重试。"
      : "模型服务请求过于频繁或达到使用上限，请稍后重试，并检查当前账号用量。", "LIMIT", status);
  }
  if (status && status >= 500) return new WorkflowAIError(`模型服务暂时不可用（HTTP ${status}），原有内容已保留，请稍后重试。`, "SERVER", status);
  if (status) return new WorkflowAIError(`模型服务拒绝了生成参数（HTTP ${status}），请检查所选模型与 API 配置后重试。`, "PARAMETERS", status);
  if (error instanceof APIConnectionTimeoutError || (error instanceof Error && error.name === "TimeoutError")) {
    return new WorkflowAIError("连接模型服务超时，原有内容已保留，请检查网络或缩小生成范围后重试。", "TIMEOUT");
  }
  if (error instanceof APIUserAbortError) return new WorkflowAIError("模型请求已中止，未采用不完整内容，请重试。", "CANCELLED");

  // SDK failures wrap fetch/Node causes; inspect a bounded graph without serializing any error.
  const pending: unknown[] = [error];
  const seen = new Set<object>();
  const networkKinds: Record<string, FailureKind> = {
    ENOTFOUND: "NETWORK_DNS", EAI_AGAIN: "NETWORK_DNS", ECONNREFUSED: "NETWORK_REFUSED",
    ECONNRESET: "NETWORK_RESET", UND_ERR_SOCKET: "NETWORK_RESET",
    ETIMEDOUT: "TIMEOUT", UND_ERR_CONNECT_TIMEOUT: "TIMEOUT", UND_ERR_HEADERS_TIMEOUT: "TIMEOUT", UND_ERR_BODY_TIMEOUT: "TIMEOUT",
    CERT_HAS_EXPIRED: "NETWORK_TLS", UNABLE_TO_VERIFY_LEAF_SIGNATURE: "NETWORK_TLS",
    DEPTH_ZERO_SELF_SIGNED_CERT: "NETWORK_TLS", ERR_TLS_CERT_ALTNAME_INVALID: "NETWORK_TLS",
  };
  for (let index = 0; index < pending.length && index < 12; index++) {
    const cause = pending[index];
    if (typeof cause !== "object" || cause === null || seen.has(cause)) continue;
    seen.add(cause);
    const item = cause as { code?: unknown; cause?: unknown; errors?: unknown };
    const kind = typeof item.code === "string" && Object.hasOwn(networkKinds, item.code) ? networkKinds[item.code] : undefined;
    if (kind) {
      const messages: Partial<Record<FailureKind, string>> = {
        NETWORK_DNS: "无法解析模型服务地址，请检查服务地址、DNS 或代理设置后重试。",
        NETWORK_REFUSED: "模型服务连接被拒绝，请确认服务已启动，并检查 API 地址和代理端口。",
        NETWORK_RESET: "模型服务连接被重置，原有内容已保留，请检查本机网络或代理后重试。",
        NETWORK_TLS: "模型服务的 HTTPS 证书校验失败，请检查系统时间、服务证书或代理证书配置。",
        TIMEOUT: "连接模型服务超时，原有内容已保留，请检查本机网络或代理后重试。",
      };
      return new WorkflowAIError(messages[kind]!, kind);
    }
    if (item.cause) pending.push(item.cause);
    if (Array.isArray(item.errors)) pending.push(...item.errors.slice(0, 3));
  }
  if (error instanceof APIConnectionError) return new WorkflowAIError("无法连接模型服务，请检查本机网络、服务地址或代理设置后重试。", "NETWORK");
  return new WorkflowAIError("AI 生成遇到未知错误，原有内容已保留，请查看本机服务终端的错误类别后重试。", "UNKNOWN");
}

function parseGeneratedJson(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > maxOutputCharacters) {
    throw new WorkflowAIError("AI 返回内容为空或超过大小限制，请缩小生成范围后重试。");
  }
  // A single JSON fence is accepted; prose before or after it remains invalid JSON.
  const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(trimmed);
  try {
    return JSON.parse(fenced ? fenced[1] : trimmed) as unknown;
  } catch {
    throw new WorkflowAIError("AI 未返回有效 JSON，原有内容已保留，请重试或手动编辑。");
  }
}

/**
 * Perform exactly one model request using the currently activated local preset.
 * Domain schemas validate the returned JSON separately, before any content is written.
 */
export async function requestStructuredWorkflowOutput(
  prompt: string,
  signal?: AbortSignal,
  modelTier: keyof ProviderModels = "medium",
  profileSnapshot?: ProviderProfileRow,
): Promise<unknown> {
  const profile = profileSnapshot ?? getActiveProviderProfileRow();
  if (!profile) throw new WorkflowAIError("请先在模型与 API 设置中保存并激活一个模型预设。", "CONFIGURATION");
  const model = { small: profile.modelSmall, medium: profile.modelMedium, large: profile.modelLarge }[modelTier];
  const timeoutSignal = AbortSignal.timeout(generationTimeoutMs);
  const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  try {
    requestSignal.throwIfAborted();
    const { default: OpenAI } = await import("openai");
    let apiKey: string;
    if (profile.providerType === "chatgpt_plan") apiKey = await getChatGPTAccessToken(profile.id);
    else {
      try { apiKey = profile.apiKeyCiphertext ? decryptSecret(profile.apiKeyCiphertext) : "local-provider"; }
      catch { throw new WorkflowAIError("本机 API 密钥无法读取，请在模型与 API 设置中重新保存密钥。", "CREDENTIALS"); }
    }
    let baseURL = officialResponsesBaseUrl;
    if (profile.providerType !== "chatgpt_plan") {
      try { baseURL = normalizeProviderBaseUrl(profile.baseUrl ?? ""); }
      catch { throw new WorkflowAIError("模型 API 地址无效，请在模型与 API 设置中检查服务地址。", "CONFIGURATION"); }
    }
    const client = new OpenAI({
      apiKey,
      baseURL,
      timeout: generationTimeoutMs,
      maxRetries: 0,
      // SDK debug logging can include request bodies; only our safe failure summary is emitted.
      logLevel: "off",
      // Keep the caller's cancellation and the whole-request deadline while forbidding credential redirects.
      fetch: (request, init) => fetch(request, {
        ...init,
        redirect: "error",
        signal: init?.signal ? AbortSignal.any([init.signal, requestSignal]) : requestSignal,
      }),
    });

    if (profile.providerType === "chatgpt_plan") {
      // SIWC requires streaming with store:false, and success only after response.completed.
      const stream = await client.responses.create({
        model,
        input: [{ role: "user", content: prompt }],
        store: false,
        stream: true,
      }, { signal: requestSignal });
      let text = "";
      let completed = false;
      for await (const event of stream) {
        if (event.type === "response.output_text.delta") text += event.delta;
        if (text.length > maxOutputCharacters) throw new WorkflowAIError("AI 返回内容超过大小限制，请缩小生成范围后重试。");
        if (event.type === "error" || event.type === "response.failed") {
          const detail = event.type === "error" ? event : event.response.error;
          const failure = classifyWorkflowAIError(detail, profile.providerType);
          if (failure.kind !== "UNKNOWN") throw failure;
          throw new WorkflowAIError("ChatGPT 生成未完成，原有内容已保留，请稍后重试或检查所选模型。", "RESPONSE");
        }
        if (event.type === "response.incomplete") {
          const reason = event.response.incomplete_details?.reason;
          throw new WorkflowAIError(reason === "max_output_tokens"
            ? "ChatGPT 输出达到长度限制，原有内容已保留，请缩小生成范围后重试。"
            : reason === "content_filter"
              ? "ChatGPT 未完成本次内容，请调整生成要求后重试，原有内容已保留。"
              : "ChatGPT 响应未完成，原有内容已保留，请稍后重试。");
        }
        if (event.type === "response.completed") completed = true;
      }
      if (!completed) throw new WorkflowAIError("ChatGPT 响应中断，未写入不完整内容，请重试。");
      requestSignal.throwIfAborted();
      return parseGeneratedJson(text);
    }

    const result = await client.chat.completions.create({
      model,
      messages: [{ role: "user", content: prompt }],
      temperature: profile.temperature,
      stream: false,
    }, { signal: requestSignal });
    if (!Array.isArray(result?.choices)) throw new WorkflowAIError("模型服务返回了无效的生成响应，原有内容已保留，请检查 API 兼容性。", "RESPONSE");
    const choice = result.choices[0];
    if (choice && (!choice.message || typeof choice.message !== "object" || (choice.message.content !== null && typeof choice.message.content !== "string"))) {
      throw new WorkflowAIError("模型服务返回了无效的消息格式，原有内容已保留，请检查 API 兼容性。", "RESPONSE");
    }
    if (!choice || choice.finish_reason !== "stop" || choice.message.refusal) {
      throw new WorkflowAIError("AI 生成未完整结束，原有内容已保留，请检查模型或缩小范围后重试。");
    }
    requestSignal.throwIfAborted();
    return parseGeneratedJson(choice.message.content ?? "");
  } catch (error) {
    const failure = signal?.aborted
      ? signal.reason?.name === "TimeoutError"
        ? new WorkflowAIError("AI 生成超时，原有内容已保留，请重试或缩小生成范围。", "TIMEOUT")
        : new WorkflowAIError("生成已取消，原有内容已保留。", "CANCELLED")
      : timeoutSignal.aborted
        ? new WorkflowAIError("AI 生成超时，原有内容已保留，请重试或缩小生成范围。", "TIMEOUT")
        : classifyWorkflowAIError(error, profile.providerType);
    console.error(`Workflow AI failed: provider=${profile.providerType}; kind=${failure.kind}; status=${failure.status ?? "none"}.`);
    throw failure;
  }
}
