import assert from "node:assert/strict";
import test from "node:test";
import { applyRuleEffects, buildInitialRuleState, emptyRuleCatalog, evaluateCondition, getRuleCatalog, ruleCatalogReferenceIds, validateCondition, validateEffects, type RuleCatalog } from "../src/shared/workflowRules.js";
import { itemCatalogContentSchema, itemCatalogReferenceIds, itemPathBindings, validateItemCatalog } from "../src/shared/workflowItems.js";

const item = () => ({ id: "token", name: "通行证", description: "旧馆通行证", purpose: "进入旧馆", keyItem: true, unique: false, consumable: true, stackable: true, worldQuantity: 4, initialOwners: [{ ownerId: "lin", quantity: 1 }], initialLocations: [{ location: "旧馆", quantity: 1 }], characterLinks: [{ characterId: "mei", role: "creator" as const, notes: "制作通行证" }], acquisitionPaths: [{ id: "find-token", name: "探索旧馆", kind: "explore" as const, source: { kind: "location" as const, location: "旧馆" }, recipientId: "player", quantity: 1, condition: { kind: "always" as const }, once: true, missable: false, eventIds: [], notes: "" }] });
function blueprint() {
  return { schemaVersion: 6, relationships: { content: { ruleCatalog: { ...emptyRuleCatalog(), items: [{ ...item(), id: "stale" }] } } }, itemCatalog: { content: { summary: "道具目录", items: [item()] } }, storyBible: { status: "APPROVED", content: { locations: ["旧馆"] } }, characters: [{ id: "lin", status: "APPROVED", content: { dynamicAttributes: [] } }, { id: "mei", status: "APPROVED", content: { dynamicAttributes: [] } }], chapters: [], criticalBranches: [], workflowState: { outlinePlans: [] } };
}

test("independent item catalog overrides the old stage-two catalog including an explicitly empty catalog", () => {
  const bp = blueprint();
  assert.deepEqual(getRuleCatalog(bp as never).items.map((entry) => entry.id), ["token"]);
  bp.itemCatalog.content.items = [];
  assert.deepEqual(getRuleCatalog(bp as never).items, []);
  (bp as Record<string, unknown>).itemCatalog = null;
  assert.deepEqual(getRuleCatalog(bp as never).items, []);
});

test("initial distribution includes locations while narrative character associations do not imply ownership", () => {
  const initial = buildInitialRuleState(blueprint() as never);
  assert.equal(initial.inventory.lin.token, 1);
  assert.equal(initial.inventory["location:旧馆"].token, 1);
  assert.equal(initial.inventory.mei.token, 0);
});

test("world supply is conserved across transfer and consumed quantities cannot be regenerated", () => {
  const bp = blueprint(); const definition = item();
  definition.acquisitionPaths = [{ ...definition.acquisitionPaths[0], source: { kind: "world", description: "剩余通行证" } as never }];
  const catalog = { ...emptyRuleCatalog(), items: [definition] } as RuleCatalog;
  const initial = { attributes: {}, relationships: {}, inventory: { player: { token: 4 } }, flags: {}, events: {} };
  const consume = applyRuleEffects([{ kind: "consumeItem", ownerId: "player", itemId: "token", quantity: 4 }], initial, catalog, bp.characters);
  assert.equal(consume.ok, true);
  if (!consume.ok) return;
  const grant = applyRuleEffects([{ kind: "grantItem", ownerId: "player", itemId: "token", quantity: 1, acquisitionPathId: "find-token" } as never], consume.state, catalog, bp.characters);
  assert.equal(grant.ok, false);
  assert.deepEqual(initial.inventory, { player: { token: 4 } });
});

test("catalog validation distinguishes pending conditions and quantity from an explicit unconditional path", () => {
  const bp = blueprint();
  assert.deepEqual(validateItemCatalog(bp as never), []);
  const pending = bp.itemCatalog.content.items[0];
  (pending as Record<string, unknown>).worldQuantity = null;
  (pending.acquisitionPaths[0] as Record<string, unknown>).condition = null;
  const errors = validateItemCatalog(bp as never).join("；");
  assert.match(errors, /世界总量待补全/); assert.match(errors, /获取条件待补全/);
  assert.equal(itemCatalogContentSchema.safeParse({}).success, true);
  const missing = structuredClone(item()) as Record<string, unknown>; delete missing.worldQuantity;
  assert.equal(itemCatalogContentSchema.safeParse({ items: [missing] }).success, false);
});

