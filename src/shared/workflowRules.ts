import { z } from "zod";
import type { Blueprint, WorkflowEntity } from "./workflow.js";

const id = z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/);
const inventoryOwnerId = z.union([id, z.string().min(10).max(309).startsWith("location:")]);
export function locationOwnerId(location: string): string { return `location:${location}`; }
const label = z.string().min(1).max(300);
const numeric = z.number().finite();
const numericAttributeSchema = z.object({ key: id, label, min: numeric, max: numeric, initial: numeric }).strict();
const flagValueSchema = z.union([z.string().max(5000), numeric, z.boolean()]);
export type RuleOperator = "gt" | "gte" | "lt" | "lte" | "eq" | "neq";
export type RuleCondition =
  | { kind: "always" }
  | { kind: "all" | "any"; conditions: RuleCondition[] }
  | { kind: "not"; condition: RuleCondition }
  | { kind: "attribute"; subjectId: string; key: string; op: RuleOperator; value: number }
  | { kind: "relationship"; fromId: string; toId: string; key: string; op: RuleOperator; value: number }
  | { kind: "item"; ownerId: string; itemId: string; op: RuleOperator; value: number }
  | { kind: "flag"; key: string; op: "eq" | "neq"; value: string | number | boolean }
  | { kind: "event"; eventId: string; occurred: boolean }
  | { kind: "narrative"; text: string };
const op = z.enum(["gt", "gte", "lt", "lte", "eq", "neq"]);
const recursiveConditionSchema: z.ZodType<RuleCondition> = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("always") }).strict(),
  z.object({ kind: z.enum(["all", "any"]), conditions: z.array(recursiveConditionSchema).min(1).max(200) }).strict(),
  z.object({ kind: z.literal("not"), condition: recursiveConditionSchema }).strict(),
  z.object({ kind: z.literal("attribute"), subjectId: id, key: id, op, value: numeric }).strict(),
  z.object({ kind: z.literal("relationship"), fromId: id, toId: id, key: id, op, value: numeric }).strict(),
  z.object({ kind: z.literal("item"), ownerId: inventoryOwnerId, itemId: id, op, value: z.number().int().nonnegative() }).strict(),
  z.object({ kind: z.literal("flag"), key: id, op: z.enum(["eq", "neq"]), value: flagValueSchema }).strict(),
  z.object({ kind: z.literal("event"), eventId: id, occurred: z.boolean() }).strict(),
  z.object({ kind: z.literal("narrative"), text: z.string().min(1).max(5000) }).strict(),
]));
/** Bound the tree before Zod recursively traverses untrusted imports or provider output. */
export const conditionSchema: z.ZodType<RuleCondition> = z.preprocess((value, context) => {
  const pending: Array<{ value: unknown; depth: number }> = [{ value, depth: 1 }];
  let nodes = 0;
  while (pending.length) {
    const current = pending.pop()!;
    if (++nodes > 200 || current.depth > 8) {
      context.addIssue({ code: "custom", message: "规则条件最多 8 层、200 个节点" });
      return z.NEVER;
    }
    if (!current.value || typeof current.value !== "object") continue;
    const row = current.value as Record<string, unknown>;
    if ((row.kind === "all" || row.kind === "any") && Array.isArray(row.conditions)) {
      if (row.conditions.length > 200) { context.addIssue({ code: "custom", message: "规则条件最多 200 个节点" }); return z.NEVER; }
      for (const child of row.conditions) pending.push({ value: child, depth: current.depth + 1 });
    } else if (row.kind === "not") pending.push({ value: row.condition, depth: current.depth + 1 });
  }
  return value;
}, recursiveConditionSchema);

