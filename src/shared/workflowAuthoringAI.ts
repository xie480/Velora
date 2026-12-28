/** Authoring decisions are concrete proposals; absence retains each field's actual JSON type. */
import { z } from "zod";
import type { Blueprint, Content, EntityKind } from "./workflow.js";
import { conditionSchema, effectSchema } from "./workflowRules.js";

const endingTypes = ["NORMAL", "HAPPY", "BAD", "FAKE", "TRUE", "SECRET", "SPECIAL"] as const;

export const BRANCH_DETAIL_GUIDANCE = "关键分支详情的 branchPlan 仅来自已确认清单上下文，不属于返回 content 的字段。content 必须使用 triggerMode、triggerTiming、triggerConditions、triggerRule、choices 承接其规则；原样保留清单的触发方式、具体时机、结构化 triggerRule，以及条件触发时的全部触发条件。ALWAYS 表示推进到该时机必定出现，triggerRule 明确为 {kind:'always'} 或 null，保留的条件草稿不生效；CONDITIONAL 通过已确认 triggerRule 表达组合条件，triggerConditions 是原文说明。choices 必须逐项保留 branchPlan.options 的 id 和 label；hidden=true 时启用 visibilityRule 判断选项是否可见且该规则必填；hidden=false 时选项直接可见，visibilityRule 旧草稿保留但不生效，也不参与规则完整性和引用检查。unlockRule 独立决定可见后是否可选，不能只凭解锁条件文本代替。每个选项通过 stateEffects 明确属性、关系、道具、Flag 和事件变化，effects、relationshipEffects 等原文继续作为创作说明。hidden=false 时 visibilityRule 可显式为 null，已有未生效草稿须原样保留，包含“待定”等文字也不能为通用补全要求而清空或改写；unlockRule 无门槛时必须使用 always，不能留 null；叙事判断使用 narrative，有实际门槛但未完成的 null 不能当作无门槛。不得静默增删选项、换名或改变出现规则；分支出现条件与选项可见、可选条件分别填写。";

export const BRANCH_PLANNING_GUIDANCE = "关键分支规划必须在清单阶段返回 branchPlan，不能把分支选项和出现规则只写进 name 或 purpose。triggerTiming 写明本章的具体事件节点及先后时机；triggerMode=ALWAYS 表示进行到该节点必定出现，triggerRule 必须显式返回 {kind:'always'} 或 null；triggerMode=CONDITIONAL 表示由结构化 triggerRule 判断出现条件，并用 triggerConditions 保留可阅读的条件说明，不能省略 triggerRule 或用‘无’及占位回避。组合门槛用 all/any/not；仅叙事条件用 narrative。ALWAYS 不附加生效条件，保留的条件文本不生效。options 至少两个，每项给出稳定且互不重复的 id（仅字母、数字、下划线或短横线）、具体可选行动 label 与行动或直接分歧结果 description，名称不能重复，也不能只概括‘存在两条路线’。分支出现条件与选项可见、可选条件是不同规则；选项规则与状态效果在详情中另写。这里完成可审核的选择结构和触发规则；效果数值、关系变化、后续路线与伏笔仍在详情中展开。生成或修改详情必须原样沿用已确认清单 branchPlan 的触发方式、时机、triggerRule、条件、选项 id 和 label；不能静默增删、换名或改变出现规则。";

export const RULE_AUTHORING_GUIDANCE = "人物与规则底座阶段先定义人物 dynamicAttributes、玩家属性、关系数值、Flag、关键事件及初值；独立的道具与获取路径阶段由 itemCatalog.content.items 统一定义全部道具，人物、结局与分支共用这一唯一目录。ruleCatalog 不定义道具，空目录合法，不为凑字段虚构道具或属性。人物和规则底座创作不得读取或引用后置道具内容；道具创作只能使用已审批底座、人物和 Story Bible 的地点，并可引用当前同批目录内的稳定道具 ID。其他目标只能引用 ruleAuthoringContext 中已审批且启用的定义、获取路径和人物真实 ID；不得凭空新增属性 key、关系 key、道具 itemId、acquisitionPathId、Flag key、事件 eventId 或地点，也不得用未审批草稿作为生效规则。底座或道具目录缺少必要定义时，应明确说明需先补充对应前置阶段，不能伪造规则或把缺口改成 always；校验失败保留原有草稿。eligibilityRule、triggerRule、visibilityRule、unlockRule 分别表达结局资格、分支出现、选项可见和选项可选；阈值、持有数量、Flag 和事件须结构化，组合用 all/any/not，纯叙事判断显式使用 narrative 并保留 text，真正无门槛明确使用 {kind:'always'}。hidden=true 时 visibilityRule 才启用且必填，hidden=false 时选项直接可见，visibilityRule 旧值保留但不生效，允许为 null 或保留“待定”等未完成草稿，不能为通用完整性要求自动补写、清空或改写。unlockRule 始终生效，无门槛时明确 always，不能为 null。ALWAYS 分支允许 triggerRule=null。所有规则 key 都必须显式返回，不能省略后依赖默认值覆盖已有规则。结局资格、条件分支、实际选项门槛和道具获取条件的 null 表示尚未映射，禁止将未完成值默认为 always。章节和选项的确定状态变化写入 stateEffects，使用 attributeDelta、relationshipDelta、grantItem、consumeItem、transferItem、setFlag、recordEvent，并继续保留原文说明；grantItem、transferItem 必须明确返回 acquisitionPathId 并与已审批路径的道具、来源、数量、接收人一致；consumeItem 可以记录路径成本，转交不增加总量，消耗减少持有量。获取路径的剧情落实由章节或选项的状态效果反向关联，不向前置道具档案写入未来章节或选项 ID。结局填写 resolutionPoint 结算时机和 priority 优先级，避免同时满足时含糊处理。初始世界 characterAttributes、playerAttributes、inventory、itemInventory、flags、historicalEvents 由已审批底座、道具目录和人物初值投影，禁止独立生成不同值；这些字段不由 AI 局部填充。当前工作只做静态规划和检查，不执行 Runtime，也不能把 narrative 或路径登记写成已经通过全局可达性的确定事实。";

