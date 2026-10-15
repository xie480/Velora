import assert from "node:assert/strict";
import test from "node:test";
import { contentSchemas, emptyContent } from "../src/shared/workflow.js";
import { applyWorkflowCommand, createBlueprint, runBlueprintChecks } from "../src/shared/workflowEngine.js";
import { boundedReviewIssues, getStoryRequirements, requirementCoverage, requirementEvidenceErrors, runNarrativeQualityChecks } from "../src/shared/workflowQuality.js";

test("伏笔不能在引入之前回收，检查按卷章序号而非数组顺序", () => {
  const blueprint = applyWorkflowCommand(createBlueprint(), { type: "configureChapters", counts: [1, 1] });
  blueprint.chapters[0].content.resolvedForeshadowing = ["钥匙线索"];
  blueprint.chapters[1].content.introducedForeshadowing = ["钥匙线索"];
  blueprint.chapters.reverse();
  blueprint.volumes.reverse();
  const issues = runBlueprintChecks(blueprint).filter((issue) => issue.category === "Foreshadowing");
  assert.ok(issues.some((issue) => issue.severity === "ERROR" && issue.message.includes("引入之前")));
});

test("同章或后续章节回收允许，未回收伏笔仍给出风险", () => {
  const blueprint = applyWorkflowCommand(createBlueprint(), { type: "configureChapters", counts: [2] });
  blueprint.chapters[0].content.introducedForeshadowing = ["本章线索", "跨章线索", "未回收线索"];
  blueprint.chapters[0].content.resolvedForeshadowing = ["本章线索"];
  blueprint.chapters[1].content.resolvedForeshadowing = ["跨章线索"];
  const issues = runBlueprintChecks(blueprint).filter((issue) => issue.category === "Foreshadowing");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, "WARNING");
  assert.match(issues[0].message, /未回收线索/);
});

test("要求ID不依赖列表顺序，改写要求后旧证据失效", () => {
  const blueprint = applyWorkflowCommand(createBlueprint(), { type: "configureChapters", counts: [1] });
  blueprint.storyBible.content.presetEvents = ["主角找到钥匙", "主角进入档案室"];
  const original = getStoryRequirements(blueprint);
  blueprint.storyBible.content.presetEvents = ["主角进入档案室", "主角找到钥匙"];
  assert.equal(getStoryRequirements(blueprint).find((row) => row.text === original[0].text)?.id, original[0].id);
  const chapter = blueprint.chapters[0];
  chapter.content.requirementEvidence = [{ requirementId: original[0].id, requirementText: original[0].text, evidence: "本章必需事件记录发现钥匙" }];
  assert.deepEqual(requirementEvidenceErrors(blueprint, chapter), []);
  blueprint.storyBible.content.presetEvents = ["主角交出钥匙"];
  assert.match(requirementEvidenceErrors(blueprint, chapter).join(), /变化或不存在/);
});

test("只有已审批且证据有效的适用对象算覆盖，禁改要求不伪装成自动语义判定", () => {
  const blueprint = applyWorkflowCommand(createBlueprint(), { type: "configureChapters", counts: [1] });
  blueprint.storyBible.content.requiredContent = ["找回红钥匙"];
  blueprint.storyBible.content.forbiddenChanges = ["不能复活已故人物"];
  const requirement = getStoryRequirements(blueprint).find((row) => row.field === "requiredContent")!;
  const chapter = blueprint.chapters[0];
  chapter.content.requirementEvidence = [{ requirementId: requirement.id, requirementText: requirement.text, evidence: "本章必需事件：从档案室找回红钥匙" }];
  assert.equal(requirementCoverage(blueprint).find((row) => row.requirement.id === requirement.id)?.entities.length, 0);
  chapter.status = "APPROVED";
  assert.equal(requirementCoverage(blueprint).find((row) => row.requirement.id === requirement.id)?.entities.length, 1);
  const constraints = runNarrativeQualityChecks(blueprint).filter((issue) => issue.category === "Story");
  assert.equal(constraints.length, 1);
  assert.equal(constraints[0].severity, "WARNING");
  assert.match(constraints[0].message, /核对依据/);
  chapter.content.requirementEvidence = [];
  assert.ok(runNarrativeQualityChecks(blueprint).some((issue) => issue.severity === "ERROR" && issue.message.includes("找回红钥匙")));
});

