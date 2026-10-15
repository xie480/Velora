import { createContext, useContext, useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Plus, Trash2, Undo2 } from "lucide-react";
import type { Blueprint } from "../../shared/workflow";
import { buildInitialRuleState, conditionSchema, evaluateCondition, validateCondition } from "../../shared/workflowRules";
import type { RuleCatalog, RuleCondition, RuleEffect } from "../../shared/workflowRules";
import { useScriptDraftKey } from "./scriptDraftScope";

export const NumberDraftContext = createContext<{ scope: string; onError: (key: string, message: string | null) => void } | null>(null);
const newKey = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`;
function localRead(key: string): string | null { try { return localStorage.getItem(key); } catch { return null; } }
function localWrite(key: string, raw: string | null) { try { if (raw === null) localStorage.removeItem(key); else localStorage.setItem(key, raw); } catch { /* In-memory error guards still prevent saving incomplete number drafts. */ } }
function useRowKeys(scope: string, length: number) {
  const journal = useScriptDraftKey(`chronicle.workflow.ruleRowKeys.${scope}`);
  const keys = useRef<string[] | null>(null);
  if (!keys.current) {
    try { const saved = JSON.parse(localRead(journal) ?? "null") as unknown; keys.current = Array.isArray(saved) && saved.every((key) => typeof key === "string") ? saved : []; } catch { keys.current = []; }
  }
  while (keys.current.length < length) keys.current.push(newKey("row"));
  useEffect(() => { localWrite(journal, JSON.stringify(keys.current)); }, [journal, length]);
  return keys as { current: string[] };
}


export function NumberValue({ label, value, disabled, onChange, scope, integer = false }: { label: string; value: unknown; disabled: boolean; onChange: (value: number) => void; scope: string; integer?: boolean }) {
  const context = useContext(NumberDraftContext);
  const id = useId();
  const journal = useScriptDraftKey(`chronicle.workflow.number.${context?.scope ?? "form"}.${scope}`);
  const savedText = typeof value === "number" ? String(value) : "0";
  const [raw, setRaw] = useState(() => localRead(journal) ?? savedText);
  const [error, setError] = useState<string | null>(null);
  const focused = useRef(false);
  const invalid = useRef(localRead(journal) !== null);
  const errorCallback = useRef(context?.onError); errorCallback.current = context?.onError;
  function edit(next: string, submit = true) {
    setRaw(next);
    const number = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(next) ? Number(next) : NaN;
    if (!Number.isFinite(number) || (integer && !Number.isInteger(number))) {
      const message = integer ? "请补全整数；原有数值保持不变。" : "请补全数值，例如 -5 或 0.5；原有数值保持不变。";
      invalid.current = true; setError(message); localWrite(journal, next); errorCallback.current?.(journal, message);
    } else {
      invalid.current = false; setError(null); localWrite(journal, null); errorCallback.current?.(journal, null);
      if (submit) onChange(number);
    }
  }
  useEffect(() => { if (!focused.current && !invalid.current) setRaw(savedText); }, [savedText]);
  useEffect(() => { const recovery = localRead(journal); if (recovery !== null) edit(recovery, false); return () => errorCallback.current?.(journal, null); }, [journal]);
  return <label className="workflow-field" htmlFor={id}><span>{label}</span><input id={id} name={`rule-${id}`} autoComplete="off" spellCheck={false} className="workflow-input" type="text" inputMode={integer ? "numeric" : "decimal"} value={raw} disabled={disabled} aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error` : undefined} placeholder={integer ? "例如 1…" : "例如 -5 或 0.5…"} onFocus={() => { focused.current = true; }} onBlur={() => { focused.current = false; }} onChange={(event) => edit(event.target.value)} />{error && <small id={`${id}-error`} className="workflow-note workflow-note--warning" role="alert">{error}</small>}</label>;
}

