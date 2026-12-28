import test from "node:test";
import assert from "node:assert/strict";
import { createBlueprint } from "../src/shared/workflowEngine.js";
import { emptyContent, type WorkflowEntity } from "../src/shared/workflow.js";
import { compileGame } from "../src/shared/compileGame.js";
import { options, replay, audit } from "../src/shared/runtime.js";
/** 为定稿编译器构造已审批实体，补齐对应内容结构。 */
function entity(kind: WorkflowEntity["kind"], id: string): WorkflowEntity {
  return {
    id,
    name: id,
    kind,
    parentId: null,
    revision: 1,
    source: "USER",
    status: "APPROVED",
    dependencies: [],
    reviewReasons: [],
    userModified: false,
    content: emptyContent(kind),
  };
}
test("按章节结算后触发分支，关联结局不能覆盖优先级与资格条件", () => {
  const b = createBlueprint();
  b.relationships = entity("relationships", "relations");
  b.relationships.content.ruleCatalog = {
    playerAttributes: [],
    relationshipMetrics: [],
    events: [],
    flags: [{ key: "seen", label: "发现", type: "boolean", initial: false }],
  };
  const chapter = entity("chapter", "chapter");
  b.chapters = [chapter];
  chapter.content.stateEffects = [
    { kind: "setFlag", key: "seen", value: true },
  ];
  const branch = entity("criticalBranch", "fork");
  b.criticalBranches = [branch];
  branch.parentId = chapter.id;
  const rule = { kind: "flag", key: "seen", op: "eq", value: true };
  Object.assign(branch.content, {
    triggerMode: "CONDITIONAL",
    triggerRule: rule,
    choices: [
      {
        id: "investigate",
        label: "调查",
        hidden: true,
        visibilityRule: rule,
        unlockRule: rule,
        unlockConditions: [],
        effects: [],
        relationshipEffects: [],
        futureChapterEffects: [],
        opensRoutes: [],
        closesRoutes: [],
        endingIds: ["plain"],
      },
    ],
  });
  const secret = entity("ending", "secret");
  const plain = entity("ending", "plain");
  Object.assign(secret.content, {
    priority: 5,
    eligibilityRule: rule,
    endingType: "TRUE",
  });
  Object.assign(plain.content, {
    priority: 1,
    eligibilityRule: { kind: "always" },
    endingType: "NORMAL",
  });
  b.endings = [plain, secret];
  const game = compileGame(b);
  assert.equal(replay(game, [0]).scene, "fork");
  assert.deepEqual(
    options(game, replay(game, [0, 0])).map((c) => c.enabled),
    [true, false],
  );
  assert.equal(replay(game, [0, 0, 0]).scene, "secret");
  // 调整清单顺序不应要求作者按顺序重新创建实体。
  const later = structuredClone(branch);
  later.id = "later";
  const reordered = structuredClone(b);
  reordered.criticalBranches.unshift(later);
  const outline = structuredClone(b.workflowState.outlinePlans[0]);
  outline.stageId = "branches";
  outline.parentId = chapter.id;
  outline.items = [branch, later].map(({ id }) => ({
    id, kind: "criticalBranch", name: id, enabled: true, required: true,
    purpose: "调查", relatedIds: [], source: "USER", userModified: false,
  }));
  reordered.workflowState.outlinePlans.push(outline);
  assert.equal(replay(compileGame(reordered), [0]).scene, branch.id);
  chapter.content.stateEffects = [];
  assert.equal(replay(compileGame(b), [0, 1]).scene, "plain");
  assert.ok(
    audit(compileGame(b)).issues.some((issue) => issue.includes("secret")),
  );
});

test("按卷章序号推进，所有出场人物的计划变化只在章节继续时结算一次", () => {
  const b = createBlueprint();
  const volume = entity("volume", "v");
  volume.content.volumeNumber = 1;
  b.volumes = [volume];
  const first = entity("chapter", "first");
  const last = entity("chapter", "last");
  first.parentId = last.parentId = volume.id;
  first.content.chapterNumber = 1;
  last.content.chapterNumber = 2;
  b.chapters = [last, first];
  b.endings = [entity("ending", "end")];
  const actor = entity("character", "alice");
  actor.content.dynamicAttributes = [{ key: "trust", label: "信任", initial: 1, min: 0, max: 5 }];
  b.characters = [actor];
  const plan = entity("chapterCharacterPlan", "plan");
  plan.parentId = first.id;
  plan.content.characters = [{ characterId: actor.id, attributeChanges: [{ key: "trust", delta: 2 }] }];
  b.chapterCharacterPlans = [plan];
  const game = compileGame(b);
  const state = replay(game, [0, 0]);
  assert.deepEqual(state.visits, ["first", "last", "runtime:finish"]);
  assert.equal(state.rules.attributes.alice.trust, 3);
  assert.deepEqual(replay(game, state.path), state);
});
