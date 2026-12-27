import {
  chapterOrderKey,
  choiceSchema,
  type Blueprint,
  type WorkflowEntity,
} from "./workflow.js";
import {
  buildInitialRuleState,
  getRuleCatalog,
  conditionSchema,
  effectsSchema,
} from "./workflowRules.js";
import type { Game, Scene } from "./runtime.js";

const legacyReplayVersion = 1;
const orderedReplayVersion = 2;

/** 从审批清单剔除停用对象，避免已废弃的分支进入游戏。 */
function active(blueprint: Blueprint, rows: WorkflowEntity[]) {
  const disabled = new Set(
    blueprint.workflowState.outlinePlans.flatMap((p) =>
      p.items.filter((item) => !item.enabled).map((item) => item.id),
    ),
  );
  return rows.filter((r) => r.status === "APPROVED" && !disabled.has(r.id));
}

/** 按定稿章节和分支顺序编译前向图。章节推进时结算效果，结局按优先级排列。 */
export function compileGame(b: Blueprint): Game {
  const storedChapters = active(b, b.chapters);
  const chapters = [...storedChapters];
  // 导入顺序可能与叙事顺序不同，单章无需比较。
  chapters.sort((left, right) => {
    const a = chapterOrderKey(b, left.id);
    const z = chapterOrderKey(b, right.id);
    if (!a || !z) throw Error("无法确定定稿卷章顺序");
    return a[0] - z[0] || a[1] - z[1];
  });
  // 旧存档只有选项下标，顺序或状态语义改变时不能沿用旧路径。
  let changed = chapters.some((chapter, i) => chapter !== storedChapters[i]);
  const endings = active(b, b.endings).sort(
    (a, b) => Number(b.content.priority) - Number(a.content.priority),
  );
  if (!chapters.length || !endings.length)
    throw Error("定稿缺少已审批章节或结局");
  const cast = active(b, b.characters);
  const branches = active(b, b.criticalBranches);
  const scenes: Scene[] = [];
  const location = String(b.initialWorldState?.content.initialLocation ?? "");
  const finish = "runtime:finish";
  chapters.forEach((chapter, i) => {
    const day = i + 1;
    const rows = branches.filter((r) => r.parentId === chapter.id);
    const outline = b.workflowState.outlinePlans.find(
      (entry) => entry.stageId === "branches" && entry.parentId === chapter.id,
    );
    if (outline) {
      const order = new Map(outline.items.map((item, index) => [item.id, index]));
      const stored = [...rows];
      rows.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
      changed ||= rows.some((row, index) => row !== stored[index]);
    }
    const next = chapters[i + 1]?.id ?? finish;
    const plan = b.chapterCharacterPlans.find(
      (p) => p.parentId === chapter.id && p.status === "APPROVED",
    );
    const participants = (plan?.content.characters ?? []) as {
      characterId: string;
      attributeChanges: { key: string; delta: number }[];
      knownInformation: string[];
      forbiddenInformation: string[];
    }[];
    const present = participants.filter((person) =>
      cast.some((c) => c.id === person.characterId),
    );
    const actor = present[0];
    // 章节只退出一次，分支沿用人物知识但不能再次应用属性变化。
    const effects = effectsSchema.parse(chapter.content.stateEffects ?? []);
    // 每份人物计划有独立数量上限，不能挤占章节自身的效果额度。
    const changes = present.filter((person) => person.attributeChanges.length > 0);
    const characterEffects = changes.map((person) =>
      person.attributeChanges.map((change) => ({
        kind: "attributeDelta" as const,
        subjectId: person.characterId,
        ...change,
      })),
    );
    changed ||= characterEffects.length > 0;
    const voice = {
      time: String(chapter.content.startTime),
      speaker: actor?.characterId,
      known: actor?.knownInformation,
      forbidden: actor?.forbiddenInformation,
    };
    scenes.push({
      id: chapter.id,
      title: chapter.name,
      day,
      location,
      ...voice,
      body: String(chapter.content.summary),
      choices: [
        {
          label: "继续",
          target: rows[0]?.id ?? next,
          effects,
          characterEffects,
        },
      ],
    });
    rows.forEach((row, j) => {
      const target = rows[j + 1]?.id ?? next;
      const conditional = row.content.triggerMode === "CONDITIONAL";
      scenes.push({
        id: row.id,
        title: row.name,
        day,
        location,
        ...voice,
        time: String(row.content.triggerTiming),
        body: String(row.content.background),
        gate: conditional
          ? conditionSchema.parse(row.content.triggerRule)
          : null,
        skip: conditional ? target : undefined,
        choices: choiceSchema
          .array()
          .parse(row.content.choices)
          .map((c) => ({
            label: c.label,
            target,
            visible: c.hidden ? c.visibilityRule : null,
            enabled: c.unlockRule,
            effects: c.stateEffects,
            // 关联结局供作者追踪，只有 eligibilityRule 决定资格。
          })),
      });
    });
  });
  const day = chapters.length;
  scenes.push({
    id: finish,
    title: "终幕",
    body: "选择已满足条件的结局。",
    day,
    location,
    choices: endings.map((e) => ({ label: e.name, target: e.id })),
  });
  for (const e of endings)
    scenes.push({
      id: e.id,
      day,
      location,
      title: e.name,
      body: String(e.content.outcome),
      ending: String(e.content.endingType),
      priority: Number(e.content.priority),
      gate: conditionSchema.nullable().parse(e.content.eligibilityRule),
      choices: [],
    });
  return {
    replayVersion: changed ? orderedReplayVersion : legacyReplayVersion,
    places: b.storyBible.content.locations as string[],
    title: b.storyInput.name,
    cast,
    scenes,
    catalog: getRuleCatalog(b),
    initial: buildInitialRuleState(b),
  };
}