test("catalog validates distribution, unique supply, nonstacking, unknown characters and declared locations", () => {
  const bp = blueprint(); const entry = bp.itemCatalog.content.items[0];
  entry.worldQuantity = 1; entry.unique = true;
  assert.match(validateItemCatalog(bp as never).join("；"), /初始分配总量/);
  entry.worldQuantity = 5;
  assert.match(validateItemCatalog(bp as never).join("；"), /世界总量必须为 1/);
  entry.unique = false; entry.stackable = false; entry.initialOwners[0].quantity = 2;
  assert.match(validateItemCatalog(bp as never).join("；"), /不可堆叠/);
  entry.initialLocations[0].location = "不存在"; entry.characterLinks[0].characterId = "missing"; entry.acquisitionPaths[0].recipientId = "missing";
  const errors = validateItemCatalog(bp as never).join("；");
  assert.match(errors, /未定义或未审批.*location:不存在/); assert.match(errors, /关联引用未定义或未审批人物 missing/); assert.match(errors, /接收方未定义或未审批/);
});

test("catalog reuses condition semantics and rejects unknown definitions and repeated path IDs across items", () => {
  const bp = blueprint(); const entry = bp.itemCatalog.content.items[0];
  entry.acquisitionPaths[0].condition = { kind: "item", ownerId: "lin", itemId: "token", op: "gte", value: 1 } as never;
  assert.deepEqual(validateItemCatalog(bp as never), []);
  entry.acquisitionPaths[0].condition = { kind: "narrative", text: "获得了馆主的原谅" } as never;
  assert.deepEqual(validateItemCatalog(bp as never), []);
  assert.equal(evaluateCondition(entry.acquisitionPaths[0].condition, buildInitialRuleState(bp as never)).status, "UNKNOWN");
  entry.acquisitionPaths[0].eventIds.push("unknown-event" as never);
  entry.acquisitionPaths[0].condition = { kind: "attribute", subjectId: "lin", key: "unconfigured", op: "gte", value: 1 } as never;
  bp.itemCatalog.content.items.push({ ...item(), id: "other" });
  const errors = validateItemCatalog(bp as never).join("；");
  assert.match(errors, /未定义事件/); assert.match(errors, /未定义属性/); assert.match(errors, /获取路径 ID 在道具目录中重复/);
});

test("key items require acquisition paths and acquisition quantities cannot exceed world supply", () => {
  const bp = blueprint(); const entry = bp.itemCatalog.content.items[0];
  entry.acquisitionPaths = [];
  assert.match(validateItemCatalog(bp as never).join("；"), /缺少获取路径/);
  entry.acquisitionPaths = item().acquisitionPaths; entry.acquisitionPaths[0].quantity = 5;
  assert.match(validateItemCatalog(bp as never).join("；"), /获取数量超过世界总量/);
});

test("locations are inventory owners but cannot become attribute subjects or dependency entity IDs", () => {
  const bp = blueprint(); const catalog = getRuleCatalog(bp as never);
  const condition = { kind: "item", ownerId: "location:旧馆", itemId: "token", op: "gte", value: 1 };
  assert.deepEqual(validateCondition(condition, catalog, bp.characters), []);
  assert.ok(validateCondition({ kind: "attribute", subjectId: "location:旧馆", key: "courage", op: "gte", value: 1 }, catalog, bp.characters).length);
  assert.deepEqual(itemCatalogReferenceIds(bp.itemCatalog.content).sort(), ["lin", "mei"]);
  const base = { ...emptyRuleCatalog(), relationshipMetrics: [{ fromId: "lin", toId: "mei", key: "trust", label: "信任", min: 0, max: 10, initial: 0 }] };
  const { items: omitted, ...withoutItems } = base;
  assert.deepEqual(ruleCatalogReferenceIds(withoutItems).sort(), ["lin", "mei"]);
});

test("initial paths are checked against allocation and cannot overclaim one recipient across multiple paths", () => {
  const bp = blueprint(); const entry = bp.itemCatalog.content.items[0];
  entry.acquisitionPaths = [{ ...item().acquisitionPaths[0], id: "initial-lin", kind: "initial" as never, recipientId: "lin" }];
  assert.deepEqual(validateItemCatalog(bp as never), []);
  entry.acquisitionPaths.push({ ...entry.acquisitionPaths[0], id: "initial-lin-again" });
  assert.match(validateItemCatalog(bp as never).join("；"), /开局路径.*初始分配/);
});

test("locations in acquisition conditions must exist in the approved world definition", () => {
  const bp = blueprint(); bp.itemCatalog.content.items[0].acquisitionPaths[0].condition = { kind: "item", ownerId: "location:遗失地点", itemId: "token", op: "gte", value: 1 } as never;
  assert.match(validateItemCatalog(bp as never).join("；"), /遗失地点/);
});

