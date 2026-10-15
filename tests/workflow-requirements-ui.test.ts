import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { applyWorkflowCommand, createBlueprint } from "../src/shared/workflowEngine.js";
import { RequirementEvidenceEditor, RequirementCoverageSummary } from "../src/client/components/RequirementEvidenceEditor.js";
import { getStoryRequirements } from "../src/shared/workflowQuality.js";

test("章节证据表单展示当前要求、保留过期依据并提供有标签的编辑框", () => {
  const blueprint = applyWorkflowCommand(createBlueprint(), { type: "configureChapters", counts: [1] });
  blueprint.storyBible.content.requiredContent = ["找回红钥匙"];
  const chapter = blueprint.chapters[0];
  chapter.content.requirementEvidence = [{ requirementId: "req-old", requirementText: "旧要求", evidence: "旧依据保留待核对" }];
  const html = renderToStaticMarkup(createElement(RequirementEvidenceEditor, { blueprint, entity: chapter, disabled: false, onChange: () => assert.fail("render must not change content") }));
  assert.match(html, /找回红钥匙/);
  assert.match(html, /旧依据保留待核对/);
  assert.match(html, /移除过期依据/);
  assert.match(html, /<label[^>]*for=/);
  assert.match(html, /maxLength="5000"/);
});

test("总检覆盖面板不把未审批依据当作完成", () => {
  const blueprint = applyWorkflowCommand(createBlueprint(), { type: "configureChapters", counts: [1] });
  blueprint.storyBible.content.requiredContent = ["找回红钥匙"];
  const requirement = getStoryRequirements(blueprint)[0];
  blueprint.chapters[0].content.requirementEvidence = [{ requirementId: requirement.id, requirementText: requirement.text, evidence: "本章发生找回事件" }];
  const pending = renderToStaticMarkup(createElement(RequirementCoverageSummary, { blueprint }));
  assert.match(pending, /已记录审批依据 0 \/ 1/);
  blueprint.chapters[0].status = "APPROVED";
  const approved = renderToStaticMarkup(createElement(RequirementCoverageSummary, { blueprint }));
  assert.match(approved, /已记录审批依据 1 \/ 1/);
  assert.match(approved, /仍需审核依据是否充分/);
});

test("规范等价的Unicode要求快照不会在界面被误判为过期", () => {
  const blueprint = applyWorkflowCommand(createBlueprint(), { type: "configureChapters", counts: [1] });
  blueprint.storyBible.content.requiredContent = ["café"];
  const requirement = getStoryRequirements(blueprint)[0];
  const chapter = blueprint.chapters[0];
  chapter.content.requirementEvidence = [{ requirementId: requirement.id, requirementText: "café".normalize("NFD"), evidence: "在咖啡馆找到钥匙" }];
  const html = renderToStaticMarkup(createElement(RequirementEvidenceEditor, { blueprint, entity: chapter, disabled: false, onChange: () => {} }));
  assert.match(html, /在咖啡馆找到钥匙/);
  assert.doesNotMatch(html, /移除过期依据/);
});

test("长要求保留可展开原文，默认摘要不会占满整个检查页面", () => {
  const blueprint = createBlueprint();
  const original = "LongRequirement".repeat(200);
  blueprint.storyBible.content.forbiddenChanges = [original];
  const html = renderToStaticMarkup(createElement(RequirementCoverageSummary, { blueprint }));
  assert.match(html, /查看完整要求/);
  assert.ok(html.includes(`<p>${original}</p>`));
  assert.ok(html.includes(`<strong>禁止违背的设定：${original.slice(0, 160)}…</strong>`));
});
