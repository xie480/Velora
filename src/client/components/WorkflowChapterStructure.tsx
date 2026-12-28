import { ListTree, Minus, Plus, RotateCcw, Trash2 } from "lucide-react";

export function parseChapterCounts(raw: string): number[] | null {
  const counts = raw.split(/[,，\s]+/).filter(Boolean).map(Number);
  return counts.length > 0 && counts.length <= 30 && counts.every((count) => Number.isInteger(count) && count >= 1 && count <= 100) && counts.reduce((sum, count) => sum + count, 0) <= 500 ? counts : null;
}

interface ChapterStructureProps {
  raw: string;
  confirmedCounts: number[];
  disabled: boolean;
  onChange: (raw: string) => void;
  onApply: () => void;
  onReset: () => void;
}

export function WorkflowChapterStructure({ raw, confirmedCounts, disabled, onChange, onApply, onReset }: ChapterStructureProps) {
  const counts = parseChapterCounts(raw);
  const total = counts?.reduce((sum, count) => sum + count, 0) ?? 0;
  const dirty = JSON.stringify(counts ?? []) !== JSON.stringify(confirmedCounts);
  const invalid = Boolean(raw.trim() && !counts);
  const update = (next: number[]) => onChange(next.join(", "));

  return <fieldset className="workflow-fieldset workflow-chapter-structure" aria-describedby="workflow-chapter-structure-help">
    <legend>卷与章节结构</legend>
    <label className="workflow-field">
      <span>每卷章节数（例如 10, 12, 8，共 3 卷）</span>
      <input className="workflow-input" name="volumeChapterCounts" autoComplete="off" spellCheck={false} value={raw} disabled={disabled} onChange={(event) => onChange(event.target.value)} placeholder="10, 12, 8…" aria-invalid={invalid || undefined} aria-describedby={invalid ? "workflow-chapter-counts-error workflow-chapter-structure-help" : "workflow-chapter-structure-help"} />
    </label>
    <small id="workflow-chapter-structure-help">每卷 1–100 章，最多 30 卷、共 500 章。可以在本页继续增删；每次从卷或章的末尾调整，保留已有序号。</small>
    {invalid && <p id="workflow-chapter-counts-error" className="workflow-note workflow-note--warning" role="alert">请输入有效的章节数：每卷 1–100 章，最多 30 卷，总计不超过 500 章。</p>}
    {counts && <div className="workflow-chapter-structure__rows">{counts.map((count, index) => <div className="workflow-chapter-structure__row" key={index}>
      <strong>第 {index + 1} 卷</strong><span>{count} 章</span>
      <div className="workflow-actions">
        <button className="quiet-button" type="button" disabled={disabled || count <= 1} aria-label={`第 ${index + 1} 卷减少末尾一章`} onClick={() => update(counts.map((value, row) => row === index ? value - 1 : value))}><Minus size={14} aria-hidden="true" />减一章</button>
        <button className="quiet-button" type="button" disabled={disabled || count >= 100 || total >= 500} aria-label={`第 ${index + 1} 卷增加一章`} onClick={() => update(counts.map((value, row) => row === index ? value + 1 : value))}><Plus size={14} aria-hidden="true" />加一章</button>
      </div>
    </div>)}</div>}
    <div className="workflow-actions workflow-chapter-structure__controls">
      <button className="quiet-button" type="button" disabled={disabled || invalid || (counts?.length ?? 0) >= 30 || total >= 500} onClick={() => update([...(counts ?? []), 1])}><Plus size={14} aria-hidden="true" />添加卷</button>
      <button className="quiet-button" type="button" disabled={disabled || !counts || counts.length <= 1} onClick={() => counts && update(counts.slice(0, -1))}><Trash2 size={14} aria-hidden="true" />删除末卷</button>
      <button className="quiet-button" type="button" disabled={disabled || (!dirty && !invalid)} onClick={onReset}><RotateCcw size={14} aria-hidden="true" />撤销未应用调整</button>
    </div>
    <div className="workflow-actions workflow-chapter-structure__controls">
      <button className="quiet-button" type="button" disabled={disabled || !counts || !dirty} onClick={onApply}><ListTree size={14} aria-hidden="true" />应用卷章结构</button>
      <span className="workflow-status" role="status">{dirty && counts ? `待应用 ${counts.length} 卷 / ${total} 章` : `当前 ${confirmedCounts.length} 卷 / ${confirmedCounts.reduce((sum, count) => sum + count, 0)} 章`}</span>
    </div>
    <small>增删先保留为草稿，应用后才更新大纲。已有创作内容的卷章不能直接删除；调整后，受影响的内容需重新审核。</small>
  </fieldset>;
}