type Option = { id: string; name: string };
function Select({ label, value, options, disabled, onChange, optional = false }: { label: string; value: string; options: Option[]; disabled: boolean; onChange: (value: string) => void; optional?: boolean }) {
  const id = useId();
  return <label className="workflow-field" htmlFor={id}><span>{label}</span><select id={id} name={`rule-${id}`} autoComplete="off" className="workflow-select" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}><option value="">{optional ? "未配置" : `请选择${label}`}</option>{value && !options.some((option) => option.id === value) && <option value={value}>不可用引用：{value}（请重新选择）</option>}{options.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}</select></label>;
}
function Text({ label, value, disabled, onChange, long = false }: { label: string; value: unknown; disabled: boolean; onChange: (value: string) => void; long?: boolean }) {
  const id = useId();
  return <label className={`workflow-field ${long ? "workflow-field--wide" : ""}`} htmlFor={id}><span>{label}</span>{long ? <textarea id={id} name={`rule-${id}`} autoComplete="off" className="workflow-textarea" rows={3} value={String(value ?? "")} maxLength={5000} disabled={disabled} onChange={(event) => onChange(event.target.value)} /> : <input id={id} name={`rule-${id}`} autoComplete="off" className="workflow-input" value={String(value ?? "")} maxLength={300} disabled={disabled} onChange={(event) => onChange(event.target.value)} />}</label>;
}
function Check({ label, value, disabled, onChange }: { label: string; value: boolean; disabled: boolean; onChange: (value: boolean) => void }) { const id = useId(); return <label className="workflow-checkbox" htmlFor={id}><input id={id} name={`rule-${id}`} type="checkbox" checked={value} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />{label}</label>; }
function Delete({ label, disabled, onClick }: { label: string; disabled: boolean; onClick: () => void }) { return <button type="button" className="danger-icon-button" disabled={disabled} aria-label={label} onClick={onClick}><Trash2 size={14} aria-hidden="true" /></button>; }
function Add({ label, disabled, onClick }: { label: string; disabled: boolean; onClick: () => void }) { return <button type="button" className="quiet-button" disabled={disabled} onClick={onClick}><Plus size={14} aria-hidden="true" />{label}</button>; }
function Undo({ label, disabled, onClick }: { label: string; disabled: boolean; onClick: () => void }) { return <button type="button" className="quiet-button" disabled={disabled} onClick={onClick}><Undo2 size={14} aria-hidden="true" />{label}</button>; }
function Row({ title, disabled, remove, children }: { title: string; disabled: boolean; remove: () => void; children: ReactNode }) { return <div className="workflow-structured-row"><div className="workflow-structured-row__heading"><strong>{title}</strong><Delete label={`删除${title}`} disabled={disabled} onClick={remove} /></div><div className="workflow-fields">{children}</div></div>; }

export function catalogOf(blueprint: Blueprint): RuleCatalog {
  return (blueprint.relationships?.content.ruleCatalog ?? { playerAttributes: [], relationshipMetrics: [], items: [], flags: [], events: [] }) as RuleCatalog;
}
function subjectsOf(blueprint: Blueprint): Option[] { return [{ id: "player", name: "玩家" }, ...blueprint.characters.map((person) => ({ id: person.id, name: person.name }))]; }
function attributesOf(blueprint: Blueprint, subjectId: string): Array<{ key: string; label: string; min: number; max: number; initial: number }> {
  return subjectId === "player" ? catalogOf(blueprint).playerAttributes : (blueprint.characters.find((person) => person.id === subjectId)?.content.dynamicAttributes ?? []) as Array<{ key: string; label: string; min: number; max: number; initial: number }>;
}
function ScalarValue({ value, type, disabled, scope, onChange }: { value: string | number | boolean; type: string; disabled: boolean; scope: string; onChange: (value: string | number | boolean) => void }) {
  if (type === "number") return <NumberValue label="值" value={value} scope={scope} disabled={disabled} onChange={onChange} />;
  if (type === "boolean") return <Select label="值" value={String(value)} options={[{ id: "true", name: "是" }, { id: "false", name: "否" }]} disabled={disabled} onChange={(next) => onChange(next === "true")} />;
  return <Text label="值" value={value} disabled={disabled} onChange={onChange} />;
}

function InitialOwners({ value, owners, disabled, scope, onChange }: { value: RuleCatalog["items"][number]["initialOwners"]; owners: Option[]; disabled: boolean; scope: string; onChange: (value: RuleCatalog["items"][number]["initialOwners"]) => void }) {
  const keys = useRowKeys(scope, value.length);
  const [removed, setRemoved] = useState<{ owner: typeof value[number]; index: number; uiKey: string } | null>(null);
  return <div className="workflow-field workflow-field--wide"><span>初始持有人</span>{value.map((owner, index) => <div className="workflow-rule-owner" key={keys.current[index]}><Select label="持有人" value={owner.ownerId} options={owners} disabled={disabled} onChange={(ownerId) => onChange(value.map((item, i) => i === index ? { ...item, ownerId } : item))} /><NumberValue label="持有数量" scope={`${scope}.${keys.current[index]}.quantity`} value={owner.quantity} integer disabled={disabled} onChange={(quantity) => onChange(value.map((item, i) => i === index ? { ...item, quantity } : item))} /><Delete label={`删除持有人 ${index + 1}`} disabled={disabled} onClick={() => { setRemoved({ owner, index, uiKey: keys.current[index] }); keys.current.splice(index, 1); onChange(value.filter((_, i) => i !== index)); }} /></div>)}{removed && <Undo label="撤销删除持有人" disabled={disabled} onClick={() => { const owners = [...value]; owners.splice(Math.min(removed.index, owners.length), 0, removed.owner); keys.current.splice(removed.index, 0, removed.uiKey); onChange(owners); setRemoved(null); }} />}<Add label="添加初始持有人" disabled={disabled || value.length >= owners.length} onClick={() => onChange([...value, { ownerId: owners.find((owner) => !value.some((initial) => initial.ownerId === owner.id))?.id ?? "player", quantity: 1 }])} /><small className="workflow-entry-hint">留空表示开篇尚未获得，后续应有明确获得来源。</small></div>;
}

