import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FormField } from "../src/client/components/WorkflowFieldEditors.js";
import { BranchPlanEditor } from "../src/client/components/BranchPlanEditor.js";
import type { BranchPlan } from "../src/shared/workflow.js";

test("分支触发类型使用受限选择而非自由文字，未填旧草稿不默认必定触发", () => {
  const html = renderToStaticMarkup(createElement(FormField, {
    field: { key: "triggerMode", label: "触发类型", type: "text", required: true },
    kind: "criticalBranch", value: "", disabled: false, candidates: [], scope: "branch-test",
    onChange() { assert.fail("render must not change author drafts"); },
  }));
  assert.match(html, /<select[^>]*id="field-branch-test-triggerMode"/);
  assert.match(html, /value="ALWAYS"/);
  assert.match(html, /value="CONDITIONAL"/);
  assert.match(html, /value="" selected=""/);
});

const planned: BranchPlan = { triggerMode: "CONDITIONAL", triggerTiming: "在书店找到旧书后", triggerConditions: ["已检查书页痕迹"], options: [{ id: "ask", label: "询问周叔", description: "获得记忆中的线索" }, { id: "inspect", label: "核查书页痕迹", description: "获得待核实的方向" }] };
function renderPlan(value?: BranchPlan) {
  return renderToStaticMarkup(createElement(BranchPlanEditor, { value, scope: "branch-test", disabled: false, enabled: true, onChange() { assert.fail("render must preserve author content"); } }));
}
test("分支清单在详情生成前显示具体选项和触发条件，文本控件有可访问标签", () => {
  const html = renderPlan(planned);
  assert.match(html, /询问周叔/);
  assert.match(html, /核查书页痕迹/);
  assert.match(html, /已检查书页痕迹/);
  assert.match(html, /在书店找到旧书后/);
  assert.match(html, /<label[^>]*for="branch-test-ask-label"/);
  assert.match(html, /id="branch-test-ask-label"[^>]*aria-required="true"/);
  assert.doesNotMatch(html, /确认清单前请补全/);
});
test("必定触发不显示仍被保留的条件草稿，旧清单明确提示补全", () => {
  const html = renderPlan({ ...planned, triggerMode: "ALWAYS" });
  assert.doesNotMatch(html, /已检查书页痕迹/);
  assert.match(html, /不附加额外条件/);
  assert.deepEqual(planned.triggerConditions, ["已检查书页痕迹"]);
  assert.match(renderPlan(), /确认清单前请补全/);
});
