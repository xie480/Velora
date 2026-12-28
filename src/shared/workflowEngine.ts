import { z } from "zod";
import { boundedReviewIssues, branchPlanErrors, getStoryRequirements, runNarrativeQualityChecks } from "./workflowQuality.js";
import { BRANCH_DETAIL_GUIDANCE, BRANCH_PLANNING_GUIDANCE, DECISIVE_AUTHORING_GUIDANCE, ENDING_DESIGN_GUIDANCE, ITEM_AUTHORING_GUIDANCE, RULE_AUTHORING_GUIDANCE, endingDesignContext, endingTypesForTarget, hasUncertainAuthoringValue, requiredAuthoringFieldSchema } from "./workflowAuthoringAI.js";
import { branchRuleErrors, projectedInitialRuleContent, runRuleChecks } from "./workflowRuleChecks.js";
import { conditionSchema } from "./workflowRules.js";
import {
  BLUEPRINT_SCHEMA_VERSION, allEntities, allowedReferenceEntities, blueprintSchema, entityStage, rebuildBlueprintDependencies, contentReferenceIds, contentSchemas,
  branchPlanSchema, emptyContent, entityApprovalErrors, entityFields, missingRequiredStoryInputFields, outlineItemSchema, reviewIssueSchema, stageIds,
  characterIntentName, normalizeCharacterName, storyInputSchema, storyInputToBibleIntent, validateBlueprintStructure, workflowCommandSchema,
} from "./workflow.js";
import { fullEntityContext, narrativeAuthoringContext, outlineContext, referenceContext, ruleAuthoringContext, WORKFLOW_CONTEXT_GUIDANCE } from "./workflowContext.js";
import type {
  Blueprint, Content, EntityKind, OutlineItem, OutlinePlan, ReviewIssue,
  StageId, StageStatus, WorkflowCommand, WorkflowEntity, WorkflowProviderContext,
} from "./workflow.js";

export class WorkflowError extends Error { constructor(message: string) { super(message); this.name = "WorkflowError"; } }

const plannedKinds: Partial<Record<StageId, EntityKind>> = {
  characters: "character", endings: "ending", branches: "criticalBranch", systems: "gameSystem",
};
const now = (): string => new Date().toISOString();
const newId = (prefix: string): string => `${prefix}-${crypto.randomUUID()}`;
const stageIndex = (stage: StageId): number => stageIds.indexOf(stage);
const copy = (blueprint: Blueprint): Blueprint => structuredClone(blueprint);