export function RuleCatalogEditor({ value, blueprint, disabled, scope, onChange }: { value: RuleCatalog; blueprint: Blueprint; disabled: boolean; scope: string; onChange: (value: RuleCatalog) => void }) {
  const owners = subjectsOf(blueprint);
  const [removed, setRemoved] = useState<{ key: keyof RuleCatalog; row: RuleCatalog[keyof RuleCatalog][number]; index: number; uiKey?: string } | null>(null);
  const playerKeys = useRowKeys(`${scope}.players`, value.playerAttributes.length);
  const relationshipKeys = useRowKeys(`${scope}.relationships`, value.relationshipMetrics.length);
  const flagKeys = useRowKeys(`${scope}.flags`, value.flags.length);
  const keys: Record<string, { current: string[] }> = { playerAttributes: playerKeys, relationshipMetrics: relationshipKeys, flags: flagKeys };
  const patch = <K extends keyof RuleCatalog>(key: K, next: RuleCatalog[K]) => {
    if (next.length < value[key].length) {
      const removed = value[key].findIndex((row) => !(next as unknown[]).includes(row));
      if (removed >= 0) {
        setRemoved({ key, row: value[key][removed], index: removed, uiKey: keys[key]?.current[removed] });
        keys[key]?.current.splice(removed, 1);
      }
    }
    onChange({ ...value, [key]: next });
  };
  const section = (title: string, help: string, children: ReactNode) => <fieldset className="workflow-fieldset workflow-rule-catalog"><legend>{title}</legend><p className="workflow-entry-hint">{help}</p>{children}</fieldset>;
  const metric = (row: RuleCatalog["playerAttributes"][number], index: number, edit: (update: Partial<typeof row>) => void, prefix: string) => <><Text label="属性标识（英文字母 / 数字 / 下划线）" value={row.key} disabled={disabled} onChange={(key) => edit({ key })} /><Text label="显示名称" value={row.label} disabled={disabled} onChange={(label) => edit({ label })} /><NumberValue label="最小值" scope={`${scope}.${prefix}.${keys[prefix]?.current[index] ?? index}.min`} value={row.min} disabled={disabled} onChange={(min) => edit({ min })} /><NumberValue label="最大值" scope={`${scope}.${prefix}.${keys[prefix]?.current[index] ?? index}.max`} value={row.max} disabled={disabled} onChange={(max) => edit({ max })} /><NumberValue label="初始值" scope={`${scope}.${prefix}.${keys[prefix]?.current[index] ?? index}.initial`} value={row.initial} disabled={disabled} onChange={(initial) => edit({ initial })} /></>;
  return <div className="workflow-rule-catalogs"><p className="workflow-note">先定义故事实际需要的状态，再在结局和分支中引用。各类目录都可留空；人物独有属性仍在人物详情定义。修改名称不会重建道具或事件标识。</p>{removed && <div className="workflow-rule-undo" role="status"><span>已删除一项规则定义，既有引用需重新检查。</span><Undo label="撤销删除定义" disabled={disabled} onClick={() => { const rows = [...value[removed.key]]; rows.splice(Math.min(removed.index, rows.length), 0, removed.row); if (removed.uiKey) keys[removed.key]?.current.splice(removed.index, 0, removed.uiKey); onChange({ ...value, [removed.key]: rows }); setRemoved(null); }} /></div>}
    {section("玩家属性", "玩家的能力、资源或数值。人物属性请在对应人物详情中维护。", <>{value.playerAttributes.map((row, index) => <Row key={playerKeys.current[index]} title={`玩家属性 ${index + 1}`} disabled={disabled} remove={() => patch("playerAttributes", value.playerAttributes.filter((_, i) => i !== index))}>{metric(row, index, (update) => patch("playerAttributes", value.playerAttributes.map((item, i) => i === index ? { ...item, ...update } : item)), "playerAttributes")}</Row>)}<Add label="添加玩家属性" disabled={disabled || value.playerAttributes.length >= 100} onClick={() => patch("playerAttributes", [...value.playerAttributes, { key: newKey("attribute"), label: "新属性", min: 0, max: 100, initial: 0 }])} /></>)}
    {section("关系指标", "关系有方向：谁对谁的信任、好感等。此处定义可计算数值，关系叙述保留在上方。", <>{value.relationshipMetrics.map((row, index) => { const edit = (update: Partial<typeof row>) => patch("relationshipMetrics", value.relationshipMetrics.map((item, i) => i === index ? { ...item, ...update } : item)); return <Row key={relationshipKeys.current[index]} title={`关系指标 ${index + 1}`} disabled={disabled} remove={() => patch("relationshipMetrics", value.relationshipMetrics.filter((_, i) => i !== index))}><Select label="关系发起者" value={row.fromId} options={owners} disabled={disabled} onChange={(fromId) => edit({ fromId })} /><Select label="关系对象" value={row.toId} options={owners.filter((owner) => owner.id !== row.fromId)} disabled={disabled} onChange={(toId) => edit({ toId })} />{metric(row, index, edit, "relationshipMetrics")}</Row>; })}<Add label="添加关系指标" disabled={disabled || owners.length < 2 || value.relationshipMetrics.length >= 1000} onClick={() => patch("relationshipMetrics", [...value.relationshipMetrics, { key: newKey("relationship"), label: "新关系指标", fromId: owners[0].id, toId: owners[1].id, min: 0, max: 100, initial: 0 }])} /></>)}
    {section("关键道具", "定义道具特性和开篇持有人。后续获得、消耗与转交请在章节或选项效果中登记。", <>{value.items.map((row, index) => { const edit = (update: Partial<typeof row>) => patch("items", value.items.map((item, i) => i === index ? { ...item, ...update } : item)); return <Row key={row.id} title={`道具 ${index + 1}`} disabled={disabled} remove={() => patch("items", value.items.filter((_, i) => i !== index))}><Text label="道具名称" value={row.name} disabled={disabled} onChange={(name) => edit({ name })} /><Text label="道具说明" value={row.description} disabled={disabled} long onChange={(description) => edit({ description })} /><div className="workflow-checkboxes workflow-field--wide"><Check label="唯一道具（世界中仅一件）" value={row.unique} disabled={disabled} onChange={(unique) => edit({ unique, ...(unique ? { stackable: false } : {}) })} /><Check label="可消耗" value={row.consumable} disabled={disabled} onChange={(consumable) => edit({ consumable })} /><Check label="可叠加" value={row.stackable} disabled={disabled || row.unique} onChange={(stackable) => edit({ stackable })} /></div><InitialOwners value={row.initialOwners} owners={owners} disabled={disabled} scope={`${scope}.${row.id}.owners`} onChange={(initialOwners) => edit({ initialOwners })} /><small className="workflow-entry-hint workflow-field--wide">稳定标识：{row.id}</small></Row>; })}<Add label="添加关键道具" disabled={disabled || value.items.length >= 500} onClick={() => patch("items", [...value.items, { id: newKey("item"), name: "新道具", description: "", unique: false, consumable: false, stackable: false, initialOwners: [] }])} /></>)}
    {section("故事标记（Flag）", "用明确状态表示已调查、阵营或阶段等事实。初值类型决定后续规则与效果可填写的值。", <>{value.flags.map((row, index) => { const edit = (update: Partial<typeof row>) => patch("flags", value.flags.map((item, i) => i === index ? { ...item, ...update } : item)); return <Row key={flagKeys.current[index]} title={`标记 ${index + 1}`} disabled={disabled} remove={() => patch("flags", value.flags.filter((_, i) => i !== index))}><Text label="标记标识" value={row.key} disabled={disabled} onChange={(key) => edit({ key })} /><Text label="显示名称" value={row.label} disabled={disabled} onChange={(label) => edit({ label })} /><Select label="值类型" value={row.type} options={[{ id: "boolean", name: "是 / 否" }, { id: "number", name: "数值" }, { id: "string", name: "文字" }]} disabled={disabled} onChange={(type) => edit({ type: type as typeof row.type, initial: type === "boolean" ? false : type === "number" ? 0 : "" })} /><ScalarValue value={row.initial} type={row.type} scope={`${scope}.flag.${flagKeys.current[index]}`} disabled={disabled} onChange={(initial) => edit({ initial })} /></Row>; })}<Add label="添加故事标记" disabled={disabled || value.flags.length >= 500} onClick={() => patch("flags", [...value.flags, { key: newKey("flag"), label: "新标记", type: "boolean", initial: false }])} /></>)}
    {section("关键事件", "记录一次性发生的剧情事实。初始已发生表示故事开篇之前已经发生。", <>{value.events.map((row, index) => <Row key={row.id} title={`事件 ${index + 1}`} disabled={disabled} remove={() => patch("events", value.events.filter((_, i) => i !== index))}><Text label="事件名称" value={row.name} disabled={disabled} onChange={(name) => patch("events", value.events.map((item, i) => i === index ? { ...item, name } : item))} /><Check label="初始已发生" value={row.initial} disabled={disabled} onChange={(initial) => patch("events", value.events.map((item, i) => i === index ? { ...item, initial } : item))} /><small className="workflow-entry-hint workflow-field--wide">稳定标识：{row.id}</small></Row>)}<Add label="添加关键事件" disabled={disabled || value.events.length >= 500} onClick={() => patch("events", [...value.events, { id: newKey("event"), name: "新事件", initial: false }])} /></>)}
  </div>;
}

