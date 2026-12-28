import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { allEntities, allowedReferenceEntities, blueprintForExchange, canReferenceEntity, emptyContent, previewImport } from "../src/shared/workflow.js";
import type { Blueprint, WorkflowEntity } from "../src/shared/workflow.js";
import { applyWorkflowCommand, createBlueprint, getGenerationTarget } from "../src/shared/workflowEngine.js";
import { getFormFillTarget } from "../src/shared/workflowFormAI.js";
import { DEFAULT_WORKFLOW_INPUT_TOKEN_BUDGET, MAX_WORKFLOW_PROMPT_BYTES, evaluateWorkflowPromptBudget, fullEntityContext, narrativeAuthoringContext, outlineContext, referenceContext, safeWorkflowValidationIssues } from "../src/shared/workflowContext.js";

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

test("Volume continuity follows canonical order across imported arrays and retains the adjacent chapter in full", () => {
  const blueprint = applyWorkflowCommand(createBlueprint(), { type: "configureChapters", counts: [2, 2, 1] });
  const [firstVolume, currentVolume, futureVolume] = blueprint.volumes;
  const [first, adjacent, current, next, future] = blueprint.chapters;
  firstVolume.status = "APPROVED";
  firstVolume.content.endingState = "旧港已封锁，主角仍持有印章。".repeat(80);
  first.status = adjacent.status = "APPROVED";
  first.content.retainedConditions = Array.from({ length: 8 }, (_, index) => `必须保留的历史条件 ${index}`);
  first.content.introducedForeshadowing = Array.from({ length: 8 }, (_, index) => `仍需回收的伏笔 ${index}`);
  adjacent.content.summary = "紧邻前章的完整规划".repeat(100);
  adjacent.content.endCondition = "印章交由主角保管";
  adjacent.content.retainedConditions = ["印章尚未使用"];
  futureVolume.status = future.status = "APPROVED";
  futureVolume.content.endingState = "后置卷的秘密，不得倒写前卷";
  future.content.summary = "后置章的秘密，不得倒写前章";
  blueprint.volumes = [futureVolume, currentVolume, firstVolume];
  blueprint.chapters = [future, next, adjacent, current, first];
  const generated = getGenerationTarget(blueprint, currentVolume.id).context as {
    narrativeContext: NonNullable<ReturnType<typeof narrativeAuthoringContext>>;
    fixedChapterStructure: Array<{ volumeId: string; chapterNumbers: number[] }>;
  };
  const context = generated.narrativeContext;
  assert.deepEqual(context.previousVolumes.map((row) => row.id), [firstVolume.id]);
  assert.deepEqual(context.previousChapters.map((row) => row.id), [first.id]);
  const immediate = context.immediatePreviousChapter;
  assert.ok(immediate?.detail === "full");
  assert.deepEqual(immediate.content, adjacent.content);
  assert.equal(immediate.knowledge, "approved");
  const older = context.previousChapters[0];
  assert.ok(older.detail === "summary");
  assert.deepEqual(older.summary.fields.retainedConditions, first.content.retainedConditions);
  assert.deepEqual(older.summary.fields.introducedForeshadowing, first.content.introducedForeshadowing);
  const volumeSummary = context.previousVolumes[0];
  assert.ok(volumeSummary.detail === "summary");
  assert.equal(volumeSummary.summary.fields.endingState, firstVolume.content.endingState);
  assert.doesNotMatch(JSON.stringify(context), /后置卷的秘密|后置章的秘密/);
  assert.deepEqual(generated.fixedChapterStructure.map((row) => row.volumeId), [firstVolume.id, currentVolume.id, futureVolume.id]);
  assert.deepEqual(generated.fixedChapterStructure[0].chapterNumbers, [1, 2]);
  assert.deepEqual((getFormFillTarget(blueprint, currentVolume.id, ["conflict"]).context as { narrativeContext: unknown }).narrativeContext, context);
});

