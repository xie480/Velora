import assert from "node:assert/strict";
import test from "node:test";
import {
  applyRuleEffects, buildInitialRuleState, conditionReferenceIds, conditionSchema,
  effectReferenceIds, emptyRuleCatalog, evaluateCondition, getRuleCatalog,
  ruleCatalogReferenceIds, ruleCatalogSchema, validateCondition, validateEffects, validateRuleCatalog,
  type RuleCatalog, type RuleCondition, type RuleState,
} from "../src/shared/workflowRules.js";

const characters = [{ id: "lin", content: { dynamicAttributes: [{ key: "courage", label: "勇气", min: 0, max: 100, initial: 50 }] } }, { id: "mei", content: { dynamicAttributes: [] } }];
function catalog(): RuleCatalog {
  return {
    playerAttributes: [{ key: "wisdom", label: "智慧", min: 0, max: 10, initial: 3 }],
    relationshipMetrics: [{ key: "trust", label: "信任", fromId: "lin", toId: "mei", min: -10, max: 10, initial: 0 }],
    items: [{ id: "key", name: "钥匙", description: "档案室钥匙", unique: true, consumable: true, stackable: false, initialOwners: [{ ownerId: "player", quantity: 1 }] }, { id: "coin", name: "金币", description: "", unique: false, consumable: true, stackable: true, initialOwners: [{ ownerId: "lin", quantity: 5 }] }],
    flags: [{ key: "ready", label: "就绪", type: "boolean", initial: false }],
    events: [{ id: "opened", name: "打开档案室", initial: false }],
  };
}
function state(): RuleState {
  return { attributes: { player: { wisdom: 3 }, lin: { courage: 50 } }, relationships: { lin: { mei: { trust: 0 } } }, inventory: { player: { key: 1 }, lin: { coin: 5 } }, flags: { ready: false }, events: { opened: false } };
}
const courage = (op: "gt" | "gte" | "lt" | "lte" | "eq" | "neq", value: number): RuleCondition => ({ kind: "attribute", subjectId: "lin", key: "courage", op, value });

test("rules validate subjects, catalog ranges, typed flags and exact relationship directions", () => {
  assert.deepEqual(validateRuleCatalog(catalog(), characters), []);
  assert.ok(validateCondition({ ...courage("gte", 20), subjectId: "mei" }, catalog(), characters).some((error) => error.includes("courage")));
  assert.ok(validateCondition(courage("gt", 100), catalog(), characters).length);
  assert.deepEqual(validateCondition(courage("gte", 100), catalog(), characters), []);
  assert.ok(validateCondition({ kind: "relationship", fromId: "mei", toId: "lin", key: "trust", op: "gte", value: 1 }, catalog(), characters).length);
  assert.ok(validateCondition({ kind: "flag", key: "ready", op: "eq", value: "false" }, catalog(), characters).length);
  const invalid = catalog(); invalid.playerAttributes[0].initial = 11;
  assert.ok(validateRuleCatalog(invalid, characters).length);
});

test("three-value evaluation preserves strict thresholds, missing values and narrative uncertainty", () => {
  assert.equal(evaluateCondition(courage("gt", 50), state()).status, "FALSE");
  assert.equal(evaluateCondition(courage("gte", 50), state()).status, "TRUE");
  assert.equal(evaluateCondition({ kind: "narrative", text: "真正原谅了对方" }, state()).status, "UNKNOWN");
  assert.equal(evaluateCondition({ kind: "all", conditions: [courage("lt", 50), { kind: "narrative", text: "未知" }] }, state()).status, "FALSE");
  assert.equal(evaluateCondition({ kind: "any", conditions: [courage("gte", 50), { kind: "narrative", text: "未知" }] }, state()).status, "TRUE");
  assert.equal(evaluateCondition({ kind: "not", condition: { kind: "narrative", text: "未知" } }, state()).status, "UNKNOWN");
  assert.equal(evaluateCondition({ ...courage("gte", 1), subjectId: "unknown" }, state()).status, "UNKNOWN");
});