const operators = [{ id: "gte", name: "大于或等于 ≥" }, { id: "gt", name: "大于 >" }, { id: "lte", name: "小于或等于 ≤" }, { id: "lt", name: "小于 <" }, { id: "eq", name: "等于 =" }, { id: "neq", name: "不等于 ≠" }];
const conditionKinds = [{ id: "always", name: "无额外门槛" }, { id: "all", name: "全部满足（且）" }, { id: "any", name: "任一满足（或）" }, { id: "not", name: "不满足" }, { id: "attribute", name: "人物 / 玩家属性" }, { id: "relationship", name: "关系指标" }, { id: "item", name: "持有道具" }, { id: "flag", name: "故事标记" }, { id: "event", name: "关键事件" }, { id: "narrative", name: "叙事审核" }];
function newCondition(kind: string, blueprint: Blueprint): RuleCondition | null {
  const catalog = catalogOf(blueprint); const subjectId = blueprint.characters[0]?.id ?? "player";
  switch (kind) {
    case "always": return { kind };
    case "all": case "any": return { kind, conditions: [{ kind: "always" }] };
    case "not": return { kind, condition: { kind: "always" } };
    case "attribute": return { kind, subjectId, key: attributesOf(blueprint, subjectId)[0]?.key ?? "", op: "gte", value: 0 };
    case "relationship": { const metric = catalog.relationshipMetrics[0]; return { kind, fromId: metric?.fromId ?? "player", toId: metric?.toId ?? subjectId, key: metric?.key ?? "", op: "gte", value: 0 }; }
    case "item": return { kind, ownerId: "player", itemId: catalog.items[0]?.id ?? "", op: "gte", value: 1 };
    case "flag": { const flag = catalog.flags[0]; return { kind, key: flag?.key ?? "", op: "eq", value: flag?.initial ?? false }; }
    case "event": return { kind, eventId: catalog.events[0]?.id ?? "", occurred: true };
    case "narrative": return { kind, text: "" };
    default: return null;
  }
}