function entity(kind: EntityKind, id: string, name: string, parentId: string | null = null): WorkflowEntity {
  return { id, kind, name, parentId, content: emptyContent(kind) as WorkflowEntity["content"], status: "DRAFT", source: "AI", userModified: false, revision: 0, dependencies: [], reviewReasons: [] };
}
function outline(stageId: StageId, parentId: string | null = null): OutlinePlan {
  const names: Partial<Record<StageId, string>> = { characters: "人物规划", endings: "结局规划", branches: "关键分支规划", systems: "SLG 系统规划" };
  return { id: parentId ? `outline-branches-${parentId}` : `outline-${stageId}`, stageId, parentId, type: "AI_PLANNED", name: names[stageId] ?? stageId, status: "DRAFT", revision: 0, userModified: false, reviewReasons: [], items: [], dependencies: [] };
}
export function createBlueprint(title = "未命名 Blueprint"): Blueprint {
  const timestamp = now();
  return blueprintSchema.parse({
    schemaVersion: BLUEPRINT_SCHEMA_VERSION, blueprintVersion: 0,
    metadata: { id: newId("blueprint"), title, createdAt: timestamp, updatedAt: timestamp, parentVersion: null, description: "", userNote: "" },
    storyInput: storyInputSchema.parse({}),
    workflowState: { currentStage: "story", selectedObjectId: "story-input", contentRevision: 0, stageConfirmations: Object.fromEntries(stageIds.map((id) => [id, false])), outlinePlans: [outline("characters"), outline("endings"), outline("systems")], review: { status: "DRAFT", basedOnContentRevision: null, issues: [], reviewedAt: null }, activeGeneration: null },
    storyBible: entity("storyBible", "story-bible", "Story Bible"), characters: [], relationships: null, itemCatalog: entity("itemCatalog", "item-catalog", "道具与获取路径"), endings: [], volumes: [], chapters: [], chapterCharacterPlans: [], criticalBranches: [], gameSystems: [], initialWorldState: null,
  });
}
export const getAllEntities = allEntities;
export function getStageEntities(blueprint: Blueprint, stage: StageId): WorkflowEntity[] {
  return allEntities(blueprint).filter((row) => entityStage(row.kind) === stage);
}
function findEntity(blueprint: Blueprint, id: string): WorkflowEntity {
  const row = allEntities(blueprint).find((item) => item.id === id);
  if (!row) throw new WorkflowError("审核对象不存在");
  return row;
}
function findOutline(blueprint: Blueprint, id: string): OutlinePlan {
  const plan = blueprint.workflowState.outlinePlans.find((item) => item.id === id);
  if (!plan) throw new WorkflowError("规划清单不存在");
  return plan;
}
function outlineForEntity(blueprint: Blueprint, row: WorkflowEntity): OutlinePlan | undefined {
  return blueprint.workflowState.outlinePlans.find((plan) => plan.items.some((item) => item.id === row.id));
}
function requiredEntity(blueprint: Blueprint, row: WorkflowEntity): boolean {
  const plan = outlineForEntity(blueprint, row);
  return !plan || plan.items.some((item) => item.id === row.id && item.enabled && item.required);
}
function enabledEntity(blueprint: Blueprint, row: WorkflowEntity): boolean {
  const plan = outlineForEntity(blueprint, row);
  return !plan || plan.items.some((item) => item.id === row.id && item.enabled);
}
function requirePrecedingStages(blueprint: Blueprint, stage: StageId): void {
  if (stageIds.slice(0, stageIndex(stage)).some((id) => !blueprint.workflowState.stageConfirmations[id] || !stageComplete(blueprint, id))) throw new WorkflowError("请先确认所有前置阶段");
}
function requireEditable(blueprint: Blueprint): void {
  if (blueprint.workflowState.activeGeneration) throw new WorkflowError("当前存在正在生成的对象，请等待或取消后编辑");
}
function invalidateReview(blueprint: Blueprint): void {
  const review = blueprint.workflowState.review;
  if (review.status !== "DRAFT") review.status = "NEEDS_REVIEW";
  review.basedOnContentRevision = null;
  blueprint.workflowState.stageConfirmations.review = false;
}
function touch(blueprint: Blueprint, stage: StageId): void {
  blueprint.metadata.updatedAt = now();
  blueprint.workflowState.contentRevision += 1;
  for (const id of stageIds.slice(stageIndex(stage))) blueprint.workflowState.stageConfirmations[id] = false;
  invalidateReview(blueprint);
}
const refreshDependencies = rebuildBlueprintDependencies;
/** Keep authored content intact; mark the transitive dependency closure for explicit reapproval. */
function propagateReview(blueprint: Blueprint, changedIds: string[], reason: string): void {
  refreshDependencies(blueprint);
  const affected = new Set(changedIds);
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const row of allEntities(blueprint)) {
      if (affected.has(row.id) || !row.dependencies.some((id) => affected.has(id))) continue;
      affected.add(row.id); progressed = true;
    }
  }
  for (const row of allEntities(blueprint)) {
    if (!affected.has(row.id) || changedIds.includes(row.id) || row.status === "DRAFT") continue;
    row.status = "NEEDS_REVIEW";
    row.reviewReasons = [...new Set([...row.reviewReasons, reason])];
  }
  for (const plan of blueprint.workflowState.outlinePlans) {
    if (plan.status === "DRAFT" || !plan.dependencies.some((id) => affected.has(id))) continue;
    plan.status = "NEEDS_REVIEW";
    plan.reviewReasons = [...new Set([...plan.reviewReasons, reason])];
  }
}
function requiredContentErrors(blueprint: Blueprint, row: WorkflowEntity): string[] {
  const errors = entityApprovalErrors(blueprint, row);
  const all = new Map(allEntities(blueprint).map((item) => [item.id, item]));
  for (const id of contentReferenceIds(row)) {
    const referenced = all.get(id);
    if (referenced && referenced.status !== "APPROVED") errors.push(`引用尚未审批：${referenced.name}`);
  }
  if (row.kind === "initialWorldState") {
    const locations = blueprint.storyBible.content.locations as string[];
    if (!locations.includes(String(row.content.initialLocation))) errors.push("初始地点不在已审批世界地点中");
    if ((row.content.accessibleLocations as string[]).some((location) => !locations.includes(location))) errors.push("初始可访问地点不在已审批世界地点中");
    if (Object.values(row.content.characterLocations as Record<string, string>).some((location) => !locations.includes(location))) errors.push("人物初始所在地不在已审批世界地点中");
  }
  return [...new Set(errors)];
}
function configureStructure(blueprint: Blueprint, counts: number[]): void {
  storyInputSchema.parse({ ...blueprint.storyInput, volumeChapterCounts: counts });
  const previousCounts = blueprint.storyInput.volumeChapterCounts;
  const desired = new Map<string, number>();
  counts.forEach((count, index) => desired.set(blueprint.volumes[index]?.id ?? `volume-${index + 1}`, count));
  const removedVolumes = blueprint.volumes.slice(counts.length);
  const removedChapters = blueprint.chapters.filter((chapter) => !desired.has(chapter.parentId ?? "") || Number(chapter.content.chapterNumber) > (desired.get(chapter.parentId ?? "") ?? 0));
  const removedIds = new Set([...removedVolumes, ...removedChapters].map((row) => row.id));
  const related = allEntities(blueprint).filter((row) => removedIds.has(row.id) || (row.parentId && removedIds.has(row.parentId)));
  for (const row of related) removedIds.add(row.id);
  if (related.some((row) => {
    if (row.status !== "DRAFT" || row.revision > 0 || row.userModified || row.source === "USER") return true;
    const blank = emptyContent(row.kind);
    return Object.entries(row.content).some(([key, value]) => key !== "volumeNumber" && key !== "chapterNumber" && JSON.stringify(value) !== JSON.stringify(blank[key]));
  })) throw new WorkflowError("缩减卷章会移除已有创作内容，请先保留版本；当前仅允许移除未生成的空白结构");
  const removedPlans = blueprint.workflowState.outlinePlans.filter((plan) => plan.stageId === "branches" && removedIds.has(plan.parentId ?? ""));
  const removedPlanIds = new Set(removedPlans.map((plan) => plan.id));
  if (removedPlans.some((plan) => plan.status !== "DRAFT" || plan.revision > 0 || plan.userModified || plan.items.length > 0)) throw new WorkflowError("缩减卷章会移除已填写的章节分支规划；当前仅允许移除未填写的空白结构");
  if (blueprint.workflowState.additionSuggestions.some((suggestion) => removedPlanIds.has(suggestion.outlineId))) throw new WorkflowError("缩减卷章会移除新增建议所属的章节分支规划；请先保留版本，新增建议不能随结构静默删除");
  const hasRetainedReference = allEntities(blueprint).some((row) => !removedIds.has(row.id) && contentReferenceIds(row).some((id) => removedIds.has(id)))
    || blueprint.workflowState.outlinePlans.some((plan) => !removedPlanIds.has(plan.id) && plan.items.some((item) => item.relatedIds.some((id) => removedIds.has(id))))
    || blueprint.workflowState.additionSuggestions.some((suggestion) => suggestion.item.relatedIds.some((id) => removedIds.has(id)));
  if (hasRetainedReference) throw new WorkflowError("缩减卷章的对象仍被其他创作内容或清单引用，请先处理引用后再调整结构");
  blueprint.volumes = counts.map((_, index) => {
    const row = blueprint.volumes[index] ?? entity("volume", `volume-${index + 1}`, `第 ${index + 1} 卷`);
    if (previousCounts[index] !== counts[index] && row.status !== "DRAFT") { row.status = "NEEDS_REVIEW"; row.reviewReasons = [...new Set([...row.reviewReasons, "本卷章节数量已修改"])]; }
    row.content.volumeNumber = index + 1; return row;
  });
  const oldChapters = blueprint.chapters;
  blueprint.chapters = blueprint.volumes.flatMap((volume, volumeIndex) => Array.from({ length: counts[volumeIndex] }, (_, chapterIndex) => {
    const row = oldChapters.find((chapter) => chapter.parentId === volume.id && Number(chapter.content.chapterNumber) === chapterIndex + 1) ?? entity("chapter", `chapter-${volumeIndex + 1}-${chapterIndex + 1}`, `第 ${volumeIndex + 1} 卷 · Chapter ${chapterIndex + 1}`, volume.id);
    row.content.chapterNumber = chapterIndex + 1; return row;
  }));
  const chapterIds = new Set(blueprint.chapters.map((row) => row.id));
  const oldPlans = blueprint.chapterCharacterPlans;
  blueprint.chapterCharacterPlans = blueprint.chapters.map((chapter) => oldPlans.find((row) => row.parentId === chapter.id) ?? entity("chapterCharacterPlan", `plan-${chapter.id}`, `${chapter.name} · 人物变化`, chapter.id));
  blueprint.criticalBranches = blueprint.criticalBranches.filter((row) => chapterIds.has(row.parentId ?? ""));
  blueprint.workflowState.outlinePlans = blueprint.workflowState.outlinePlans.filter((plan) => plan.stageId !== "branches" || chapterIds.has(plan.parentId ?? ""));
  for (const chapter of blueprint.chapters) if (!blueprint.workflowState.outlinePlans.some((plan) => plan.stageId === "branches" && plan.parentId === chapter.id)) blueprint.workflowState.outlinePlans.push(outline("branches", chapter.id));
  blueprint.storyInput.volumeChapterCounts = counts;
  if (blueprint.workflowState.selectedObjectId && !allEntities(blueprint).some((row) => row.id === blueprint.workflowState.selectedObjectId) && !blueprint.workflowState.outlinePlans.some((row) => row.id === blueprint.workflowState.selectedObjectId)) blueprint.workflowState.selectedObjectId = null;
  refreshDependencies(blueprint);
}

