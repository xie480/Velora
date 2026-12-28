import type { Blueprint, BranchPlan, ReviewIssue, WorkflowEntity } from "./workflow.js";
import { buildInitialRuleState, conditionSchema, effectsSchema, getRuleCatalog, validateCondition, validateEffects, validateRuleCatalog } from "./workflowRules.js";
import type { RuleCondition, RuleEffect } from "./workflowRules.js";
import { itemCatalogContentSchema, itemPathBindings, validateItemCatalog } from "./workflowItems.js";

function characters(blueprint: Blueprint): WorkflowEntity[] {
  const plans = blueprint.workflowState.outlinePlans.filter((plan) => plan.stageId === "characters");
  const enabled = new Set(plans.flatMap((plan) => plan.items.filter((item) => item.enabled).map((item) => item.id)));
  return blueprint.characters.filter((row) => row.status === "APPROVED" && (!plans.some((plan) => plan.items.length) || enabled.has(row.id)));
}
function needsCatalog(condition: RuleCondition): boolean {
  if (condition.kind === "always" || condition.kind === "narrative") return false;
  if (condition.kind === "all" || condition.kind === "any") return condition.conditions.some(needsCatalog);
  if (condition.kind === "not") return needsCatalog(condition.condition);
  return true;
}
function itemConditions(condition: RuleCondition): Array<Extract<RuleCondition, { kind: "item" }>> {
  if (condition.kind === "all" || condition.kind === "any") return condition.conditions.flatMap(itemConditions);
  if (condition.kind === "not") return itemConditions(condition.condition);
  return condition.kind === "item" ? [condition] : [];
}
function locationErrors(blueprint: Blueprint, ownerIds: string[]): string[] {
  const locations = blueprint.storyBible.status === "APPROVED" ? blueprint.storyBible.content.locations as string[] ?? [] : [];
  return [...new Set(ownerIds.filter((owner) => owner.startsWith("location:") && !locations.includes(owner.slice(9))))].map((owner) => `引用未定义或未审批地点 ${owner.slice(9)}`);
}
function conditionErrors(blueprint: Blueprint, value: unknown, label: string, required = false): string[] {
  if (value === null || value === undefined) return required ? [`${label}尚未映射到结构化规则；请选择明确条件、无额外门槛或叙事审核`] : [];
  const parsed = conditionSchema.safeParse(value);
  if (!parsed.success) return [`${label}格式无效：${parsed.error.issues.map((issue) => issue.message).join("；")}`];
  const errors = validateCondition(parsed.data, getRuleCatalog(blueprint), characters(blueprint));
  if (needsCatalog(parsed.data) && blueprint.relationships?.status !== "APPROVED") errors.push("请先审批人物关系与规则底座，再使用结构化状态条件");
  const items = itemConditions(parsed.data);
  if (items.length && blueprint.itemCatalog?.status !== "APPROVED") errors.push("请先审批道具与获取路径，再使用道具条件");
  errors.push(...locationErrors(blueprint, items.map((item) => item.ownerId)));
  return errors.map((error) => `${label}：${error}`);
}
function effectsErrors(blueprint: Blueprint, value: unknown, label: string): string[] {
  const errors = validateEffects(value ?? [], getRuleCatalog(blueprint), characters(blueprint));
  if (Array.isArray(value) && value.length && blueprint.relationships?.status !== "APPROVED") errors.push("请先审批人物关系与规则底座，再使用状态效果");
  const parsed = effectsSchema.safeParse(value ?? []);
  if (parsed.success) {
    const items = parsed.data.filter((effect) => effect.kind === "grantItem" || effect.kind === "transferItem" || effect.kind === "consumeItem");
    if (items.length && blueprint.itemCatalog?.status !== "APPROVED") errors.push("请先审批道具与获取路径，再使用道具效果");
    errors.push(...locationErrors(blueprint, parsed.data.flatMap((effect) => effect.kind === "transferItem" ? [effect.fromId, effect.toId] : effect.kind === "grantItem" || effect.kind === "consumeItem" ? [effect.ownerId] : [])));
  }
  return errors.map((error) => `${label}：${error}`);
}
export function branchRuleErrors(blueprint: Blueprint, plan?: BranchPlan): string[] {
  if (!plan || plan.triggerMode !== "CONDITIONAL") return [];
  return conditionErrors(blueprint, plan.triggerRule, "分支出现条件", true);
}

