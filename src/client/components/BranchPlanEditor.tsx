import { useRef, useState } from "react";
import { Plus, Trash2, Undo2 } from "lucide-react";
import { emptyBranchPlan } from "../../shared/workflow";
import type { BranchPlan } from "../../shared/workflow";
import { branchPlanErrors } from "../../shared/workflowQuality";
import { FormField } from "./WorkflowFieldEditors";

export function BranchPlanEditor({ value, scope, disabled, enabled, onChange }: {
  value: BranchPlan | undefined;
  scope: string;
  disabled: boolean;
  enabled: boolean;
  onChange: (value: BranchPlan) => void;
}) {
  const plan = value ?? emptyBranchPlan();
  const [removed, setRemoved] = useState<{ option: BranchPlan["options"][number]; index: number } | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const errors = enabled ? branchPlanErrors(value) : [];
  const patch = (update: Partial<BranchPlan>) => onChange({ ...plan, ...update });
  function addOption() {
    const id = `option_${crypto.randomUUID().replaceAll("-", "")}`;
    patch({ options: [...plan.options, { id, label: "", description: "" }] });
    requestAnimationFrame(() => document.getElementById(`${scope}-${id}-label`)?.focus());
  }
  return <div className="workflow-branch-plan">
    <fieldset className="workflow-fieldset" disabled={disabled}>
      <legend>触发安排</legend>
      <p className="workflow-entry-hint">这里定义玩家何时遇到这个选择。“阶段必需项”只决定创作审核要求，不决定剧情是否触发。</p>
      <div className="workflow-fields">
        <FormField field={{ key: "triggerMode", label: "触发类型", type: "text", required: true }} kind="criticalBranch" value={plan.triggerMode} disabled={disabled} candidates={[]} scope={scope} onChange={(triggerMode) => patch({ triggerMode: triggerMode as BranchPlan["triggerMode"] })} />
        <FormField field={{ key: "triggerTiming", label: "触发时机", type: "text", required: true }} kind="criticalBranch" value={plan.triggerTiming} disabled={disabled} candidates={[]} scope={scope} onChange={(triggerTiming) => patch({ triggerTiming: String(triggerTiming) })} />
        {plan.triggerMode === "CONDITIONAL" && <FormField field={{ key: "triggerConditions", label: "触发条件（全部满足）", type: "textList", required: true }} kind="criticalBranch" value={plan.triggerConditions} disabled={disabled} candidates={[]} scope={scope} onChange={(triggerConditions) => patch({ triggerConditions: triggerConditions as string[] })} />}
      </div>
      {plan.triggerMode === "ALWAYS" && <p className="workflow-entry-hint">到达所填剧情节点时必定出现此分支，不附加额外条件。已有条件草稿会保留，切回条件触发后可继续编辑。</p>}
    </fieldset>
    <fieldset className="workflow-fieldset" disabled={disabled}>
      <legend>分支选项 · {plan.options.length} 项</legend>
      <p className="workflow-entry-hint">至少列出两个玩家可以直接选择的具体行动。可补充各选项带来的直接差异，后续详情将沿用这些选项。</p>
      {plan.options.map((option, index) => <div className="workflow-structured-row" key={option.id}>
        <div className="workflow-structured-row__heading"><strong>选项 {index + 1}</strong><button className="danger-icon-button" type="button" disabled={disabled} aria-label={`删除分支选项 ${index + 1}`} onClick={() => { setRemoved({ option, index }); patch({ options: plan.options.filter((_, i) => i !== index) }); requestAnimationFrame(() => addButton.current?.focus()); }}><Trash2 size={14} aria-hidden="true" /></button></div>
        <div className="workflow-fields">
          <label className="workflow-field" htmlFor={`${scope}-${option.id}-label`}><span>选项文字 *</span><input id={`${scope}-${option.id}-label`} name={`${scope}-${option.id}-label`} autoComplete="off" aria-required="true" className="workflow-input" value={option.label} maxLength={300} disabled={disabled} placeholder="例如：先向周叔询问旧书的来历…" onChange={(event) => patch({ options: plan.options.map((row, i) => i === index ? { ...row, label: event.target.value } : row) })} /></label>
          <label className="workflow-field" htmlFor={`${scope}-${option.id}-description`}><span>行动与直接影响</span><textarea id={`${scope}-${option.id}-description`} name={`${scope}-${option.id}-description`} autoComplete="off" className="workflow-textarea" value={option.description} rows={2} maxLength={5000} disabled={disabled} placeholder="例如：获得周叔记忆中的线索，书页痕迹留待之后核实…" onChange={(event) => patch({ options: plan.options.map((row, i) => i === index ? { ...row, description: event.target.value } : row) })} /></label>
        </div>
      </div>)}
      <div className="workflow-actions"><button ref={addButton} className="quiet-button" type="button" disabled={disabled || plan.options.length >= 100} onClick={addOption}><Plus size={14} aria-hidden="true" />添加分支选项</button>{removed && <button className="quiet-button" type="button" disabled={disabled || plan.options.length >= 100 || plan.options.some((option) => option.id === removed.option.id)} onClick={() => { const options = [...plan.options]; options.splice(Math.min(removed.index, options.length), 0, removed.option); patch({ options }); setRemoved(null); }}><Undo2 size={14} aria-hidden="true" />撤销删除选项</button>}</div>
    </fieldset>
    <div aria-live="polite" aria-atomic="true">{errors.length > 0 && <div className="workflow-note workflow-note--warning"><strong>确认清单前请补全</strong><ul>{errors.map((error) => <li key={error}>{error}</li>)}</ul></div>}</div>
  </div>;
}