export const itemAcquisitionPathSchema = z.object({
  id, name: z.string().max(300), kind: z.enum(["initial", "explore", "questReward", "purchase", "trade", "gift", "craft"]),
  source: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("world"), description: z.string().max(5000) }).strict(),
    z.object({ kind: z.literal("character"), characterId: id }).strict(),
    z.object({ kind: z.literal("location"), location: z.string().max(300) }).strict(),
    z.object({ kind: z.literal("craft"), description: z.string().max(5000) }).strict(),
  ]),
  recipientId: inventoryOwnerId, quantity: z.number().int().positive(), condition: conditionSchema.nullable(),
  once: z.boolean(), missable: z.boolean(), eventIds: z.array(id).max(500), notes: z.string().max(5000),
}).strict();
export const itemDefinitionSchema = z.object({
  id, name: z.string().max(300), description: z.string().max(5000), purpose: z.string().max(5000), keyItem: z.boolean(),
  unique: z.boolean(), consumable: z.boolean(), stackable: z.boolean(), worldQuantity: z.number().int().nonnegative().nullable(),
  initialOwners: z.array(z.object({ ownerId: id, quantity: z.number().int().positive() }).strict()).max(101),
  initialLocations: z.array(z.object({ location: z.string().max(300), quantity: z.number().int().positive() }).strict()).max(500),
  characterLinks: z.array(z.object({ characterId: id, role: z.enum(["holder", "creator", "questGiver", "related"]), notes: z.string().max(5000) }).strict()).max(1000),
  acquisitionPaths: z.array(itemAcquisitionPathSchema).max(500),
}).strict();
export type ItemDefinition = z.infer<typeof itemDefinitionSchema>;
/** Legacy rule catalogs remain readable only for migration and isolated rule fixtures. */
const compatibleItemSchema = itemDefinitionSchema.partial({ purpose: true, keyItem: true, worldQuantity: true, initialLocations: true, characterLinks: true, acquisitionPaths: true });
export const ruleCatalogSchema = z.object({
  playerAttributes: z.array(numericAttributeSchema).max(100),
  relationshipMetrics: z.array(numericAttributeSchema.extend({ fromId: id, toId: id }).strict()).max(1000),
  items: z.array(compatibleItemSchema).max(500),
  flags: z.array(z.object({ key: id, label, type: z.enum(["boolean", "number", "string"]), initial: flagValueSchema }).strict()).max(500),
  events: z.array(z.object({ id, name: label, initial: z.boolean() }).strict()).max(500),
}).strict();
export type RuleCatalog = z.infer<typeof ruleCatalogSchema>;
export function emptyRuleCatalog(): RuleCatalog { return { playerAttributes: [], relationshipMetrics: [], items: [], flags: [], events: [] }; }

