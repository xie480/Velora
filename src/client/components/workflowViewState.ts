import { useState } from "react";

interface AISettings { instructions: string; selectedFields: string[] }
type DraftStorage = Pick<Storage, "getItem" | "setItem">;
const SETTINGS_KEY = "chronicle.workflow.aiSettings.v1.";
function browserStorage(): DraftStorage | null { try { return localStorage; } catch { return null; } }

export function readAISettings(scope: string, fieldKeys: string[], storage = browserStorage()): AISettings {
  try {
    const saved: unknown = JSON.parse(storage?.getItem(`${SETTINGS_KEY}${scope}`) ?? "null");
    if (saved && typeof saved === "object" && "instructions" in saved && typeof saved.instructions === "string" && "selectedFields" in saved && Array.isArray(saved.selectedFields) && saved.selectedFields.every((key) => typeof key === "string")) {
      return { instructions: saved.instructions, selectedFields: [...new Set(saved.selectedFields)].filter((key) => fieldKeys.includes(key)) };
    }
  } catch { /* Unreadable preferences cannot replace workflow content. */ }
  return { instructions: "", selectedFields: [...fieldKeys] };
}

export function writeAISettings(scope: string, settings: AISettings, storage = browserStorage()) {
  if (!storage) throw new Error("浏览器无法备份 AI 输入，请保留当前页面后重试。");
  storage.setItem(`${SETTINGS_KEY}${scope}`, JSON.stringify(settings));
}

/** Object changes recover their own local input before rendering controls for the new target. */
export function useWorkflowAISettings(scope: string | null, fieldKeys: string[], onBackupError: (message: string) => void) {
  const [stored, setStored] = useState(() => ({ scope, ...readAISettings(scope ?? "", fieldKeys) }));
  let current = stored;
  if (stored.scope !== scope) {
    current = { scope, ...readAISettings(scope ?? "", fieldKeys) };
    setStored(current);
  }
  const selectedFields = current.selectedFields.filter((key) => fieldKeys.includes(key));
  function update(patch: Partial<AISettings>) {
    const next = { ...current, selectedFields, ...patch };
    setStored(next);
    if (scope) { try { writeAISettings(scope, next); } catch (error) { onBackupError(error instanceof Error ? error.message : "AI 输入备份失败，请保留当前页面后重试。"); } }
  }
  return { instructions: current.instructions, selectedFields, setInstructions: (instructions: string) => update({ instructions }), setSelectedFields: (selection: string[] | ((previous: string[]) => string[])) => update({ selectedFields: typeof selection === "function" ? selection(selectedFields) : selection }) };
}

export class LatestRequest {
  private revision = 0;
  begin() { return ++this.revision; }
  invalidate() { this.revision += 1; }
  isCurrent(request: number) { return request === this.revision; }
}

export interface WorkflowNotice { kind: "success" | "error"; text: string }
export function visibleWorkflowNotice(error: string | null, notice: WorkflowNotice | null): WorkflowNotice | null {
  return error ? { kind: "error", text: error } : notice;
}

export function nextWorkflowTab(current: number, key: string, count: number): number | null {
  if (!count) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === "ArrowRight") return (current + 1) % count;
  if (key === "ArrowLeft") return (current - 1 + count) % count;
  return null;
}
