import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Activity, ArrowUpRight, BookOpen, GitBranch, Menu, Settings2, ShieldCheck, X } from "lucide-react";
import { NarrativeOverview } from "./NarrativeOverview";
import { ProviderSettings } from "./ProviderSettings";
import { enterTheatreScene } from "./theatreMotion";

const WorkflowWorkbench = lazy(() => import("./WorkflowWorkbench").then((module) => ({ default: module.WorkflowWorkbench })));
type View = "overview" | "workflow" | "providers";
function readView(): View { const value = new URLSearchParams(window.location.search).get("view"); return value === "workflow" || value === "providers" ? value : "overview"; }
const viewLabels = { overview: "作品扉页", workflow: "创作舞台", providers: "创作幕后" };

export function NarrativeShell({ onOpenDiagnostics }: { onOpenDiagnostics: () => void }) {
  const [view, setView] = useState<View>(readView);
  const [visited, setVisited] = useState(() => ({ workflow: readView() === "workflow", providers: readView() === "providers" }));
  const [menuOpen, setMenuOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const previousTitle = useRef<DOMRect | null>(null);
  const scrollPositions = useRef<Partial<Record<View, number>>>({});
  const navigationRequested = useRef(false);
  const currentView = useRef(view);
  currentView.current = view;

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
      <nav className={`theatre-navigation ${menuOpen ? "is-open" : ""}`} id="theatre-navigation" aria-label="主导航">{(["overview", "workflow", "providers"] as const).map((item) => <a key={item} href={item === "overview" ? "?" : `?view=${item}`} aria-current={view === item ? "page" : undefined} onClick={(event) => { if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); changeView(item); }}>{item === "overview" ? <BookOpen size={16} aria-hidden="true" /> : item === "workflow" ? <GitBranch size={16} aria-hidden="true" /> : <Settings2 size={16} aria-hidden="true" />}<span>{viewLabels[item]}</span><ArrowUpRight className="theatre-navigation__arrow" size={14} aria-hidden="true" /></a>)}</nav>
      <div className="theatre-header__meta"><span><ShieldCheck size={14} aria-hidden="true" />本地创作</span><button type="button" className="theatre-environment" aria-label="查看本机环境" onClick={onOpenDiagnostics}><Activity size={18} aria-hidden="true" /><span>环境</span></button></div>
    </header>
    <main id="theatre-main">
      <section className="theatre-view" data-active={view === "overview"} hidden={view !== "overview"} tabIndex={-1} aria-label="作品扉页"><NarrativeOverview active={view === "overview"} onContinue={() => changeView("workflow")} /></section>
      {visited.workflow && <section className="theatre-view" data-active={view === "workflow"} hidden={view !== "workflow"} tabIndex={-1} aria-label="创作舞台"><Suspense fallback={<div className="theatre-preparing" role="status"><span className="theatre-preparing__line" aria-hidden="true" /><h1>正在展开创作舞台</h1><p>工作副本与草稿正在回到原位…</p></div>}><WorkflowWorkbench active={view === "workflow"} onOpenProviders={() => changeView("providers")} /></Suspense></section>}
      {visited.providers && <section className="theatre-view" data-active={view === "providers"} hidden={view !== "providers"} tabIndex={-1} aria-label="创作幕后"><ProviderSettings active={view === "providers"} /></section>}
    </main>
  </div>;
}
