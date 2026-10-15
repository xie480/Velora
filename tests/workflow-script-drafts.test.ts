import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { entityFields } from "../src/shared/workflow.js";
import { createBlueprint } from "../src/shared/workflowEngine.js";
import { NumberDraftContext, NumberValue, RuleCatalogEditor } from "../src/client/components/RuleEditors.js";
import { FormField, StructuredField, TextEntries } from "../src/client/components/WorkflowFieldEditors.js";
import { ScriptDraftScopeContext } from "../src/client/components/scriptDraftScope.js";
import { emptyRuleCatalog } from "../src/shared/workflowRules.js";

function withStorage(entries: Array<[string, string]>, check: (values: Map<string, string>, reads: string[]) => void) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map(entries);
  const reads: string[] = [];
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem(key: string) { reads.push(key); return values.get(key) ?? null; },
    setItem(key: string, value: string) { values.set(key, value); },
    removeItem(key: string) { values.delete(key); },
  } });
  try { check(values, reads); }
  finally { if (previous) Object.defineProperty(globalThis, "localStorage", previous); else Reflect.deleteProperty(globalThis, "localStorage"); }
}

function render(scriptId: string, child: ReactNode) {
  return renderToStaticMarkup(createElement(ScriptDraftScopeContext.Provider, { value: scriptId }, child));
}
const neverWrite = () => assert.fail("rendering a recovered field must not write authored content");

test("numeric drafts belong to their script even when singleton field identifiers match", () => {
  const key = "chronicle.workflow.number.relationships.ruleCatalog.threshold";
  withStorage([[key, "legacy draft"], [`${key}.script.script-a`, "-"]], (values) => {
    const field = () => createElement(NumberDraftContext.Provider, { value: { scope: "relationships.ruleCatalog", onError: neverWrite } }, createElement(NumberValue, { label: "阈值", value: 60, disabled: false, scope: "threshold", onChange: neverWrite }));
    assert.match(render("script-a", field()), /value="-"/);
    assert.match(render("script-b", field()), /value="60"/);
    assert.equal(values.get(key), "legacy draft", "opening a new script preserves the legacy draft");
    assert.equal(values.get(`${key}.script.script-a`), "-", "opening another script preserves the original incomplete number");
  });
});

test("structured raw JSON from another script cannot replace the current script's editor", () => {
  const blueprint = createBlueprint();
  const entity = { ...blueprint.storyBible, id: "same-system", kind: "gameSystem" as const, content: { configuration: { savedB: true } } };
  const field = entityFields.gameSystem.find((item) => item.key === "configuration")!;
  const key = "chronicle.workflow.field.same-system.configuration";
  withStorage([[key, '{"legacy_content":'], [`${key}.script.script-a`, '{"script_A_private":']], () => {
    const editor = () => createElement(StructuredField, { field, entity, blueprint, candidates: [], value: entity.content.configuration, disabled: false, onChange: neverWrite, onError: neverWrite });
    assert.match(render("script-a", editor()), /script_A_private/);
    const html = render("script-b", editor());
    assert.match(html, /savedB/);
    assert.doesNotMatch(html, /script_A_private|legacy_content/);
  });
});

test("all field storage families use script identity, including list, name, key-value and rule row keys", () => {
  const blueprint = createBlueprint();
  const field = entityFields.gameSystem.find((item) => item.key === "configuration")!;
  const entity = { ...blueprint.storyBible, id: "same-system", kind: "gameSystem" as const, content: { configuration: {} } };
  withStorage([], (_values, reads) => {
    const children = createElement("div", null,
      createElement(TextEntries, { label: "地点", value: [], disabled: false, scope: "story-input.locations", example: "车站", onChange: neverWrite }),
      createElement(FormField, { field: { key: "name", label: "名称", type: "text", required: true }, kind: "character", value: "角色", disabled: false, candidates: [], scope: "same-entity", onChange: neverWrite }),
      createElement(StructuredField, { field, entity, blueprint, candidates: [], value: {}, disabled: false, onChange: neverWrite, onError: neverWrite }),
      createElement(RuleCatalogEditor, { value: emptyRuleCatalog(), blueprint, disabled: false, scope: "relationships.ruleCatalog", onChange: neverWrite }),
    );
    render("script-b", children);
    for (const family of ["list", "name", "field", "keyvalues", "ruleRowKeys"]) {
      const keys = reads.filter((key) => key.startsWith(`chronicle.workflow.${family}.`));
      assert.ok(keys.length > 0, `${family} recovery was exercised`);
      assert.ok(keys.every((key) => key.endsWith(".script.script-b")), `${family} must not read global or foreign drafts: ${keys.join(", ")}`);
    }
  });
});

test("the migrated legacy script retains its pre-library incomplete drafts without consuming them", () => {
  const key = "chronicle.workflow.number.form.legacyNumber";
  withStorage([[key, "-"]], (values) => {
    const html = render("script-legacy", createElement(NumberValue, { label: "旧数值", value: 20, disabled: false, scope: "legacyNumber", onChange: neverWrite }));
    assert.match(html, /value="-"/);
    assert.equal(values.get(key), "-");
  });
});