function stageSequence(blueprint: Blueprint, stage: StageId): Array<WorkflowEntity | OutlinePlan> {
  const plans = blueprint.workflowState.outlinePlans.filter((plan) => plan.stageId === stage);
  const enabled = (rows: WorkflowEntity[]): WorkflowEntity[] => plans.flatMap((plan) => plan.items.filter((item) => item.enabled).flatMap((item) => rows.filter((row) => row.id === item.id)));
  if (stage === "characters") return [...plans, ...enabled(blueprint.characters), ...(blueprint.relationships ? [blueprint.relationships] : [])];
  if (stage === "endings") return [...plans, ...enabled(blueprint.endings)];
  if (stage === "chapters") return [...blueprint.volumes, ...blueprint.chapters];
  if (stage === "branches") return blueprint.chapters.flatMap((chapter) => [
    ...blueprint.chapterCharacterPlans.filter((row) => row.parentId === chapter.id),
    ...plans.filter((plan) => plan.parentId === chapter.id),
    ...enabled(blueprint.criticalBranches.filter((row) => row.parentId === chapter.id)),
  ]);
  if (stage === "systems") return [...plans, ...enabled(blueprint.gameSystems), ...(blueprint.initialWorldState ? [blueprint.initialWorldState] : [])];
  return getStageEntities(blueprint, stage);
}
function isOutline(row: WorkflowEntity | OutlinePlan): row is OutlinePlan { return "items" in row; }
function sequenceRequired(blueprint: Blueprint, row: WorkflowEntity | OutlinePlan): boolean { return isOutline(row) || requiredEntity(blueprint, row); }
function stageComplete(blueprint: Blueprint, stage: StageId): boolean {
  if (stage === "review") return blueprint.workflowState.review.status === "APPROVED" && blueprint.workflowState.review.basedOnContentRevision === blueprint.workflowState.contentRevision && !blueprint.workflowState.review.issues.some((issue) => issue.severity === "ERROR");
  if (stage === "chapters" && (!blueprint.volumes.length || !blueprint.chapters.length)) return false;
  if (stage === "characters" && !blueprint.relationships) return false;
  if (stage === "items" && !blueprint.itemCatalog) return false;
  if (stage === "systems" && !blueprint.initialWorldState) return false;
  const requiredItems = blueprint.workflowState.outlinePlans.filter((plan) => plan.stageId === stage).flatMap((plan) => plan.items.filter((item) => item.enabled && item.required).map((item) => ({ item, plan })));
  if (requiredItems.some(({ item, plan }) => !allEntities(blueprint).some((row) => row.id === item.id && row.kind === item.kind && row.parentId === plan.parentId && row.status === "APPROVED"))) return false;
  const sequence = stageSequence(blueprint, stage);
  return sequence.length > 0 && sequence.filter((row) => sequenceRequired(blueprint, row)).every((row) => row.status === "APPROVED");
}
export function getStageStatus(blueprint: Blueprint, stage: StageId): StageStatus {
  if (blueprint.workflowState.stageConfirmations[stage] && stageComplete(blueprint, stage)) return "CONFIRMED";
  const sequence = stageSequence(blueprint, stage);
  if (sequence.some((row) => row.status === "NEEDS_REVIEW") || (stage === "review" && blueprint.workflowState.review.status === "NEEDS_REVIEW")) return "NEEDS_REVIEW";
  if (stageComplete(blueprint, stage)) return "READY_TO_CONFIRM";
  if (stage === "review") return blueprint.workflowState.review.status === "DRAFT" ? "NOT_STARTED" : "IN_PROGRESS";
  if (sequence.some((row) => isOutline(row) && row.status === "GENERATING")) return "PLANNING";
  if (sequence.some((row) => isOutline(row) && row.status === "PENDING_REVIEW")) return "OUTLINE_REVIEW";
  return sequence.some((row) => row.status !== "DRAFT") ? "IN_PROGRESS" : "NOT_STARTED";
}
function validateOutline(blueprint: Blueprint, plan: OutlinePlan): void {
  if (plan.items.some((item) => item.kind !== plannedKinds[plan.stageId])) throw new WorkflowError("清单只能包含本阶段对应类型");
  if (plan.stageId !== "branches" && !plan.items.some((item) => item.enabled && item.required)) throw new WorkflowError("本阶段至少需要一个启用的必需项目");
  if (plan.items.some((item) => !item.purpose.trim())) throw new WorkflowError("每个规划项目必须说明存在目的");
  for (const item of plan.items) {
    if (item.kind !== "criticalBranch" && item.branchPlan !== undefined) throw new WorkflowError("只有关键分支允许设置分支规划");
    if (item.kind === "criticalBranch" && item.enabled) {
      const errors = branchPlanErrors(item.branchPlan);
      errors.push(...branchRuleErrors(blueprint, item.branchPlan));
      if (errors.length) throw new WorkflowError(`${item.name}：${errors.join("；")}`);
    }
  }
  if (plan.stageId === "characters") validateCharacterPresets(blueprint, plan.items);
  const ids = new Set(allowedReferenceEntities(blueprint, plan).map((row) => row.id));
  if (plan.items.some((item) => item.relatedIds.some((id) => !ids.has(id)))) throw new WorkflowError("规划项目只能引用本清单允许的前置对象");
}
function matchesCharacterIntent(itemName: string, intent: string): boolean {
  const intentName = characterIntentName(intent);
  return normalizeCharacterName(itemName) === normalizeCharacterName(intentName) || normalizeCharacterName(itemName) === normalizeCharacterName(intent);
}
function validateCharacterPresets(blueprint: Blueprint, items: OutlineItem[]): void {
  for (const requirement of blueprint.storyBible.content.presetCharacters as string[]) {
    if (!requirement.trim()) continue;
    const name = characterIntentName(requirement);
    const item = items.find((candidate) => matchesCharacterIntent(candidate.name, requirement));
    if (!item || item.source !== "USER" || !item.enabled || !item.required) {
      throw new WorkflowError(`人物清单必须保留预设人物“${name}”，并设为启用的必需项`);
    }
  }
}
function validateAdditionItem(blueprint: Blueprint, outlineId: string, item: OutlineItem, sourceOwner?: WorkflowEntity): OutlinePlan {
  const plan = findOutline(blueprint, outlineId);
  if (sourceOwner && stageIndex(plan.stageId) > stageIndex(entityStage(sourceOwner.kind))) throw new WorkflowError("前置内容不能提出后置阶段的新增建议");
  if (sourceOwner && plan.stageId === "branches" && entityStage(sourceOwner.kind) === "branches" && plan.parentId !== sourceOwner.parentId) throw new WorkflowError("新增建议不能越过当前章节的分支作用范围");
  if (item.kind !== plannedKinds[plan.stageId] || item.source !== "AI") throw new WorkflowError("新增建议必须符合指定清单类型及 AI 来源");
  if (!item.purpose.trim()) throw new WorkflowError("新增建议必须说明目的");
    if (item.kind === "criticalBranch") { const errors = [...branchPlanErrors(item.branchPlan), ...branchRuleErrors(blueprint, item.branchPlan)]; if (errors.length) throw new WorkflowError(`新增分支建议不完整：${errors.join("；")}`); }
  if (item.relatedIds.some((id) => !allowedReferenceEntities(blueprint, plan).some((row) => row.id === id && row.status === "APPROVED"))) throw new WorkflowError("新增建议只能引用已审批且允许的前置对象");
  return plan;
}
function markOutlineContentsForReview(blueprint: Blueprint, plan: OutlinePlan, reason: string): void {
  const ids = plan.items.map((item) => item.id);
  for (const row of allEntities(blueprint).filter((row) => ids.includes(row.id) && row.status !== "DRAFT")) { row.status = "NEEDS_REVIEW"; row.reviewReasons = [...new Set([...row.reviewReasons, reason])]; }
  propagateReview(blueprint, ids, reason);
}
function addOutlineEntities(blueprint: Blueprint, plan: OutlinePlan): void {
  const containers: Partial<Record<EntityKind, WorkflowEntity[]>> = { character: blueprint.characters, ending: blueprint.endings, criticalBranch: blueprint.criticalBranches, gameSystem: blueprint.gameSystems };
  for (const item of plan.items.filter((row) => row.enabled)) {
    const container = containers[item.kind];
    if (!container) throw new WorkflowError("清单实体类型无效");
    let row = container.find((candidate) => candidate.id === item.id);
    const created = !row;
    if (!row) { row = entity(item.kind, item.id, item.name, plan.parentId); row.source = item.source; row.userModified = item.userModified; container.push(row); }
    else if (row.name !== item.name) { row.name = item.name; if (row.status !== "DRAFT") row.status = "NEEDS_REVIEW"; }
    if (item.kind === "criticalBranch" && item.branchPlan && (created || (row.status === "DRAFT" && row.revision === 0 && !row.userModified))) {
      row.content.triggerMode = item.branchPlan.triggerMode; row.content.triggerTiming = item.branchPlan.triggerTiming; row.content.triggerConditions = [...item.branchPlan.triggerConditions]; row.content.triggerRule = structuredClone(item.branchPlan.triggerRule ?? null);
      row.content.choices = item.branchPlan.options.map((option) => ({ ...option, hidden: false, unlockConditions: [], effects: [], relationshipEffects: [], futureChapterEffects: [], opensRoutes: [], closesRoutes: [], endingIds: [], visibilityRule: null, unlockRule: null, stateEffects: [] }));
    }
  }
  if (plan.stageId === "characters" && !blueprint.relationships) blueprint.relationships = entity("relationships", "relationships", "人物关系与规则底座");
  if (plan.stageId === "systems" && !blueprint.initialWorldState) blueprint.initialWorldState = entity("initialWorldState", "initial-world-state", "Initial World State");
  refreshDependencies(blueprint);
}
function assertApprovalOrder(blueprint: Blueprint, targetId: string, stage: StageId): void {
  requirePrecedingStages(blueprint, stage);
  const targetPlan = blueprint.workflowState.outlinePlans.find((plan) => plan.items.some((item) => item.id === targetId));
  if (targetPlan) {
    const targetIndex = targetPlan.items.findIndex((item) => item.id === targetId);
    if (targetPlan.items.slice(0, targetIndex).some((item) => item.enabled && item.required && !allEntities(blueprint).some((row) => row.id === item.id && row.status === "APPROVED"))) throw new WorkflowError("请先审批之前的必需项目");
  }
  const sequence = stageSequence(blueprint, stage);
  const index = sequence.findIndex((row) => row.id === targetId);
  if (index < 0) throw new WorkflowError("对象不在已启用的生成清单中");
  if (sequence.slice(0, index).some((row) => sequenceRequired(blueprint, row) && row.status !== "APPROVED")) throw new WorkflowError("请先审批之前的必需项目");
}
export function applyWorkflowCommand(input: Blueprint, commandInput: WorkflowCommand): Blueprint {
  const command = workflowCommandSchema.parse(commandInput);
  const blueprint = copy(input);
  if (command.type === "select") {
    if (command.objectId === "story-input" ? command.stageId !== "story" : command.objectId && command.objectId !== "blueprint-review" && !allEntities(blueprint).some((row) => row.id === command.objectId && entityStage(row.kind) === command.stageId) && !blueprint.workflowState.outlinePlans.some((row) => row.id === command.objectId && row.stageId === command.stageId)) throw new WorkflowError("所选对象与阶段不匹配");
    if (command.objectId === blueprint.storyBible.id) {
      const missing = missingRequiredStoryInputFields(blueprint.storyInput);
      if (missing.length) throw new WorkflowError(`请先完成基础创作表单：${missing.map((field) => field.label).join("、")}`);
      if (blueprint.storyBible.status === "DRAFT") throw new WorkflowError("请先生成 Story Bible，再进入设定审核。");
      if (blueprint.storyBible.status === "GENERATING") {
        blueprint.workflowState.currentStage = "story";
        blueprint.workflowState.selectedObjectId = "story-input";
        return blueprint;
      }
    }
    blueprint.workflowState.currentStage = command.stageId; blueprint.workflowState.selectedObjectId = command.objectId; return blueprint;
  }
  if (command.type === "dismissGenerationError") {
    blueprint.workflowState.generationError = null;
    blueprint.workflowState.generationFailure = null;
    blueprint.metadata.updatedAt = now();
    return blueprint;
  }
  requireEditable(blueprint);
  if (command.type === "updateStoryInput") {
    const changedCounts = JSON.stringify(blueprint.storyInput.volumeChapterCounts) !== JSON.stringify(command.input.volumeChapterCounts);
    if (changedCounts && command.input.volumeChapterCounts.length) configureStructure(blueprint, command.input.volumeChapterCounts);
    if (changedCounts && !command.input.volumeChapterCounts.length && blueprint.volumes.length) throw new WorkflowError("已有卷章结构，不能清空卷数；请使用卷章配置调整");
    blueprint.storyInput = command.input; blueprint.metadata.title = String(command.input.name || "未命名 Blueprint");
    if (!["DRAFT", "GENERATING"].includes(blueprint.storyBible.status)) {
      blueprint.storyBible.content = contentSchemas.storyBible.parse({ ...blueprint.storyBible.content, ...storyInputToBibleIntent(command.input) }) as Content;
      blueprint.storyBible.status = "NEEDS_REVIEW";
      blueprint.storyBible.userModified = true;
      blueprint.storyBible.revision += 1;
      blueprint.storyBible.reviewReasons = [...new Set([...blueprint.storyBible.reviewReasons, "基础创作表单已修改，Story Bible 已同步创作意图并需要重新审批"])];
    }
    propagateReview(blueprint, [blueprint.storyBible.id], "基础故事输入已修改"); touch(blueprint, "story");
  } else if (command.type === "syncInitialRuleState") {
    const row = blueprint.initialWorldState;
    if (!row) throw new WorkflowError("请先创建初始世界配置");
    if (blueprint.relationships?.status !== "APPROVED") throw new WorkflowError("请先审批前置规则底座");
    if (blueprint.itemCatalog?.status !== "APPROVED") throw new WorkflowError("请先审批道具与获取路径");
    Object.assign(row.content, projectedInitialRuleContent(blueprint));
    row.status = "PENDING_REVIEW"; row.userModified = true; row.revision += 1;
    touch(blueprint, "systems");
  } else if (command.type === "configureChapters") {
    configureStructure(blueprint, command.counts); propagateReview(blueprint, blueprint.volumes.map((row) => row.id), "卷章结构已修改"); touch(blueprint, "chapters");
  } else if (command.type === "updateOutline") {
    const plan = findOutline(blueprint, command.outlineId);
    const oldIds = new Set(plan.items.map((item) => item.id));
    const reserved = new Set([...allEntities(blueprint).map((row) => row.id), ...blueprint.workflowState.outlinePlans.map((row) => row.id), "blueprint-review", "story-input"]);
    const newIds = new Set<string>();
    for (const item of command.items) {
      if ((reserved.has(item.id) && !oldIds.has(item.id)) || newIds.has(item.id)) throw new WorkflowError("项目 ID 重复或已由其他对象占用");
      if (item.kind !== plannedKinds[plan.stageId]) throw new WorkflowError("不能向清单添加其他阶段的实体类型");
      newIds.add(item.id);
    }
    // Previously authored entities stay in the document even when disabled by the user.
    const retained = plan.items.filter((item) => !newIds.has(item.id) && allEntities(blueprint).some((row) => row.id === item.id && (row.revision > 0 || row.status !== "DRAFT"))).map((item) => ({ ...item, enabled: false, required: false, userModified: true }));
    if (plan.stageId !== "branches" && !command.items.some((item) => item.enabled && item.required)) {
      throw new WorkflowError("本阶段至少需要一个启用的必需项目；请先补充替代项再删除或停用最后一项");
    }
    if (plan.stageId === "characters") validateCharacterPresets(blueprint, command.items);
    const removableIds = new Set(plan.items.filter((item) => !newIds.has(item.id) && !retained.some((row) => row.id === item.id)).map((item) => item.id));
    if (allEntities(blueprint).some((row) => !removableIds.has(row.id) && contentReferenceIds(row).some((id) => removableIds.has(id)))) throw new WorkflowError("清单项目仍被其他内容引用，不能移除；请先处理引用");
    blueprint.characters = blueprint.characters.filter((row) => !removableIds.has(row.id)); blueprint.endings = blueprint.endings.filter((row) => !removableIds.has(row.id)); blueprint.criticalBranches = blueprint.criticalBranches.filter((row) => !removableIds.has(row.id)); blueprint.gameSystems = blueprint.gameSystems.filter((row) => !removableIds.has(row.id));
    plan.items = [...command.items.map((item) => ({ ...item, userModified: true })), ...retained]; plan.status = "PENDING_REVIEW"; plan.userModified = true; plan.revision += 1;
    for (const row of allEntities(blueprint).filter((row) => oldIds.has(row.id) && row.status !== "DRAFT")) { row.status = "NEEDS_REVIEW"; row.reviewReasons = [...new Set([...row.reviewReasons, "生成清单已修改"])]; }
    propagateReview(blueprint, plan.items.map((item) => item.id), "生成清单已修改"); touch(blueprint, plan.stageId);
    if (removableIds.has(blueprint.workflowState.selectedObjectId ?? "")) blueprint.workflowState.selectedObjectId = plan.id;
  } else if (command.type === "approveOutline") {
    const plan = findOutline(blueprint, command.outlineId); assertApprovalOrder(blueprint, plan.id, plan.stageId);
    if (!["PENDING_REVIEW", "NEEDS_REVIEW"].includes(plan.status)) throw new WorkflowError("请先生成或编辑清单");
    validateOutline(blueprint, plan); plan.status = "APPROVED"; plan.reviewReasons = []; addOutlineEntities(blueprint, plan); touch(blueprint, plan.stageId);
  } else if (command.type === "approveAddition" || command.type === "rejectAddition") {
    const suggestion = blueprint.workflowState.additionSuggestions.find((row) => row.id === command.suggestionId);
    if (!suggestion || suggestion.status !== "PENDING_REVIEW") throw new WorkflowError("新增建议不存在或已处理");
    if (command.type === "rejectAddition") { suggestion.status = "REJECTED"; blueprint.metadata.updatedAt = now(); }
    else {
      const plan = validateAdditionItem(blueprint, suggestion.outlineId, suggestion.item);
      if (plan.items.length >= 100) throw new WorkflowError("本清单已达到 100 项上限");
      plan.items.push(suggestion.item); plan.status = "PENDING_REVIEW"; plan.userModified = true; plan.revision += 1;
      suggestion.status = "APPROVED";
      markOutlineContentsForReview(blueprint, plan, "用户批准了新增建议，生成清单已修改");
      plan.status = "PENDING_REVIEW";
      touch(blueprint, plan.stageId);
    }
  } else if (command.type === "updateEntity") {
    const row = findEntity(blueprint, command.entityId);
    const content = contentSchemas[row.kind].parse(command.content) as Content;
    if (row.kind === "volume" && content.volumeNumber !== row.content.volumeNumber) throw new WorkflowError("卷序号由固定结构决定");
    if (row.kind === "chapter" && content.chapterNumber !== row.content.chapterNumber) throw new WorkflowError("章序号由固定结构决定");
    row.content = content as WorkflowEntity["content"]; row.name = command.name; row.userModified = true; row.revision += 1; row.status = "PENDING_REVIEW";
    const outlineItem = outlineForEntity(blueprint, row)?.items.find((item) => item.id === row.id);
    if (outlineItem) outlineItem.name = command.name;
    propagateReview(blueprint, [row.id], `${row.name} 已修改`); touch(blueprint, entityStage(row.kind));
  } else if (command.type === "approveEntity") {
    const row = findEntity(blueprint, command.entityId); assertApprovalOrder(blueprint, row.id, entityStage(row.kind));
    if (!["PENDING_REVIEW", "NEEDS_REVIEW"].includes(row.status)) throw new WorkflowError("此对象尚未进入待审核状态");
    if (outlineForEntity(blueprint, row)?.status !== undefined && outlineForEntity(blueprint, row)?.status !== "APPROVED") throw new WorkflowError("请先确认生成清单");
    const errors = requiredContentErrors(blueprint, row); if (errors.length) throw new WorkflowError(errors.join("；"));
    row.status = "APPROVED"; row.reviewReasons = []; touch(blueprint, entityStage(row.kind));
  } else if (command.type === "rejectEntity") {
    const row = findEntity(blueprint, command.entityId); row.status = "REJECTED"; row.reviewReasons = [command.reason]; propagateReview(blueprint, [row.id], `${row.name} 已拒绝`); touch(blueprint, entityStage(row.kind));
  } else if (command.type === "confirmStage") {
    requirePrecedingStages(blueprint, command.stageId);
    if (!stageComplete(blueprint, command.stageId)) throw new WorkflowError("所有必需内容与清单审批完成后才能确认阶段");
    blueprint.workflowState.stageConfirmations[command.stageId] = true;
    const next = stageIds[stageIndex(command.stageId) + 1]; if (next) { blueprint.workflowState.currentStage = next; blueprint.workflowState.selectedObjectId = next === "chapters" ? null : stageSequence(blueprint, next)[0]?.id ?? (next === "review" ? "blueprint-review" : null); }
    blueprint.metadata.updatedAt = now();
  } else if (command.type === "approveReview") {
    requirePrecedingStages(blueprint, "review");
    const review = blueprint.workflowState.review;
    if (review.status !== "PENDING_REVIEW" || review.basedOnContentRevision !== blueprint.workflowState.contentRevision) throw new WorkflowError("检查报告尚未生成或已经过期，请重新检查");
    const errors = [...runBlueprintChecks(blueprint), ...review.issues].filter((issue) => issue.severity === "ERROR");
    if (errors.length) throw new WorkflowError("总体检查仍存在 ERROR，修复并重新检查后才能审批");
    review.status = "APPROVED"; blueprint.metadata.updatedAt = now();
  }
  const structuralErrors = validateBlueprintStructure(blueprint); if (structuralErrors.length) throw new WorkflowError(structuralErrors.join("；"));
  return blueprint;
}

