import assert from "node:assert/strict";
import test from "node:test";
import { blueprintSchema, validateBlueprintStructure } from "../src/shared/workflow.js";
import { applyWorkflowCommand, createBlueprint } from "../src/shared/workflowEngine.js";
import { buildChapterOutline, CHAPTER_STRUCTURE_SELECTION, persistedChapterSelection } from "../src/client/components/workflowChapterNavigation.js";

test("卷章目录在没有卷章时仍提供独立结构配置入口", () => {
  const blueprint = createBlueprint();
  const outline = buildChapterOutline(blueprint);
  assert.equal(outline.length, 1);
  assert.equal(outline[0].id, CHAPTER_STRUCTURE_SELECTION);
  assert.equal(outline[0].entity, undefined);
});

test("结构配置始终位于卷章目录首项，卷章详情保留原顺序和对象", () => {
  const blueprint = applyWorkflowCommand(createBlueprint(), { type: "configureChapters", counts: [2, 1] });
  const outline = buildChapterOutline(blueprint);
  assert.deepEqual(outline.map((row) => row.id), [CHAPTER_STRUCTURE_SELECTION, ...blueprint.volumes.map((row) => row.id), ...blueprint.chapters.map((row) => row.id)]);
  assert.equal(outline.filter((row) => row.id === CHAPTER_STRUCTURE_SELECTION).length, 1);
  for (const entity of [...blueprint.volumes, ...blueprint.chapters]) assert.equal(outline.find((row) => row.id === entity.id)?.entity, entity);
  assert.equal(outline.find((row) => row.id === blueprint.chapters[2].id)?.group, blueprint.volumes[1].name);
});

test("结构页只用默认空选择持久化，卷章真实选择保持原 ID", () => {
  assert.equal(persistedChapterSelection(CHAPTER_STRUCTURE_SELECTION), null);
  assert.equal(persistedChapterSelection(null), null);
  assert.equal(persistedChapterSelection("volume-1"), "volume-1");
  assert.equal(persistedChapterSelection("chapter-1-1"), "chapter-1-1");
});

test("独立入口不会遮蔽合法导入的同名实体 ID", () => {
  const blueprint = applyWorkflowCommand(createBlueprint(), { type: "configureChapters", counts: [1] });
  blueprint.volumes[0].id = "chapter-structure";
  blueprint.chapters[0].parentId = "chapter-structure";
  const outline = buildChapterOutline(blueprint);
  assert.equal(new Set(outline.map((row) => row.id)).size, outline.length);
  assert.equal(outline.find((row) => row.id === "chapter-structure")?.entity, blueprint.volumes[0]);
  assert.equal(persistedChapterSelection("chapter-structure"), "chapter-structure");
});

test("结构页可在无结构时保存与刷新，应用结构后仍停留配置页", () => {
  const initial = createBlueprint();
  const selected = applyWorkflowCommand(initial, { type: "select", stageId: "chapters", objectId: persistedChapterSelection(CHAPTER_STRUCTURE_SELECTION) });
  assert.equal(selected.workflowState.contentRevision, initial.workflowState.contentRevision);
  assert.equal(selected.workflowState.selectedObjectId, null);
  assert.deepEqual(validateBlueprintStructure(selected), []);

  const configured = applyWorkflowCommand(selected, { type: "configureChapters", counts: [2, 1] });
  const refreshed = blueprintSchema.parse(JSON.parse(JSON.stringify(configured)));
  assert.equal(refreshed.workflowState.currentStage, "chapters");
  assert.equal(refreshed.workflowState.selectedObjectId, null);
  assert.equal(buildChapterOutline(refreshed)[0].id, CHAPTER_STRUCTURE_SELECTION);
  assert.deepEqual(validateBlueprintStructure(refreshed), []);
});

test("进入独立结构页不修改已有卷章，应用增量结构继续保留已有详情选择", () => {
  const initial = applyWorkflowCommand(createBlueprint(), { type: "configureChapters", counts: [2] });
  const chapter = initial.chapters[0];
  const authored = applyWorkflowCommand(initial, { type: "updateEntity", entityId: chapter.id, name: "调查开端", content: { ...chapter.content, summary: "主角发现关键线索" } });
  const detail = applyWorkflowCommand(authored, { type: "select", stageId: "chapters", objectId: persistedChapterSelection(chapter.id) });
  const expanded = applyWorkflowCommand(detail, { type: "configureChapters", counts: [3] });
  assert.equal(expanded.workflowState.selectedObjectId, chapter.id);
  assert.deepEqual(expanded.chapters[0].content, authored.chapters[0].content);

  const structure = applyWorkflowCommand(expanded, { type: "select", stageId: "chapters", objectId: persistedChapterSelection(CHAPTER_STRUCTURE_SELECTION) });
  assert.equal(structure.workflowState.selectedObjectId, null);
  assert.deepEqual(structure.chapters, expanded.chapters);
  assert.deepEqual(structure.volumes, expanded.volumes);
});
