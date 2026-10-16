import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createBlueprint } from "../src/shared/workflowEngine.js";
import { emptyContent, entityFields } from "../src/shared/workflow.js";
import type { EntityKind, WorkflowEntity } from "../src/shared/workflow.js";
import { itemDefinitionSchema } from "../src/shared/workflowItems.js";
import { CharacterItemSummary, ItemCatalogEditor } from "../src/client/components/ItemCatalogEditor.js";
import { InitialRuleSummary, NumberDraftContext, NumberValue, RuleConditionEditor, RuleEffectsEditor, newRuleCondition } from "../src/client/components/RuleEditors.js";
import { StructuredField, structuredFieldError } from "../src/client/components/WorkflowFieldEditors.js";
const neverWrite = () => assert.fail("Rendering must preserve authored content");
function fixture() {
  const blueprint = createBlueprint();
  const entity = (kind: EntityKind, id: string): WorkflowEntity => ({ ...blueprint.storyBible, id, kind, name: id, status: "APPROVED", content: emptyContent(kind) });
  blueprint.storyBible.status = "APPROVED"; blueprint.storyBible.content.locations = ["旧邮局"];
  blueprint.characters = [entity("character", "lin")]; blueprint.characters[0].name = "林遥";
  blueprint.relationships = entity("relationships", "relationships");
  blueprint.itemCatalog = entity("itemCatalog", "items");
  const item = itemDefinitionSchema.parse({ id: "pass", name: "通行证", description: "旧邮局通行证", purpose: "进入封存档案室", keyItem: true, worldQuantity: 1, unique: true, consumable: false, stackable: false, initialOwners: [], initialLocations: [{ location: "旧邮局", quantity: 1 }], characterLinks: [{ characterId: "lin", role: "creator", notes: "制作通行证" }], acquisitionPaths: [{ id: "path_pass", name: "邮局探索", kind: "explore", source: { kind: "location", location: "旧邮局" }, recipientId: "player", quantity: 1, condition: null, once: true, missable: true, eventIds: [], notes: "" }] });
  blueprint.itemCatalog.content.items = [item];
  return { blueprint, item, entity };
}

test("item records expose inventory and narrative associations separately with unknown acquisition conditions", () => {
  const { blueprint, item } = fixture();
  const before = JSON.stringify(blueprint);
  const html = renderToStaticMarkup(createElement(ItemCatalogEditor, { value: [item], blueprint, disabled: false, scope: "items", onChange: neverWrite }));
  for (const text of ["稳定道具标识：pass", "稳定路径标识：path_pass", "开局分布", "已分配 1 / 世界总量 1", "人物的剧情关联不会自动变成开局持有", "创造者", "获取路径", "邮局探索", "尚未配置", "不保证获取路径实际可达", "后续剧情落实位置（只读）"]) assert.ok(html.includes(text), text);
  assert.match(html, /<label[^>]*for=/);
  for (const label of ["获取方式", "来源类型", "来源地点", "获取接收者", "条件类型", "关联类型"]) assert.ok(html.includes(`aria-label="${label}"`), `Select has an exact accessible name: ${label}`);
  assert.match(html, /<option value="" selected="">未配置/);
  assert.equal(JSON.stringify(blueprint), before);
  assert.doesNotMatch(html, /直接编辑 JSON|<input[^>]*type="number"/);
});

test("blank world quantities remain unknown and invalid allocation totals are explained inline", () => {
  const { blueprint, item } = fixture();
  const unknown = { ...item, worldQuantity: null, unique: false };
  const html = renderToStaticMarkup(createElement(ItemCatalogEditor, { value: [unknown], blueprint, disabled: false, scope: "unknown", onChange: neverWrite }));
  assert.match(html, /世界总量待补全/); assert.match(html, /空白不会自动按零或无限处理/);
  assert.match(html, /input[^>]+value=""/);
  const over = { ...item, initialLocations: [{ location: "旧邮局", quantity: 2 }] };
  const overHtml = renderToStaticMarkup(createElement(ItemCatalogEditor, { value: [over], blueprint, disabled: false, scope: "over", onChange: neverWrite }));
  assert.match(overHtml, /role="alert">已分配 2 \/ 世界总量 1；开局分配超过世界总量/);
});

test("conditions and state effects select the canonical catalog, locations and explicit acquisition path", () => {
  const { blueprint } = fixture();
  const condition = renderToStaticMarkup(createElement(RuleConditionEditor, { label: "地点库存", value: { kind: "item", ownerId: "location:旧邮局", itemId: "pass", op: "gte", value: 1 }, blueprint, disabled: false, scope: "condition", onChange: neverWrite }));
  assert.match(condition, /<option value="location:旧邮局" selected="">地点：旧邮局/);
  assert.match(condition, /通行证/);
  const effects = renderToStaticMarkup(createElement(RuleEffectsEditor, { value: [{ kind: "transferItem", fromId: "location:旧邮局", toId: "player", itemId: "pass", quantity: 1 }], blueprint, disabled: false, scope: "effects", onChange: neverWrite }));
  assert.ok(effects.includes("邮局探索")); assert.ok(effects.includes("旧效果请显式映射"));
  assert.ok(effects.includes("落实的获取路径（必填）"));
});