export function RuleConditionEditor({ label, value, blueprint, disabled, scope, onChange, depth = 0 }: { label: string; value: RuleCondition | null; blueprint: Blueprint; disabled: boolean; scope: string; onChange: (value: RuleCondition | null) => void; depth?: number }) {
  const catalog = catalogOf(blueprint); const subjects = subjectsOf(blueprint);
  const children = value?.kind === "all" || value?.kind === "any" ? value.conditions : [];
  const childKeys = useRowKeys(`${scope}.children`, children.length);
  const [removed, setRemoved] = useState<{ condition: RuleCondition; index: number; uiKey: string } | null>(null);
  const removeChild = (index: number) => {
    if (value?.kind !== "all" && value?.kind !== "any") return;
    setRemoved({ condition: value.conditions[index], index, uiKey: childKeys.current[index] }); childKeys.current.splice(index, 1);
    onChange({ ...value, conditions: value.conditions.filter((_, i) => i !== index) });
  };
  const options = conditionKinds.filter((option) => depth < 7 || !["all", "any", "not"].includes(option.id) || option.id === value?.kind);
  const update = (patch: object) => value && onChange({ ...value, ...patch } as RuleCondition);
  const context = useContext(NumberDraftContext);
  const parsed = depth === 0 && value ? conditionSchema.safeParse(value) : null;
  const definitionErrors = parsed?.success ? validateCondition(parsed.data, catalog, blueprint.characters) : [];
  const evaluation = parsed?.success && !definitionErrors.length ? evaluateCondition(parsed.data, buildInitialRuleState(blueprint)) : null;
  const conditionError = parsed && !parsed.success ? "请补全当前规则的引用和条件内容。" : null;
  const errorCallback = useRef(context?.onError); errorCallback.current = context?.onError;
  useEffect(() => { if (depth !== 0) return; errorCallback.current?.(`${scope}.condition`, conditionError); return () => errorCallback.current?.(`${scope}.condition`, null); }, [conditionError, scope, depth]);
  const compare = (integer = false) => value && "op" in value && "value" in value ? <><Select label="比较方式" value={value.op} options={operators} disabled={disabled} onChange={(op) => update({ op })} /><NumberValue label={integer ? "数量" : "目标值"} value={value.value} scope={`${scope}.value`} integer={integer} disabled={disabled} onChange={(next) => update({ value: next })} /></> : null;
  return <fieldset className={`workflow-fieldset workflow-rule ${depth ? "workflow-rule--nested" : "workflow-field--wide"}`}><legend>{label}</legend><div className="workflow-fields"><Select label="条件类型" value={value?.kind ?? ""} options={options} optional disabled={disabled} onChange={(kind) => { setRemoved(null); onChange(newCondition(kind, blueprint)); }} />
    {!value && <p className="workflow-entry-hint">尚未配置。请选择明确的规则；确实没有额外门槛时请选择“无额外门槛”。</p>}
    {value?.kind === "always" && <p className="workflow-entry-hint">明确表示不附加状态门槛；仍需到达对应剧情节点。</p>}
    {(value?.kind === "all" || value?.kind === "any") && <div className="workflow-rule-children workflow-field--wide">{value.conditions.map((condition, index) => <div className="workflow-rule-child" key={childKeys.current[index]}><RuleConditionEditor label={`子条件 ${index + 1}`} value={condition} blueprint={blueprint} disabled={disabled} scope={`${scope}.${childKeys.current[index]}`} depth={depth + 1} onChange={(next) => next ? update({ conditions: value.conditions.map((row, i) => i === index ? next : row) }) : removeChild(index)} /><Delete label={`删除子条件 ${index + 1}`} disabled={disabled} onClick={() => removeChild(index)} /></div>)}{removed && <Undo label="撤销删除子条件" disabled={disabled} onClick={() => { const conditions = [...value.conditions]; conditions.splice(Math.min(removed.index, conditions.length), 0, removed.condition); childKeys.current.splice(removed.index, 0, removed.uiKey); update({ conditions }); setRemoved(null); }} />}<Add label="添加子条件" disabled={disabled || value.conditions.length >= 200} onClick={() => update({ conditions: [...value.conditions, { kind: "always" }] })} /></div>}
    {value?.kind === "not" && <RuleConditionEditor label="需要不成立的条件" value={value.condition} blueprint={blueprint} disabled={disabled} scope={`${scope}.not`} depth={depth + 1} onChange={(next) => next && update({ condition: next })} />}
    {value?.kind === "attribute" && <><Select label="属性所属者" value={value.subjectId} options={subjects} disabled={disabled} onChange={(subjectId) => update({ subjectId, key: attributesOf(blueprint, subjectId)[0]?.key ?? "" })} /><Select label="属性" value={value.key} options={attributesOf(blueprint, value.subjectId).map((attribute) => ({ id: attribute.key, name: `${attribute.label}（${attribute.min}–${attribute.max}）` }))} disabled={disabled} onChange={(key) => update({ key })} />{!attributesOf(blueprint, value.subjectId).length && <p className="workflow-entry-hint">此对象尚无属性。请先在人物详情或规则底座中定义。</p>}{compare()}</>}
    {value?.kind === "relationship" && <><Select label="关系指标" value={JSON.stringify([value.fromId, value.toId, value.key])} options={catalog.relationshipMetrics.map((metric) => ({ id: JSON.stringify([metric.fromId, metric.toId, metric.key]), name: `${subjects.find((subject) => subject.id === metric.fromId)?.name ?? "缺失对象"} → ${subjects.find((subject) => subject.id === metric.toId)?.name ?? "缺失对象"} / ${metric.label}` }))} disabled={disabled} onChange={(selected) => { if (!selected) return; const [fromId, toId, key] = JSON.parse(selected) as string[]; update({ fromId, toId, key }); }} />{compare()}</>}
    {value?.kind === "item" && <><Select label="持有人" value={value.ownerId} options={subjects} disabled={disabled} onChange={(ownerId) => update({ ownerId })} /><Select label="道具" value={value.itemId} options={catalog.items.map((item) => ({ id: item.id, name: item.name }))} disabled={disabled} onChange={(itemId) => update({ itemId })} />{compare(true)}</>}
    {value?.kind === "flag" && <><Select label="故事标记" value={value.key} options={catalog.flags.map((flag) => ({ id: flag.key, name: flag.label }))} disabled={disabled} onChange={(key) => update({ key, value: catalog.flags.find((flag) => flag.key === key)?.initial ?? false })} /><Select label="比较方式" value={value.op} options={operators.filter((operator) => ["eq", "neq"].includes(operator.id))} disabled={disabled} onChange={(op) => update({ op })} /><ScalarValue type={catalog.flags.find((flag) => flag.key === value.key)?.type ?? typeof value.value} value={value.value} scope={`${scope}.flag`} disabled={disabled} onChange={(next) => update({ value: next })} /></>}
    {value?.kind === "event" && <><Select label="关键事件" value={value.eventId} options={catalog.events.map((event) => ({ id: event.id, name: event.name }))} disabled={disabled} onChange={(eventId) => update({ eventId })} /><Select label="发生状态" value={String(value.occurred)} options={[{ id: "true", name: "已经发生" }, { id: "false", name: "尚未发生" }]} disabled={disabled} onChange={(occurred) => update({ occurred: occurred === "true" })} /></>}
    {value?.kind === "narrative" && <><Text label="待审核的叙事条件" value={value.text} long disabled={disabled} onChange={(text) => update({ text })} /><p className="workflow-note workflow-field--wide">叙事条件由作者与 AI 审核，代码不会自动判定成立；求值结果为待验证。</p></>}
  </div>{conditionError && <p className="workflow-note workflow-note--warning" role="alert">{conditionError}</p>}{depth === 0 && value && <details className="workflow-rule-evaluation"><summary>查看初态求值：{evaluation?.status ?? "UNKNOWN"} · {evaluation?.status === "TRUE" ? "条件成立" : evaluation?.status === "FALSE" ? "条件不成立" : "待验证"}</summary><p className="workflow-entry-hint">仅根据第二阶段定义的初始状态求值，帮助核对配置；不代表后续路线可达性，也不会执行剧情。</p>{(definitionErrors.length > 0 || evaluation?.reasons.length) ? <ul>{(definitionErrors.length ? definitionErrors : evaluation?.reasons ?? []).map((reason, index) => <li key={index}>{reason}</li>)}</ul> : !evaluation && <p className="workflow-entry-hint">规则尚未配置完整。</p>}</details>}</fieldset>;
}