export function assertCanGenerate(blueprint: Blueprint, targetId: string): void {
  requireEditable(blueprint);
  if (targetId === "blueprint-review") { requirePrecedingStages(blueprint, "review"); return; }
  const plan = blueprint.workflowState.outlinePlans.find((row) => row.id === targetId);
  if (plan) {
    assertApprovalOrder(blueprint, plan.id, plan.stageId);
    const generated = allEntities(blueprint).filter((row) => plan.items.some((item) => item.id === row.id));
    if (generated.some((row) => row.revision > 0 || row.status !== "DRAFT")) throw new WorkflowError("已开始详情创作，重新规划可能扩张范围；请手动修改清单或复制版本");
    return;
  }
  const row = findEntity(blueprint, targetId);
  assertApprovalOrder(blueprint, row.id, entityStage(row.kind));
  const approvedPlan = outlineForEntity(blueprint, row);
  if (approvedPlan && approvedPlan.status !== "APPROVED") throw new WorkflowError("请先审批本阶段生成清单");
  if (row.kind === "storyBible") {
    const missing = missingRequiredStoryInputFields(blueprint.storyInput);
    if (missing.length) throw new WorkflowError(`请填写基础输入：${missing.map((field) => field.label).join("、")}`);
  }
}
export function beginGeneration(input: Blueprint, targetId: string, token: string, providerContext: WorkflowProviderContext | null = null): Blueprint {
  assertCanGenerate(input, targetId);
  const blueprint = copy(input);
  const plan = blueprint.workflowState.outlinePlans.find((row) => row.id === targetId);
  const row = targetId === "blueprint-review" ? blueprint.workflowState.review : plan ?? findEntity(blueprint, targetId);
  blueprint.workflowState.activeGeneration = { token, targetId, startedAt: now(), previousStatus: row.status, providerContext };
  blueprint.workflowState.generationError = null;
  blueprint.workflowState.generationFailure = null;
  row.status = "GENERATING";
  blueprint.workflowState.selectedObjectId = targetId === blueprint.storyBible.id ? "story-input" : targetId;
  blueprint.metadata.updatedAt = now();
  return blueprint;
}

