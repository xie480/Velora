import { useState } from "react";
import type { Blueprint, WorkflowEntity } from "../../shared/workflow";
import { getRequirementEvidence, getStoryRequirements, MAX_REQUIREMENT_EVIDENCE, requirementCoverage } from "../../shared/workflowQuality";
import type { RequirementEvidence } from "../../shared/workflowQuality";

const pageSize = 20;
function Pagination({ page, total, onChange }: { page: number; total: number; onChange: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return pages <= 1 ? null : <div className="workflow-actions" aria-label="创作要求分页"><button type="button" className="quiet-button" disabled={page === 0} onClick={() => onChange(page - 1)}>上一页</button><span role="status">第 {page + 1} / {pages} 页</span><button type="button" className="quiet-button" disabled={page + 1 >= pages} onClick={() => onChange(page + 1)}>下一页</button></div>;
}

/** Evidence is editable authoring content; it does not approve a requirement or prove prose semantics. */
export function RequirementEvidenceEditor({ blueprint, entity, disabled, onChange }: { blueprint: Blueprint; entity: WorkflowEntity; disabled: boolean; onChange: (value: RequirementEvidence[]) => void }) {
  const [requestedPage, setPage] = useState(0);
  const [rawDrafts, setRawDrafts] = useState<{ entityId: string; values: Record<string, string> }>({ entityId: entity.id, values: {} });
  let drafts = rawDrafts;
  if (rawDrafts.entityId !== entity.id) { drafts = { entityId: entity.id, values: {} }; setRawDrafts(drafts); }
  const sameText = (left: string, right: string) => left.trim().normalize("NFC") === right.trim().normalize("NFC");
  const requirements = getStoryRequirements(blueprint).filter((row) => row.kinds.includes(entity.kind));
  const evidence = getRequirementEvidence(entity);
  const page = Math.min(requestedPage, Math.max(0, Math.ceil(requirements.length / pageSize) - 1));
  const stale = evidence.filter((row) => !requirements.some((requirement) => requirement.id === row.requirementId && sameText(requirement.text, row.requirementText)));
  if (!requirements.length && !stale.length) return null;
  function change(requirementId: string, requirementText: string, text: string) {
    setRawDrafts({ entityId: entity.id, values: { ...drafts.values, [requirementId]: text } });
    if (!text.trim() && !evidence.some((row) => row.requirementId === requirementId)) return;
    const rest = evidence.filter((row) => row.requirementId !== requirementId);
    onChange(text.trim() ? [...rest, { requirementId, requirementText, evidence: text }] : rest);
  }
  return <section className="workflow-summary" aria-label="用户要求落实依据">
    <h3 className="workflow-section-title">用户要求落实依据</h3>
    <p className="workflow-note">选择适用于本对象的要求并填写具体事件、选项或核对依据。留空表示尚未在这里落实；保存后仍需审批。禁改设定的依据供作者核对，不代表系统已证明全局符合。</p>
    {requirements.slice(page * pageSize, (page + 1) * pageSize).map((requirement) => {
      const current = evidence.find((row) => row.requirementId === requirement.id && sameText(row.requirementText, requirement.text));
      const id = `${entity.id}-${requirement.id}-evidence`;
      return <label className="workflow-field" key={requirement.id} htmlFor={id}><span>{requirement.label}：{requirement.text}</span><small>{requirement.field === "forbiddenChanges" ? "说明本对象如何核对此设定" : "说明本对象如何落实此要求"}</small><textarea id={id} className="workflow-textarea" rows={2} maxLength={5000} disabled={disabled || (!current && evidence.length >= MAX_REQUIREMENT_EVIDENCE)} value={drafts.values[requirement.id] ?? current?.evidence ?? ""} onChange={(event) => change(requirement.id, requirement.text, event.target.value)} onBlur={() => setRawDrafts((previous) => { const values = { ...previous.values }; delete values[requirement.id]; return { entityId: entity.id, values }; })} /></label>;
    })}
    <Pagination page={page} total={requirements.length} onChange={setPage} />
    {evidence.length >= MAX_REQUIREMENT_EVIDENCE && <p className="workflow-note">本对象最多记录 {MAX_REQUIREMENT_EVIDENCE} 项依据；其他要求可以安排在其他章节或分支。</p>}
    {stale.length > 0 && <div className="workflow-note workflow-note--warning" role="alert"><strong>以下依据对应的要求已变化，请核对后移除并重新填写：</strong>{stale.map((row, index) => <div key={`${row.requirementId}-${index}`}><p>{row.requirementText}：{row.evidence}</p><button type="button" className="quiet-button" disabled={disabled} onClick={() => onChange(evidence.filter((item) => item !== row))}>移除过期依据 {index + 1}</button></div>)}</div>}
  </section>;
}

export function RequirementCoverageSummary({ blueprint }: { blueprint: Blueprint }) {
  const [requestedPage, setPage] = useState(0);
  const rows = requirementCoverage(blueprint);
  const page = Math.min(requestedPage, Math.max(0, Math.ceil(rows.length / pageSize) - 1));
  if (!rows.length) return null;
  const missing = rows.filter((row) => row.requirement.field !== "forbiddenChanges" && !row.entities.length).length;
  return <section className="workflow-summary" aria-label="用户要求覆盖检查"><h3 className="workflow-section-title">用户要求覆盖检查</h3><p>已记录审批依据 {rows.filter((row) => row.entities.length).length} / {rows.length}。仍需审核依据是否充分、内容是否符合作者意图。</p>{missing > 0 && <p className="workflow-note workflow-note--warning">还有 {missing} 项必需创作要求缺少已审批依据；请在章节或分支补充后重新执行总体检查。</p>}<ul>{rows.slice(page * pageSize, (page + 1) * pageSize).map(({ requirement, entities }) => <li key={requirement.id}><strong>{requirement.label}：{requirement.text.length > 160 ? `${requirement.text.slice(0, 160)}…` : requirement.text}</strong>{requirement.text.length > 160 && <details><summary>查看完整要求（{requirement.text.length} 字符）</summary><p>{requirement.text}</p></details>}<p>{entities.length ? `依据所在对象：${entities.map((row) => row.name).join("、")}` : "暂无有效的已审批依据"}</p></li>)}</ul><Pagination page={page} total={rows.length} onChange={setPage} /></section>;
}
