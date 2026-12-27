import {
  applyRuleEffects,
  evaluateCondition,
  validateCondition,
  validateEffects,
  type RuleState,
  type RuleCondition,
  type RuleEffect,
  type RuleCatalog,
} from "./workflowRules.js";
import type { WorkflowEntity } from "./workflow.js";

export interface Option {
  label: string;
  target: string;
  visible?: RuleCondition | null;
  enabled?: RuleCondition | null;
  effects?: RuleEffect[];
  characterEffects?: Extract<RuleEffect, { kind: "attributeDelta" }>[][];
}
export interface Scene {
  id: string;
  title: string;
  day: number;
  time?: string;
  priority?: number;
  location: string;
  body: string;
  choices: Option[];
  gate?: RuleCondition | null;
  skip?: string;
  ending?: string;
  known?: string[];
  forbidden?: string[];
  speaker?: string;
  line?: string;
  message?: string;
  post?: string;
}
export interface Game {
  replayVersion?: number;
  title: string;
  places?: string[];
  scenes: Scene[];
  catalog: RuleCatalog;
  cast: Pick<WorkflowEntity, "id" | "name" | "content">[];
  initial: RuleState;
}
export interface Progress {
  scene: string;
  rules: RuleState;
  path: number[];
  visits: string[];
  used: string[];
}

/** 按节点 ID 查找场景，引用失效时拒绝继续。 */
export function sceneAt(game: Game, id: string) {
  const scene = game.scenes.find((entry) => entry.id === id);
  if (!scene) throw Error("缺少场景 " + id);
  return scene;
}

/** 仅允许明确成立的规则，拒绝把文字条件当成已满足。 */
function passes(rule: RuleCondition | null | undefined, state: RuleState) {
  if (!rule) return true;
  const check = evaluateCondition(rule, state);
  if (check.status === "UNKNOWN")
    throw Error(check.reasons.join("，") || "条件无法判定");
  return check.status === "TRUE";
}

/** 从图入口创建独立进度，不与其他存档共享状态。 */
export function start(game: Game): Progress {
  const scene = game.scenes[0].id;
  return {
    scene,
    rules: structuredClone(game.initial),
    path: [],
    visits: [scene],
    used: [],
  };
}

interface Transition {
  index: number;
  label: string;
  visible: boolean;
  priority?: number;
  next?: Progress;
  error?: string;
}

/** 为当前进度试算各条边。失败只锁定该边，保留索引和具体原因供审计。 */
function transitions(game: Game, state: Progress) {
  const scene = sceneAt(game, state.scene);
  const result = scene.choices.map<Transition>((choice, index) => {
    const base = { index, label: choice.label };
    let visible = false;
    try {
      visible = passes(choice.visible, state.rules);
      if (!visible || !passes(choice.enabled, state.rules)) return { ...base, visible };
      const next = settle(game, state, choice, index);
      if (!next) return { ...base, visible };
      const target = sceneAt(game, next.scene);
      return { ...base, visible, next, priority: target.ending ? target.priority : undefined };
    } catch (error) {
      return { ...base, visible, error: String(error) };
    }
  });
  // 先排除无法结算的选项，再在合格结局中仲裁。同优先级保留玩家选择。
  const top = Math.max(...result.map((edge) => edge.priority ?? -Infinity));
  return result.map((edge) => ({
    ...edge,
    enabled: !!edge.next && (edge.priority === undefined || edge.priority === top),
  }));
}

/** 返回玩家当前可见性和可执行性，避免向写作上下文传入后继状态。 */
export function options(game: Game, state: Progress) {
  return transitions(game, state).map(({ index, label, visible, enabled, priority }) => ({
    index, label, visible, enabled, priority,
  }));
}

/** 仅提交指定索引的合格后继，失败时保留原进度。 */
export function advance(game: Game, state: Progress, index: number): Progress {
  const edge = transitions(game, state)[index];
  if (!edge?.enabled || !edge.next) throw Error(edge?.error ?? "选项当前不可用");
  return edge.next;
}

