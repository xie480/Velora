import { z } from "zod";
import { hasUncertainAuthoringValue } from "./workflowAuthoringAI.js";
import type { Blueprint, BranchPlan, EntityKind, ReviewIssue, WorkflowEntity } from "./workflow.js";

/** Drafts can remain incomplete; only reviewable decisions pass the approval boundary. */
export function branchTriggerErrors(plan: { triggerMode?: unknown; triggerTiming?: unknown; triggerConditions?: unknown; triggerRule?: unknown }): string[] {
  const errors: string[] = [];
  const concrete = (value: unknown): value is string => typeof value === "string" && Boolean(value.trim()) && !/^无[。.!！]?$/u.test(value.trim()) && !hasUncertainAuthoringValue(value);
  if (plan.triggerMode !== "ALWAYS" && plan.triggerMode !== "CONDITIONAL") errors.push("请选择关键分支的触发方式：必定触发或条件触发");
  if (!concrete(plan.triggerTiming)) errors.push("请填写关键分支的具体触发时机");
  if (plan.triggerMode === "CONDITIONAL" && !plan.triggerRule && (!Array.isArray(plan.triggerConditions) || !plan.triggerConditions.length || plan.triggerConditions.some((condition) => !concrete(condition)))) errors.push("条件触发的关键分支必须填写具体触发条件");
  return errors;
}

export function branchPlanErrors(plan?: BranchPlan): string[] {
  if (!plan) return ["关键分支规划必须给出具体选项、触发方式和触发时机"];
  const errors = branchTriggerErrors(plan);
  if (plan.options.length < 2) errors.push("关键分支规划至少需要两个具体选项");
  if (plan.options.some((option) => !option.label.trim())) errors.push("分支规划选项名称不能为空");
  if (hasUncertainAuthoringValue(plan.options)) errors.push("分支规划选项必须给出确定行动，不能使用待补充或待确认占位");
  if (new Set(plan.options.map((option) => option.id)).size !== plan.options.length) errors.push("分支规划选项 ID 不得重复");
  if (new Set(plan.options.map((option) => normalized(option.label))).size !== plan.options.length) errors.push("分支规划选项名称不得重复");
  return errors;
}

const requirementFields = {
  presetEvents: { label: "预设事件", kinds: ["chapter"] },
  presetBranches: { label: "预设分支", kinds: ["criticalBranch"] },
  requiredContent: { label: "必须发生的内容", kinds: ["chapter", "criticalBranch"] },
  forbiddenChanges: { label: "禁止违背的设定", kinds: ["chapter", "criticalBranch"] },
} as const;
export type RequirementField = keyof typeof requirementFields;
export interface StoryRequirement { id: string; field: RequirementField; label: string; text: string; kinds: readonly EntityKind[] }
export const MAX_REQUIREMENT_EVIDENCE = Math.max(...["chapter", "criticalBranch"].map((kind) => Object.values(requirementFields).filter((definition) => (definition.kinds as readonly string[]).includes(kind)).length)) * 500;

export const requirementEvidenceSchema = z.object({
  requirementId: z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/),
  requirementText: z.string().trim().min(1).max(5000),
  evidence: z.string().min(1).max(5000).refine((value) => Boolean(value.trim()), "请填写具体依据"),
}).strict();
export type RequirementEvidence = z.infer<typeof requirementEvidenceSchema>;
export const requirementEvidenceListSchema = z.array(requirementEvidenceSchema).max(MAX_REQUIREMENT_EVIDENCE);

/** Stable across reordering. The text snapshot is also checked, so a hash is never proof of identity. */
function textKey(text: string): string {
  let value = 0xcbf29ce484222325n;
  for (const character of text) value = BigInt.asUintN(64, (value ^ BigInt(character.codePointAt(0)!)) * 0x100000001b3n);
  return value.toString(16).padStart(16, "0");
}
function normalized(text: string): string { return text.trim().normalize("NFC"); }

export function getStoryRequirements(blueprint: Blueprint): StoryRequirement[] {
  const rows: StoryRequirement[] = [];
  for (const field of Object.keys(requirementFields) as RequirementField[]) {
    const definition = requirementFields[field];
    const values = blueprint.storyBible.content[field];
    if (!Array.isArray(values)) continue;
    for (const value of values) {
      if (typeof value !== "string" || !value.trim()) continue;
      const text = normalized(value);
      if (rows.some((row) => row.field === field && row.text === text)) continue;
      rows.push({ id: `req-${field}-${textKey(text)}`, field, label: definition.label, text, kinds: definition.kinds });
    }
  }
  return rows;
}

export function getRequirementEvidence(entity: WorkflowEntity): RequirementEvidence[] {
  const parsed = requirementEvidenceListSchema.safeParse(entity.content.requirementEvidence ?? []);
  return parsed.success ? parsed.data : [];
}