const effectKinds = [{ id: "attributeDelta", name: "改变属性" }, { id: "relationshipDelta", name: "改变关系指标" }, { id: "grantItem", name: "获得道具" }, { id: "consumeItem", name: "消耗道具" }, { id: "transferItem", name: "转交道具" }, { id: "setFlag", name: "设置故事标记" }, { id: "recordEvent", name: "记录事件发生" }];
function newEffect(kind: string, blueprint: Blueprint): RuleEffect {
  const catalog = catalogOf(blueprint); const subjectId = blueprint.characters[0]?.id ?? "player";
  switch (kind) {
    case "relationshipDelta": { const metric = catalog.relationshipMetrics[0]; return { kind, fromId: metric?.fromId ?? "player", toId: metric?.toId ?? subjectId, key: metric?.key ?? "", delta: 0 }; }
    case "grantItem": case "consumeItem": return { kind, ownerId: "player", itemId: catalog.items[0]?.id ?? "", quantity: 1 };
    case "transferItem": return { kind, fromId: "player", toId: subjectId, itemId: catalog.items[0]?.id ?? "", quantity: 1 };
    case "setFlag": return { kind, key: catalog.flags[0]?.key ?? "", value: catalog.flags[0]?.initial ?? false };
    case "recordEvent": return { kind, eventId: catalog.events[0]?.id ?? "" };
    default: return { kind: "attributeDelta", subjectId, key: attributesOf(blueprint, subjectId)[0]?.key ?? "", delta: 0 };
  }
}