/** 试算选择效果和连续跳转，门槛不满足且不能跳过时返回空，非法状态抛错。 */
function settle(game: Game, state: Progress, choice: Option, index: number): Progress | null {
  const effects = choice.effects ?? [];
  const used = [...state.used];
  for (const effect of effects) {
    if (!("acquisitionPathId" in effect) || !effect.acquisitionPathId) continue;
    // 交易成本可引用产出物的路径，只在获得或转交时结算一次路径门槛。
    if (effect.kind === "consumeItem") continue;
    const path = game.catalog.items
      .find((i) => i.id === effect.itemId)
      ?.acquisitionPaths?.find((p) => p.id === effect.acquisitionPathId);
    const key = effect.itemId + ":" + effect.acquisitionPathId;
    if (
      !path ||
      !passes(path.condition, state.rules) ||
      (path.once && used.includes(key))
    )
      throw Error("未满足获取路径 " + key);
    if (path.once) used.push(key);
  }
  const result = effects.length
    ? applyRuleEffects(effects, state.rules, game.catalog, game.cast)
    : { ok: true as const, state: state.rules };
  if (!result.ok) throw Error(result.errors.join("，"));
  // 按人物分组执行，所有组均成功才允许进入下一场或触发分支。
  let rules = result.state;
  for (const changes of choice.characterEffects ?? []) {
    const update = applyRuleEffects(changes, rules, game.catalog, game.cast);
    if (!update.ok) throw Error(update.errors.join("，"));
    rules = update.state;
  }
  let next = sceneAt(game, choice.target);
  const seen = new Set(state.visits);
  while (!passes(next.gate, rules)) {
    if (!next.skip) return null;
    if (seen.has(next.id)) throw Error("跳转成环");
    seen.add(next.id);
    next = sceneAt(game, next.skip);
  }
  if (seen.has(next.id)) throw Error("路线成环");

  return {
    rules,
    scene: next.id,
    visits: [...state.visits, next.id],
    path: [...state.path, index],
    used,
  };
}

/** 存档只信任可重放的操作序列，禁止直接注入属性与背包。 */
export function replay(game: Game, path: number[]) {
  return path.reduce(
    (state, index) => advance(game, state, index),
    start(game),
  );
}

const stateLimit = 10000;
/** 枚举可执行状态并保留结局见证路径，超过预算时明确报告未完成。 */
export function audit(game: Game) {
  const issues = new Set<string>();
  const reached = new Set<string>();
  const routes = new Map<string, number[]>();
  const seen = new Set<string>();
  const pending = [start(game)];
  for (const item of game.catalog.items) {
    if (!item.keyItem) continue;
    const owned = Object.values(game.initial.inventory).some(
      (row) => row[item.id] > 0,
    );
    const granted = game.scenes.some((s) =>
      s.choices.some((c) =>
        c.effects?.some((e) => e.kind === "grantItem" && e.itemId === item.id),
      ),
    );
    if (!owned && !granted) issues.add("关键道具无来源：" + item.name);
  }
  const ids = new Set(game.scenes.map((s) => s.id));
  if (ids.size !== game.scenes.length) issues.add("节点 ID 重复");
  for (const s of game.scenes) {
    if (s.known?.some((fact) => s.forbidden?.includes(fact)))
      issues.add(s.title + "：人物已知信息冲突");
    if (game.places?.length && !game.places.includes(s.location))
      issues.add(s.title + "：地点未声明");
    if (s.speaker && !game.cast.some((c) => c.id === s.speaker))
      issues.add(s.title + "：未知角色");
    for (const rule of [
      s.gate,
      ...s.choices.flatMap((c) => [c.visible, c.enabled]),
    ]) {
      if (rule)
        for (const error of validateCondition(rule, game.catalog, game.cast))
          issues.add(s.title + "：" + error);
    }
    for (const c of s.choices) {
      if (!ids.has(c.target)) issues.add("缺少目标 " + c.target);
      for (const batch of [c.effects, ...(c.characterEffects ?? [])]) {
        if (!batch?.length) continue;
        for (const error of validateEffects(batch, game.catalog, game.cast))
          issues.add(s.title + "：" + error);
      }
    }
  }
  let complete = true;
  while (pending.length) {
    const state = pending.pop()!;
    const key = JSON.stringify([state.scene, state.rules, state.used]);
    if (seen.has(key)) continue;
    if (seen.size >= stateLimit) {
      complete = false;
      issues.add("超过状态检查上限，未完成验证");
      break;
    }
    seen.add(key);
    const s = sceneAt(game, state.scene);
    reached.add(s.id);
    if (s.ending) {
      routes.set(s.id, state.path);
      continue;
    }
    const edges = transitions(game, state);
    if (!edges.some((edge) => edge.enabled))
      issues.add(s.title + "：无可用选项，路径 " + state.path.join("/"));
    for (const edge of edges) {
      if (edge.error) issues.add(s.title + " / " + edge.label + "：" + edge.error);
      if (edge.enabled && edge.next) pending.push(edge.next);
    }
  }
  if (complete)
    for (const s of game.scenes)
      if (!reached.has(s.id)) issues.add("不可达：" + s.title);
  return {
    issues: [...issues],
    routes: Object.fromEntries(routes),
    states: seen.size,
  };
}