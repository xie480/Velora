import { ArrowRight, GitBranch, Quote } from "lucide-react";
import type { Blueprint, StageId, WorkflowEntity } from "../../shared/workflow";

export const stageScenes: Record<StageId, { act: string; title: string; invitation: string }> = {
  story: { act: "THE OPENING", title: "世界开幕", invitation: "从一个念头，展开整个世界。" },
  characters: { act: "THE ENSEMBLE", title: "人物登场", invitation: "每个人，都有非抵达不可的地方。" },
  items: { act: "THE ARTIFACTS", title: "物有所来", invitation: "每一件关键之物，都有它的来路。" },
  endings: { act: "THE DESTINATIONS", title: "命运先行", invitation: "先看见终点，再安排通往它的路。" },
  chapters: { act: "THE UNFOLDING", title: "卷章展开", invitation: "让冲突拥有节拍，让时间留下痕迹。" },
  branches: { act: "THE CONSEQUENCES", title: "因果展开", invitation: "一个选择，让故事走向另一种可能。" },
  systems: { act: "THE WORLD'S RULES", title: "世界的规则", invitation: "将世界的秩序，写成可以理解的规则。" },
  review: { act: "THE AUTHOR'S CUT", title: "作品收束", invitation: "回望所有伏笔，把最后的决定留给作者。" },
};

function prose(value: unknown): string {
  return typeof value === "string" ? value.trim() : Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string").join(" · ") : "";
}

export function WorkflowScene({ blueprint, entity, stageId }: { blueprint: Blueprint; entity: WorkflowEntity | null; stageId: StageId }) {
  if (!entity) return null;
  const content = entity.content;
  let facts: Array<[string, string]> = [];
  if (entity.kind === "character") facts = [["欲望", prose(content.desire)], ["恐惧", prose(content.fear)]];
  if (entity.kind === "ending") facts = [["最终结果", prose(content.outcome)], ["主题回响", prose(content.themeMeaning)]];
  if (entity.kind === "volume") facts = [["本卷主题", prose(content.theme)], ["核心冲突", prose(content.conflict)]];
  if (entity.kind === "chapter") facts = [["剧情概要", prose(content.summary)], ["主要矛盾", prose(content.conflict)]];
  if (entity.kind === "gameSystem") facts = [["存在理由", prose(content.reason)], ["玩法价值", prose(content.gameplayValue)]];
  if (entity.kind === "initialWorldState") facts = [["初始时间", prose(content.initialTime)], ["故事发生于", prose(content.initialLocation)]];
  if (entity.kind === "storyBible") facts = [["核心设定", prose(content.premise)], ["主要矛盾", prose(content.mainConflict)]];
  if (entity.kind === "itemCatalog") facts = [["道具与来路", prose(content.summary)]];
  if (entity.kind === "relationships") facts = [["人物之间", prose(content.summary)]];
  const visibleFacts = facts.filter(([, value]) => value);
  const choices = entity.kind === "criticalBranch" && Array.isArray(content.choices) ? content.choices : [];
  const changes = entity.kind === "chapterCharacterPlan" && Array.isArray(content.characters) ? content.characters : [];
  if (!visibleFacts.length && !choices.length && !changes.length) return null;
  return <div className={`workflow-scene workflow-scene--${stageId}`} aria-label="当前内容摘录">
    {visibleFacts.length > 0 && <div className="workflow-scene__facts">{visibleFacts.map(([label, value]) => <div className="workflow-scene__fact" key={label}><span>{label}</span><p><Quote size={14} aria-hidden="true" />{value}</p></div>)}</div>}
    {choices.length > 0 && <div className="workflow-scene__branches"><span className="workflow-scene__caption"><GitBranch size={14} aria-hidden="true" />选择与去向 · 当前静态规划</span>{choices.slice(0, 3).map((value, index) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return null;
      const targets = Array.isArray(value.endingIds) ? value.endingIds.flatMap((id) => blueprint.endings.find((ending) => ending.id === id)?.name ?? []) : [];
      return <div className="workflow-scene__choice" key={typeof value.id === "string" ? value.id : index}><span className="workflow-scene__choice-number">{String(index + 1).padStart(2, "0")}</span><strong>{prose(value.label) || "未命名选项"}{value.hidden === true && <small>隐藏选项</small>}</strong><ArrowRight size={16} aria-hidden="true" /><span>{targets.length ? targets.join("、") : "尚未关联结局"}</span></div>;
    })}{choices.length > 3 && <small className="workflow-scene__more">其余 {choices.length - 3} 个选项见下方完整编辑器</small>}</div>}
    {changes.length > 0 && <div className="workflow-scene__changes"><span className="workflow-scene__caption">人物在这一章的变化</span>{changes.slice(0, 3).map((value, index) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return null;
      const character = blueprint.characters.find((row) => row.id === value.characterId);
      return <div className="workflow-scene__change" key={typeof value.characterId === "string" ? value.characterId : index}><strong>{character?.name ?? "未关联人物"}</strong><span>{prose(value.startState) || "起始状态待填写"}</span><ArrowRight size={15} aria-hidden="true" /><span>{prose(value.endState) || "终态待填写"}</span></div>;
    })}{changes.length > 3 && <small className="workflow-scene__more">其余 {changes.length - 3} 位人物见下方完整编辑器</small>}</div>}
  </div>;
}