export const ITEM_AUTHORING_GUIDANCE = "道具与获取路径是独立审批单元，content 包含 summary 和 items，唯一来源为 itemCatalog。每件道具完整返回稳定 id、name、description、purpose、keyItem、worldQuantity、unique、stackable、consumable、initialOwners、initialLocations、characterLinks、acquisitionPaths。worldQuantity=null 表示总量尚未配置，不能自动当作无限；开局持有人与地点分配不得超过世界总量，人物关联的创造者、委托人等角色不代表开局持有。每条获取路径返回稳定 id、name、kind、source、recipientId、quantity、condition、once、missable、eventIds、notes，支持多条替代路径；source 使用已有世界、人物、地点或制作来源，人物和地点必须取前置已确认内容。condition 复用 all/any/not 和已有结构化规则；纯叙事使用 narrative，确实无门槛显式 always，未填写保留 null 并等待作者补全，不能推断成无条件可得。可以在同一批新道具的获取条件中引用该批稳定道具 ID，不能虚构人物、属性、关系、Flag、事件或地点。创建新道具或路径时可提出新稳定 ID；修订时保留已有道具 ID 及其获取路径 ID，不能通过替换 ID 绕过已有引用。已有 null 和空配置须按实际类型保留，不能用字段默认值静默覆盖；明确修改配置时才给出具体新值。道具阶段尚无未来卷章和分支 ID，不生成 chapterIds 或 choiceIds；后续状态效果通过 acquisitionPathId 落实路径，道具页只读反查。关键道具应说明至少一条获取路径，路径登记只支持静态一致性检查，不证明路径实际可达。";

/** Defaults accepted for retained legacy drafts must not hide missing path references in AI output. */
function requiredEffectsSchema(): z.ZodType {
  const options = effectSchema.options.flatMap((option): z.ZodType[] => {
    const kind = option.shape.kind;
    const kinds: readonly unknown[] = kind instanceof z.ZodEnum ? kind.options : kind instanceof z.ZodLiteral ? [kind.value] : [];
    if (!kinds.some((value) => value === "grantItem" || value === "transferItem")) return [option];
    const requiredPath = option.extend({ acquisitionPathId: z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/) });
    return kinds.includes("consumeItem") ? [requiredPath.extend({ kind: z.literal("grantItem") }), option.extend({ kind: z.literal("consumeItem") })] : [requiredPath];
  });
  return z.array(z.union(options as [z.ZodType, z.ZodType, ...z.ZodType[]])).max(200);
}

function itemIdentityErrors(existing: unknown, incoming: unknown): string[] {
  if (!Array.isArray(existing) || !Array.isArray(incoming)) return [];
  const errors: string[] = [];
  for (const previous of existing as Array<Record<string, unknown>>) {
    const next = (incoming as Array<Record<string, unknown>>).find((item) => item.id === previous.id);
    if (!next) { errors.push(`修订不得删除或替换已有道具 ID：${String(previous.id)}`); continue; }
    if (!Array.isArray(previous.acquisitionPaths) || !Array.isArray(next.acquisitionPaths)) continue;
    for (const path of previous.acquisitionPaths as Array<Record<string, unknown>>) {
      if (!(next.acquisitionPaths as Array<Record<string, unknown>>).some((candidate) => candidate.id === path.id)) errors.push(`修订不得删除或替换已有获取路径 ID：${String(path.id)}`);
    }
  }
  return errors;
}

/** AI replacements must explicitly return rule keys; ordinary drafts keep nullable/default schemas. */
export function requiredAuthoringFieldSchema(kind: EntityKind, key: string, schema: z.ZodType, existingContent?: Content): z.ZodType {
  const required = schema instanceof z.ZodDefault ? schema.unwrap() as z.ZodType : schema;
  if (kind === "ending" && key === "eligibilityRule") return conditionSchema;
  if (kind === "criticalBranch" && key === "triggerRule") return conditionSchema.nullable();
  if (kind === "criticalBranch" && key === "choices" && required instanceof z.ZodArray && required.element instanceof z.ZodObject) {
    return z.array(required.element.extend({ visibilityRule: conditionSchema.nullable(), unlockRule: conditionSchema, stateEffects: requiredEffectsSchema() })).max(100);
  }
  if (key === "stateEffects") return requiredEffectsSchema();
  if (kind === "itemCatalog" && key === "items") return required.superRefine((incoming, context) => {
    for (const message of itemIdentityErrors(existingContent?.items, incoming)) context.addIssue({ code: "custom", message });
  });
  return required;
}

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
        ...(authored ? { endingType: row.content.endingType, outcome: row.content.outcome, themeMeaning: row.content.themeMeaning, prerequisites: row.content.prerequisites, eligibilityRule: row.content.eligibilityRule, resolutionPoint: row.content.resolutionPoint, priority: row.content.priority } : {}),
      };
    }),
  };
}