export function RuleEffectsEditor({ value, blueprint, disabled, scope, onChange }: { value: RuleEffect[]; blueprint: Blueprint; disabled: boolean; scope: string; onChange: (value: RuleEffect[]) => void }) {
  const catalog = catalogOf(blueprint); const subjects = subjectsOf(blueprint);
  const rowKeys = useRowKeys(scope, value.length);
  const [removed, setRemoved] = useState<{ effect: RuleEffect; index: number; uiKey: string } | null>(null);
  return <fieldset className="workflow-fieldset workflow-field--wide workflow-rule-effects"><legend>状态效果 · {value.length} 项</legend><p className="workflow-entry-hint">按列表顺序发生。只登记本章或本次选择确定产生的变化；可选事件的效果应放在对应选项。文字效果保留为说明。</p>{value.map((effect, index) => {
    const update = (patch: object) => onChange(value.map((row, i) => i === index ? { ...effect, ...patch } as RuleEffect : row));
    return <Row key={rowKeys.current[index] ?? (rowKeys.current[index] = newKey("effect"))} title={`效果 ${index + 1}`} disabled={disabled} remove={() => { setRemoved({ effect, index, uiKey: rowKeys.current[index] }); rowKeys.current.splice(index, 1); onChange(value.filter((_, i) => i !== index)); }}><Select label="效果类型" value={effect.kind} options={effectKinds} disabled={disabled} onChange={(kind) => onChange(value.map((row, i) => i === index ? newEffect(kind, blueprint) : row))} />
      {effect.kind === "attributeDelta" && <><Select label="属性所属者" value={effect.subjectId} options={subjects} disabled={disabled} onChange={(subjectId) => update({ subjectId, key: attributesOf(blueprint, subjectId)[0]?.key ?? "" })} /><Select label="属性" value={effect.key} options={attributesOf(blueprint, effect.subjectId).map((attribute) => ({ id: attribute.key, name: attribute.label }))} disabled={disabled} onChange={(key) => update({ key })} /><NumberValue label="变化量（可为负数）" value={effect.delta} scope={`${scope}.${rowKeys.current[index]}.delta`} disabled={disabled} onChange={(delta) => update({ delta })} /></>}
      {effect.kind === "relationshipDelta" && <><Select label="关系指标" value={JSON.stringify([effect.fromId, effect.toId, effect.key])} options={catalog.relationshipMetrics.map((metric) => ({ id: JSON.stringify([metric.fromId, metric.toId, metric.key]), name: `${subjects.find((subject) => subject.id === metric.fromId)?.name ?? "缺失对象"} → ${subjects.find((subject) => subject.id === metric.toId)?.name ?? "缺失对象"} / ${metric.label}` }))} disabled={disabled} onChange={(selected) => { if (!selected) return; const [fromId, toId, key] = JSON.parse(selected) as string[]; update({ fromId, toId, key }); }} /><NumberValue label="变化量（可为负数）" value={effect.delta} scope={`${scope}.${rowKeys.current[index]}.delta`} disabled={disabled} onChange={(delta) => update({ delta })} /></>}
      {(effect.kind === "grantItem" || effect.kind === "consumeItem" || effect.kind === "transferItem") && <>{effect.kind === "transferItem" ? <><Select label="转出者" value={effect.fromId} options={subjects} disabled={disabled} onChange={(fromId) => update({ fromId })} /><Select label="接收者" value={effect.toId} options={subjects.filter((subject) => subject.id !== effect.fromId)} disabled={disabled} onChange={(toId) => update({ toId })} /></> : <Select label="持有人" value={effect.ownerId} options={subjects} disabled={disabled} onChange={(ownerId) => update({ ownerId })} />}<Select label="道具" value={effect.itemId} options={catalog.items.map((item) => ({ id: item.id, name: item.name }))} disabled={disabled} onChange={(itemId) => update({ itemId })} /><NumberValue label="数量" value={effect.quantity} scope={`${scope}.${rowKeys.current[index]}.quantity`} integer disabled={disabled} onChange={(quantity) => update({ quantity })} /></>}
      {effect.kind === "setFlag" && <><Select label="故事标记" value={effect.key} options={catalog.flags.map((flag) => ({ id: flag.key, name: flag.label }))} disabled={disabled} onChange={(key) => update({ key, value: catalog.flags.find((flag) => flag.key === key)?.initial ?? false })} /><ScalarValue type={catalog.flags.find((flag) => flag.key === effect.key)?.type ?? typeof effect.value} value={effect.value} disabled={disabled} scope={`${scope}.${rowKeys.current[index]}.flag`} onChange={(next) => update({ value: next })} /></>}
      {effect.kind === "recordEvent" && <Select label="关键事件" value={effect.eventId} options={catalog.events.map((event) => ({ id: event.id, name: event.name }))} disabled={disabled} onChange={(eventId) => update({ eventId })} />}
    </Row>;
  })}{removed && <Undo label="撤销删除状态效果" disabled={disabled} onClick={() => { const effects = [...value]; effects.splice(Math.min(removed.index, effects.length), 0, removed.effect); rowKeys.current.splice(removed.index, 0, removed.uiKey); onChange(effects); setRemoved(null); }} />}<Add label="添加状态效果" disabled={disabled || value.length >= 200} onClick={() => { rowKeys.current.push(newKey("effect")); onChange([...value, newEffect("attributeDelta", blueprint)]); }} />{!value.length && <small className="workflow-entry-hint">未登记数值、道具、标记或事件变化。</small>}</fieldset>;
}