/** A single projection supplies the late world summary; old values remain until explicit sync. */
export function projectedInitialRuleContent(blueprint: Blueprint): Pick<WorkflowEntity["content"], string> {
  const state = buildInitialRuleState(blueprint);
  const catalog = getRuleCatalog(blueprint);
  return {
    characterAttributes: Object.fromEntries(Object.entries(state.attributes).filter(([id]) => id !== "player")),
    playerAttributes: state.attributes.player ?? {},
    inventory: catalog.items.filter((item) => (state.inventory.player?.[item.id] ?? 0) > 0).map((item) => item.id),
    itemInventory: state.inventory,
    flags: state.flags,
    historicalEvents: catalog.events.filter((event) => state.events[event.id]).map((event) => event.id),
  };
}
function normalized(value: unknown): string {
  if (Array.isArray(value)) return JSON.stringify(value.map(normalized).sort());
  if (value && typeof value === "object") return JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, normalized(entry)])));
  return JSON.stringify(value);
}
export function entityRuleErrors(blueprint: Blueprint, entity: WorkflowEntity): string[] {
  const errors: string[] = [];
  if (entity.kind === "relationships") errors.push(...validateRuleCatalog({ ...(entity.content.ruleCatalog as object ?? {}), items: [] }, characters(blueprint)));
  if (entity.kind === "itemCatalog") {
    errors.push(...validateItemCatalog({ ...blueprint, itemCatalog: entity }));
    const parsed = itemCatalogContentSchema.safeParse(entity.content);
    if (parsed.success && blueprint.relationships?.status !== "APPROVED" && parsed.data.items.some((item) => item.acquisitionPaths.some((path) => path.eventIds.length || path.condition && needsCatalog(path.condition)))) errors.push("获取路径引用结构化规则或事件前，必须先审批人物关系与规则底座");
  }
  if (entity.kind === "ending") errors.push(...conditionErrors(blueprint, entity.content.eligibilityRule, "结局资格条件", true));
  if (entity.kind === "chapter") errors.push(...effectsErrors(blueprint, entity.content.stateEffects, "章节状态效果"));
  if (entity.kind === "criticalBranch") {
    if (entity.content.triggerMode === "CONDITIONAL") errors.push(...conditionErrors(blueprint, entity.content.triggerRule, "分支出现条件", true));
    const planned = blueprint.workflowState.outlinePlans.flatMap((plan) => plan.items).find((item) => item.id === entity.id)?.branchPlan;
    if (planned && entity.content.triggerMode === "CONDITIONAL" && normalized(entity.content.triggerRule ?? null) !== normalized(planned.triggerRule ?? null)) errors.push("分支结构化出现规则必须与已确认清单一致");
    for (const choice of (entity.content.choices ?? []) as Array<Record<string, unknown>>) {
      const label = String(choice.label || "选项");
      if (choice.hidden) errors.push(...conditionErrors(blueprint, choice.visibilityRule, `${label}可见条件`, true));
      errors.push(...conditionErrors(blueprint, choice.unlockRule, `${label}可选条件`, true));
      errors.push(...effectsErrors(blueprint, choice.stateEffects, `${label}状态效果`));
    }
  }
  if (entity.kind === "initialWorldState") {
    const expected = projectedInitialRuleContent(blueprint);
    for (const [key, value] of Object.entries(expected)) if (normalized(entity.content[key]) !== normalized(value)) errors.push(`${key} 与前置规则开局基线不一致，请核对并按前置规则同步初态`);
  }
  return [...new Set(errors)];
}

function leaves(condition: RuleCondition): RuleCondition[] {
  if (condition.kind === "all") return condition.conditions.flatMap(leaves);
  if (condition.kind === "any" || condition.kind === "not") return [];
  return [condition];
}
function narrativeLeaves(condition: RuleCondition): Array<Extract<RuleCondition, { kind: "narrative" }>> {
  if (condition.kind === "all" || condition.kind === "any") return condition.conditions.flatMap(narrativeLeaves);
  if (condition.kind === "not") return narrativeLeaves(condition.condition);
  return condition.kind === "narrative" ? [condition] : [];
}
function ruleEntries(entity: WorkflowEntity): Array<{ condition: unknown; label: string }> {
  if (entity.kind === "itemCatalog") {
    const parsed = itemCatalogContentSchema.safeParse(entity.content);
    return parsed.success ? parsed.data.items.flatMap((item) => item.acquisitionPaths.map((path) => ({ condition: path.condition, label: `${item.name} / ${path.name}获取` }))) : [];
  }
  if (entity.kind === "ending") return [{ condition: entity.content.eligibilityRule, label: "结局资格" }];
  if (entity.kind !== "criticalBranch") return [];
  return [
    ...(entity.content.triggerMode === "CONDITIONAL" ? [{ condition: entity.content.triggerRule, label: "分支出现" }] : []),
    ...((entity.content.choices ?? []) as Array<Record<string, unknown>>).flatMap((choice) => [
      ...(choice.hidden ? [{ condition: choice.visibilityRule, label: `${choice.label}可见` }] : []),
      { condition: choice.unlockRule, label: `${choice.label}可选` },
    ]),
  ];
}
function active(blueprint: Blueprint, entity: WorkflowEntity): boolean {
  const item = blueprint.workflowState.outlinePlans.flatMap((plan) => plan.items).find((candidate) => candidate.id === entity.id);
  return !item || (item.enabled && (item.required || entity.status === "APPROVED"));
}

