import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { emptyContent, entityFields } from "../src/shared/workflow.js";
import type { EntityKind, WorkflowEntity } from "../src/shared/workflow.js";
import { createBlueprint } from "../src/shared/workflowEngine.js";
import type { RuleCatalog, RuleCondition } from "../src/shared/workflowRules.js";
import { InitialRuleSummary, NumberDraftContext, NumberValue, RuleCatalogEditor, RuleConditionEditor, RuleEffectsEditor } from "../src/client/components/RuleEditors.js";
import { StructuredField } from "../src/client/components/WorkflowFieldEditors.js";

function fixture() {
  const blueprint = createBlueprint();
  const entity = (kind: EntityKind, id: string): WorkflowEntity => ({ ...blueprint.storyBible, id, kind, name: id, status: "APPROVED", content: emptyContent(kind) });
  blueprint.characters = [entity("character", "lin")]; blueprint.characters[0].name = "林遥";
  blueprint.workflowState.outlinePlans.find((plan) => plan.stageId === "characters")!.items.push({ id: "lin", name: "林遥", kind: "character", source: "USER", purpose: "调查中的关键人物", required: true, enabled: true, relatedIds: [], userModified: false });
  blueprint.characters[0].content.dynamicAttributes = [{ key: "courage", label: "勇气", min: 0, max: 100, initial: 20 }];
  blueprint.relationships = entity("relationships", "rules");
  const catalog: RuleCatalog = {
    playerAttributes: [{ key: "insight", label: "洞察", min: 0, max: 100, initial: 10 }],
    relationshipMetrics: [{ key: "trust", label: "信任", fromId: "lin", toId: "player", min: 0, max: 100, initial: 30 }],
    items: [{ id: "pass", name: "通行证", description: "档案室入口", unique: true, consumable: true, stackable: false, initialOwners: [{ ownerId: "player", quantity: 1 }] }],
    flags: [{ key: "verified", label: "证据已核实", type: "boolean", initial: false }],
    events: [{ id: "entered", name: "进入档案室", initial: false }],
  };
  blueprint.relationships.content.ruleCatalog = { playerAttributes: catalog.playerAttributes, relationshipMetrics: catalog.relationshipMetrics, flags: catalog.flags, events: catalog.events };
  blueprint.itemCatalog = entity("itemCatalog", "items");
  blueprint.itemCatalog.content.items = catalog.items.map((item) => ({ ...item, purpose: "通过档案室", keyItem: true, worldQuantity: 1, initialLocations: [], characterLinks: [], acquisitionPaths: [] }));
  return { blueprint, catalog, entity };
}
const neverWrite = () => assert.fail("rendering must not mutate authored content");

test("rule foundation exposes labeled definitions and sends item editing to the independent catalog", () => {
  const { blueprint, catalog } = fixture();
  const html = renderToStaticMarkup(createElement(RuleCatalogEditor, { value: catalog, blueprint, scope: "catalog", disabled: false, onChange: neverWrite }));
  for (const text of ["玩家属性", "关系指标", "故事标记", "关键事件", "道具与获取路径", "本阶段仅定义", "各类目录都可留空"]) assert.ok(html.includes(text), text);
  assert.match(html, /<label[^>]*for=/);
  assert.match(html, /<option value="player" selected="">玩家<\/option>/);
  assert.doesNotMatch(html, /直接编辑 JSON|添加关键道具|道具名称/);
});

test("combination rules resolve existing definitions and show only initial-state evaluation", () => {
  const { blueprint } = fixture();
  const value: RuleCondition = { kind: "all", conditions: [
    { kind: "attribute", subjectId: "lin", key: "courage", op: "gte", value: 60 },
    { kind: "item", ownerId: "player", itemId: "pass", op: "gte", value: 1 },
  ] };
  const html = renderToStaticMarkup(createElement(RuleConditionEditor, { label: "结局资格", value, blueprint, scope: "ending", disabled: false, onChange: neverWrite }));
  assert.ok(html.includes("勇气（0–100）"));
  assert.ok(html.includes("通行证"));
  assert.ok(html.includes("FALSE"));
  assert.ok(html.includes("不代表后续路线可达性"));
  assert.doesNotMatch(html, /<textarea/);
});