test("path records derive downstream execution sites without writing forward dependencies", () => {
  const { blueprint, item, entity } = fixture();
  const branch = entity("criticalBranch", "branch"); branch.name = "是否打开柜门";
  branch.content.choices = [{ id: "choice", label: "取走通行证", stateEffects: [{ kind: "transferItem", fromId: "location:旧邮局", toId: "player", itemId: "pass", quantity: 1, acquisitionPathId: "path_pass" }] }];
  blueprint.criticalBranches = [branch];
  const html = renderToStaticMarkup(createElement(ItemCatalogEditor, { value: [item], blueprint, disabled: false, scope: "binding", onChange: neverWrite }));
  assert.ok(html.includes("是否打开柜门")); assert.ok(html.includes("取走通行证")); assert.ok(html.includes("效果 1"));
  assert.deepEqual(blueprint.itemCatalog!.dependencies, []);
});

test("character item references are read-only and appear only for an approved directory", () => {
  const { blueprint } = fixture();
  const render = () => renderToStaticMarkup(createElement(CharacterItemSummary, { blueprint, characterId: "lin" }));
  assert.match(render(), /通行证 · 创造者/); assert.doesNotMatch(render(), /<input|<select|<button/);
  blueprint.itemCatalog!.status = "DRAFT"; assert.equal(render(), "");
  const projected = renderToStaticMarkup(createElement(InitialRuleSummary, { blueprint, fieldKey: "itemInventory", value: {} }));
  assert.ok(projected.includes("地点：旧邮局 / 通行证 × 1")); assert.ok(projected.includes("世界总量：1"));
});

test("recovered incomplete world quantity retains exact raw text while a deliberate blank stays blank", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const rawKey = "chronicle.workflow.number.items.pass.worldQuantity";
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem(key: string) { return key === rawKey ? "-" : null; } } });
  try {
    const html = renderToStaticMarkup(createElement(NumberDraftContext.Provider, { value: { scope: "items", onError: neverWrite } }, createElement(NumberValue, { label: "世界总量", value: 1, scope: "pass.worldQuantity", integer: true, disabled: false, onClear: neverWrite, onChange: neverWrite })));
    assert.match(html, /value="-"/);
    assert.match(html, /aria-label="世界总量"/);
    assert.match(html, /aria-invalid="true"/);
    assert.match(html, /aria-describedby="[^"]+-error"/);
    assert.match(html, /role="alert">请补全整数；原有数值保持不变。/);
    const empty = renderToStaticMarkup(createElement(NumberValue, { label: "世界总量", value: null, scope: "empty", integer: true, disabled: false, onClear: neverWrite, onChange: neverWrite }));
    assert.match(empty, /value=""/);
  } finally { if (previous) Object.defineProperty(globalThis, "localStorage", previous); else Reflect.deleteProperty(globalThis, "localStorage"); }
});

test("malformed nested path recovery is retained as raw text rather than crashing the item editor", () => {
  const { blueprint } = fixture();
  const field = entityFields.itemCatalog.find((field) => field.key === "items")!;
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const raw = '[{"id":"bad","acquisitionPaths":[null]}]';
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem(key: string) { return key === "chronicle.workflow.field.items.items" ? raw : null; } } });
  try {
    const html = renderToStaticMarkup(createElement(StructuredField, { field, entity: blueprint.itemCatalog!, blueprint, candidates: blueprint.characters, value: blueprint.itemCatalog!.content.items, disabled: false, onChange: neverWrite, onError: neverWrite }));
    assert.ok(html.includes("查看保留的未完成草稿")); assert.match(html, /<textarea[^>]*readOnly=""/);
  } finally { if (previous) Object.defineProperty(globalThis, "localStorage", previous); else Reflect.deleteProperty(globalThis, "localStorage"); }
});


test("new combination conditions require author input instead of silently granting an unconditional path", () => {
  const { blueprint } = fixture();
  for (const kind of ["all", "any", "not"]) {
    const condition = newRuleCondition(kind, blueprint);
    assert.ok(condition); assert.doesNotMatch(JSON.stringify(condition), /always/);
    const html = renderToStaticMarkup(createElement(RuleConditionEditor, { label: "获取条件", value: condition, blueprint, disabled: false, scope: `new-${kind}`, onChange: neverWrite }));
    assert.match(html, /请补全当前规则的引用和条件内容/); assert.match(html, /UNKNOWN/);
  }
  assert.deepEqual(newRuleCondition("always", blueprint), { kind: "always" });
});

test("player can be selected as the source when a path gives an item to a character", () => {
  const { blueprint, item } = fixture();
  const transfer = { ...item, acquisitionPaths: item.acquisitionPaths.map((path) => ({ ...path, source: { kind: "character" as const, characterId: "player" }, recipientId: "lin" })) };
  const html = renderToStaticMarkup(createElement(ItemCatalogEditor, { value: [transfer], blueprint, disabled: false, scope: "player-source", onChange: neverWrite }));
  assert.match(html, /<option value="player" selected="">玩家/); assert.doesNotMatch(html, /不可用引用：player/);
});

test("incomplete item schemas explain how to repair the draft without exposing validator internals", () => {
  const field = entityFields.itemCatalog.find((field) => field.key === "items")!;
  const message = structuredFieldError(field, [{ path: ["items", 0, "acquisitionPaths", 0, "condition", "conditions"], message: "Too small: expected array to have >=1 items" }]);
  assert.equal(message, "道具配置尚未完成，请检查获取条件、来源与数量");
  assert.doesNotMatch(message, /acquisitionPaths|conditions|Too small|expected/);
});
