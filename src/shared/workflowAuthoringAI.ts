/** Authoring decisions are concrete proposals; absence retains each field's actual JSON type. */
import type { Blueprint } from "./workflow.js";

const endingTypes = ["NORMAL", "HAPPY", "BAD", "FAKE", "TRUE", "SECRET", "SPECIAL"] as const;

/** Prevent a completed AI design set from collapsing to a single type; manual editing stays unrestricted. */
export function endingTypesForTarget(blueprint: Blueprint, targetId: string): readonly typeof endingTypes[number][] {
  const plan = blueprint.workflowState.outlinePlans.find((item) => item.stageId === "endings");
  const others = (plan?.items.filter((item) => item.enabled && item.id !== targetId) ?? []).map((item) => blueprint.endings.find((row) => row.id === item.id));
  if (!others.length || others.some((row) => !row || (row.revision === 0 && row.status !== "APPROVED"))) return endingTypes;
  const types = new Set(others.map((row) => row!.content.endingType));
  return types.size === 1 ? endingTypes.filter((type) => !types.has(type)) : endingTypes;
}

export const DECISIVE_AUTHORING_GUIDANCE = "当前阶段必须产出可供作者审核的确定创作结论。先提取已确认事实、用户要求和当前对象的职责，再在这些约束内完成具体且自洽的设计；不得用‘尚未明确、待定、待补充、待确认、未提供、TBD’等占位或把决策推给后续阶段。没有对应设定、要求或限制时，文本明确填写‘无’；文本列表没有条目时返回 []，引用列表无关联时返回 []，结构化字段按 Schema 返回空数组或空对象，数字和布尔值保持其类型。必需的剧情、人物目标、时间和条件须给出可执行的具体方案，不能用‘无’逃避设计。角色尚不知道的秘密应写出作者已确定的真相及角色的信息边界；未生成/未确认的前文不能被编造成已经发生的事实，需遵循上下文缺口约束。提交前逐字段核对完整性、确定性、类型和前后因果。";

export const ENDING_DESIGN_GUIDANCE = "逐个判断结局的实际结果、主冲突完成度、真相揭露程度、人物代价与解锁条件后选择 endingType：NORMAL=部分解决且仍有遗憾；HAPPY=核心目标达成且主要人物获得积极结果；BAD=关键目标失败或付出灾难性代价；FAKE=表面解决但核心真相被掩盖；TRUE=揭示核心真相并完成主线因果；SECRET=额外隐藏条件开启的隐秘路线；SPECIAL=具有独立主题或特殊机制的结果。同一故事的结局方案须在最终状态、条件和主题意义上形成差异，多个结局应覆盖不同类型，禁止无分析地全部使用 NORMAL，也不要为凑类型机械轮换。参考 endingDesign 中其他结局的已写设计与清单定位；未完成方案只是设计约束，不能视为已发生事实。在不可变事实内设计多种结果；多结局的 AI 生成及完整修订至少保持两种类型，当前可选类型以输出 Schema 为准。";

/** Detect undecided authoring placeholders, including those nested in text lists and JSON values. */
export function hasUncertainAuthoringValue(value: unknown): boolean {
  if (typeof value === "string") return /尚未明确|尚不明确|暂未明确|有待明确|未作明确|待补充|待确认|待定|暂不确定|尚不确定|尚未设定|暂未设定|暂无信息|信息不足|(?:^|\W)(?:TBD|TODO)(?:$|\W)/i.test(value)
    || /^(?:[^。；;\n]*[：:]\s*)?(?:未提供|未设定|未知|不详)[。.!！]?$/u.test(value.trim());
  if (Array.isArray(value)) return value.some(hasUncertainAuthoringValue);
  return value !== null && typeof value === "object" && Object.values(value).some(hasUncertainAuthoringValue);
}

/** Same-stage comparison is explicitly a design snapshot, never a formal reference or approved history. */
export function endingDesignContext(blueprint: Blueprint): unknown {
  const plan = blueprint.workflowState.outlinePlans.find((item) => item.stageId === "endings");
  return {
    policy: "同阶段结局设计对照；草稿与待审核设计仅用于避免重复，不构成已确认事实或可引用 ID 白名单。",
    alternatives: (plan?.items.filter((item) => item.enabled) ?? []).map((item) => {
      const row = blueprint.endings.find((candidate) => candidate.id === item.id);
      const authored = row && (row.revision > 0 || row.status === "APPROVED");
      return {
        name: item.name, purpose: item.purpose,
        designState: !authored ? "UNWRITTEN" : row.status === "APPROVED" ? "APPROVED" : "PROPOSED",
        ...(authored ? { endingType: row.content.endingType, outcome: row.content.outcome, themeMeaning: row.content.themeMeaning, prerequisites: row.content.prerequisites } : {}),
      };
    }),
  };
}
