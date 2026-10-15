import { z } from "zod";
import type { Blueprint } from "./workflow.js";
import { conditionReferenceIds, effectsSchema, getRuleCatalog, itemDefinitionSchema, locationOwnerId, validateCondition, type RuleCondition } from "./workflowRules.js";
export { itemDefinitionSchema, itemAcquisitionPathSchema, getRuleCatalog, locationOwnerId } from "./workflowRules.js";
export type { ItemDefinition } from "./workflowRules.js";

export const itemCatalogContentSchema = z.object({ summary: z.string().max(20000).default(""), items: z.array(itemDefinitionSchema).max(500).default([]) }).strict();
export type ItemCatalogContent = z.infer<typeof itemCatalogContentSchema>;

function approvedCharacters(blueprint: Blueprint) {
  const plans = blueprint.workflowState.outlinePlans.filter((plan) => plan.stageId === "characters");
  const enabled = new Set(plans.flatMap((plan) => plan.items.filter((item) => item.enabled).map((item) => item.id)));
  return blueprint.characters.filter((character) => character.status === "APPROVED" && (!plans.some((plan) => plan.items.length) || enabled.has(character.id)));
}
/** Validates static declarations; this does not simulate a route or prove reachability. */
export function validateItemCatalog(blueprint: Blueprint): string[] {
  const raw = (blueprint as Blueprint & { itemCatalog?: { content: unknown } | null }).itemCatalog?.content;
  const parsed = itemCatalogContentSchema.safeParse(raw);
  if (!parsed.success) return parsed.error.issues.map((issue) => `道具目录 ${issue.path.join(".")}: ${issue.message}`);
  const errors: string[] = []; const catalog = getRuleCatalog(blueprint); const characters = approvedCharacters(blueprint);
  const characterIds = new Set(characters.map((character) => character.id));
  const locations = new Set(blueprint.storyBible.status === "APPROVED" ? blueprint.storyBible.content.locations as string[] ?? [] : []);
  const ownerExists = (ownerId: string) => ownerId === "player" || characterIds.has(ownerId) || ownerId.startsWith("location:") && locations.has(ownerId.slice(9));
  const itemIds = new Set<string>(); const pathIds = new Set<string>();
  for (const item of parsed.data.items) {
    const prefix = `道具 ${item.name || item.id}`;
    if (itemIds.has(item.id)) errors.push(`道具 ID 重复：${item.id}`); itemIds.add(item.id);
    if (!item.name.trim()) errors.push(`${prefix} 名称待补全`);
    if (!item.description.trim()) errors.push(`${prefix} 描述待补全`);
    if (!item.purpose.trim()) errors.push(`${prefix} 剧情用途待补全`);
    if (item.worldQuantity === null) errors.push(`${prefix} 世界总量待补全`);
    if (item.unique && item.worldQuantity !== null && item.worldQuantity !== 1) errors.push(`唯一${prefix} 世界总量必须为 1`);
    const allocations = [...item.initialOwners.map((owner) => ({ ownerId: owner.ownerId, quantity: owner.quantity })), ...item.initialLocations.map((location) => ({ ownerId: locationOwnerId(location.location), quantity: location.quantity }))];
    const total = allocations.reduce((sum, allocation) => sum + allocation.quantity, 0);
    if (item.worldQuantity !== null && total > item.worldQuantity) errors.push(`${prefix} 初始分配总量 ${total} 超过世界总量 ${item.worldQuantity}`);
    if (item.unique && total > 1) errors.push(`唯一${prefix} 初始分配总量不能超过 1`);
    const owners = new Set<string>();
    for (const owner of allocations) {
      if (owners.has(owner.ownerId)) errors.push(`${prefix} 初始分配位置重复：${owner.ownerId}`); owners.add(owner.ownerId);
      if (!ownerExists(owner.ownerId)) errors.push(`${prefix} 初始分配引用未定义或未审批的人物 / 地点 ${owner.ownerId}`);
      if (!item.stackable && owner.quantity > 1) errors.push(`${prefix} 不可堆叠，每处初始分配不能超过 1`);
    }
    const links = new Set<string>();
    for (const link of item.characterLinks) {
      if (!characterIds.has(link.characterId)) errors.push(`${prefix} 人物关联引用未定义或未审批人物 ${link.characterId}`);
      const key = `${link.characterId}:${link.role}`;
      if (links.has(key)) errors.push(`${prefix} 人物关联重复：${key}`); links.add(key);
    }
    if (item.keyItem && !item.acquisitionPaths.length) errors.push(`关键${prefix} 缺少获取路径`);
    const initialPathTotals = new Map<string, number>();
    for (const path of item.acquisitionPaths) {
      const label = `${prefix} / 获取路径 ${path.name || path.id}`;
      if (pathIds.has(path.id)) errors.push(`获取路径 ID 在道具目录中重复：${path.id}`); pathIds.add(path.id);
      if (!path.name.trim()) errors.push(`${label} 名称待补全`);
      if (!ownerExists(path.recipientId)) errors.push(`${label} 接收方未定义或未审批：${path.recipientId}`);
      if (path.source.kind === "character" && path.source.characterId !== "player" && !characterIds.has(path.source.characterId)) errors.push(`${label} 来源人物未定义或未审批：${path.source.characterId}`);
      if (path.source.kind === "location" && !locations.has(path.source.location)) errors.push(`${label} 来源地点未定义或未审批：${path.source.location}`);
      if ((path.source.kind === "world" || path.source.kind === "craft") && !path.source.description.trim()) errors.push(`${label} 来源说明待补全`);
      if (item.worldQuantity !== null && path.quantity > item.worldQuantity) errors.push(`${label} 获取数量超过世界总量`);
      if (!item.stackable && path.quantity > 1) errors.push(`${label} 不可堆叠道具每次获取不能超过 1`);
      if (path.kind === "craft" && path.source.kind !== "craft") errors.push(`${label} 制作路径的来源必须为制作`);
      if (path.kind !== "initial" && (path.source.kind === "character" && path.source.characterId === path.recipientId || path.source.kind === "location" && locationOwnerId(path.source.location) === path.recipientId)) errors.push(`${label} 来源和接收方不能相同`);
      if (path.condition === null) errors.push(`${label} 获取条件待补全；无门槛需显式选择 always`);
      else {
        errors.push(...validateCondition(path.condition, catalog, characters).map((error) => `${label}：${error}`));
        const checkLocation = (condition: RuleCondition): void => {
          if (condition.kind === "all" || condition.kind === "any") condition.conditions.forEach(checkLocation);
          else if (condition.kind === "not") checkLocation(condition.condition);
          else if (condition.kind === "item" && condition.ownerId.startsWith("location:") && !locations.has(condition.ownerId.slice(9))) errors.push(`${label} 获取条件引用未定义或未审批地点 ${condition.ownerId.slice(9)}`);
        };
        checkLocation(path.condition);
      }
      const events = new Set<string>();
      for (const eventId of path.eventIds) {
        if (!catalog.events.some((event) => event.id === eventId)) errors.push(`${label} 引用了未定义事件 ${eventId}`);
        if (events.has(eventId)) errors.push(`${label} 关联事件重复：${eventId}`); events.add(eventId);
      }
      if (path.kind === "initial") {
        const allocated = allocations.find((allocation) => allocation.ownerId === path.recipientId)?.quantity ?? 0;
        if (path.quantity > allocated) errors.push(`${label} 开局获取数量超过该接收方的初始分配`);
        initialPathTotals.set(path.recipientId, (initialPathTotals.get(path.recipientId) ?? 0) + path.quantity);
      }
    }
    for (const [recipient, quantity] of initialPathTotals) if (quantity > (allocations.find((allocation) => allocation.ownerId === recipient)?.quantity ?? 0)) errors.push(`${prefix} 的开局路径合计数量超过 ${recipient} 的初始分配`);
  }
  return [...new Set(errors)];
}