test("all contradictions are proven locally without merging separate any alternatives", () => {
  assert.ok(validateCondition({ kind: "all", conditions: [courage("gte", 80), courage("lte", 40)] }, catalog(), characters).length);
  assert.ok(validateCondition({ kind: "all", conditions: [courage("gt", 50), courage("lte", 50)] }, catalog(), characters).length);
  assert.deepEqual(validateCondition({ kind: "all", conditions: [courage("gte", 50), courage("lte", 50)] }, catalog(), characters), []);
  assert.deepEqual(validateCondition({ kind: "any", conditions: [courage("gte", 80), courage("lte", 40)] }, catalog(), characters), []);
  assert.deepEqual(validateCondition({ kind: "any", conditions: [courage("gt", 100), { kind: "always" }] }, catalog(), characters), []);
  assert.deepEqual(validateCondition({ kind: "all", conditions: [courage("gte", 20), { kind: "any", conditions: [{ kind: "all", conditions: [courage("gte", 80), courage("lte", 40)] }, { kind: "always" }] }] }, catalog(), characters), []);
  assert.deepEqual(validateCondition({ kind: "not", condition: courage("gt", 100) }, catalog(), characters), []);
  assert.deepEqual(validateCondition({ kind: "not", condition: { kind: "all", conditions: [courage("gte", 80), courage("lte", 40)] } }, catalog(), characters), []);
  assert.ok(validateCondition({ kind: "all", conditions: [courage("gte", 80), { kind: "all", conditions: [courage("lte", 40)] }] }, catalog(), characters).length);
  assert.ok(validateCondition({ kind: "all", conditions: [{ kind: "flag", key: "ready", op: "eq", value: true }, { kind: "flag", key: "ready", op: "eq", value: false }] }, catalog(), characters).length);
  assert.ok(validateCondition({ kind: "all", conditions: [{ kind: "event", eventId: "opened", occurred: true }, { kind: "event", eventId: "opened", occurred: false }] }, catalog(), characters).length);
});

test("effect application is atomic, immutable, bounded and enforces ownership and item properties", () => {
  const initial = state();
  const result = applyRuleEffects([{ kind: "attributeDelta", subjectId: "lin", key: "courage", delta: 10 }, { kind: "consumeItem", ownerId: "player", itemId: "key", quantity: 1 }, { kind: "recordEvent", eventId: "opened" }], initial, catalog(), characters);
  assert.equal(result.ok, true);
  if (result.ok) { assert.equal(result.state.attributes.lin.courage, 60); assert.equal(result.state.inventory.player.key, 0); assert.equal(result.state.events.opened, true); }
  assert.deepEqual(initial, state());
  const failed = applyRuleEffects([{ kind: "attributeDelta", subjectId: "lin", key: "courage", delta: 10 }, { kind: "consumeItem", ownerId: "mei", itemId: "key", quantity: 1 }], initial, catalog(), characters);
  assert.equal(failed.ok, false); assert.deepEqual(initial, state());
  assert.equal(applyRuleEffects([{ kind: "attributeDelta", subjectId: "lin", key: "courage", delta: 51 }], initial, catalog(), characters).ok, false);
  assert.equal(applyRuleEffects([{ kind: "grantItem", ownerId: "mei", itemId: "key", quantity: 1 }], initial, catalog(), characters).ok, false);
  const moved = applyRuleEffects([{ kind: "transferItem", fromId: "player", toId: "mei", itemId: "key", quantity: 1 }], initial, catalog(), characters);
  assert.equal(moved.ok, true); if (moved.ok) assert.equal(moved.state.inventory.mei.key, 1);
  const noConsume = catalog(); noConsume.items[0].consumable = false;
  assert.ok(validateEffects([{ kind: "consumeItem", ownerId: "player", itemId: "key", quantity: 1 }], noConsume, characters).length);
  assert.equal(applyRuleEffects([{ kind: "setFlag", key: "ready", value: "true" }], initial, catalog(), characters).ok, false);
  assert.equal(applyRuleEffects([{ kind: "relationshipDelta", fromId: "lin", toId: "mei", key: "trust", delta: 11 }], initial, catalog(), characters).ok, false);
  assert.equal(applyRuleEffects([{ kind: "transferItem", fromId: "mei", toId: "lin", itemId: "key", quantity: 1 }], initial, catalog(), characters).ok, false);
  const noStack = catalog(); noStack.items[1].stackable = false; noStack.items[1].initialOwners = [];
  const emptyCoins = state(); emptyCoins.inventory.lin.coin = 1;
  assert.equal(applyRuleEffects([{ kind: "grantItem", ownerId: "lin", itemId: "coin", quantity: 1 }], emptyCoins, noStack, characters).ok, false);
  const negative = state(); negative.inventory.lin.coin = -1;
  assert.equal(applyRuleEffects([{ kind: "grantItem", ownerId: "lin", itemId: "coin", quantity: 1 }], negative, catalog(), characters).ok, false);
});