export const effectSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("attributeDelta"), subjectId: id, key: id, delta: numeric }).strict(),
  z.object({ kind: z.literal("relationshipDelta"), fromId: id, toId: id, key: id, delta: numeric }).strict(),
  z.object({ kind: z.enum(["grantItem", "consumeItem"]), ownerId: inventoryOwnerId, itemId: id, quantity: z.number().int().positive(), acquisitionPathId: id.optional() }).strict(),
  z.object({ kind: z.literal("transferItem"), fromId: inventoryOwnerId, toId: inventoryOwnerId, itemId: id, quantity: z.number().int().positive(), acquisitionPathId: id.optional() }).strict(),
  z.object({ kind: z.literal("setFlag"), key: id, value: flagValueSchema }).strict(),
  z.object({ kind: z.literal("recordEvent"), eventId: id }).strict(),
]);
export type RuleEffect = z.infer<typeof effectSchema>;
export const effectsSchema = z.array(effectSchema).max(200);
export interface RuleState {
  attributes: Record<string, Record<string, number>>;
  relationships: Record<string, Record<string, Record<string, number>>>;
  inventory: Record<string, Record<string, number>>;
  flags: Record<string, string | number | boolean>;
  events: Record<string, boolean>;
  consumedItems?: Record<string, number>;
}
export interface RuleEvaluation { status: "TRUE" | "FALSE" | "UNKNOWN"; reasons: string[] }
const ruleStateSchema = z.object({
  attributes: z.record(id, z.record(id, numeric)),
  relationships: z.record(id, z.record(id, z.record(id, numeric))),
  inventory: z.record(inventoryOwnerId, z.record(id, z.number().int().nonnegative())),
  flags: z.record(id, flagValueSchema),
  events: z.record(id, z.boolean()),
  consumedItems: z.record(id, z.number().int().nonnegative()).optional(),
}).strict();
type Character = Pick<WorkflowEntity, "id" | "content">;
type Attribute = z.infer<typeof numericAttributeSchema>;
const issues = (error: z.ZodError): string[] => error.issues.map((issue) => `${issue.path.join(".") || "规则"}: ${issue.message}`);
const own = <T>(record: Record<string, T> | undefined, key: string): T | undefined => record && Object.hasOwn(record, key) ? record[key] : undefined;
function write<T>(record: Record<string, T>, key: string, value: T): void { Object.defineProperty(record, key, { value, writable: true, enumerable: true, configurable: true }); }
function nested<T>(record: Record<string, Record<string, T>>, key: string): Record<string, T> {
  let row = own(record, key); if (!row) { row = {}; write(record, key, row); } return row;
}
function subjectExists(subjectId: string, characters: readonly Character[]): boolean { return subjectId === "player" || characters.some((character) => character.id === subjectId); }
function inventoryOwnerExists(ownerId: string, characters: readonly Character[]): boolean { return ownerId.startsWith("location:") && ownerId.length > 9 || subjectExists(ownerId, characters); }
function characterAttributes(character: Character | undefined): Attribute[] {
  if (!character) return [];
  const parsed = z.array(numericAttributeSchema).max(100).safeParse(character.content.dynamicAttributes ?? []);
  return parsed.success ? parsed.data : [];
}
function attributeFor(subjectId: string, key: string, catalog: RuleCatalog, characters: readonly Character[]): Attribute | undefined {
  return (subjectId === "player" ? catalog.playerAttributes : characterAttributes(characters.find((character) => character.id === subjectId))).find((attribute) => attribute.key === key);
}
function metricFor(fromId: string, toId: string, key: string, catalog: RuleCatalog) {
  return catalog.relationshipMetrics.find((metric) => metric.fromId === fromId && metric.toId === toId && metric.key === key);
}
function duplicateErrors(values: string[], description: string): string[] {
  const seen = new Set<string>(); const errors: string[] = [];
  for (const value of values) { if (seen.has(value)) errors.push(`${description}重复：${value}`); seen.add(value); }
  return errors;
}
export function validateRuleCatalog(input: unknown, characters: readonly Character[]): string[] {
  const parsed = ruleCatalogSchema.safeParse(input); if (!parsed.success) return issues(parsed.error);
  const catalog = parsed.data; const errors: string[] = [];
  const checkAttribute = (attribute: Attribute, scope: string) => {
    if (attribute.min > attribute.max || attribute.initial < attribute.min || attribute.initial > attribute.max) errors.push(`${scope} ${attribute.key} 的初始值必须位于 min / max 范围内`);
  };
  errors.push(...duplicateErrors(catalog.playerAttributes.map((attribute) => attribute.key), "玩家属性"));
  for (const attribute of catalog.playerAttributes) checkAttribute(attribute, "玩家属性");
  for (const character of characters) {
    const attrs = z.array(numericAttributeSchema).max(100).safeParse(character.content.dynamicAttributes ?? []);
    if (!attrs.success) { errors.push(...issues(attrs.error).map((message) => `${character.id} 人物属性：${message}`)); continue; }
    errors.push(...duplicateErrors(attrs.data.map((attribute) => attribute.key), `${character.id} 人物属性`));
    for (const attribute of attrs.data) checkAttribute(attribute, character.id);
  }
  errors.push(...duplicateErrors(catalog.relationshipMetrics.map((metric) => JSON.stringify([metric.fromId, metric.toId, metric.key])), "关系指标"));
  for (const metric of catalog.relationshipMetrics) {
    checkAttribute(metric, "关系指标");
    if (!subjectExists(metric.fromId, characters) || !subjectExists(metric.toId, characters)) errors.push(`关系指标 ${metric.key} 引用了不存在的人物`);
    if (metric.fromId === metric.toId) errors.push(`关系指标 ${metric.key} 的双方不能相同`);
  }
  errors.push(...duplicateErrors(catalog.items.map((item) => item.id), "道具"));
  for (const item of catalog.items) {
    if (!item.name.trim()) errors.push(`道具 ${item.id} 名称待补全`);
    errors.push(...duplicateErrors(item.initialOwners.map((owner) => owner.ownerId), `道具 ${item.id} 初始持有人`));
    const initialTotal = item.initialOwners.reduce((sum, owner) => sum + owner.quantity, 0) + (item.initialLocations ?? []).reduce((sum, location) => sum + location.quantity, 0);
    if (item.unique && initialTotal > 1) errors.push(`唯一道具 ${item.id} 的初始总量不能超过 1`);
    if (item.worldQuantity === null) errors.push(`道具 ${item.id} 世界总量待补全`);
    if (item.worldQuantity !== undefined && item.worldQuantity !== null) {
      if (item.unique && item.worldQuantity !== 1) errors.push(`唯一道具 ${item.id} 的世界总量必须为 1`);
      if (initialTotal > item.worldQuantity) errors.push(`道具 ${item.id} 的初始分配超过世界总量`);
    }
    for (const owner of item.initialOwners) {
      if (!subjectExists(owner.ownerId, characters)) errors.push(`道具 ${item.id} 引用了不存在的持有人 ${owner.ownerId}`);
      if (!item.stackable && owner.quantity > 1) errors.push(`不可堆叠道具 ${item.id} 每个持有人只能拥有 1 件`);
    }
    errors.push(...duplicateErrors((item.initialLocations ?? []).map((location) => location.location), `道具 ${item.id} 初始地点`));
    for (const location of item.initialLocations ?? []) if (!item.stackable && location.quantity > 1) errors.push(`不可堆叠道具 ${item.id} 每个地点只能拥有 1 件`);
  }
  errors.push(...duplicateErrors(catalog.flags.map((flag) => flag.key), "Flag"));
  for (const flag of catalog.flags) if (typeof flag.initial !== flag.type) errors.push(`Flag ${flag.key} 初值类型必须是 ${flag.type}`);
  errors.push(...duplicateErrors(catalog.events.map((event) => event.id), "事件"));
  return errors;
}

