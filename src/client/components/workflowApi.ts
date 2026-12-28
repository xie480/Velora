import { useEffect, useSyncExternalStore } from "react";

const API_ROOT = "/api/workflow";
const JOURNAL_KEY = "chronicle.workflow.unsaved.v1";
const WINDOW_KEY = "chronicle.workflow.window.v1";
const AUTO_SAVE_DELAY_MS = 700;
const POLL_INTERVAL_MS = 1000;

function journalKeyForWindow(): string {
  try {
    const savedId = sessionStorage.getItem(WINDOW_KEY);
    const windowId = savedId && /^[a-zA-Z0-9_-]{1,100}$/.test(savedId) ? savedId : crypto.randomUUID();
    sessionStorage.setItem(WINDOW_KEY, windowId);
    return `${JOURNAL_KEY}.window.${windowId}`;
  } catch {
    // Older/non-browser clients retain recovery; journal() guards shared-key ownership.
    return JOURNAL_KEY;
  }
}

export type SaveState = "loading" | "saved" | "dirty" | "saving" | "failed" | "conflict";
export interface WorkflowResponse<TBlueprint, TVersion> {
  blueprint: TBlueprint;
  revision: number;
  versions: TVersion[];
  activeScriptId?: string;
}
export interface PendingCommand {
  key: string;
  command: Record<string, unknown>;
  sequence: number;
}
interface ControllerState<TBlueprint, TVersion> {
  response: WorkflowResponse<TBlueprint, TVersion> | null;
  pending: PendingCommand[];
  saveState: SaveState;
  error: string | null;
  busy: boolean;
}

export class WorkflowRequestError extends Error {
  constructor(message: string, readonly status: number, readonly errorCode?: string) {
    super(message);
  }
}