/** Only workflow character entity IDs participate in entity dependency graphs. */
export function itemCatalogReferenceIds(content: unknown): string[] {
  const parsed = itemCatalogContentSchema.safeParse(content); if (!parsed.success) return [];
  const refs = parsed.data.items.flatMap((item) => [
    ...item.initialOwners.map((owner) => owner.ownerId), ...item.characterLinks.map((link) => link.characterId),
    ...item.acquisitionPaths.flatMap((path) => [path.recipientId, ...(path.source.kind === "character" ? [path.source.characterId] : []), ...conditionReferenceIds(path.condition)]),
  ]);
  return [...new Set(refs.filter((ref) => ref !== "player" && !ref.startsWith("location:")))];
}

export interface ItemPathBinding { entityId: string; entityName: string; chapterId?: string; choiceId?: string; choiceLabel?: string; effectIndex: number }
/** Bindings are derived from downstream effects so the directory never references future entities. */
export function itemPathBindings(blueprint: Blueprint, itemId: string, pathId: string): ItemPathBinding[] {
  const bindings: ItemPathBinding[] = [];
  const collect = (entity: Blueprint["chapters"][number], effects: unknown, choice?: Record<string, unknown>) => {
    const parsed = effectsSchema.safeParse(effects ?? []); if (!parsed.success) return;
    parsed.data.forEach((effect, effectIndex) => {
      if ((effect.kind === "grantItem" || effect.kind === "transferItem") && effect.itemId === itemId && effect.acquisitionPathId === pathId) bindings.push({ entityId: entity.id, entityName: entity.name, ...(entity.kind === "chapter" ? { chapterId: entity.id } : entity.parentId ? { chapterId: entity.parentId } : {}), ...(choice ? { choiceId: String(choice.id), choiceLabel: String(choice.label) } : {}), effectIndex });
    });
  };
  const plans = blueprint.workflowState.outlinePlans;
  for (const entity of [...blueprint.chapters, ...blueprint.criticalBranches]) {
    const plan = plans.flatMap((row) => row.items).find((row) => row.id === entity.id);
    if (plan && (!plan.enabled || !plan.required && entity.status !== "APPROVED")) continue;
    collect(entity, entity.content.stateEffects);
    if (entity.kind === "criticalBranch") for (const choice of entity.content.choices as Array<Record<string, unknown>> ?? []) collect(entity, choice.stateEffects, choice);
  }
  return bindings;
}