test("catalog initial state and references cover subjects without silently using legacy text", () => {
  const blueprint = { relationships: { content: { ruleCatalog: catalog() } }, characters } as Parameters<typeof buildInitialRuleState>[0];
  const initial = buildInitialRuleState(blueprint);
  assert.equal(initial.attributes.lin.courage, 50); assert.equal(initial.inventory.player.key, 1); assert.equal(initial.flags.ready, false);
  assert.deepEqual(getRuleCatalog(blueprint), catalog());
  assert.deepEqual(getRuleCatalog({ relationships: null } as Parameters<typeof getRuleCatalog>[0]), emptyRuleCatalog());
  assert.deepEqual(conditionReferenceIds({ kind: "all", conditions: [courage("gte", 5), { kind: "item", ownerId: "mei", itemId: "key", op: "gte", value: 1 }] }).sort(), ["lin", "mei"]);
  assert.deepEqual(effectReferenceIds([{ kind: "transferItem", fromId: "lin", toId: "mei", itemId: "key", quantity: 1 }]).sort(), ["lin", "mei"]);
  assert.deepEqual(ruleCatalogReferenceIds(catalog()).sort(), ["lin", "mei"]);
});

test("schemas constrain shape, tree depth and total nodes before recursive parsing", () => {
  assert.ok(ruleCatalogSchema.safeParse(catalog()).success);
  assert.equal(conditionSchema.safeParse({ kind: "all", conditions: [] }).success, false);
  let deep: unknown = { kind: "always" };
  for (let index = 0; index < 10; index++) deep = { kind: "not", condition: deep };
  assert.equal(conditionSchema.safeParse(deep).success, false);
  assert.equal(conditionSchema.safeParse({ kind: "all", conditions: Array.from({ length: 201 }, () => ({ kind: "always" })) }).success, false);
  const cyclic: { kind: "not"; condition?: unknown } = { kind: "not" }; cyclic.condition = cyclic;
  assert.equal(conditionSchema.safeParse(cyclic).success, false);
});

test("catalog validity enforces duplicate keys, unique initial quantities and flag types", () => {
  const duplicate = catalog(); duplicate.flags.push({ ...duplicate.flags[0] });
  assert.ok(validateRuleCatalog(duplicate, characters).some((error) => error.includes("重复")));
  const duplicateOwner = catalog(); duplicateOwner.items[0].initialOwners.push({ ownerId: "lin", quantity: 1 });
  assert.ok(validateRuleCatalog(duplicateOwner, characters).some((error) => error.includes("唯一道具")));
  const badFlag = catalog(); badFlag.flags[0].initial = 1;
  assert.ok(validateRuleCatalog(badFlag, characters).some((error) => error.includes("类型")));
  const missingOwner = catalog(); missingOwner.items[0].initialOwners[0].ownerId = "missing";
  assert.ok(validateRuleCatalog(missingOwner, characters).some((error) => error.includes("持有人")));
});

test("initial state excludes disabled characters and does not adopt later world overrides", () => {
  const blueprint = {
    relationships: { content: { ruleCatalog: catalog() } }, characters,
    workflowState: { outlinePlans: [{ stageId: "characters", items: [{ id: "lin", enabled: false }, { id: "mei", enabled: true }] }] },
    initialWorldState: { content: { characterAttributes: { lin: { courage: 99 } }, flags: { ready: true } } },
  } as Parameters<typeof buildInitialRuleState>[0];
  const initial = buildInitialRuleState(blueprint);
  assert.equal(initial.attributes.lin, undefined);
  assert.equal(initial.relationships.lin, undefined);
  assert.equal(initial.inventory.lin, undefined);
  assert.equal(initial.flags.ready, false);
});

test("a formal character plan excludes enabled optional drafts from the canonical baseline", () => {
  const blueprint = {
    relationships: { content: { ruleCatalog: catalog() } },
    characters: characters.map((character) => ({ ...character, status: character.id === "lin" ? "DRAFT" : "APPROVED" })),
    workflowState: { outlinePlans: [{ stageId: "characters", items: [{ id: "lin", enabled: true, required: false }, { id: "mei", enabled: true, required: true }] }] },
  } as Parameters<typeof buildInitialRuleState>[0];
  const initial = buildInitialRuleState(blueprint);
  assert.equal(initial.attributes.lin, undefined);
  assert.equal(initial.inventory.lin, undefined);
  assert.equal(initial.relationships.lin, undefined);
  assert.deepEqual(initial.inventory.mei, { key: 0, coin: 0 });
});