export function requirementEvidenceErrors(blueprint: Blueprint, entity: WorkflowEntity, knownRequirements?: ReadonlyMap<string, StoryRequirement>): string[] {
  if (!["chapter", "criticalBranch"].includes(entity.kind)) return [];
  const parsed = requirementEvidenceListSchema.safeParse(entity.content.requirementEvidence ?? []);
  if (!parsed.success) return ["要求落实证据的结构无效，请选择现有要求并填写核对依据"];
  if (!parsed.data.length) return [];
  const catalog = knownRequirements ?? new Map(getStoryRequirements(blueprint).map((row) => [row.id, row]));
  const seen = new Set<string>();
  const errors: string[] = [];
  for (const row of parsed.data) {
    const requirement = catalog.get(row.requirementId);
    if (seen.has(row.requirementId)) errors.push("同一对象的要求落实证据不能重复");
    seen.add(row.requirementId);
    if (!requirement || requirement.text !== normalized(row.requirementText)) errors.push("落实证据引用的创作要求已变化或不存在，请重新选择并核对");
    else if (!requirement.kinds.includes(entity.kind)) errors.push(`${requirement.label} 不能由当前类型的对象落实`);
  }
  return [...new Set(errors)];
}

export function requirementCoverage(blueprint: Blueprint): Array<{ requirement: StoryRequirement; entities: WorkflowEntity[] }> {
  const requirements = getStoryRequirements(blueprint);
  const catalog = new Map(requirements.map((row) => [row.id, row]));
  const enabled = new Map(blueprint.workflowState.outlinePlans.flatMap((plan) => plan.items).map((item) => [item.id, item.enabled]));
  const coverage = new Map<string, WorkflowEntity[]>();
  for (const entity of [...blueprint.chapters, ...blueprint.criticalBranches]) {
    if (entity.status !== "APPROVED" || enabled.get(entity.id) === false || requirementEvidenceErrors(blueprint, entity, catalog).length) continue;
    for (const evidence of getRequirementEvidence(entity)) coverage.set(evidence.requirementId, [...(coverage.get(evidence.requirementId) ?? []), entity]);
  }
  return requirements.map((requirement) => ({
    requirement,
    entities: coverage.get(requirement.id) ?? [],
  }));
}

/** Persistable review reports stay within the existing 1000-issue contract without hiding blockers. */
export function boundedReviewIssues(issues: ReviewIssue[]): ReviewIssue[] {
  if (issues.length <= 1000) return issues;
  const priority = { ERROR: 0, WARNING: 1, SUGGESTION: 2 };
  const ordered = [...issues].sort((a, b) => priority[a.severity] - priority[b.severity]);
  const kept = ordered.slice(0, 999);
  const omitted = ordered.slice(999);
  return [...kept, { id: "review-overflow", severity: omitted.some((issue) => issue.severity === "ERROR") ? "ERROR" : "WARNING", category: "Workflow", message: `检查问题超过报告容量，另有 ${omitted.length} 项尚未逐条展示；已优先保留阻塞问题。`, entityIds: [], suggestion: "先处理已展示问题后重新检查；此摘要不能作为剩余问题已解决的依据。" }];
}

/** Deterministic checks validate mappings and chronology, not the truth of free-form prose. */
export function runNarrativeQualityChecks(blueprint: Blueprint): ReviewIssue[] {
  const issues: ReviewIssue[] = [];
  for (const { requirement, entities } of requirementCoverage(blueprint)) {
    if (entities.length) continue;
    const constraint = requirement.field === "forbiddenChanges";
    issues.push({ id: `quality-${requirement.id}`, severity: constraint ? "WARNING" : "ERROR", category: "Story", message: `${requirement.label}尚未记录${constraint ? "核对" : "落实"}依据：${requirement.text}`, entityIds: [], suggestion: "在对应章节或关键分支中选择该要求、填写具体依据并审批；证据是否充分仍需作者审核。" });
  }

  const volumeNumbers = new Map(blueprint.volumes.map((row) => [row.id, Number(row.content.volumeNumber)]));
  const chapters = [...blueprint.chapters].sort((a, b) => (volumeNumbers.get(a.parentId ?? "") ?? 0) - (volumeNumbers.get(b.parentId ?? "") ?? 0) || Number(a.content.chapterNumber) - Number(b.content.chapterNumber) || a.id.localeCompare(b.id));
  const introductions = new Map<string, number[]>();
  const resolutions = new Map<string, number[]>();
  function collect(map: Map<string, number[]>, values: unknown, index: number) {
    if (!Array.isArray(values)) return;
    for (const value of values) if (typeof value === "string" && value.trim()) { const key = normalized(value); map.set(key, [...(map.get(key) ?? []), index]); }
  }
  chapters.forEach((row, index) => { collect(introductions, row.content.introducedForeshadowing, index); collect(resolutions, row.content.resolvedForeshadowing, index); });
  for (const [clue, indices] of resolutions) for (const index of indices) {
    if (introductions.get(clue)?.some((start) => start <= index)) continue;
    issues.push({ id: `quality-early-${issues.length}`, severity: "ERROR", category: "Foreshadowing", message: `伏笔在引入之前被回收：${clue}`, entityIds: [chapters[index].id], suggestion: "核对伏笔名称、引入章节与回收章节；同章引入并回收允许。" });
  }
  for (const [clue, indices] of introductions) for (const index of indices) {
    if (resolutions.get(clue)?.some((end) => end >= index)) continue;
    issues.push({ id: `quality-open-${issues.length}`, severity: "WARNING", category: "Foreshadowing", message: `伏笔尚未找到本章或后续章节回收：${clue}`, entityIds: [chapters[index].id], suggestion: "补充后续回收计划，或由作者确认有意保留悬念。" });
  }
  return issues;
}
