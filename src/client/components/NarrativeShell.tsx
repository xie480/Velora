import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Activity, ArrowUpRight, BookOpen, GitBranch, Library, Radio, Menu, Settings2, ShieldCheck, X } from "lucide-react";
import { NarrativeOverview } from "./NarrativeOverview";
import { ProviderSettings } from "./ProviderSettings";
import { enterTheatreScene } from "./theatreMotion";
import { workflowController as controller } from "./workflowWorkspace";

const WorkflowWorkbench = lazy(() => import("./WorkflowWorkbench").then((module) => ({ default: module.WorkflowWorkbench })));
const ScriptCenter = lazy(() => import("./ScriptCenter").then((module) => ({ default: module.ScriptCenter })));
const Play = lazy(() => import("./Play").then(module => ({default:module.Play})));
type View = "play" | "overview" | "scripts" | "workflow" | "providers";
function readView(): View { const value = new URLSearchParams(window.location.search).get("view"); return value === "play" || value === "workflow" || value === "providers" || value === "scripts" ? value : "overview"; }
const viewLabels = { play:"试玩剧场", overview: "作品扉页", scripts: "剧本中心", workflow: "创作舞台", providers: "创作幕后" };

export function NarrativeShell({ onOpenDiagnostics }: { onOpenDiagnostics: () => void }) {
  const [view, setView] = useState<View>(readView);
  const [visited, setVisited] = useState(() => ({ play:readView()==="play", workflow: readView() === "workflow", providers: readView() === "providers", scripts: readView() === "scripts" }));
  const workflowState = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [switching, setSwitching] = useState(false);
  const [versionsRequest, setVersionsRequest] = useState(0);
  const prepareScriptChange = useRef<(() => Promise<void>) | null>(null);
  const registerSave = useCallback((save: (() => Promise<void>) | null) => { prepareScriptChange.current = save; }, []);
  const [menuOpen, setMenuOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const previousTitle = useRef<DOMRect | null>(null);
  const scrollPositions = useRef<Partial<Record<View, number>>>({});
  const navigationRequested = useRef(false);
  const currentView = useRef(view);
  currentView.current = view;
  useEffect(() => { void controller.initialize().then(() => controller.poll()); }, []);

  const changeView = useCallback((next: View, fromHistory = false) => {
    if (next === currentView.current) { setMenuOpen(false); return; }
    scrollPositions.current[currentView.current] = window.scrollY;
    previousTitle.current = root.current?.querySelector<HTMLElement>('.theatre-view[data-active="true"] .theatre-story-title')?.getBoundingClientRect() ?? null;
    navigationRequested.current = true;
    setVisited((value) => ({ ...value, [next]: true }));
    setView(next);
    setMenuOpen(false);
    if (!fromHistory) {
      const url = new URL(window.location.href);
      if (next === "overview") url.searchParams.delete("view"); else url.searchParams.set("view", next);
      history.pushState(null, "", url);
    }
  }, []);
  async function openScript(id: string, versions = false) {
    // Returning to the current editor must remain possible to repair invalid or conflicted drafts.
    if (id === controller.getSnapshot().response?.activeScriptId && !controller.hasForeignDrafts()) {
      setVersionsRequest((value) => versions ? value + 1 : 0);
      changeView("workflow");
      return;
    }
    setSwitching(true);
    try {
      if (controller.hasForeignDrafts()) await controller.openScript(id);
      else {
        await prepareScriptChange.current?.();
        if (id !== controller.getSnapshot().response?.activeScriptId) await controller.openScript(id);
        else await controller.flush();
      }
      if (versions) setVersionsRequest((value) => value + 1); else setVersionsRequest(0);
      changeView("workflow");
    } finally { setSwitching(false); }
  }
  async function createScript(title: string) {
    setSwitching(true);
    try {
      await prepareScriptChange.current?.();
      await controller.mutate("/scripts", { title });
      setVersionsRequest(0);
      changeView("workflow");
    } finally { setSwitching(false); }
  }
  useEffect(() => { const onPop = () => changeView(readView(), true); window.addEventListener("popstate", onPop); return () => window.removeEventListener("popstate", onPop); }, [changeView]);
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { setMenuOpen(false); root.current?.querySelector<HTMLButtonElement>(".theatre-menu-toggle")?.focus(); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menuOpen]);
  useLayoutEffect(() => {
    const element = root.current?.querySelector<HTMLElement>('.theatre-view[data-active="true"]');
    if (!element) return;
    if (navigationRequested.current) {
      window.scrollTo({ top: scrollPositions.current[view] ?? 0, behavior: "auto" });
      element.focus({ preventScroll: true });
    }
    navigationRequested.current = false;
    return enterTheatreScene(element, previousTitle.current);
  }, [view]);

  return <div className={`theatre-shell theatre-shell--${view}`} ref={root}>
    <a className="skip-link" href="#theatre-main">跳到主要内容</a>
    <header className="theatre-header">
      <a className="theatre-brand" href="?" onClick={(event) => { if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); changeView("overview"); }} aria-label="Velora 作品扉页"><BookOpen size={23} strokeWidth={1.4} aria-hidden="true" /><strong>Velora</strong><span>叙事剧场</span></a>
      <button className="theatre-menu-toggle" type="button" aria-label={menuOpen ? "关闭导航" : "打开导航"} aria-expanded={menuOpen} aria-controls="theatre-navigation" onClick={() => setMenuOpen((value) => !value)}>{menuOpen ? <X size={21} aria-hidden="true" /> : <Menu size={21} aria-hidden="true" />}</button>
      <nav className={`theatre-navigation ${menuOpen ? "is-open" : ""}`} id="theatre-navigation" aria-label="主导航">{(["overview", "scripts", "workflow", "play", "providers"] as const).map((item) => <a key={item} href={item === "overview" ? "?" : `?view=${item}`} aria-current={view === item ? "page" : undefined} onClick={(event) => { if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); changeView(item); }}>{item === "overview" ? <BookOpen size={16} aria-hidden="true" /> : item === "scripts" ? <Library size={16} aria-hidden="true" /> : item === "workflow" ? <GitBranch size={16} aria-hidden="true" /> : item === "play" ? <Radio size={16} aria-hidden="true" /> : <Settings2 size={16} aria-hidden="true" />}<span>{viewLabels[item]}</span><ArrowUpRight className="theatre-navigation__arrow" size={14} aria-hidden="true" /></a>)}</nav>
      <div className="theatre-header__meta"><span><ShieldCheck size={14} aria-hidden="true" />本地创作</span><button type="button" className="theatre-environment" aria-label="查看本机环境" onClick={onOpenDiagnostics}><Activity size={18} aria-hidden="true" /><span>环境</span></button></div>
    </header>
    <main id="theatre-main">
      <section className="theatre-view" data-active={view === "overview"} hidden={view !== "overview"} tabIndex={-1} aria-label="作品扉页"><NarrativeOverview active={view === "overview"} onContinue={() => changeView("workflow")} /></section>
      {visited.scripts && <section className="theatre-view" data-active={view === "scripts"} hidden={view !== "scripts"} tabIndex={-1} aria-label="剧本中心"><Suspense fallback={<div className="theatre-preparing" role="status">正在打开剧本中心…</div>}><ScriptCenter active={view === "scripts"} onOpenScript={openScript} onCreateScript={createScript} /></Suspense></section>}
      {visited.workflow && <section className="theatre-view" data-active={view === "workflow"} hidden={view !== "workflow"} tabIndex={-1} aria-label="创作舞台"><Suspense fallback={<div className="theatre-preparing" role="status"><span className="theatre-preparing__line" aria-hidden="true" /><h1>正在展开创作舞台</h1><p>工作副本与草稿正在回到原位…</p></div>}><WorkflowWorkbench key={workflowState.response?.activeScriptId ?? "loading"} active={view === "workflow"} locked={switching} versionsRequest={versionsRequest} onRegisterSave={registerSave} onOpenScripts={() => changeView("scripts")} onOpenProviders={() => changeView("providers")} /></Suspense></section>}
      {visited.play && <section className="theatre-view" data-active={view==="play"} hidden={view!=="play"} tabIndex={-1} aria-label="试玩剧场"><Suspense fallback={<p>正在打开试玩剧场…</p>}><Play key={workflowState.response?.activeScriptId} versions={workflowState.response?.versions??[]}/></Suspense></section>}
      {visited.providers && <section className="theatre-view" data-active={view === "providers"} hidden={view !== "providers"} tabIndex={-1} aria-label="创作幕后"><ProviderSettings active={view === "providers"} /></section>}
    </main>
  </div>;
}
