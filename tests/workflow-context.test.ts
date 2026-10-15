import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { allEntities, allowedReferenceEntities, blueprintForExchange, canReferenceEntity, emptyContent, previewImport } from "../src/shared/workflow.js";
import type { Blueprint, WorkflowEntity } from "../src/shared/workflow.js";
import { applyWorkflowCommand, createBlueprint, getGenerationTarget } from "../src/shared/workflowEngine.js";
import { getFormFillTarget } from "../src/shared/workflowFormAI.js";
import { DEFAULT_WORKFLOW_INPUT_TOKEN_BUDGET, MAX_WORKFLOW_PROMPT_BYTES, evaluateWorkflowPromptBudget, fullEntityContext, outlineContext, referenceContext, safeWorkflowValidationIssues } from "../src/shared/workflowContext.js";

function contextFixture() {
  const blueprint = applyWorkflowCommand(createBlueprint(), { type: "configureChapters", counts: [3] });
  blueprint.storyBible.status = "APPROVED";
  blueprint.storyBible.content.immutableFacts = ["必须完整保留：" + "不可丢失的世界规则".repeat(80)];
  function row(kind: WorkflowEntity["kind"], id: string): WorkflowEntity {
    return { ...blueprint.storyBible, id, kind, name: id, content: emptyContent(kind), dependencies: ["metadata-dependency-must-not-enter-prompt"], revision: 91 };
  }
  blueprint.characters.push(row("character", "related-character"), row("character", "older-character"));
  blueprint.characters[1].content.identity = "较早历史".repeat(100);
  blueprint.characters[1].content.dynamicAttributes = [{ key: "trust", label: "信任", min: 0, max: 100, initial: 10 }];
  blueprint.endings.push(row("ending", "related-ending"));
  for (const entity of [...blueprint.volumes, ...blueprint.chapters]) entity.status = "APPROVED";
  blueprint.volumes[0].content.characterIds = [blueprint.characters[0].id];
  blueprint.chapters[2].content.endingIds = [blueprint.endings[0].id];
  return blueprint;
}

test("Authoring projections preserve constraints, actual references, parents and adjacent history, with explicit summaries elsewhere", () => {
  const blueprint = contextFixture();
  const owner = blueprint.chapters[2];
  const source = allEntities(blueprint).filter((row) => row.id !== owner.id);
  const context = referenceContext(blueprint, owner, source);
  const byId = new Map(context.map((row) => [row.id, row]));
  for (const id of ["story-bible", "related-character", "related-ending", blueprint.volumes[0].id, blueprint.chapters[1].id]) {
    assert.equal(byId.get(id)?.detail, "full", id);
  }
  assert.equal(byId.get(blueprint.chapters[0].id)?.detail, "summary");
  const bible = byId.get("story-bible");
  assert.ok(bible?.detail === "full");
  assert.deepEqual(bible.content.immutableFacts, blueprint.storyBible.content.immutableFacts);
  const history = byId.get("older-character");
  assert.ok(history?.detail === "summary");
  assert.equal(Object.hasOwn(history, "content"), false);
  assert.ok(history.summary.omittedFields.includes("family"));
  assert.deepEqual(history.summary.fields.dynamicAttributes, blueprint.characters[1].content.dynamicAttributes);
  assert.doesNotMatch(JSON.stringify(context), /metadata-dependency-must-not-enter-prompt|"revision"|"status"|"userModified"|"reviewReasons"/);
  const target = fullEntityContext(owner);
  assert.deepEqual(target.content, owner.content);
});

test("Review retains complete adopted content instead of replacing it with authoring summaries", () => {
  const blueprint = contextFixture();
  const rows = allEntities(blueprint);
  const context = referenceContext(blueprint, undefined, rows, "review");
  assert.equal(context.length, rows.length);
  for (const [index, row] of context.entries()) {
    assert.equal(row.detail, "full");
    assert.deepEqual(row.content, rows[index].content);
  }
  const generated = getGenerationTarget(blueprint, "blueprint-review").context as { approvedEntities: Array<{ detail: string; id: string }> };
  assert.ok(generated.approvedEntities.length > 0);
  assert.ok(generated.approvedEntities.every((row) => row.detail === "full"));
});

test("Implicit local chapter plans and aggregate cast/system inputs remain complete", () => {
  const blueprint = contextFixture();
  const parent = blueprint.chapters[2];
  const localPlan = blueprint.chapterCharacterPlans.find((row) => row.parentId === parent.id)!;
  localPlan.content.characters = [{ characterId: "related-character", endState: "已取得钥匙" }];
  const branch: WorkflowEntity = { ...blueprint.storyBible, id: "branch-local", kind: "criticalBranch", parentId: parent.id, content: emptyContent("criticalBranch") };
  const local = referenceContext(blueprint, branch, [blueprint.storyBible, parent, localPlan]);
  assert.equal(local.find((row) => row.id === localPlan.id)?.detail, "full");
  const relationships: WorkflowEntity = { ...blueprint.storyBible, id: "relationships", kind: "relationships", content: emptyContent("relationships") };
  assert.ok(referenceContext(blueprint, relationships, blueprint.characters).every((row) => row.detail === "full"));
  const initialWorld: WorkflowEntity = { ...blueprint.storyBible, id: "initial-world-state", kind: "initialWorldState", content: emptyContent("initialWorldState") };
  const system: WorkflowEntity = { ...blueprint.storyBible, id: "system", kind: "gameSystem", content: emptyContent("gameSystem") };
  assert.ok(referenceContext(blueprint, initialWorld, [...blueprint.characters, relationships, system]).every((row) => row.detail === "full"));
});

