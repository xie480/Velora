import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { ArrowRight, BookOpen, Clock3, FilePlus2, History, LibraryBig, LoaderCircle, RefreshCw, Search } from "lucide-react";
import { stages, type ScriptListResponse } from "../../shared/workflow";
import { workflowRequest } from "./workflowApi";
import { workflowController as controller } from "./workflowWorkspace";
import "./scriptCenter.css";

interface ScriptCenterProps {
  active: boolean;
  onOpenScript: (id: string, versions?: boolean) => Promise<void>;
  onCreateScript: (title: string) => Promise<void>;
}

const dateFormatter = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

function formatUpdatedAt(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "更新时间暂不可用" : dateFormatter.format(date);
}

export function ScriptCenter({ active, onOpenScript, onCreateScript }: ScriptCenterProps) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [collection, setCollection] = useState<ScriptListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [operationError, setOperationError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [operation, setOperation] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const operationRef = useRef(false);
  const createButtonRef = useRef<HTMLButtonElement>(null);
  const generationRunning = Boolean(state.response?.blueprint.workflowState.activeGeneration);
  const requestBusy = state.busy || state.saveState === "loading" || operation !== null;
  const createDisabled = requestBusy || generationRunning;

  useEffect(() => {
    if (!active) return;
    const abort = new AbortController();
    let stale = false;
    setLoading(true);
    setLoadError(null);
    void workflowRequest<ScriptListResponse>("/scripts", { signal: abort.signal })
      .then((next) => { if (!stale) setCollection(next); })
      .catch((error: unknown) => {
        if (!stale) setLoadError(error instanceof Error ? error.message : "剧本列表读取失败，请重试。");
      })
      .finally(() => { if (!stale) setLoading(false); });
    return () => { stale = true; abort.abort(); };
  }, [active, state.response?.revision, state.response?.blueprint.metadata.id, refresh]);

  async function runOperation(key: string, action: () => Promise<void>) {
    if (operationRef.current) return;
    operationRef.current = true;
    setOperation(key);
    setOperationError(null);
    try { await action(); }
    catch (error) { setOperationError(error instanceof Error ? error.message : "操作未完成，请重试。当前剧本仍保留。"); }
    finally { operationRef.current = false; setOperation(null); }
  }

  function createScript(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (createDisabled) return;
    void runOperation("create", async () => {
      await onCreateScript(title.trim());
      setCreating(false);
      setTitle("");
      setRefresh((value) => value + 1);
    });
  }

  const normalizedQuery = query.trim().toLocaleLowerCase("zh-CN");
  const scripts = collection?.scripts ?? [];
  const matchingScripts = scripts.filter((script) => script.title.toLocaleLowerCase("zh-CN").includes(normalizedQuery));
  const errorMessage = operationError ?? state.error;

  return (
    <div className="script-center">
      <header className="script-center__heading">
        <div>
          <p className="script-center__eyebrow"><LibraryBig size={15} aria-hidden="true" /> THE SCRIPT LIBRARY <span>/</span> 本机作品档案</p>
          <h1>剧本中心</h1>
          <p className="script-center__intro">让每一个故事拥有自己的位置。保存创作，留住版本，随时接着写。</p>
        </div>
        <button ref={createButtonRef} className="primary-button script-center__create" type="button" disabled={createDisabled} aria-expanded={creating} aria-controls="script-center-create-form" onClick={() => { setCreating(true); setOperationError(null); }}>
          <FilePlus2 size={18} aria-hidden="true" /> 新建空白剧本
        </button>
      </header>

      {generationRunning && <p className="script-center__notice" role="status">当前剧本正在生成内容，完成或取消生成后即可新建、切换剧本。</p>}
      {errorMessage && <p className="script-center__error" role="alert">{errorMessage}</p>}

      {creating && (
        <section className="script-center__new" aria-labelledby="script-center-new-title">
          <div className="script-center__new-copy">
            <span className="script-center__eyebrow">A NEW STORY</span>
            <h2 id="script-center-new-title">为下一个故事留一张白纸。</h2>
            <p>当前剧本会先保存，再打开新的空白剧本。</p>
          </div>
          <form id="script-center-create-form" className="script-center__new-form" onSubmit={createScript}>
            <label htmlFor="script-center-title">剧本名称 <span>（选填）</span></label>
            <input id="script-center-title" name="scriptTitle" autoComplete="off" value={title} maxLength={200} aria-describedby="script-center-title-hint" onChange={(event) => setTitle(event.target.value)} placeholder="例如：雨停之前…" disabled={operation !== null} />
            <p id="script-center-title-hint">留空将使用“未命名剧本”，之后可在基础设定中修改。</p>
            <div className="script-center__new-actions">
              <button className="quiet-button" type="button" disabled={operation !== null} onClick={() => { setCreating(false); setOperationError(null); createButtonRef.current?.focus(); }}>取消</button>
              <button className="primary-button" type="submit" disabled={createDisabled}>
                {operation === "create" ? <LoaderCircle className="script-center__spinner" size={16} aria-hidden="true" /> : <FilePlus2 size={16} aria-hidden="true" />}
                {operation === "create" ? "正在创建…" : "创建并开始创作"}
              </button>
            </div>
          </form>
        </section>
      )}

      <div className="script-center__toolbar">
        <div className="script-center__collection-title"><h2>我的剧本</h2><span>{scripts.length} 部</span></div>
        <div className="script-center__search">
          <label htmlFor="script-center-search" className="visually-hidden">搜索本地剧本</label>
          <Search size={17} aria-hidden="true" />
          <input id="script-center-search" name="scriptSearch" type="search" autoComplete="off" placeholder="搜索本地剧本…" value={query} onChange={(event) => setQuery(event.target.value)} />
        </div>
      </div>

      {loadError && <div className="script-center__load-error" role="alert"><p>{loadError}</p><button className="quiet-button" type="button" onClick={() => setRefresh((value) => value + 1)} disabled={loading}><RefreshCw size={16} aria-hidden="true" />重新读取</button></div>}

      {loading && !collection ? <div className="script-center__empty" role="status"><LoaderCircle className="script-center__spinner" size={24} aria-hidden="true" /><p>正在读取本机剧本…</p></div> : (
        <>
          <p className="visually-hidden" role="status">{loading ? "正在更新剧本列表…" : normalizedQuery ? `找到 ${matchingScripts.length} 部剧本` : `共 ${scripts.length} 部剧本`}</p>
          {matchingScripts.length > 0 ? (
            <ul className="script-center__grid" aria-label="本机剧本" aria-busy={loading}>
              {matchingScripts.map((script, index) => {
                const isCurrent = script.id === collection?.activeScriptId;
                const stage = stages.find((item) => item.id === script.currentStage);
                const disabled = requestBusy || (!isCurrent && generationRunning);
                const opening = operation === script.id;
                return (
                  <li key={script.id} className={`script-card${isCurrent ? " script-card--current" : ""}`}>
                    <article aria-labelledby={`script-title-${script.id}`}>
                      <div className="script-card__top"><span className="script-card__number">{String(index + 1).padStart(2, "0")}</span>{isCurrent ? <span className="script-card__current"><BookOpen size={14} aria-hidden="true" />当前创作</span> : <BookOpen size={22} strokeWidth={1.3} aria-hidden="true" />}</div>
                      <h3 id={`script-title-${script.id}`}>{script.title.trim() || "未命名剧本"}</h3>
                      <dl className="script-card__details"><div><dt>当前阶段</dt><dd>{stage?.name ?? "基础设定"}</dd></div><div><dt>已存版本</dt><dd>{script.versionCount} 个</dd></div></dl>
                      <p className="script-card__updated"><Clock3 size={13} aria-hidden="true" /><span>更新于 <time dateTime={script.updatedAt}>{formatUpdatedAt(script.updatedAt)}</time></span></p>
                      <div className="script-card__actions">
                        <button type="button" className="script-card__open" disabled={disabled} onClick={() => void runOperation(script.id, () => onOpenScript(script.id))} aria-label={`${isCurrent ? "继续创作" : "打开剧本"}：${script.title}`}>
                          {opening ? <LoaderCircle className="script-center__spinner" size={16} aria-hidden="true" /> : null}{opening ? "正在打开…" : isCurrent ? "继续创作" : "打开剧本"}<ArrowRight size={18} aria-hidden="true" />
                        </button>
                        <button type="button" className="script-card__versions" disabled={disabled} onClick={() => void runOperation(script.id, () => onOpenScript(script.id, true))} aria-label={`查看版本：${script.title}`}><History size={16} aria-hidden="true" />查看版本</button>
                      </div>
                    </article>
                  </li>
                );
              })}
            </ul>
          ) : !loadError && (
            <div className="script-center__empty">
              {normalizedQuery ? <Search size={28} aria-hidden="true" /> : <BookOpen size={30} aria-hidden="true" />}
              <h3>{normalizedQuery ? "没有找到匹配的剧本" : "下一个故事，从这里开始"}</h3>
              <p>{normalizedQuery ? "试试其他名称，或清空搜索查看全部剧本。" : "新建一部空白剧本，把第一个念头写下来。"}</p>
              {normalizedQuery ? <button className="quiet-button" type="button" onClick={() => setQuery("")}>清空搜索</button> : <button className="quiet-button" type="button" disabled={createDisabled} onClick={() => setCreating(true)}><FilePlus2 size={16} aria-hidden="true" />新建空白剧本</button>}
            </div>
          )}
        </>
      )}

      <footer className="script-center__footer"><span>LOCAL LIBRARY / 本机剧本库</span><p>编辑会自动保存；手动保存版本，可以为每次重要改稿留下记录。</p></footer>
    </div>
  );
}