test("path matching validates item, source, recipient and quantity while consume costs may reference another item path", () => {
  const bp = blueprint(); const catalog = getRuleCatalog(bp as never);
  const valid = { kind: "transferItem" as const, fromId: "location:旧馆", toId: "player", itemId: "token", quantity: 1, acquisitionPathId: "find-token" };
  assert.deepEqual(validateEffects([valid], catalog, bp.characters), []);
  assert.ok(validateEffects([{ ...valid, fromId: "lin" }], catalog, bp.characters).length);
  assert.ok(validateEffects([{ ...valid, toId: "mei" }], catalog, bp.characters).length);
  assert.ok(validateEffects([{ ...valid, quantity: 2 }], catalog, bp.characters).length);
  assert.ok(validateEffects([{ kind: "grantItem", ownerId: "player", itemId: "token", quantity: 1, acquisitionPathId: "find-token" }], catalog, bp.characters).length);
  assert.ok(validateEffects([{ kind: "grantItem", ownerId: "player", itemId: "token", quantity: 1 }], catalog, bp.characters).length);
  catalog.items.push({ ...item(), id: "coin", acquisitionPaths: [] });
  assert.deepEqual(validateEffects([{ kind: "consumeItem", ownerId: "player", itemId: "coin", quantity: 1, acquisitionPathId: "find-token" }], catalog, bp.characters), []);
  assert.ok(validateEffects([{ ...valid, itemId: "coin" }], catalog, bp.characters).length);
});

test("path bindings derive chapter and choice acquisition effects while excluding costs and disabled entities", () => {
  const bp = blueprint();
  (bp.chapters as unknown[]) = [{ id: "chapter-1", name: "发现通行证", kind: "chapter", content: { stateEffects: [{ kind: "transferItem", fromId: "location:旧馆", toId: "player", itemId: "token", quantity: 1, acquisitionPathId: "find-token" }] } }];
  (bp.criticalBranches as unknown[]) = [{ id: "branch-1", name: "探索", kind: "criticalBranch", parentId: "chapter-1", content: { choices: [{ id: "search", label: "寻找", stateEffects: [{ kind: "consumeItem", ownerId: "player", itemId: "token", quantity: 1, acquisitionPathId: "find-token" }, { kind: "transferItem", fromId: "location:旧馆", toId: "player", itemId: "token", quantity: 1, acquisitionPathId: "find-token" }] }] } }];
  assert.deepEqual(itemPathBindings(bp as never, "token", "find-token"), [{ entityId: "chapter-1", entityName: "发现通行证", chapterId: "chapter-1", effectIndex: 0 }, { entityId: "branch-1", entityName: "探索", chapterId: "chapter-1", choiceId: "search", choiceLabel: "寻找", effectIndex: 1 }]);
  (bp.workflowState.outlinePlans as unknown[]) = [{ items: [{ id: "branch-1", enabled: false }] }];
  assert.equal(itemPathBindings(bp as never, "token", "find-token").length, 1);
});

test("player may be an explicit transfer source and transfer preserves world inventory", () => {
  const bp = blueprint(); const entry = bp.itemCatalog.content.items[0];
  entry.initialOwners = [{ ownerId: "player", quantity: 1 }]; entry.initialLocations = [];
  entry.acquisitionPaths[0] = { ...entry.acquisitionPaths[0], kind: "gift" as never, source: { kind: "character", characterId: "player" } as never, recipientId: "lin" };
  assert.deepEqual(validateItemCatalog(bp as never), []);
  const initial = buildInitialRuleState(bp as never);
  const transfer = applyRuleEffects([{ kind: "transferItem", fromId: "player", toId: "lin", itemId: "token", quantity: 1, acquisitionPathId: "find-token" }], initial, getRuleCatalog(bp as never), bp.characters);
  assert.equal(transfer.ok, true);
  if (transfer.ok) { assert.equal(transfer.state.inventory.player.token, 0); assert.equal(transfer.state.inventory.lin.token, 1); }
  assert.equal(initial.inventory.player.token, 1);
});

test("approved world locations with no allocation have a known zero inventory in the canonical baseline", () => {
  const bp = blueprint(); bp.storyBible.content.locations.push("仓库");
  const initial = buildInitialRuleState(bp as never);
  assert.equal(evaluateCondition({ kind: "item", ownerId: "location:仓库", itemId: "token", op: "gte", value: 1 }, initial).status, "FALSE");
  assert.equal(evaluateCondition({ kind: "item", ownerId: "location:仓库", itemId: "token", op: "eq", value: 0 }, initial).status, "TRUE");
  assert.equal(initial.inventory["location:仓库"].token, 0);
});

test("unadopted optional branch drafts are not evidence that an acquisition path has been implemented", () => {
  const bp = blueprint();
  (bp.criticalBranches as unknown[]) = [{ id: "optional-branch", name: "备选探索", kind: "criticalBranch", status: "DRAFT", parentId: "chapter-1", content: { choices: [{ id: "take", label: "获得通行证", stateEffects: [{ kind: "transferItem", fromId: "location:旧馆", toId: "player", itemId: "token", quantity: 1, acquisitionPathId: "find-token" }] }] } }];
  (bp.workflowState.outlinePlans as unknown[]) = [{ items: [{ id: "optional-branch", enabled: true, required: false }] }];
  assert.deepEqual(itemPathBindings(bp as never, "token", "find-token"), []);
  (bp.criticalBranches[0] as Record<string, unknown>).status = "APPROVED";
  assert.equal(itemPathBindings(bp as never, "token", "find-token").length, 1);
});