test("Interleaved imported chapter arrays preserve canonical predecessor context and reject future or orphan references", () => {
  const blueprint = applyWorkflowCommand(createBlueprint(), { type: "configureChapters", counts: [2, 2] });
  const [first, second, third, fourth] = blueprint.chapters;
  blueprint.chapters = [third, first, fourth, second];
  const imported = previewImport("blueprint", blueprintForExchange(blueprint));
  assert.equal(imported.valid, true, JSON.stringify(imported.errors));
  const current = imported.data as Blueprint;
  const owner = current.chapters.find((row) => row.id === second.id)!;
  const previous = current.chapters.find((row) => row.id === first.id)!;
  const future = current.chapters.find((row) => row.id === third.id)!;
  assert.equal(canReferenceEntity(current, owner, previous), true);
  assert.equal(canReferenceEntity(current, owner, future), false);
  assert.deepEqual(allowedReferenceEntities(current, owner).filter((row) => row.kind === "chapter").map((row) => row.id), [first.id]);
  for (const chapter of current.chapters) chapter.status = "APPROVED";
  const context = getGenerationTarget(current, owner.id).context as { approvedEntities: Array<{ id: string; detail: string }> };
  assert.equal(context.approvedEntities.find((row) => row.id === first.id)?.detail, "full");
  assert.equal(context.approvedEntities.some((row) => row.id === third.id || row.id === fourth.id), false);
  const nestedOwner = current.chapterCharacterPlans.find((row) => row.parentId === third.id)!;
  const nested = referenceContext(current, nestedOwner, allowedReferenceEntities(current, nestedOwner));
  assert.equal(nested.find((row) => row.id === second.id)?.detail, "full");
  previous.parentId = "missing-parent";
  assert.equal(canReferenceEntity(current, owner, previous), false);
  previous.parentId = current.volumes[0].id;
  current.chapters = current.chapters.filter((row) => row.id !== previous.id);
  assert.equal(canReferenceEntity(current, owner, previous), false);
});

test("Outline and form context omit runtime metadata while retaining full editable targets", () => {
  const blueprint = contextFixture();
  const plan = blueprint.workflowState.outlinePlans[0];
  plan.items = [{ id: "related-character", name: "Alice", kind: "character", source: "USER", purpose: "保留完整人物定位", required: true, enabled: true, relatedIds: ["story-bible"], userModified: true }];
  const projected = outlineContext(plan);
  assert.equal(projected.items[0].purpose, plan.items[0].purpose);
  assert.doesNotMatch(JSON.stringify(projected), /"source"|"userModified"|"dependencies"|"revision"|"status"/);
  const form = getFormFillTarget(blueprint, plan.id, ["purpose"]).context;
  assert.doesNotMatch(JSON.stringify(form), /metadata-dependency-must-not-enter-prompt|"revision"|"status"|"userModified"|"reviewReasons"/);
  blueprint.gameSystems.push({ ...blueprint.storyBible, id: "test-system", kind: "gameSystem", content: { ...emptyContent("gameSystem"), configuration: { revision: "authored-rule" } } });
  assert.equal((fullEntityContext(blueprint.gameSystems[0]).content.configuration as { revision: string }).revision, "authored-rule");
});

test("The configurable application budget uses explicit conservative estimates and keeps the byte ceiling", () => {
  const prompt = "中文 and text";
  const estimate = new TextEncoder().encode(prompt).byteLength + 1024;
  const boundary = evaluateWorkflowPromptBudget(prompt, String(estimate));
  assert.equal(boundary.allowed, true);
  assert.equal(boundary.usage?.estimatedInputTokens, estimate);
  assert.equal(evaluateWorkflowPromptBudget(prompt, String(estimate - 1)).allowed, false);
  assert.equal(evaluateWorkflowPromptBudget("").usage?.inputTokenBudget, DEFAULT_WORKFLOW_INPUT_TOKEN_BUDGET);
  const invalid = evaluateWorkflowPromptBudget(prompt, "secret-invalid-value");
  assert.equal(invalid.allowed, false);
  assert.doesNotMatch(JSON.stringify(invalid), /secret-invalid-value/);
  const tooLarge = evaluateWorkflowPromptBudget("a".repeat(MAX_WORKFLOW_PROMPT_BYTES + 1), "10000000");
  assert.equal(tooLarge.allowed, false);
  assert.match(tooLarge.allowed ? "" : tooLarge.error, /2 MiB/);
});

test("Schema feedback exposes only known field paths and fixed codes, never values, custom messages or dynamic keys", () => {
  const schema = z.object({ content: z.object({ identity: z.string(), characterAttributes: z.record(z.string(), z.record(z.string(), z.number())) }).strict() }).strict();
  const parsed = schema.safeParse({ content: { identity: 7, characterAttributes: { "secret-character-key": { "secret-attribute-key": "secret-model-value" } }, "secret-unknown-field": "secret-extra-value" } });
  assert.equal(parsed.success, false);
  if (parsed.success) return;
  const issues = safeWorkflowValidationIssues(schema, parsed.error);
  assert.ok(issues.some((issue) => issue.path.join(".") === "content.identity" && issue.code === "invalid_type"));
  assert.ok(issues.some((issue) => issue.path.join(".") === "content.characterAttributes.*.*"));
  assert.ok(issues.some((issue) => issue.code === "unrecognized_keys"));
  assert.doesNotMatch(JSON.stringify(issues), /secret-/);
});