const generatedOutlineItemSchema = outlineItemSchema.omit({ id: true, userModified: true });
const outlineResultSchema = z.object({ items: z.array(generatedOutlineItemSchema).max(100) }).strict();
const generatedBranchPlanSchema = branchPlanSchema.extend({ triggerRule: conditionSchema.nullable(), triggerMode: z.enum(["ALWAYS", "CONDITIONAL"]), triggerTiming: z.string().trim().min(1).max(30_000), options: z.array(branchPlanSchema.shape.options.element.extend({ label: z.string().trim().min(1).max(300), description: z.string().max(5000) })).min(2).max(100) }).superRefine((plan, context) => { for (const error of branchPlanErrors(plan)) context.addIssue({ code: "custom", message: error }); });
const branchOutlineResultSchema = outlineResultSchema.extend({ items: z.array(generatedOutlineItemSchema.extend({ kind: z.literal("criticalBranch"), branchPlan: generatedBranchPlanSchema })).max(100) });
const generatedAdditionSchema = z.object({ outlineId: z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/), ...generatedOutlineItemSchema.extend({ source: z.literal("AI") }).shape }).strict().superRefine((item, context) => {
  if (item.kind === "criticalBranch") for (const error of [...branchPlanErrors(item.branchPlan), ...(!item.branchPlan || !Object.hasOwn(item.branchPlan, "triggerRule") ? ["AI 分支建议必须显式返回 triggerRule"] : [])]) context.addIssue({ code: "custom", path: ["branchPlan"], message: error });
  else if (item.branchPlan !== undefined) context.addIssue({ code: "custom", path: ["branchPlan"], message: "只有关键分支允许设置分支规划" });
});
const reviewResultSchema = z.object({ issues: z.array(reviewIssueSchema.omit({ id: true })).max(1000) }).strict();
function entityResultSchema(kind: EntityKind, blueprint?: Blueprint, targetId?: string): z.ZodType {
  // Draft defaults must not turn omissions in a full AI replacement into silent content deletion.
  const draftShape = contentSchemas[kind].shape as Record<string, z.ZodType>;
  const generatedContent = z.object(Object.fromEntries(Object.entries(draftShape).map(([key, schema]) => [
    key, kind === "ending" && key === "endingType" && blueprint && targetId ? z.enum(endingTypesForTarget(blueprint, targetId))
      : kind === "criticalBranch" && key === "triggerMode" ? z.enum(["ALWAYS", "CONDITIONAL"])
      : kind === "criticalBranch" && key === "triggerTiming" ? z.string().trim().min(1).max(30_000)
      : requiredAuthoringFieldSchema(kind, key, schema, blueprint && targetId ? findEntity(blueprint, targetId)?.content : undefined),
  ]))).strict();
  return z.object({ content: generatedContent, additionSuggestions: z.array(generatedAdditionSchema).max(30).optional() }).strict();
}
export function getGenerationTarget(blueprint: Blueprint, targetId: string): { kind: "outline" | "entity" | "review"; schema: z.ZodType; context: unknown; prompt: string } {
  const plan = blueprint.workflowState.outlinePlans.find((row) => row.id === targetId);
  const targetEntity = targetId === "blueprint-review" || plan ? undefined : findEntity(blueprint, targetId);
  const owner = plan ?? targetEntity;
  const narrativeContext = targetId === "blueprint-review" ? undefined : narrativeAuthoringContext(blueprint, owner);
  const targetStage: StageId = plan?.stageId ?? (targetEntity ? entityStage(targetEntity.kind) : "review");
  const { volumeChapterCounts: _counts, ...creativeInput } = blueprint.storyInput;
  const fixedChapterStructure = [...blueprint.volumes].sort((left, right) => Number(left.content.volumeNumber) - Number(right.content.volumeNumber) || left.id.localeCompare(right.id)).map((volume) => ({
    volumeId: volume.id,
    volumeNumber: Number(volume.content.volumeNumber),
    chapterNumbers: blueprint.chapters.filter((chapter) => chapter.parentId === volume.id).map((chapter) => Number(chapter.content.chapterNumber)).sort((left, right) => left - right),
  }));
  const sourceRows = owner ? allowedReferenceEntities(blueprint, owner) : allEntities(blueprint);
  const scopes = blueprint.workflowState.outlinePlans.filter((scope) => stageIndex(scope.stageId) <= stageIndex(targetStage) && (scope.stageId !== "branches" || scope.stageId !== targetStage || scope.parentId === owner?.parentId));
  const sharedContext = {
    ...(targetEntity?.kind === "storyBible" ? { storyInput: creativeInput } : {}),
    ...(stageIndex(targetStage) >= stageIndex("chapters") ? { fixedChapterStructure, requirementCatalog: getStoryRequirements(blueprint) } : {}),
    approvedEntities: referenceContext(blueprint, owner, sourceRows.filter((row) => row.status === "APPROVED" && enabledEntity(blueprint, row)), targetId === "blueprint-review" ? "review" : "authoring"),
    ruleAuthoringContext: ruleAuthoringContext(blueprint, owner),
    ...(narrativeContext ? { narrativeContext } : {}),
    outlineScopes: scopes.map((scope) => ({ ...outlineContext(scope, targetId === "blueprint-review" ? "full" : "summary"), kind: plannedKinds[scope.stageId] })),
    contextPolicy: WORKFLOW_CONTEXT_GUIDANCE,
    constraints: "只进行游戏开始前的静态创作规划。后续创作的故事事实与用户约束以已审批 Story Bible 为准，并只引用上下文中允许且已审批的前置对象；不得把后置结局、卷章、分支或系统绑定到前置设定。必须保留并落实 Story Bible 中的预设人物和预设结局；人物候选是可选参考，允许按剧情需要纳入或舍弃；预设事件、分支、必须内容和禁改设定应落实到合适的章节或分支详情。预设文字是创作要求，不是正式对象 ID 或引用。未采用的可选草稿和已禁用人物不参与初始世界状态。禁止正文、对白、Runtime、Scene、Agent 或时间 Tick。",
  };
  if (targetId === "blueprint-review") return { kind: "review", schema: reviewResultSchema, context: { ...sharedContext, checks: runBlueprintChecks(blueprint) }, prompt: `${RULE_AUTHORING_GUIDANCE} 检查故事、人物、结局、关键分支、伏笔和章节一致性。仅返回 issues；ERROR 是阻塞问题，WARNING 是风险，SUGGESTION 是优化建议。不要生成新的主要内容。` };
  if (plan) {
    const characterPrompt = plan.stageId === "characters"
      ? "人物阶段必须将 Story Bible 的每个 presetCharacters 预设人物纳入清单，使用作者原名、USER 来源、enabled=true、required=true。sourceCharacterCandidates 是可取舍候选；可以选择适合故事的候选，也可以完全不纳入，不适合的候选无需保留在清单中。纳入候选时使用 USER 来源且 required=false；新提出的人物使用 AI 来源。至少保留一个启用的必需人物。"
      : "";
    return { kind: "outline", schema: plan.stageId === "branches" ? branchOutlineResultSchema : outlineResultSchema, context: { ...sharedContext, stageId: plan.stageId, parentId: plan.parentId, existingItems: outlineContext(plan).items, ...(plan.stageId === "endings" ? { endingDesign: endingDesignContext(blueprint) } : {}) }, prompt: [DECISIVE_AUTHORING_GUIDANCE, RULE_AUTHORING_GUIDANCE, `只规划 ${plan.name}，项目类型固定为 ${plannedKinds[plan.stageId]}，作用范围固定为当前阶段/章节。每个项目说明目的与引用，用户提供的预设或已纳入候选用 USER 来源，AI 新增用 AI 来源。不生成详情，不返回项目 ID 或审批状态；branchPlan.options.id 是选项局部标识，必须给出。分支可为空以表示本章无必要关键分支。系统可列 enabled=false 的不建议项目。`, characterPrompt, plan.stageId === "branches" ? BRANCH_PLANNING_GUIDANCE : "", plan.stageId === "endings" ? `${ENDING_DESIGN_GUIDANCE} 在 purpose 中明确每条结局拟采用的类型、最终状态、代价与独立条件；只规划差异，不提前生成详情。` : ""].filter(Boolean).join(" ") };
  }
  const row = targetEntity!;
  const storyBiblePrompt = row.kind === "storyBible" ? "根据基础创作表单生成完整 Story Bible；明确整理世界事实、规则、冲突和故事起点，并确保每项基础表单意图都保留在对应的 source 字段中。" : "";
  const ownerOutline = outlineForEntity(blueprint, row);
  const evidencePrompt = ["chapter", "criticalBranch"].includes(row.kind) ? "完整 content 必须包含 requirementEvidence（允许空数组）；证据条目只能使用 requirementCatalog 中真实的要求 id、要求原文快照和当前对象具体落实或核对的依据。记录依据不代表语义已经自动验证，不得伪造落实结论。" : "";
  const branchPrompt = row.kind === "criticalBranch" ? BRANCH_DETAIL_GUIDANCE : "";
  return { kind: "entity", schema: entityResultSchema(row.kind, blueprint, row.id), context: { ...sharedContext, target: fullEntityContext(row), outline: ownerOutline ? outlineContext(ownerOutline, "summary") : undefined, fields: entityFields[row.kind], ...(row.kind === "ending" ? { endingDesign: endingDesignContext(blueprint) } : {}) }, prompt: [DECISIVE_AUTHORING_GUIDANCE, RULE_AUTHORING_GUIDANCE, row.kind === "itemCatalog" ? ITEM_AUTHORING_GUIDANCE : "", storyBiblePrompt, row.kind === "ending" ? ENDING_DESIGN_GUIDANCE : "", branchPrompt, `只生成 ${row.name} (${row.kind}) 这一个审批单元。返回包含全部已定义字段的完整 content，不改变名称、ID、父级、类型、清单或审批状态。保持用户不可变事实。卷序号/章序号必须保持。关键分支每个选项包含实际效果；人物属性必须遵循其独立定义。如果确实发现需要新增清单项目，只能在可选 additionSuggestions 提出当前或前置阶段的独立建议，outlineId 必须取上下文中允许的已有清单作用范围，kind 必须匹配，source 必须 AI；关键分支新增建议也须包含完整 branchPlan；不能提出后置阶段项目。新增建议不得返回实体项目 ID、详情或审批状态；content 内部道具与路径的稳定 ID 必须按 Schema 返回。不得直接扩张清单；用户先批准建议、再确认清单后才会创建草稿。`, evidencePrompt].filter(Boolean).join(" ") };
}
export function completeGeneration(input: Blueprint, targetId: string, result: unknown, token?: string): Blueprint {
  const active = input.workflowState.activeGeneration;
  if (!active || active.targetId !== targetId || (token !== undefined && active.token !== token)) throw new WorkflowError("生成任务已取消或已过期");
  const blueprint = copy(input);
  const plan = blueprint.workflowState.outlinePlans.find((row) => row.id === targetId);
  if (targetId === "blueprint-review") {
    const generated = reviewResultSchema.parse(result);
    const issues = generated.issues.map((issue) => ({ ...issue, id: newId("issue") }));
    const ids = new Set(allEntities(blueprint).map((row) => row.id));
    if (issues.some((issue) => issue.entityIds.some((id) => !ids.has(id)))) throw new WorkflowError("检查报告引用不存在的实体");
    blueprint.workflowState.review = { status: "PENDING_REVIEW", basedOnContentRevision: blueprint.workflowState.contentRevision, issues: boundedReviewIssues([...runBlueprintChecks(blueprint), ...issues]), reviewedAt: now() };
  } else if (plan) {
    const generated = (plan.stageId === "branches" ? branchOutlineResultSchema : outlineResultSchema).parse(result);
    if (generated.items.some((item) => item.kind !== plannedKinds[plan.stageId])) throw new WorkflowError("AI 规划输出越过了本阶段类型范围");
    const previousIds = new Set(plan.items.map((item) => item.id));
    if (allEntities(blueprint).some((row) => previousIds.has(row.id) && (row.status !== "DRAFT" || row.revision > 0))) throw new WorkflowError("清单详情已有内容，不能用重新规划替换已创作范围");
    if (allEntities(blueprint).some((row) => !previousIds.has(row.id) && contentReferenceIds(row).some((id) => previousIds.has(id)))) throw new WorkflowError("旧清单项目仍被其他内容引用，请先处理引用再重新规划");
    // Regeneration is allowed only before any detail is authored; remove its obsolete blank slots.
    blueprint.characters = blueprint.characters.filter((row) => !previousIds.has(row.id)); blueprint.endings = blueprint.endings.filter((row) => !previousIds.has(row.id)); blueprint.criticalBranches = blueprint.criticalBranches.filter((row) => !previousIds.has(row.id)); blueprint.gameSystems = blueprint.gameSystems.filter((row) => !previousIds.has(row.id));
    plan.items = generated.items.map((item) => ({ ...item, id: newId(item.kind), userModified: false })); plan.revision += 1; plan.status = "PENDING_REVIEW"; plan.userModified = false; plan.reviewReasons = [];
    if (plan.stageId === "characters") {
      const candidateNames = new Set((blueprint.storyBible.content.sourceCharacterCandidates as string[]).map(characterIntentName).map(normalizeCharacterName));
      for (const item of plan.items) {
        if (candidateNames.has(normalizeCharacterName(item.name))) { item.source = "USER"; item.required = false; }
      }
      const seenPresets = new Set<string>();
      for (const requirement of blueprint.storyBible.content.presetCharacters as string[]) {
        const presetText = requirement.trim();
        if (!presetText) continue;
        const name = characterIntentName(presetText);
        const normalizedName = normalizeCharacterName(name);
        if (seenPresets.has(normalizedName)) continue;
        seenPresets.add(normalizedName);
        const preset = plan.items.find((item) => matchesCharacterIntent(item.name, presetText));
        if (preset) { preset.source = "USER"; preset.enabled = true; preset.required = true; }
        else {
          if (plan.items.length >= 100) throw new WorkflowError("AI 人物清单已达 100 项，无法再加入未生成的预设人物；请缩减清单后重试");
          plan.items.unshift({ id: newId("character"), name, kind: "character", source: "USER", purpose: `用户预设人物，需保留并完善设定。预设要求：${presetText}`, required: true, enabled: true, relatedIds: [], userModified: false });
        }
      }
    }
    if (plan.stageId === "endings") {
      for (const requirement of blueprint.storyBible.content.presetEndings as string[]) {
        const presetText = requirement.trim();
        if (!presetText) continue;
        const name = presetText.split(/[:：]/, 1)[0].trim() || presetText;
        const preset = plan.items.find((item) => item.name.trim() === name || item.name.trim() === presetText);
        if (preset) { preset.source = "USER"; preset.enabled = true; preset.required = true; }
        else plan.items.unshift({ id: newId("ending"), name, kind: "ending", source: "USER", purpose: `用户预设结局，需保留并完善设定。预设要求：${presetText}`, required: true, enabled: true, relatedIds: [], userModified: false });
      }
    }
    validateOutline(blueprint, plan); touch(blueprint, plan.stageId);
  } else {
    const row = findEntity(blueprint, targetId);
    const validation = entityResultSchema(row.kind, blueprint, row.id).safeParse(result);
    if (!validation.success) throw new WorkflowError("AI 生成内容不完整或字段无效，请按当前 Schema 返回完整内容。");
    const parsed = validation.data as { content: Content; additionSuggestions?: z.infer<typeof generatedAdditionSchema>[] };
    const generatedFields = Object.fromEntries(Object.entries(parsed.content).filter(([key]) => !key.startsWith("source") && !["presetCharacters", "presetEvents", "presetBranches", "presetEndings", "requiredContent", "forbiddenChanges", "requirementEvidence"].includes(key) && !(row.kind === "criticalBranch" && parsed.content.triggerMode === "ALWAYS" && ["triggerConditions", "triggerRule"].includes(key))));
    if (row.kind === "criticalBranch" && Array.isArray(generatedFields.choices)) generatedFields.choices = generatedFields.choices.map((choice) => choice && typeof choice === "object" && !Array.isArray(choice) && !choice.hidden ? Object.fromEntries(Object.entries(choice).filter(([key]) => key !== "visibilityRule")) : choice);
    if (hasUncertainAuthoringValue(generatedFields)) throw new WorkflowError("AI 生成包含不确定占位，请给出明确创作结论；原有内容已保留。");
    if ((row.kind === "volume" && parsed.content.volumeNumber !== row.content.volumeNumber) || (row.kind === "chapter" && parsed.content.chapterNumber !== row.content.chapterNumber)) throw new WorkflowError("AI 输出不得改变固定卷章结构");
    row.content = parsed.content as WorkflowEntity["content"];
    if (row.kind === "initialWorldState") Object.assign(row.content, projectedInitialRuleContent(blueprint));
    if (row.kind === "storyBible") {
      row.content = contentSchemas.storyBible.parse({ ...row.content, ...storyInputToBibleIntent(blueprint.storyInput) }) as Content;
      blueprint.workflowState.selectedObjectId = row.id;
    }
    row.revision += 1; row.status = "PENDING_REVIEW"; row.reviewReasons = [];
    const contentErrors = requiredContentErrors(blueprint, row); if (contentErrors.length) throw new WorkflowError(`AI 生成内容不完整：${contentErrors.join("；")}`);
    if (blueprint.workflowState.additionSuggestions.length + (parsed.additionSuggestions?.length ?? 0) > 1000) throw new WorkflowError("新增建议已达到 1000 项上限，请先整理项目");
    for (const addition of parsed.additionSuggestions ?? []) {
      const { outlineId, ...itemData } = addition;
      const item: OutlineItem = { ...itemData, id: newId(itemData.kind), userModified: false };
      validateAdditionItem(blueprint, outlineId, item, row);
      blueprint.workflowState.additionSuggestions.push({ id: newId("suggestion"), outlineId, item, status: "PENDING_REVIEW" });
    }
    propagateReview(blueprint, [row.id], `${row.name} 已重新生成`); touch(blueprint, entityStage(row.kind));
  }
  blueprint.workflowState.activeGeneration = null; refreshDependencies(blueprint); blueprint.metadata.updatedAt = now();
  blueprint.workflowState.generationError = null;
  blueprint.workflowState.generationFailure = null;
  const errors = validateBlueprintStructure(blueprint); if (errors.length) throw new WorkflowError(errors.join("；"));
  return blueprint;
}
export function failGeneration(input: Blueprint, reason = "生成失败，请重试"): Blueprint {
  const blueprint = copy(input);
  const active = blueprint.workflowState.activeGeneration; if (!active) return blueprint;
  blueprint.workflowState.generationError = reason;
  blueprint.workflowState.generationFailure = { occurredAt: now(), providerContext: active.providerContext };
  if (active.targetId === "story-input") { blueprint.workflowState.activeGeneration = null; blueprint.metadata.updatedAt = now(); return blueprint; }
  const plan = blueprint.workflowState.outlinePlans.find((row) => row.id === active.targetId);
  const target = active.targetId === "blueprint-review" ? blueprint.workflowState.review : plan ?? findEntity(blueprint, active.targetId);
  target.status = active.previousStatus;
  if ("reviewReasons" in target) target.reviewReasons = [...new Set([...target.reviewReasons, reason])];
  blueprint.workflowState.activeGeneration = null; blueprint.metadata.updatedAt = now(); return blueprint;
}
export function cancelGeneration(input: Blueprint): Blueprint {
  return failGeneration(input, "生成已取消，原有内容已保留。");
}