test("分支要求不能由章节证据冒充，重复与篡改的证据被拒绝", () => {
  const blueprint = applyWorkflowCommand(createBlueprint(), { type: "configureChapters", counts: [1] });
  blueprint.storyBible.content.presetBranches = ["决定是否共享钥匙"];
  const requirement = getStoryRequirements(blueprint)[0];
  const evidence = { requirementId: requirement.id, requirementText: requirement.text, evidence: "本章有共享钥匙选择" };
  const chapter = blueprint.chapters[0];
  chapter.content.requirementEvidence = [evidence, evidence];
  assert.match(requirementEvidenceErrors(blueprint, chapter).join(), /不能重复/);
  assert.match(requirementEvidenceErrors(blueprint, chapter).join(), /不能由当前类型/);
  chapter.content.requirementEvidence = [{ ...evidence, requirementText: "其他要求" }];
  assert.match(requirementEvidenceErrors(blueprint, chapter).join(), /变化或不存在/);
});

test("多类别合法要求能由同一章节记录，不会再触发500项派生容量限制", () => {
  const blueprint = applyWorkflowCommand(createBlueprint(), { type: "configureChapters", counts: [1] });
  blueprint.storyBible.content.presetEvents = Array.from({ length: 500 }, (_, index) => `事件 ${index}`);
  blueprint.storyBible.content.requiredContent = ["附加必须内容"];
  const chapter = blueprint.chapters[0];
  chapter.content.requirementEvidence = getStoryRequirements(blueprint).map((row) => ({ requirementId: row.id, requirementText: row.text, evidence: "本章已有具体安排" }));
  assert.equal((chapter.content.requirementEvidence as unknown[]).length, 501);
  assert.equal(contentSchemas.chapter.safeParse(chapter.content).success, true);
  assert.deepEqual(requirementEvidenceErrors(blueprint, chapter), []);
});

test("有效分支证据能落实预设分支，禁用后不再算覆盖", () => {
  const blueprint = applyWorkflowCommand(createBlueprint(), { type: "configureChapters", counts: [1] });
  blueprint.storyBible.content.presetBranches = ["决定是否共享钥匙"];
  const requirement = getStoryRequirements(blueprint)[0];
  const branch = { ...blueprint.chapters[0], kind: "criticalBranch" as const, id: "branch-evidence", parentId: blueprint.chapters[0].id, status: "APPROVED" as const, content: { ...emptyContent("criticalBranch"), requirementEvidence: [{ requirementId: requirement.id, requirementText: requirement.text, evidence: "选择共享或保留钥匙" }] } };
  blueprint.criticalBranches.push(branch);
  const plan = blueprint.workflowState.outlinePlans.find((row) => row.stageId === "branches")!;
  plan.items.push({ id: branch.id, kind: "criticalBranch", name: "共享钥匙", source: "USER", purpose: "落实预设", required: true, enabled: true, relatedIds: [], userModified: true });
  assert.equal(requirementCoverage(blueprint)[0].entities.length, 1);
  plan.items[0].enabled = false;
  assert.equal(requirementCoverage(blueprint)[0].entities.length, 0);
});

test("大量检查结果保持可保存且省略的阻塞问题不会变成通过", () => {
  const warnings = Array.from({ length: 1000 }, (_, index) => ({ id: `warning-${index}`, severity: "WARNING" as const, category: "Story" as const, message: "仍需核对", entityIds: [], suggestion: "核对要求" }));
  const error = { ...warnings[0], id: "late-error", severity: "ERROR" as const };
  const limited = boundedReviewIssues([...warnings, error]);
  assert.equal(limited.length, 1000);
  assert.equal(limited[0].id, error.id);
  const allErrors = boundedReviewIssues(Array.from({ length: 1200 }, (_, index) => ({ ...error, id: `error-${index}` })));
  assert.equal(allErrors.length, 1000);
  assert.equal(allErrors[999].severity, "ERROR");
  assert.match(allErrors[999].message, /201/);
});