export async function workflowRequest<T>(path = "", init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_ROOT}${path}`, {
      ...init,
      headers: { Accept: "application/json", ...(init?.body ? { "Content-Type": "application/json" } : {}), ...init?.headers },
    });
  } catch {
    throw new WorkflowRequestError("无法连接本机 Workflow 服务，未提交草稿已保留。请确认服务正在运行并检查网络后重试。", 0, "NETWORK_ERROR");
  }
  const payload = await response.json().catch(() => ({})) as T & { error?: string; message?: string; errorCode?: string };
  if (!response.ok) throw new WorkflowRequestError(payload.error ?? payload.message ?? `请求失败（HTTP ${response.status}）`, response.status, payload.errorCode);
  return payload;
}

/** The queue survives view changes. Each response advances the revision used by the next write. */
export class WorkflowController<TBlueprint, TVersion> {
  private state: ControllerState<TBlueprint, TVersion> = { response: null, pending: [], saveState: "loading", error: null, busy: false };
  private listeners = new Set<() => void>();
  private tail: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private sequence = 0;
  private initialized = false;
  private loading: Promise<void> | null = null;
  private journalRevision: number | null = null;
  private draftScriptId: string | null = null;
  private journalConflict = false;
  private pollError = false;
  private journalKey: string;
  private journalValue: string | null = null;

  constructor(journalKey = journalKeyForWindow()) {
    this.journalKey = journalKey;
    try {
      let raw = localStorage.getItem(this.journalKey);
      if (raw === null && this.journalKey !== JOURNAL_KEY) {
        const legacy = localStorage.getItem(JOURNAL_KEY);
        if (legacy !== null) {
          raw = legacy;
          try { localStorage.setItem(this.journalKey, legacy); }
          catch { this.journalKey = JOURNAL_KEY; }
          // Remove the legacy record only after its recovery copy is durable and unchanged.
          if (this.journalKey !== JOURNAL_KEY && localStorage.getItem(JOURNAL_KEY) === legacy) {
            try { localStorage.removeItem(JOURNAL_KEY); } catch { /* The copied draft remains recoverable. */ }
          }
        }
      }
      this.journalValue = raw;
      const journal = JSON.parse(raw ?? "null") as { revision?: number; pending?: PendingCommand[]; conflict?: boolean; scriptId?: string } | null;
      if (journal && Number.isInteger(journal.revision) && Array.isArray(journal.pending)) {
        const pending = journal.pending.filter((entry) => typeof entry.key === "string" && entry.command && typeof entry.command === "object" && Number.isInteger(entry.sequence));
        this.state = { ...this.state, pending };
        this.sequence = pending.reduce((max, entry) => Math.max(max, entry.sequence), 0);
        this.journalRevision = journal.revision ?? null;
        this.draftScriptId = journal.scriptId ?? null;
        this.journalConflict = journal.conflict === true;
      }
    } catch { /* A malformed local recovery journal must never replace the server document. */ }
  }

  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private publish(update: Partial<ControllerState<TBlueprint, TVersion>>, fromPoll = false) {
    if (Object.hasOwn(update, "error")) this.pollError = fromPoll && update.error !== null;
    this.state = { ...this.state, ...update };
    for (const listener of this.listeners) listener();
  }

  private journal() {
    try {
      const stored = localStorage.getItem(this.journalKey);
      if (!this.state.pending.length) {
        if (stored !== null && stored === this.journalValue) localStorage.removeItem(this.journalKey);
        this.journalValue = null;
      } else {
        if (stored !== null && stored !== this.journalValue) throw new Error("Another window owns this recovery journal");
        const next = JSON.stringify({ revision: this.state.response?.revision ?? this.journalRevision, scriptId: this.draftScriptId, pending: this.state.pending, conflict: this.state.saveState === "conflict" });
        localStorage.setItem(this.journalKey, next);
        this.journalValue = next;
      }
    } catch {
      this.publish({ error: "浏览器无法保存未提交草稿备份，或备份已由其他窗口更新；请先手动保存，再关闭页面。" });
    }
  }

  async initialize() {
    if (this.initialized) return;
    if (this.loading) return this.loading;
    this.loading = (async () => {
      try {
        const response = await workflowRequest<WorkflowResponse<TBlueprint, TVersion>>();
        // Journals written before script management belong to the migrated legacy script only.
        if (this.state.pending.length && !this.draftScriptId) this.draftScriptId = response.activeScriptId ? "script-legacy" : null;
        const conflict = this.state.pending.length > 0 && (this.journalConflict || this.journalRevision !== response.revision || this.draftScriptId !== (response.activeScriptId ?? null));
        this.publish({ response, saveState: conflict ? "conflict" : this.state.pending.length ? "dirty" : "saved", error: conflict ? "恢复的本地草稿与服务器版本不同。草稿已保留，请先检查差异并决定如何应用。" : null });
        this.initialized = true;
        if (this.state.pending.length && !conflict) this.scheduleSave();
      } catch (error) {
        this.publish({ saveState: "failed", error: error instanceof Error ? error.message : "无法读取本地 Blueprint。" });
      } finally { this.loading = null; }
    })();
    return this.loading;
  }

  setDraft(key: string, command: Record<string, unknown>) {
    if (!this.state.pending.length) this.draftScriptId = this.state.response?.activeScriptId ?? null;
    const entry = { key, command, sequence: ++this.sequence };
    this.publish({ pending: [...this.state.pending.filter((item) => item.key !== key), entry], saveState: this.state.saveState === "conflict" ? "conflict" : "dirty" });
    this.journal();
    if (this.state.saveState !== "conflict") this.scheduleSave();
  }

  private scheduleSave() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; void this.flush().catch(() => undefined); }, AUTO_SAVE_DELAY_MS);
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation);
    this.tail = next.catch(() => undefined);
    return next;
  }

  private fail(error: unknown) {
    const conflict = this.state.saveState === "conflict" || (error instanceof WorkflowRequestError && error.status === 409 && (error.errorCode === "REVISION_CONFLICT" || error.message === "工作副本已有新修改，请刷新后重新操作。"));
    this.publish({ saveState: conflict ? "conflict" : this.state.pending.length || !this.state.response ? "failed" : "saved", error: error instanceof Error ? error.message : "保存失败，草稿仍然保留。", busy: false });
    this.journal();
  }

  private async savePending() {
    if (this.state.saveState === "conflict") throw new Error("当前存在版本冲突，请先处理保留的草稿。");
    if (!this.state.response) throw new Error("Blueprint 尚未加载。");
    while (this.state.pending.length) {
      const entry = this.state.pending[0];
      this.publish({ saveState: "saving" });
      const response = await workflowRequest<WorkflowResponse<TBlueprint, TVersion>>("/commands", {
        method: "POST", body: JSON.stringify({ revision: this.state.response.revision, command: entry.command }),
      });
      this.publish({ response, pending: this.state.pending.filter((item) => item.sequence !== entry.sequence), error: null });
      this.journal();
    }
    this.publish({ saveState: "saved" });
  }

  flush() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    return this.serial(async () => {
      try { await this.savePending(); }
      catch (error) { this.fail(error); throw error; }
    });
  }

  mutate(path: string, body: Record<string, unknown>) {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    return this.serial(async () => {
      try {
        await this.savePending();
        this.publish({ busy: true, error: null });
        const response = await workflowRequest<WorkflowResponse<TBlueprint, TVersion>>(path, {
          method: "POST", body: JSON.stringify({ ...body, revision: this.state.response!.revision }),
        });
        this.publish({ response, busy: false, saveState: this.state.pending.length ? "dirty" : "saved" });
        this.journal();
        return response;
      } catch (error) { this.fail(error); throw error; }
    });
  }

  command(command: Record<string, unknown>) { return this.mutate("/commands", { command }); }

  hasForeignDrafts() {
    return this.state.pending.length > 0 && this.draftScriptId !== (this.state.response?.activeScriptId ?? null);
  }

  /** Returning to the owner of a recovered journal authorizes navigation only, never its replay. */
  openScript(scriptId: string) {
    if (!this.hasForeignDrafts()) return this.mutate(`/scripts/${encodeURIComponent(scriptId)}/open`, {});
    if (scriptId !== this.draftScriptId) return Promise.reject(new Error("请先打开草稿所属剧本或处理保留草稿，再切换其他剧本。"));
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    return this.serial(async () => {
      try {
        this.publish({ busy: true, error: null });
        const latest = await workflowRequest<WorkflowResponse<TBlueprint, TVersion>>();
        const response = await workflowRequest<WorkflowResponse<TBlueprint, TVersion>>(`/scripts/${encodeURIComponent(scriptId)}/open`, {
          method: "POST", body: JSON.stringify({ revision: latest.revision }),
        });
        this.publish({ response, busy: false, saveState: "conflict", error: "已回到草稿所属剧本。本地草稿仍保留，请检查差异后决定是否应用。" });
        this.journal();
        return response;
      } catch (error) { this.fail(error); throw error; }
    });
  }

  /** Cancelling never submits drafts or grants permission to replay them against a newer document. */
  cancelGeneration(expectedToken: string, tokenOf: (blueprint: TBlueprint) => string | null) {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    return this.serial(async () => {
      const keepDrafts = () => this.state.pending.length > 0;
      try {
        this.publish({ busy: true, ...(keepDrafts() ? { saveState: "conflict" as const } : {}), error: null });
        this.journal();
        const latest = await workflowRequest<WorkflowResponse<TBlueprint, TVersion>>();
        this.publish({ response: latest });
        if (tokenOf(latest.blueprint) !== expectedToken) throw new Error("当前生成任务已结束或被替换，已读取最新状态，没有取消其他任务。");
        const response = await workflowRequest<WorkflowResponse<TBlueprint, TVersion>>("/cancel", {
          method: "POST", body: JSON.stringify({ revision: latest.revision }),
        });
        this.publish({ response, busy: false, saveState: keepDrafts() ? "conflict" : "saved", error: keepDrafts() ? "生成已取消。本机未提交草稿仍保留，请检查差异后再决定是否应用。" : null });
        this.journal();
        return response;
      } catch (error) { this.fail(error); throw error; }
    });
  }

  /** Polling never races queued writes or rebases a local draft silently. */
  poll() {
    return this.serial(async () => {
      if (this.state.pending.length || this.state.saveState === "conflict" || this.state.busy) return;
      try {
        const response = await workflowRequest<WorkflowResponse<TBlueprint, TVersion>>();
        // A user can create a local draft while this read is in flight.
        const current = this.getSnapshot();
        if (current.pending.length || current.saveState === "conflict" || current.busy) return;
        if (!this.state.response || response.revision >= this.state.response.revision) this.publish({ response, ...(this.pollError ? { error: null } : {}) });
      } catch (error) {
        const current = this.getSnapshot();
        if (current.pending.length || current.saveState === "conflict" || current.busy) return;
        this.publish({ error: error instanceof Error ? error.message : "生成状态读取失败。" }, true);
      }
    });
  }

  async reloadKeepingDrafts() {
    await this.serial(async () => {
      const response = await workflowRequest<WorkflowResponse<TBlueprint, TVersion>>();
      this.publish({ response, saveState: this.state.pending.length ? "conflict" : "saved", error: this.state.pending.length ? "已读取最新版本。本地草稿仍保留，应用前请确认不会覆盖其他窗口的修改。" : null });
      this.journal();
    });
  }

  applyRecoveredDrafts() {
    if (this.state.pending.length && this.draftScriptId !== (this.state.response?.activeScriptId ?? null)) {
      return Promise.reject(new Error("恢复草稿属于另一部剧本。请先在剧本中心打开原剧本，再检查并应用草稿。"));
    }
    this.publish({ saveState: this.state.pending.length ? "dirty" : "saved", error: null });
    this.journal();
    return this.flush();
  }

  discardDrafts() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.publish({ pending: [], saveState: "saved", error: null });
    this.journal();
  }
}

export function useWorkflowController<TBlueprint, TVersion>(controller: WorkflowController<TBlueprint, TVersion>, shouldPoll: (value: TBlueprint) => boolean) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  useEffect(() => {
    void controller.initialize().then(() => controller.poll());
    const poll = setInterval(() => { const document = controller.getSnapshot().response?.blueprint; if (document && shouldPoll(document)) void controller.poll(); }, POLL_INTERVAL_MS);
    const refreshOnFocus = () => void controller.poll();
    const guard = (event: BeforeUnloadEvent) => {
      const current = controller.getSnapshot();
      if (!current.pending.length && !current.busy) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    window.addEventListener("focus", refreshOnFocus);
    return () => { clearInterval(poll); window.removeEventListener("beforeunload", guard); window.removeEventListener("focus", refreshOnFocus); void controller.flush().catch(() => undefined); };
  }, [controller]);
  return state;
}