type NumericLeaf = Extract<RuleCondition, { kind: "attribute" | "relationship" | "item" }>;
function numericRange(leaf: NumericLeaf, catalog: RuleCatalog, characters: readonly Character[]): { min: number; max: number; integer: boolean } | undefined {
  if (leaf.kind === "item") { const item = catalog.items.find((entry) => entry.id === leaf.itemId); return item ? { min: 0, max: Math.min(item.unique || !item.stackable ? 1 : Infinity, item.worldQuantity ?? Infinity), integer: true } : undefined; }
  const attribute = leaf.kind === "attribute" ? attributeFor(leaf.subjectId, leaf.key, catalog, characters) : metricFor(leaf.fromId, leaf.toId, leaf.key, catalog);
  return attribute ? { min: attribute.min, max: attribute.max, integer: false } : undefined;
}
function leafKey(leaf: NumericLeaf): string {
  return leaf.kind === "attribute" ? JSON.stringify([leaf.kind, leaf.subjectId, leaf.key]) : leaf.kind === "relationship" ? JSON.stringify([leaf.kind, leaf.fromId, leaf.toId, leaf.key]) : JSON.stringify([leaf.kind, leaf.ownerId, leaf.itemId]);
}
function numericContradiction(leaves: NumericLeaf[], catalog: RuleCatalog, characters: readonly Character[]): boolean {
  const range = numericRange(leaves[0], catalog, characters); if (!range) return false;
  let lower = range.min; let upper = range.max; let lowerOpen = false; let upperOpen = false;
  const excluded = new Set<number>();
  for (const leaf of leaves) {
    const { value, op: operator } = leaf;
    if (operator === "gt" || operator === "gte" || operator === "eq") {
      const open = operator === "gt";
      if (value > lower) { lower = value; lowerOpen = open; } else if (value === lower) lowerOpen ||= open;
    }
    if (operator === "lt" || operator === "lte" || operator === "eq") {
      const open = operator === "lt";
      if (value < upper) { upper = value; upperOpen = open; } else if (value === upper) upperOpen ||= open;
    }
    if (operator === "neq") excluded.add(value);
  }
  if (range.integer) { lower = lowerOpen && Number.isInteger(lower) ? lower + 1 : Math.ceil(lower); upper = upperOpen && Number.isInteger(upper) ? upper - 1 : Math.floor(upper); lowerOpen = false; upperOpen = false; }
  if (lower > upper || (lower === upper && (lowerOpen || upperOpen || excluded.has(lower)))) return true;
  if (range.integer && Number.isFinite(upper) && upper - lower + 1 <= excluded.size) {
    for (let number = lower; number <= upper; number++) if (!excluded.has(number)) return false;
    return true;
  }
  return false;
}
function conjunctionLeaves(condition: RuleCondition): RuleCondition[] {
  if (condition.kind === "all") return condition.conditions.flatMap(conjunctionLeaves);
  // An OR or an arbitrary negation cannot safely contribute facts to the surrounding AND.
  return condition.kind === "any" || condition.kind === "not" ? [] : [condition];
}
function contradictionErrors(condition: RuleCondition, catalog: RuleCatalog, characters: readonly Character[]): string[] {
  const errors: string[] = []; const leaves = conjunctionLeaves(condition); const numericGroups = new Map<string, NumericLeaf[]>();
  const values = new Map<string, Array<{ equal: boolean; value: unknown }>>();
  for (const leaf of leaves) {
    if (leaf.kind === "attribute" || leaf.kind === "relationship" || leaf.kind === "item") {
      const key = leafKey(leaf); numericGroups.set(key, [...(numericGroups.get(key) ?? []), leaf]);
    } else if (leaf.kind === "flag" || leaf.kind === "event") {
      const key = leaf.kind === "flag" ? `flag:${leaf.key}` : `event:${leaf.eventId}`;
      values.set(key, [...(values.get(key) ?? []), { equal: leaf.kind === "event" || leaf.op === "eq", value: leaf.kind === "event" ? leaf.occurred : leaf.value }]);
    }
  }
  for (const [key, group] of numericGroups) if (numericContradiction(group, catalog, characters)) errors.push(`条件冲突或阈值不可达：${key}`);
  for (const [key, group] of values) {
    const equals = group.filter((entry) => entry.equal);
    if (equals.some((entry) => entry.value !== equals[0].value) || equals.some((equal) => group.some((entry) => !entry.equal && entry.value === equal.value))) errors.push(`条件冲突：${key}`);
  }
  return errors;
}
export function validateCondition(input: unknown, catalog: RuleCatalog, characters: readonly Character[]): string[] {
  const parsed = conditionSchema.safeParse(input); if (!parsed.success) return issues(parsed.error);
  const errors: string[] = [];
  const visit = (condition: RuleCondition, mustBeTrue = true): void => {
    switch (condition.kind) {
      case "all": for (const child of condition.conditions) visit(child, mustBeTrue); break;
      case "any": for (const child of condition.conditions) visit(child, false); break;
      case "not": visit(condition.condition, false); break;
      case "attribute":
        if (!subjectExists(condition.subjectId, characters)) errors.push(`属性条件引用了不存在的主体 ${condition.subjectId}`);
        if (!attributeFor(condition.subjectId, condition.key, catalog, characters)) errors.push(`主体 ${condition.subjectId} 未定义属性 ${condition.key}`);
        break;
      case "relationship":
        if (!subjectExists(condition.fromId, characters) || !subjectExists(condition.toId, characters)) errors.push("关系条件引用了不存在的主体");
        if (!metricFor(condition.fromId, condition.toId, condition.key, catalog)) errors.push(`未定义关系指标 ${condition.fromId} → ${condition.toId} / ${condition.key}`);
        break;
      case "item":
        if (!inventoryOwnerExists(condition.ownerId, characters)) errors.push(`道具条件引用了不存在的持有人 ${condition.ownerId}`);
        if (!catalog.items.some((item) => item.id === condition.itemId)) errors.push(`未定义道具 ${condition.itemId}`);
        break;
      case "flag": {
        const flag = catalog.flags.find((entry) => entry.key === condition.key);
        if (!flag) errors.push(`未定义 Flag ${condition.key}`); else if (typeof condition.value !== flag.type) errors.push(`Flag ${condition.key} 条件值类型必须是 ${flag.type}`);
        break;
      }
      case "event": if (!catalog.events.some((event) => event.id === condition.eventId)) errors.push(`未定义事件 ${condition.eventId}`); break;
      case "always": case "narrative": break;
    }
    // OR alternatives and negated descendants need not be true; references and types still apply.
    if (mustBeTrue && (condition.kind === "all" || condition.kind === "attribute" || condition.kind === "relationship" || condition.kind === "item")) errors.push(...contradictionErrors(condition, catalog, characters));
  };
  visit(parsed.data);
  return [...new Set(errors)];
}

