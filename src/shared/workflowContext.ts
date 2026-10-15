/** AI context projections are separate from persisted authoring documents and approval metadata. */
import { z } from "zod";
import { activeApprovedCharacters, allEntities, canReferenceEntity, chapterOrderKey, contentReferenceIds, entityStage, stageIds } from "./workflow.js";
import type { Blueprint, EntityKind, OutlinePlan, ReferenceOwner, WorkflowEntity } from "./workflow.js";

export const WORKFLOW_CONTEXT_GUIDANCE = "detail=full 表示完整创作字段，detail=summary 仅是带真实 ID 的摘录。摘要明确省略的内容不能被当作已知事实或完整审查依据；Story Bible 与当前目标保留全文。narrativeContext 按卷序号、章序号给出当前创作位置和前置历史；knowledge=approved 的内容才是已确认规划，knowledge=unwritten/unconfirmed/needsReview/rejected 的位置不提供故事事实，不能推测其已发生事件、人物状态或伏笔。immediatePreviousChapter 始终指紧邻前章，不得跳过未确认章节伪造衔接。卷规划是本卷目标与边界，不代表卷内事件已经发生；结局是未来达成条件，不是当前已发生结果。ruleAuthoringContext 完整保留已审批且启用的人物属性、规则底座与唯一道具目录，catalogSources 标示来源阶段及审批状态；ruleCatalog=null 表示规则底座尚未审批，itemCatalog.content=null 表示尚无已审批道具目录，草稿不构成可引用定义。人物与规则底座目标不获得后置道具内容；结局及后续目标只获得已审批道具的完整数量、初态和获取路径，不能根据摘要或待审批草稿生成道具引用。道具目标的当前目录是待创作数据，同批稳定道具 ID 可以互引，已有 null 表示未配置而不是 always。relatedRuleIds 对应前置实体投影中的人物和结局规则；只允许正式引用可引用实体列表中的真实 ID，历史位置本身不扩张引用权限。总体检查使用全部已审批且启用对象的创作全文，清单标示未采用范围；超出预算时须调整预算或内容后重新检查，不得凭摘要宣称通过。";
export const DEFAULT_WORKFLOW_INPUT_TOKEN_BUDGET = 128_000;
export const MAX_WORKFLOW_PROMPT_BYTES = 2 * 1024 * 1024;
const summaryTextLimit = 320;
const summaryListLimit = 5;
const promptEnvelopeAllowance = 1024;

const summaryFields: Record<EntityKind, string[]> = {
  storyBible: [],
  character: ["basicProfile", "identity", "personality", "shortTermGoal", "longTermGoal", "values", "dynamicAttributes"],
  relationships: ["summary", "ruleCatalog"],
  itemCatalog: ["summary", "items"],
  ending: ["endingType", "outcome", "routes", "prerequisites", "eligibilityRule", "resolutionPoint", "priority"],
  volume: ["volumeNumber", "theme", "storyPhase", "conflict", "characterIds", "endingIds", "foreshadowing", "endingState"],
  chapter: ["chapterNumber", "storyPhase", "theme", "conflict", "summary", "startTime", "duration", "endCondition", "requiredBeats", "forbiddenEvents", "routes", "endingIds", "introducedForeshadowing", "resolvedForeshadowing", "retainedConditions", "stateEffects"],
  chapterCharacterPlan: [],
  criticalBranch: ["background", "triggerMode", "triggerTiming", "triggerConditions", "triggerRule", "preconditions", "choices"],
  gameSystem: ["systemType", "reason", "gameplayValue"],
  initialWorldState: ["initialTime", "initialLocation", "accessibleLocations"],
};
// Persistent state, reference IDs and payoff obligations must survive earlier-history summarization.
const exactSummaryFields: Partial<Record<EntityKind, Set<string>>> = {
  character: new Set(["dynamicAttributes"]),
  relationships: new Set(["ruleCatalog"]),
  itemCatalog: new Set(["items"]),
  ending: new Set(["eligibilityRule", "resolutionPoint", "priority"]),
  volume: new Set(["characterIds", "endingIds", "foreshadowing", "endingState"]),
  chapter: new Set(["endCondition", "routes", "endingIds", "introducedForeshadowing", "resolvedForeshadowing", "retainedConditions", "stateEffects"]),
  criticalBranch: new Set(["triggerMode", "triggerTiming", "triggerConditions", "triggerRule", "choices"]),
};