test("Unconfirmed immediate history remains an explicit gap, never a fabricated known state", () => {
  const blueprint = applyWorkflowCommand(createBlueprint(), { type: "configureChapters", counts: [3, 1] });
  const [first, adjacent, owner, future] = blueprint.chapters;
  const [parent, laterVolume] = blueprint.volumes;
  parent.status = "APPROVED";
  parent.content.endingState = "本卷未来目标，不代表当前已经完成";
  first.status = "APPROVED";
  first.content.summary = "较早的已确认事实";
  adjacent.status = "PENDING_REVIEW";
  adjacent.content.summary = "尚未批准的草稿事件，不能用作事实";
  laterVolume.status = future.status = "APPROVED";
  laterVolume.content.endingState = "后置卷秘密";
  const generated = getGenerationTarget(blueprint, owner.id).context as {
    narrativeContext: NonNullable<ReturnType<typeof narrativeAuthoringContext>>;
    approvedEntities: Array<{ id: string }>;
  };
  assert.equal(generated.narrativeContext.immediatePreviousChapter?.id, adjacent.id);
  assert.equal(generated.narrativeContext.immediatePreviousChapter?.knowledge, "unconfirmed");
  assert.equal(generated.narrativeContext.immediatePreviousChapter?.detail, "unavailable");
  assert.equal(Object.hasOwn(generated.narrativeContext.immediatePreviousChapter!, "content"), false);
  assert.equal(generated.narrativeContext.parentVolumePlan?.id, parent.id);
  assert.equal(generated.approvedEntities.some((row) => row.id === laterVolume.id || row.id === future.id), false);
  assert.doesNotMatch(JSON.stringify(generated), /尚未批准的草稿事件|后置卷秘密/);
  for (const [state, knowledge] of [["DRAFT", "unwritten"], ["NEEDS_REVIEW", "needsReview"], ["REJECTED", "rejected"]] as const) {
    adjacent.status = state;
    const context = narrativeAuthoringContext(blueprint, owner)!;
    assert.equal(context.immediatePreviousChapter?.knowledge, knowledge);
    assert.equal(context.immediatePreviousChapter?.detail, "unavailable");
    assert.doesNotMatch(JSON.stringify(context), /尚未批准的草稿事件/);
  }
});

test("Chapter generation and form fills retain related cast and ending constraints without summary truncation", () => {
  const blueprint = contextFixture();
  const [relatedCharacter, historicalCharacter] = blueprint.characters;
  const ending = blueprint.endings[0];
  historicalCharacter.content.values = "人物不可违背的底线".repeat(100);
  ending.content.forbiddenEvents = Array.from({ length: 8 }, (_, index) => `结局禁止事件 ${index}`);
  ending.content.requiredEvents = ["结局必须保留的条件".repeat(100)];
  blueprint.chapters[0].content.endingIds = [ending.id];
  blueprint.volumes[0].content.characterIds = [relatedCharacter.id, historicalCharacter.id];
  const owner = blueprint.chapters[2];
  const generated = getGenerationTarget(blueprint, owner.id).context as {
    approvedEntities: ReturnType<typeof referenceContext>;
    narrativeContext: NonNullable<ReturnType<typeof narrativeAuthoringContext>>;
  };
  const form = getFormFillTarget(blueprint, owner.id, ["summary"]).context as {
    referenceEntities: ReturnType<typeof referenceContext>; narrativeContext: unknown;
  };
  assert.deepEqual(form.narrativeContext, generated.narrativeContext);
  for (const contexts of [generated.approvedEntities, form.referenceEntities]) {
    for (const entity of [relatedCharacter, historicalCharacter, ending]) {
      const row = contexts.find((candidate) => candidate.id === entity.id);
      assert.ok(row?.detail === "full", entity.id);
      assert.deepEqual(row.content, entity.content);
    }
  }
  assert.ok(generated.narrativeContext.relatedRuleIds.includes(ending.id));
  assert.doesNotMatch(JSON.stringify(generated.narrativeContext), /"status"|"revision"|"dependencies"|"userModified"|"reviewReasons"/);
  assert.equal(evaluateWorkflowPromptBudget(JSON.stringify(generated), "1").allowed, false, "continuity inputs still pass through the existing budget guard");
});

test("Outline and form context omit runtime metadata while retaining full editable targets", () => {
  const blueprint = contextFixture();
  const plan = blueprint.workflowState.outlinePlans[0];
  plan.items = [{ id: "related-character", name: "Alice", kind: "character", source: "USER", purpose: "保留完整人物定位", required: true, enabled: true, relatedIds: ["story-bible"], userModified: true }];
  const projected = outlineContext(plan);
  assert.equal(projected.items[0].purpose, plan.items[0].purpose);
  assert.doesNotMatch(JSON.stringify(projected), /"source"|"userModified"|"dependencies"|"revision"|"status"/);
  const form = getFormFillTarget(blueprint, plan.id, ["purpose"]).context as { ruleAuthoringContext: { catalogSources: { base: { status: string } } } };
  // Source approval is an explicit authoring constraint; other runtime status fields stay private.
  assert.deepEqual(Object.keys(form.ruleAuthoringContext.catalogSources), ["base"]);
  const { status, ...baseSource } = form.ruleAuthoringContext.catalogSources.base;
  assert.equal(status, "NOT_CONFIGURED");
  const withoutSourceStatus = { ...form, ruleAuthoringContext: { ...form.ruleAuthoringContext, catalogSources: { base: baseSource } } };
  assert.doesNotMatch(JSON.stringify(withoutSourceStatus), /metadata-dependency-must-not-enter-prompt|"revision"|"status"|"userModified"|"reviewReasons"/);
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