export function validateEffects(input: unknown, catalog: RuleCatalog, characters: readonly Character[]): string[] {
  const parsed = effectsSchema.safeParse(input); if (!parsed.success) return issues(parsed.error);
  const errors: string[] = [];
  for (const effect of parsed.data) {
    if (effect.kind === "attributeDelta") {
      if (!subjectExists(effect.subjectId, characters) || !attributeFor(effect.subjectId, effect.key, catalog, characters)) errors.push(`主体 ${effect.subjectId} 未定义属性 ${effect.key}`);
    } else if (effect.kind === "relationshipDelta") {
      if (!subjectExists(effect.fromId, characters) || !subjectExists(effect.toId, characters) || !metricFor(effect.fromId, effect.toId, effect.key, catalog)) errors.push(`未定义关系指标 ${effect.fromId} → ${effect.toId} / ${effect.key}`);
    } else if (effect.kind === "setFlag") {
      const flag = catalog.flags.find((entry) => entry.key === effect.key);
      if (!flag) errors.push(`未定义 Flag ${effect.key}`); else if (typeof effect.value !== flag.type) errors.push(`Flag ${effect.key} 效果值类型必须是 ${flag.type}`);
    } else if (effect.kind === "recordEvent") {
      if (!catalog.events.some((event) => event.id === effect.eventId)) errors.push(`未定义事件 ${effect.eventId}`);
    } else {
      const item = catalog.items.find((entry) => entry.id === effect.itemId);
      if (!item) errors.push(`未定义道具 ${effect.itemId}`);
      const owners = effect.kind === "transferItem" ? [effect.fromId, effect.toId] : [effect.ownerId];
      for (const owner of owners) if (!inventoryOwnerExists(owner, characters)) errors.push(`道具效果引用了不存在的主体 ${owner}`);
      if (effect.kind === "consumeItem" && item && !item.consumable) errors.push(`道具 ${item.id} 不可消耗`);
      if (effect.kind === "transferItem" && effect.fromId === effect.toId) errors.push(`道具 ${effect.itemId} 不能转交给同一主体`);
      if (item && (item.unique || !item.stackable) && effect.quantity > 1) errors.push(`道具 ${item.id} 的本次操作数量不能超过 1`);
      if (item?.worldQuantity !== undefined && item.worldQuantity !== null && effect.quantity > item.worldQuantity) errors.push(`道具 ${item.id} 的本次操作数量超过世界总量`);
      if (item?.acquisitionPaths !== undefined && effect.kind !== "consumeItem" && !effect.acquisitionPathId) errors.push(`道具 ${item.id} 的获得 / 转交效果必须关联获取路径`);
      if (effect.acquisitionPathId) {
        const sourceItem = effect.kind === "consumeItem" ? catalog.items.find((entry) => entry.acquisitionPaths?.some((path) => path.id === effect.acquisitionPathId)) : item;
        const path = sourceItem?.acquisitionPaths?.find((entry) => entry.id === effect.acquisitionPathId);
        if (!path) errors.push(`未定义获取路径 ${effect.acquisitionPathId}`);
        else if (effect.kind !== "consumeItem") {
          if (path.kind === "initial") errors.push(`开局路径 ${path.id} 通过初始分配生效，不能作为后续获得效果`);
          if (path.quantity !== effect.quantity) errors.push(`获取路径 ${path.id} 的获取数量与效果不一致`);
          const recipient = effect.kind === "transferItem" ? effect.toId : effect.ownerId;
          if (path.recipientId !== recipient) errors.push(`获取路径 ${path.id} 的接收方与效果不一致`);
          if (path.source.kind === "character" || path.source.kind === "location") {
            const source = path.source.kind === "character" ? path.source.characterId : locationOwnerId(path.source.location);
            if (effect.kind !== "transferItem" || effect.fromId !== source) errors.push(`获取路径 ${path.id} 必须使用从 ${source} 转交的效果`);
          } else if (effect.kind !== "grantItem") errors.push(`获取路径 ${path.id} 的世界 / 制作来源必须使用获得效果`);
        }
      }
    }
  }
  return errors;
}