/** Rules are never excerpted: missing a key or range would change what the model may reference. */
export function ruleAuthoringContext(blueprint: Blueprint, owner?: ReferenceOwner) {
  if (owner && "kind" in owner && owner.kind === "storyBible") return undefined;
  if (owner && "stageId" in owner && owner.stageId === "story") return undefined;
  const adopted = (row: WorkflowEntity) => row.status === "APPROVED" && !blueprint.workflowState.outlinePlans.some((plan) => plan.items.some((item) => item.id === row.id && !item.enabled));
  const catalog = blueprint.relationships && adopted(blueprint.relationships) ? blueprint.relationships : null;
  const ownerStage = owner ? "stageId" in owner ? owner.stageId : entityStage(owner.kind) : "review";
  const itemsVisible = stageIds.indexOf(ownerStage) >= stageIds.indexOf("items");
  const itemCatalog = itemsVisible && blueprint.itemCatalog && adopted(blueprint.itemCatalog) ? blueprint.itemCatalog : null;
  const source = (row: WorkflowEntity | null | undefined, stageId: "characters" | "items") => ({
    stageId, entityId: row?.id ?? null, status: row?.status ?? "NOT_CONFIGURED", approved: Boolean(row && adopted(row)),
  });
  return {
    policy: "只允许引用以下已审批且启用的完整规则定义。null 表示尚无已审批目录；草稿不是规则白名单。道具路径声明不证明剧情可达。",
    catalogEntityId: catalog?.id ?? null,
    catalogSources: { base: source(blueprint.relationships, "characters"), ...(itemsVisible ? { items: source(blueprint.itemCatalog, "items") } : {}) },
    ruleCatalog: catalog ? { ...structuredClone(catalog.content.ruleCatalog as Record<string, unknown>), items: itemCatalog ? structuredClone(itemCatalog.content.items ?? []) : [] } : null,
    ...(itemsVisible ? { itemCatalog: { ...source(blueprint.itemCatalog, "items"), content: itemCatalog ? structuredClone(itemCatalog.content) : null } } : {}),
    characters: activeApprovedCharacters(blueprint).map((row) => ({ id: row.id, name: row.name, dynamicAttributes: structuredClone(row.content.dynamicAttributes ?? []) })),
  };
}

function excerpt(value: string): { excerpt: string; omittedCharacters: number } {
  const characters = Array.from(value);
  return { excerpt: characters.slice(0, summaryTextLimit).join(""), omittedCharacters: Math.max(0, characters.length - summaryTextLimit) };
}

function summarize(value: unknown): unknown {
  if (typeof value === "string") return excerpt(value);
  if (Array.isArray(value)) return { items: value.slice(0, summaryListLimit).map(summarize), omittedItems: Math.max(0, value.length - summaryListLimit) };
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  return { omittedStructuredValue: true };
}

/** Keep authored content, including any legitimate metadata-like keys inside configuration, intact. */
export function fullEntityContext(row: WorkflowEntity) {
  return { id: row.id, kind: row.kind, parentId: row.parentId, name: row.name, detail: "full" as const, content: structuredClone(row.content) };
}

function summaryEntityContext(row: WorkflowEntity) {
  const fields = summaryFields[row.kind].filter((key) => Object.hasOwn(row.content, key));
  return {
    id: row.id, kind: row.kind, parentId: row.parentId, name: row.name, detail: "summary" as const,
    summary: {
      fields: Object.fromEntries(fields.map((key) => [key, exactSummaryFields[row.kind]?.has(key) ? structuredClone(row.content[key]) : summarize(row.content[key])])),
      omittedFields: Object.keys(row.content).filter((key) => !fields.includes(key)),
    },
  };
}

function comparePosition(left: readonly number[], right: readonly number[]): number {
  return left[0] - right[0] || left[1] - right[1];
}