export function InitialRuleSummary({ fieldKey, value, blueprint }: { fieldKey: string; value: unknown; blueprint: Blueprint }) {
  const catalog = catalogOf(blueprint); const subjects = subjectsOf(blueprint);
  const baseline = buildInitialRuleState(blueprint);
  let lines: string[] = [];
  if (fieldKey === "characterAttributes") lines = blueprint.characters.filter((person) => Object.hasOwn(baseline.attributes, person.id)).flatMap((person) => attributesOf(blueprint, person.id).map((attribute) => `${person.name} / ${attribute.label}：${attribute.initial}`));
  if (fieldKey === "playerAttributes") lines = catalog.playerAttributes.map((attribute) => `${attribute.label}：${attribute.initial}`);
  if (fieldKey === "characterRelationships") lines = catalog.relationshipMetrics.map((metric) => `${subjects.find((subject) => subject.id === metric.fromId)?.name ?? metric.fromId} → ${subjects.find((subject) => subject.id === metric.toId)?.name ?? metric.toId} / ${metric.label}：${metric.initial}`);
  if (fieldKey === "inventory") lines = catalog.items.flatMap((item) => item.initialOwners.map((owner) => `${subjects.find((subject) => subject.id === owner.ownerId)?.name ?? owner.ownerId} / ${item.name} × ${owner.quantity}`));
  if (fieldKey === "historicalEvents") lines = catalog.events.filter((event) => event.initial).map((event) => event.name);
  if (fieldKey === "flags") lines = catalog.flags.map((flag) => `${flag.label}：${typeof flag.initial === "boolean" ? flag.initial ? "是" : "否" : flag.initial}`);
  return <div className="workflow-rule-summary"><p className="workflow-entry-hint">以下为人物详情和规则底座的初态定义。需要修改时，请返回第二阶段的对应定义；点击“按前置规则同步初态”会用此定义替换下方已保存的旧值。</p>{lines.length ? <ul>{lines.map((line, index) => <li key={index}>{line}</li>)}</ul> : <p className="workflow-entry-hint">规则底座未定义此类初态。</p>}<details><summary>查看当前已保存的初态（只读）</summary><pre className="workflow-code">{JSON.stringify(value, null, 2)}</pre></details></div>;
}