function compare(actual: number, operator: RuleOperator, value: number): boolean {
  switch (operator) { case "gt": return actual > value; case "gte": return actual >= value; case "lt": return actual < value; case "lte": return actual <= value; case "eq": return actual === value; case "neq": return actual !== value; }
}
export function evaluateCondition(input: RuleCondition, state: RuleState): RuleEvaluation {
  const parsed = conditionSchema.safeParse(input);
  if (!parsed.success) return { status: "UNKNOWN", reasons: issues(parsed.error) };
  const evaluate = (condition: RuleCondition): RuleEvaluation => {
    const known = (value: boolean): RuleEvaluation => ({ status: value ? "TRUE" : "FALSE", reasons: [] });
    switch (condition.kind) {
      case "always": return known(true);
      case "narrative": return { status: "UNKNOWN", reasons: [`语义条件待作者或 AI 审核：${condition.text}`] };
      case "all": case "any": {
        const results = condition.conditions.map(evaluate);
        if (condition.kind === "all" && results.some((result) => result.status === "FALSE")) return known(false);
        if (condition.kind === "any" && results.some((result) => result.status === "TRUE")) return known(true);
        const reasons = results.filter((result) => result.status === "UNKNOWN").flatMap((result) => result.reasons);
        return reasons.length ? { status: "UNKNOWN", reasons } : known(condition.kind === "all");
      }
      case "not": { const result = evaluate(condition.condition); return result.status === "UNKNOWN" ? result : known(result.status === "FALSE"); }
      case "flag": {
        const actual = own(state.flags, condition.key);
        return actual === undefined || typeof actual !== typeof condition.value ? { status: "UNKNOWN", reasons: [`Flag ${condition.key} 缺失或类型不匹配`] } : known(condition.op === "eq" ? actual === condition.value : actual !== condition.value);
      }
      case "event": { const actual = own(state.events, condition.eventId); return actual === undefined ? { status: "UNKNOWN", reasons: [`事件 ${condition.eventId} 状态缺失`] } : known(actual === condition.occurred); }
      default: {
        const actual = condition.kind === "attribute" ? own(own(state.attributes, condition.subjectId), condition.key)
          : condition.kind === "relationship" ? own(own(own(state.relationships, condition.fromId), condition.toId), condition.key)
            : own(own(state.inventory, condition.ownerId), condition.itemId);
        return typeof actual !== "number" || !Number.isFinite(actual) ? { status: "UNKNOWN", reasons: [`${condition.kind} 条件所需状态缺失`] } : known(compare(actual, condition.op, condition.value));
      }
    }
  };
  return evaluate(parsed.data);
}