/** Resolve narrative position independently of persisted array order or formal reference permissions. */
function narrativeWindow(blueprint: Blueprint, owner: ReferenceOwner | undefined) {
  if (!owner) return undefined;
  const chapter = "kind" in owner && owner.kind === "chapter" ? owner
    : blueprint.chapters.find((row) => row.id === owner.parentId);
  const volume = "kind" in owner && owner.kind === "volume" ? owner
    : blueprint.volumes.find((row) => row.id === chapter?.parentId);
  const volumeNumber = volume?.content.volumeNumber;
  if (!volume || typeof volumeNumber !== "number" || !Number.isInteger(volumeNumber) || volumeNumber < 1) return undefined;
  const currentPosition = chapter ? chapterOrderKey(blueprint, chapter.id) : [volumeNumber, 0] as const;
  if (!currentPosition) return undefined;
  const previousVolumes = blueprint.volumes.filter((row) => typeof row.content.volumeNumber === "number" && row.content.volumeNumber < volumeNumber)
    .sort((left, right) => Number(left.content.volumeNumber) - Number(right.content.volumeNumber) || left.id.localeCompare(right.id));
  const previousChapters = blueprint.chapters.filter((row) => {
    const position = chapterOrderKey(blueprint, row.id);
    return position && comparePosition(position, currentPosition) < 0;
  }).sort((left, right) => comparePosition(chapterOrderKey(blueprint, left.id)!, chapterOrderKey(blueprint, right.id)!) || left.id.localeCompare(right.id));
  return { volume, chapter, currentPosition, previousVolumes, previousChapters };
}

function narrativeKnowledge(row: WorkflowEntity) {
  if (row.status === "APPROVED") return "approved" as const;
  if (row.status === "DRAFT") return "unwritten" as const;
  if (row.status === "NEEDS_REVIEW") return "needsReview" as const;
  if (row.status === "REJECTED") return "rejected" as const;
  return "unconfirmed" as const;
}

function narrativeEntityContext(row: WorkflowEntity, full = false) {
  const knowledge = narrativeKnowledge(row);
  // Unapproved authoring slots expose only identity/position, never provisional story claims.
  if (knowledge !== "approved") return {
    id: row.id, kind: row.kind, parentId: row.parentId, name: row.name, detail: "unavailable" as const, knowledge,
    ...(row.kind === "volume" ? { volumeNumber: row.content.volumeNumber } : { chapterNumber: row.content.chapterNumber }),
  };
  return { ...(full ? fullEntityContext(row) : summaryEntityContext(row)), knowledge };
}

/** A bounded continuity ledger supplements approved references without treating uncreated slots as facts. */
export function narrativeAuthoringContext(blueprint: Blueprint, owner: ReferenceOwner | undefined) {
  const window = narrativeWindow(blueprint, owner);
  if (!window) return undefined;
  const previousChapter = window.previousChapters.at(-1);
  const relatedIds = new Set([
    ...(owner && "kind" in owner ? contentReferenceIds(owner) : []),
    ...[window.volume, ...window.previousVolumes, ...window.previousChapters].filter((row) => row.status === "APPROVED").flatMap(contentReferenceIds),
  ]);
  const relatedRuleIds = allEntities(blueprint).filter((row) => {
    if (row.status !== "APPROVED" || !["character", "ending", "relationships"].includes(row.kind)) return false;
    const membership = blueprint.workflowState.outlinePlans.find((plan) => plan.items.some((item) => item.id === row.id));
    if (membership && !membership.items.some((item) => item.id === row.id && item.enabled)) return false;
    return row.kind === "ending" || row.kind === "relationships" || relatedIds.has(row.id);
  }).map((row) => row.id);
  return {
    position: { volumeId: window.volume.id, volumeNumber: window.currentPosition[0], ...(window.chapter ? { chapterId: window.chapter.id, chapterNumber: window.currentPosition[1] } : {}) },
    ...(window.chapter ? { parentVolumePlan: narrativeEntityContext(window.volume, true) } : {}),
    previousVolumes: window.previousVolumes.map((row) => narrativeEntityContext(row)),
    previousChapters: window.previousChapters.filter((row) => row.id !== previousChapter?.id).map((row) => narrativeEntityContext(row)),
    immediatePreviousChapter: previousChapter ? narrativeEntityContext(previousChapter, true) : null,
    relatedRuleIds,
  };
}

/** Outline scope controls remain available; runtime approval/provenance fields never enter the prompt. */
export function outlineContext(plan: OutlinePlan, detail: "full" | "summary" = "full") {
  return {
    id: plan.id, stageId: plan.stageId, parentId: plan.parentId, name: plan.name, detail,
    items: plan.items.map((item) => ({
      id: item.id, name: item.name, kind: item.kind, required: item.required, enabled: item.enabled,
      relatedIds: [...item.relatedIds], purpose: detail === "full" ? item.purpose : excerpt(item.purpose),
      ...(item.kind === "criticalBranch" && item.branchPlan ? { branchPlan: structuredClone(item.branchPlan) } : {}),
    })),
  };
}