/** Source declarations support diagnostics, not a claim of global route reachability. */
export function runRuleChecks(blueprint: Blueprint): ReviewIssue[] {
  const issues: ReviewIssue[] = [];
  const add = (severity: ReviewIssue["severity"], category: ReviewIssue["category"], message: string, entityIds: string[], suggestion: string) => issues.push({ id: `rule-${issues.length + 1}`, severity, category, message, entityIds, suggestion });
  const rows = [blueprint.relationships, blueprint.itemCatalog, ...blueprint.endings, ...blueprint.chapters, ...blueprint.criticalBranches, blueprint.initialWorldState].filter((row): row is WorkflowEntity => Boolean(row)).filter((row) => active(blueprint, row));
  const catalog = getRuleCatalog(blueprint);
  const declaredEffects: RuleEffect[] = [];
  for (const row of rows) {
    const direct = effectsSchema.safeParse(row.content.stateEffects ?? []);
    if (direct.success) declaredEffects.push(...direct.data);
    if (row.kind === "criticalBranch") for (const choice of (row.content.choices ?? []) as Array<Record<string, unknown>>) {
      const parsed = effectsSchema.safeParse(choice.stateEffects ?? []); if (parsed.success) declaredEffects.push(...parsed.data);
    }
  }
  for (const row of rows) {
    for (const error of entityRuleErrors(blueprint, row)) add("ERROR", row.kind === "ending" ? "Ending" : row.kind === "criticalBranch" ? "Branch" : "System", `${row.name}：${error}`, [row.id], "修正规则或返回人物与规则阶段补充定义后重新审批。");
    for (const entry of ruleEntries(row)) {
      const parsed = conditionSchema.safeParse(entry.condition); if (!parsed.success) continue;
      for (const leaf of narrativeLeaves(parsed.data)) add("WARNING", row.kind === "ending" ? "Ending" : "Branch", `${row.name} / ${entry.label}含叙事审核条件，代码结果为未知：${leaf.text}`, [row.id], "由作者和 AI 核对；如需确定性门槛，明确映射为事件或 Flag。");
      for (const leaf of leaves(parsed.data)) {
        if (leaf.kind === "item" && ((leaf.op === "gte" || leaf.op === "eq") && leaf.value > 0 || leaf.op === "gt" || leaf.op === "neq" && leaf.value === 0) && !catalog.items.some((item) => item.id === leaf.itemId && (item.initialOwners.length || item.initialLocations?.length)) && !declaredEffects.some((effect) => (effect.kind === "grantItem" || effect.kind === "transferItem") && effect.itemId === leaf.itemId)) add("WARNING", "Branch", `${row.name}使用道具 ${leaf.itemId}，尚未声明初始持有或获得效果`, [row.id], "在前置目录或章节 / 选项效果中补充来源；当前信息不足以证明路线可达。");
        if (leaf.kind === "event" && leaf.occurred && !catalog.events.some((event) => event.id === leaf.eventId && event.initial) && !declaredEffects.some((effect) => effect.kind === "recordEvent" && effect.eventId === leaf.eventId)) add("WARNING", "Branch", `${row.name}需要事件 ${leaf.eventId}，尚未声明发生来源`, [row.id], "在章节 / 选项效果中记录事件；仅写剧情说明不构成结构化路径证据。");
        if (leaf.kind === "flag" && !catalog.flags.some((flag) => flag.key === leaf.key && (leaf.op === "eq" ? flag.initial === leaf.value : flag.initial !== leaf.value)) && !declaredEffects.some((effect) => effect.kind === "setFlag" && effect.key === leaf.key)) add("WARNING", "Branch", `${row.name}依赖 Flag ${leaf.key}，尚未声明其变化来源`, [row.id], "核对初值，并在章节或选项中声明设置效果。");
      }
    }
  }
  for (const item of catalog.items) for (const path of item.acquisitionPaths ?? []) {
    if (path.kind !== "initial" && !itemPathBindings(blueprint, item.id, path.id).length) add("WARNING", "Branch", `道具 ${item.name} / 获取路径 ${path.name}尚未关联章节或分支选项的获得效果`, blueprint.itemCatalog ? [blueprint.itemCatalog.id] : [], "在对应剧情的获得或转交效果中引用此路径；声明路径不能证明其可达。");
  }
  const endings = blueprint.endings.filter((row) => active(blueprint, row));
  for (let i = 0; i < endings.length; i++) for (const other of endings.slice(i + 1)) {
    const ending = endings[i];
    if (!String(ending.content.resolutionPoint ?? "").trim() || ending.content.resolutionPoint !== other.content.resolutionPoint || ending.content.priority !== other.content.priority) continue;
    if (ending.content.eligibilityRule && normalized(ending.content.eligibilityRule) === normalized(other.content.eligibilityRule)) add("ERROR", "Ending", `${ending.name}与${other.name}在相同结算点具有相同资格规则和优先级`, [ending.id, other.id], "指定不同优先级、互斥条件或不同结算点，避免任意选取结局。");
    else add("WARNING", "Ending", `${ending.name}与${other.name}共用结算点和优先级，需核对条件是否互斥`, [ending.id, other.id], "当前未进行全局约束求解；请确认仲裁规则或指定不同优先级。");
  }
  return issues;
}