export function runBlueprintChecks(blueprint: Blueprint): ReviewIssue[] {
  const issues: ReviewIssue[] = [];
  const add = (severity: ReviewIssue["severity"], category: ReviewIssue["category"], message: string, entityIds: string[] = [], suggestion = ""): void => { issues.push({ id: `check-${issues.length + 1}`, severity, category, message, entityIds, suggestion }); };
  for (const error of validateBlueprintStructure(blueprint)) add("ERROR", "Workflow", error);
  for (const stage of stageIds.filter((id) => id !== "review")) if (!blueprint.workflowState.stageConfirmations[stage] || !stageComplete(blueprint, stage)) add("ERROR", "Workflow", `${stage} 阶段尚未完成确认`);
  for (const row of allEntities(blueprint).filter((item) => requiredEntity(blueprint, item))) {
    if (row.status !== "APPROVED") add("ERROR", "Workflow", `${row.name} 尚未审批`, [row.id]);
    for (const error of requiredContentErrors(blueprint, row)) add("ERROR", "Workflow", `${row.name}: ${error}`, [row.id]);
  }
  if (!blueprint.characters.filter((row) => enabledEntity(blueprint, row)).length) add("ERROR", "Characters", "人物清单为空");
  if (!blueprint.endings.filter((row) => enabledEntity(blueprint, row)).length) add("ERROR", "Ending", "结局清单为空");
  if (blueprint.volumes.length !== blueprint.storyInput.volumeChapterCounts.length || blueprint.volumes.some((volume, index) => blueprint.chapters.filter((row) => row.parentId === volume.id).length !== blueprint.storyInput.volumeChapterCounts[index])) add("ERROR", "Chapter", "实际卷章数量与用户指定结构不一致");
  for (const ending of blueprint.endings.filter((row) => requiredEntity(blueprint, row))) {
    const chapters = blueprint.chapters.filter((row) => ((row.content.endingIds ?? []) as string[]).includes(ending.id));
    if (!chapters.length) add("ERROR", "Ending", `${ending.name} 没有关联章节`, [ending.id], "将该结局对应的路线、事件和铺垫落实到章节");
    else if (!chapters.some((chapter) => ((chapter.content.routes ?? []) as string[]).some((route) => ((ending.content.routes ?? []) as string[]).includes(route)))) add("ERROR", "Ending", `${ending.name} 的路线没有被章节推进`, [ending.id, ...chapters.map((row) => row.id)]);
  }
  for (const branch of blueprint.criticalBranches.filter((row) => requiredEntity(blueprint, row))) {
    const choices = (branch.content.choices ?? []) as Array<{ stateEffects?: unknown[]; futureChapterEffects: string[]; opensRoutes: string[]; closesRoutes: string[]; endingIds: string[] }>;
    if (!choices.some((choice) => choice.futureChapterEffects.length || choice.opensRoutes.length || choice.closesRoutes.length || choice.endingIds.length || choice.stateEffects?.length)) add("ERROR", "Branch", `${branch.name} 未描述后续章节、路线或结局影响`, [branch.id]);
  }
  issues.push(...runNarrativeQualityChecks(blueprint));
  issues.push(...runRuleChecks(blueprint));
  if (!issues.some((issue) => issue.severity === "ERROR")) add("SUGGESTION", "Story", "结构检查通过；请结合 AI 总体检查核对主线冲突、人物 OOC 与揭示依据");
  return boundedReviewIssues(issues);
}
export function canFinalize(blueprint: Blueprint): boolean {
  return !blueprint.workflowState.activeGeneration && stageIds.every((stage) => blueprint.workflowState.stageConfirmations[stage] && stageComplete(blueprint, stage)) && blueprint.workflowState.review.basedOnContentRevision === blueprint.workflowState.contentRevision && !blueprint.workflowState.review.issues.some((issue) => issue.severity === "ERROR") && !runBlueprintChecks(blueprint).some((issue) => issue.severity === "ERROR");
}