/** Select full local context using explicit references and authoring order, never cached dependencies. */
export function referenceContext(
  blueprint: Blueprint,
  owner: ReferenceOwner | undefined,
  rows: WorkflowEntity[],
  mode: "authoring" | "review" = "authoring",
) {
  if (mode === "review") return rows.map(fullEntityContext);
  if (owner) rows = rows.filter((row) => canReferenceEntity(blueprint, owner, row));
  const narrative = narrativeAuthoringContext(blueprint, owner);
  if (narrative && owner && "kind" in owner && ["volume", "chapter"].includes(owner.kind)) {
    // A later volume is a future plan, never historical evidence for the current chapter.
    rows = rows.filter((row) => row.kind !== "volume" || Number(row.content.volumeNumber) <= narrative.position.volumeNumber);
  }
  const position = (row: WorkflowEntity): readonly [number, number] => row.kind === "volume"
    ? [Number(row.content.volumeNumber), 0]
    : chapterOrderKey(blueprint, row.kind === "chapter" ? row.id : row.parentId ?? "") ?? [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
  const compare = (left: WorkflowEntity, right: WorkflowEntity): number => {
    const a = position(left); const b = position(right);
    return a[0] - b[0] || a[1] - b[1] || left.id.localeCompare(right.id);
  };
  const fullIds = new Set(rows.filter((row) => row.kind === "storyBible").map((row) => row.id));
  narrative?.relatedRuleIds.forEach((id) => fullIds.add(id));
  for (const row of rows) {
    const localChapterPlan = row.kind === "chapterCharacterPlan" && row.parentId === owner?.parentId;
    const relationshipCast = owner && !("items" in owner) && owner.kind === "relationships" && row.kind === "character";
    const itemFacts = row.kind === "itemCatalog";
    const itemFoundation = owner && !("items" in owner) && owner.kind === "itemCatalog" && ["character", "relationships"].includes(row.kind);
    const initialWorldFacts = owner && !("items" in owner) && owner.kind === "initialWorldState" && ["character", "relationships", "itemCatalog", "gameSystem"].includes(row.kind);
    if (localChapterPlan || relationshipCast || itemFacts || itemFoundation || initialWorldFacts) fullIds.add(row.id);
  }
  const linkedIds = owner
    ? "items" in owner ? owner.items.flatMap((item) => item.relatedIds) : contentReferenceIds(owner)
    : [];
  linkedIds.forEach((id) => fullIds.add(id));
  if (owner?.parentId) fullIds.add(owner.parentId);
  const chapters = [...blueprint.chapters].sort(compare);
  const parentChapterIndex = chapters.findIndex((row) => row.id === owner?.parentId);
  const precedingChapter = chapters.slice(0, Math.max(0, parentChapterIndex)).reverse().find((row) => rows.some((candidate) => candidate.id === row.id));
  if (precedingChapter) fullIds.add(precedingChapter.id);
  if (owner && !("items" in owner)) {
    const plan = blueprint.workflowState.outlinePlans.find((candidate) => candidate.items.some((item) => item.id === owner.id));
    plan?.items.find((item) => item.id === owner.id)?.relatedIds.forEach((id) => fullIds.add(id));
    const ordered = allEntities(blueprint).filter((row) => row.kind === owner.kind).sort(compare);
    const index = ordered.findIndex((row) => row.id === owner.id);
    const previous = ordered.slice(0, Math.max(0, index)).reverse().find((row) => rows.some((candidate) => candidate.id === row.id));
    if (previous) fullIds.add(previous.id);
  }
  // Parent chapter/volume references carry the cast and endings needed by their children.
  const byId = new Map(rows.map((row) => [row.id, row]));
  const pending = [...fullIds];
  for (let index = 0; index < pending.length; index++) {
    const row = byId.get(pending[index]);
    if (!row) continue;
    for (const id of [...contentReferenceIds(row), ...(row.parentId ? [row.parentId] : [])]) {
      if (!fullIds.has(id)) { fullIds.add(id); pending.push(id); }
    }
  }
  return rows.map((row) => fullIds.has(row.id) ? fullEntityContext(row) : summaryEntityContext(row));
}

export type WorkflowPromptUsage = {
  bytes: number;
  estimatedInputTokens: number;
  inputTokenBudget: number;
  estimateMethod: "utf8-bytes-plus-envelope";
};
type PromptBudgetResult = { allowed: true; usage: WorkflowPromptUsage } | {
  allowed: false; status: 413 | 500; errorCode: "WORKFLOW_CONTEXT_LIMIT" | "WORKFLOW_CONTEXT_CONFIGURATION";
  error: string; usage?: WorkflowPromptUsage;
};

/** This is an application guard, not a tokenizer, a model context-window claim, or a price estimate. */
export function evaluateWorkflowPromptBudget(prompt: string, configuredBudget?: string): PromptBudgetResult {
  const value = configuredBudget?.trim();
  const inputTokenBudget = value ? Number(value) : DEFAULT_WORKFLOW_INPUT_TOKEN_BUDGET;
  if ((value && !/^[1-9]\d*$/.test(value)) || !Number.isSafeInteger(inputTokenBudget) || inputTokenBudget < 1 || inputTokenBudget > 10_000_000) {
    return { allowed: false, status: 500, errorCode: "WORKFLOW_CONTEXT_CONFIGURATION", error: "WORKFLOW_INPUT_TOKEN_BUDGET 配置无效，请将应用输入预算设置为 1 至 10000000 的整数后重试。" };
  }
  const bytes = new TextEncoder().encode(prompt).byteLength;
  const usage: WorkflowPromptUsage = { bytes, estimatedInputTokens: bytes + promptEnvelopeAllowance, inputTokenBudget, estimateMethod: "utf8-bytes-plus-envelope" };
  if (bytes > MAX_WORKFLOW_PROMPT_BYTES) {
    return { allowed: false, status: 413, errorCode: "WORKFLOW_CONTEXT_LIMIT", error: "当前请求超过 2 MiB 输入上限。请减少当前输入或关联内容；核心约束与总体检查全文不会自动截断。", usage };
  }
  if (usage.estimatedInputTokens > inputTokenBudget) {
    return {
      allowed: false, status: 413, errorCode: "WORKFLOW_CONTEXT_LIMIT", usage,
      error: `当前输入保守估算为 ${usage.estimatedInputTokens} 个预算 token，超过应用预算 ${inputTokenBudget}。这是 UTF-8 字节加封装余量的估算，并非所选模型的精确 token 数或上下文窗口。请减少输入或关联内容，或核对模型容量后调整 WORKFLOW_INPUT_TOKEN_BUDGET；核心约束与总体检查全文不会自动截断。`,
    };
  }
  return { allowed: true, usage };
}

export type SafeWorkflowValidationIssue = { path: Array<string | number>; code: string };
const safeIssueCodes = new Set(["invalid_type", "too_big", "too_small", "invalid_format", "not_multiple_of", "unrecognized_keys", "invalid_union", "invalid_key", "invalid_element", "invalid_value", "custom"]);

/** Walk schema properties, not model-controlled keys; record keys and unknown keys are always redacted. */
export function safeWorkflowValidationIssues(schema: z.ZodType, error: z.ZodError): SafeWorkflowValidationIssue[] {
  const root = z.toJSONSchema(schema, { unrepresentable: "any" }) as Record<string, unknown>;
  return error.issues.slice(0, 12).map((issue) => {
    let node: Record<string, unknown> | undefined = root;
    const path: Array<string | number> = [];
    for (const segment of issue.path.slice(0, 8)) {
      const properties = node?.properties as Record<string, unknown> | undefined;
      if (typeof segment === "string" && properties && Object.hasOwn(properties, segment)) {
        path.push(segment);
        node = properties[segment] as Record<string, unknown>;
      } else if (typeof segment === "number" && Number.isSafeInteger(segment) && segment >= 0 && node?.type === "array") {
        path.push(segment);
        node = node.items as Record<string, unknown> | undefined;
      } else {
        path.push("*");
        node = typeof node?.additionalProperties === "object" ? node.additionalProperties as Record<string, unknown> : undefined;
      }
    }
    if (issue.path.length > 8) path.push("*");
    return { path, code: safeIssueCodes.has(issue.code) ? issue.code : "invalid_value" };
  });
}

export function formatWorkflowValidationIssues(issues: SafeWorkflowValidationIssue[]): string {
  return issues.map((issue) => {
    const path = issue.path.reduce<string>((value, part) => typeof part === "number" || part === "*" ? `${value}[${part}]` : `${value ? `${value}.` : ""}${part}`, "");
    return `${path || "$"}:${issue.code}`;
  }).join("；");
}