test("unset conditions stay visibly unset and narrative conditions remain unknown", () => {
  const { blueprint } = fixture();
  const render = (value: RuleCondition | null) => renderToStaticMarkup(createElement(RuleConditionEditor, { label: "条件", value, blueprint, scope: "unset", disabled: false, onChange: neverWrite }));
  assert.match(render(null), /value="" selected="">未配置/);
  assert.match(render(null), /确实没有额外门槛/);
  assert.match(render({ kind: "narrative", text: "林遥已经原谅主角" }), /UNKNOWN/);
  assert.match(render({ kind: "narrative", text: "林遥已经原谅主角" }), /代码不会自动判定成立/);
  assert.match(render({ kind: "item", ownerId: "player", itemId: "removed", op: "gte", value: 1 }), /不可用引用：removed/);
});

test("effects use typed source and target selectors and preserve legacy descriptions elsewhere", () => {
  const { blueprint } = fixture();
  const html = renderToStaticMarkup(createElement(RuleEffectsEditor, { value: [
    { kind: "consumeItem", ownerId: "player", itemId: "pass", quantity: 1 },
    { kind: "recordEvent", eventId: "entered" },
  ], blueprint, scope: "effects", disabled: false, onChange: neverWrite }));
  assert.ok(html.includes("消耗道具")); assert.ok(html.includes("进入档案室"));
  assert.ok(html.includes("按列表顺序发生")); assert.doesNotMatch(html, /<textarea/);
});

test("projected initial values are read-only and explicitly explain replacing existing values", () => {
  const { blueprint } = fixture();
  const html = renderToStaticMarkup(createElement(InitialRuleSummary, { fieldKey: "playerAttributes", value: { oldResource: 88 }, blueprint }));
  assert.ok(html.includes("洞察：10")); assert.ok(html.includes("oldResource"));
  assert.ok(html.includes("替换下方已保存的旧值")); assert.doesNotMatch(html, /<input|<textarea|<select/);
});

test("recovered incomplete numeric text is displayed exactly without coercing the saved value", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map([["chronicle.workflow.number.rule.courage", "-"]]);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem(key: string) { return values.get(key) ?? null; } } });
  try {
    const html = renderToStaticMarkup(createElement(NumberDraftContext.Provider, { value: { scope: "rule", onError: neverWrite } }, createElement(NumberValue, { label: "目标值", value: 60, scope: "courage", disabled: false, onChange: neverWrite })));
    assert.match(html, /value="-"/); assert.equal(values.get("chronicle.workflow.number.rule.courage"), "-");
  } finally { if (previous) Object.defineProperty(globalThis, "localStorage", previous); else Reflect.deleteProperty(globalThis, "localStorage"); }
});

test("nested malformed recovered rules cannot crash the editor and remain available as raw drafts", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const { blueprint, entity } = fixture(); const ending = entity("ending", "ending");
  const field = entityFields.ending.find((field) => field.key === "eligibilityRule")!;
  const journal = "chronicle.workflow.field.ending.eligibilityRule";
  for (const raw of ['{"kind":"all"}', '{"kind":"not","condition":null}', '{"kind":"all","conditions":[null]}']) {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem(key: string) { return key === journal ? raw : null; } } });
    try {
      const html = renderToStaticMarkup(createElement(StructuredField, { entity: ending, field, blueprint, candidates: blueprint.characters, value: null, disabled: false, onChange: neverWrite, onError: neverWrite }));
      assert.ok(html.includes("查看保留的未完成草稿")); assert.match(html, /<textarea[^>]*readOnly=""/);
    } finally { if (previous) Object.defineProperty(globalThis, "localStorage", previous); else Reflect.deleteProperty(globalThis, "localStorage"); }
  }
});