export type RuleEffectResult = { ok: true; state: RuleState } | { ok: false; errors: string[] };
/** Validate and execute on a private copy; callers never receive a partially applied state. */
export function applyRuleEffects(effects: RuleEffect[], state: RuleState, catalog: RuleCatalog, characters: readonly Character[]): RuleEffectResult {
  const errors = [...validateRuleCatalog(catalog, characters), ...validateEffects(effects, catalog, characters)];
  const parsedState = ruleStateSchema.safeParse(state);
  if (!parsedState.success) errors.push(...issues(parsedState.error).map((message) => `当前状态无效：${message}`));
  if (errors.length) return { ok: false, errors };
  for (const item of catalog.items) {
    const quantities = Object.values(state.inventory).map((inventory) => own(inventory, item.id) ?? 0);
    const total = quantities.reduce((sum, amount) => sum + amount, 0);
    if (item.unique && total > 1) errors.push(`唯一道具 ${item.id} 的当前总量不能超过 1`);
    if (typeof item.worldQuantity === "number" && total + (own(state.consumedItems, item.id) ?? 0) > item.worldQuantity) errors.push(`道具 ${item.id} 的当前持有与已消耗总量超过世界总量`);
    if (!item.stackable && quantities.some((amount) => amount > 1)) errors.push(`不可堆叠道具 ${item.id} 的当前持有量不能超过 1`);
  }
  if (errors.length) return { ok: false, errors };
  const result = structuredClone(state);
  const quantity = (ownerId: string, itemId: string): number => own(own(result.inventory, ownerId), itemId) ?? 0;
  const setQuantity = (ownerId: string, itemId: string, amount: number) => write(nested(result.inventory, ownerId), itemId, amount);
  for (const effect of effects) {
    if (effect.kind === "attributeDelta" || effect.kind === "relationshipDelta") {
      const current = effect.kind === "attributeDelta" ? own(own(result.attributes, effect.subjectId), effect.key) : own(own(own(result.relationships, effect.fromId), effect.toId), effect.key);
      const definition = effect.kind === "attributeDelta" ? attributeFor(effect.subjectId, effect.key, catalog, characters)! : metricFor(effect.fromId, effect.toId, effect.key, catalog)!;
      const value = current === undefined ? NaN : current + effect.delta;
      if (!Number.isFinite(value) || value < definition.min || value > definition.max) return { ok: false, errors: [`属性 ${effect.key} 状态缺失或变更后超出范围`] };
      if (effect.kind === "attributeDelta") write(nested(result.attributes, effect.subjectId), effect.key, value);
      else write(nested(nested(result.relationships, effect.fromId), effect.toId), effect.key, value);
    } else if (effect.kind === "setFlag") write(result.flags, effect.key, effect.value);
    else if (effect.kind === "recordEvent") write(result.events, effect.eventId, true);
    else {
      const item = catalog.items.find((entry) => entry.id === effect.itemId)!;
      const source = effect.kind === "transferItem" ? effect.fromId : effect.ownerId;
      const available = quantity(source, item.id);
      if (!Number.isSafeInteger(available) || available < 0) return { ok: false, errors: [`道具 ${item.id} 的当前数量无效`] };
      if (effect.kind === "consumeItem" || effect.kind === "transferItem") {
        if (available < effect.quantity) return { ok: false, errors: [`主体 ${source} 持有的 ${item.id} 数量不足`] };
        setQuantity(source, item.id, available - effect.quantity);
        if (effect.kind === "consumeItem" && item.worldQuantity !== undefined) {
          result.consumedItems ??= {};
          write(result.consumedItems, item.id, (own(result.consumedItems, item.id) ?? 0) + effect.quantity);
        }
      }
      if (effect.kind === "grantItem" || effect.kind === "transferItem") {
        const target = effect.kind === "transferItem" ? effect.toId : effect.ownerId;
        const amount = quantity(target, item.id) + effect.quantity;
        if (!Number.isSafeInteger(amount) || (!item.stackable && amount > 1)) return { ok: false, errors: [`道具 ${item.id} 的持有数量超过限制`] };
        setQuantity(target, item.id, amount);
        const total = Object.values(result.inventory).reduce((sum, inventory) => sum + (own(inventory, item.id) ?? 0), 0);
        if (item.unique && total > 1) return { ok: false, errors: [`唯一道具 ${item.id} 的总量不能超过 1`] };
        if (typeof item.worldQuantity === "number" && total + (own(result.consumedItems, item.id) ?? 0) > item.worldQuantity) return { ok: false, errors: [`道具 ${item.id} 的持有与已消耗总量超过世界总量`] };
      }
    }
  }
  return { ok: true, state: result };
}

