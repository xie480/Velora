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
  chapter.content.stateEffects = [];
  assert.equal(replay(compileGame(b), [0, 1]).scene, "plain");
  assert.ok(
    audit(compileGame(b)).issues.some((issue) => issue.includes("secret")),
  );
});