export function conditionReferenceIds(condition: unknown): string[] {
  const parsed = conditionSchema.safeParse(condition); if (!parsed.success) return [];
  const ids: string[] = [];
  const visit = (row: RuleCondition): void => {
    if (row.kind === "all" || row.kind === "any") row.conditions.forEach(visit);
    else if (row.kind === "not") visit(row.condition);
    else if (row.kind === "attribute") ids.push(row.subjectId);
    else if (row.kind === "relationship") ids.push(row.fromId, row.toId);
    else if (row.kind === "item") ids.push(row.ownerId);
  };
  visit(parsed.data); return [...new Set(ids.filter((value) => value !== "player" && !value.startsWith("location:")))];
}
export function effectReferenceIds(effects: unknown): string[] {
  const parsed = effectsSchema.safeParse(effects); if (!parsed.success) return [];
  return [...new Set(parsed.data.flatMap((effect) => effect.kind === "attributeDelta" ? [effect.subjectId] : effect.kind === "relationshipDelta" || effect.kind === "transferItem" ? [effect.fromId, effect.toId] : effect.kind === "grantItem" || effect.kind === "consumeItem" ? [effect.ownerId] : []).filter((value) => value !== "player" && !value.startsWith("location:")))];
}
export function ruleCatalogReferenceIds(input: unknown): string[] {
  const parsed = ruleCatalogSchema.safeParse(input && typeof input === "object" ? { ...input, items: "items" in input ? input.items : [] } : input); if (!parsed.success) return [];
  const catalog = parsed.data;
  return [...new Set([...catalog.relationshipMetrics.flatMap((metric) => [metric.fromId, metric.toId]), ...catalog.items.flatMap((item) => item.initialOwners.map((owner) => owner.ownerId))].filter((value) => value !== "player"))];
}
export function getRuleCatalog(blueprint: Pick<Blueprint, "relationships"> & { itemCatalog?: { content: Record<string, unknown> } | null }): RuleCatalog {
  const base = blueprint.relationships?.content.ruleCatalog;
  const canonical = Object.hasOwn(blueprint, "itemCatalog");
  const items = canonical ? z.array(itemDefinitionSchema).max(500).safeParse(blueprint.itemCatalog?.content.items ?? []).data ?? [] : base && typeof base === "object" && "items" in base ? base.items : [];
  const parsed = ruleCatalogSchema.safeParse({ ...(base && typeof base === "object" ? base : emptyRuleCatalog()), items });
  return parsed.success ? parsed.data : emptyRuleCatalog();
}
/** Approved definitions and the independent item directory establish the canonical baseline. */
export function buildInitialRuleState(blueprint: Pick<Blueprint, "relationships" | "characters"> & Partial<Pick<Blueprint, "workflowState" | "storyBible">> & { itemCatalog?: { content: Record<string, unknown> } | null }): RuleState {
  const state: RuleState = { attributes: {}, relationships: {}, inventory: {}, flags: {}, events: {} };
  const catalog = getRuleCatalog(blueprint);
  const plans = blueprint.workflowState?.outlinePlans.filter((plan) => plan.stageId === "characters");
  const enabled = plans?.some((plan) => plan.items.length) ? new Set(plans.flatMap((plan) => plan.items.filter((item) => item.enabled).map((item) => item.id))) : null;
  const formal = Object.hasOwn(blueprint, "itemCatalog");
  const characters = blueprint.characters.filter((character) => (!formal && !enabled || character.status === "APPROVED") && (!enabled || enabled.has(character.id)));
  for (const attribute of catalog.playerAttributes) write(nested(state.attributes, "player"), attribute.key, attribute.initial);
  for (const character of characters) for (const attribute of characterAttributes(character)) write(nested(state.attributes, character.id), attribute.key, attribute.initial);
  for (const metric of catalog.relationshipMetrics) if (subjectExists(metric.fromId, characters) && subjectExists(metric.toId, characters)) write(nested(nested(state.relationships, metric.fromId), metric.toId), metric.key, metric.initial);
  const declaredLocations = formal && blueprint.storyBible?.status === "APPROVED" ? blueprint.storyBible.content.locations : [];
  const locations = [...new Set([...(Array.isArray(declaredLocations) ? declaredLocations.filter((location): location is string => typeof location === "string") : []), ...catalog.items.flatMap((item) => item.initialLocations?.map((location) => location.location) ?? [])])];
  for (const ownerId of ["player", ...characters.map((character) => character.id), ...locations.map(locationOwnerId)]) {
    for (const item of catalog.items) write(nested(state.inventory, ownerId), item.id, ownerId.startsWith("location:") ? item.initialLocations?.find((location) => locationOwnerId(location.location) === ownerId)?.quantity ?? 0 : item.initialOwners.find((owner) => owner.ownerId === ownerId)?.quantity ?? 0);
  }
  for (const flag of catalog.flags) write(state.flags, flag.key, flag.initial);
  for (const event of catalog.events) write(state.events, event.id, event.initial);
  return state;
}
