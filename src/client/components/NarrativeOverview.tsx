import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent } from "react";
import { ArrowDown, ArrowRight, ArrowUpRight, BookOpen, Check, Feather, RefreshCw } from "lucide-react";
import { stages, allEntities } from "../../shared/workflow";
import { workflowController as controller } from "./workflowWorkspace";
import { reducedMotion, useTheatreReveals } from "./theatreMotion";

function prose(value: unknown): string { return typeof value === "string" ? value.trim() : ""; }
const stageNotes = ["一个世界的第一条规则", "每个人，都有所求", "每一件关键之物，都有来路", "先看见故事的归处", "为命运铺设来路", "让选择留下痕迹", "让世界拥有自己的秩序", "把最后的决定交给作者"];

export function NarrativeOverview({ active, onContinue }: { active: boolean; onContinue: () => void }) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const blueprint = state.response?.blueprint;
  const ref = useRef<HTMLDivElement>(null);
  const paperRef = useRef<HTMLDivElement>(null);
  const frame = useRef(0);
  const [aspect, setAspect] = useState("world");
  useTheatreReveals(ref, active);
  useEffect(() => {
    if (!active) return;
    void controller.initialize().then(() => controller.poll());
    const onFocus = () => void controller.poll();
    const interval = setInterval(() => {
      if (controller.getSnapshot().response?.blueprint.workflowState.activeGeneration) void controller.poll();
    }, 2500);
    window.addEventListener("focus", onFocus);
    return () => { clearInterval(interval); window.removeEventListener("focus", onFocus); cancelAnimationFrame(frame.current); };
  }, [active]);

  const title = blueprint?.storyInput.name.trim() || (blueprint?.metadata.title !== "未命名 Blueprint" ? blueprint?.metadata.title : "") || "一个世界，\n从这里展开。";
  const hasStory = Boolean(blueprint && (blueprint.storyInput.name.trim() || blueprint.storyInput.outline.trim() || prose(blueprint.storyBible.content.premise)));
  const world = blueprint?.storyBible;
  const character = blueprint?.characters[0];
  const ending = blueprint?.endings[0];
  const features = [
    { id: "world", name: "世界扉页", title: hasStory ? "故事的起点" : "尚未落笔的世界", text: prose(world?.content.premise) || blueprint?.storyInput.outline.trim() || "写下一个念头。让它有自己的规则、人物，以及等待被改变的命运。", source: prose(world?.content.premise) ? `Story Bible · ${world?.status === "APPROVED" ? "已通过" : "待作者确认"}` : hasStory ? "来自你的基础创作表单" : "从基础设定开始" },
    ...(character ? [{ id: "character", name: "人物登场", title: character.name, text: prose(character.content.desire) || prose(character.content.identity) || "人物设定尚待完善。", source: character.status === "APPROVED" ? "人物设定 · 已通过" : "人物设定 · 待作者确认" }] : []),
    ...(ending ? [{ id: "ending", name: "命运的归处", title: ending.name, text: prose(ending.content.outcome) || prose(ending.content.themeMeaning) || "结局设定尚待完善。", source: ending.status === "APPROVED" ? "结局设定 · 已通过" : "结局设定 · 待作者确认" }] : []),
  ];
  const selected = features.find((item) => item.id === aspect) ?? features[0];
  const current = stages.find((stage) => stage.id === blueprint?.workflowState.currentStage) ?? stages[0];
  const confirmed = blueprint ? stages.filter((stage) => blueprint.workflowState.stageConfirmations[stage.id]).length : 0;
  const premise = prose(world?.content.mainConflict) || blueprint?.storyInput.coreConflict.trim() || (hasStory ? "世界已经开始成形。接下来，让每个人有所求，让每一次选择都有回声。" : "在第一句话之前，\n先给想象一个可以发生的地方。");
  const entities = blueprint ? allEntities(blueprint) : [];

  function selectFeature(id: string) {
    setAspect(id);
    if (!reducedMotion() && paperRef.current) {
      paperRef.current.getAnimations().forEach((animation) => animation.cancel());
      paperRef.current.animate([{ transform: "perspective(1200px) rotateY(-7deg) translateX(15px)", opacity: 0.4 }, { transform: "none", opacity: 1 }], { duration: 500, easing: "cubic-bezier(.22,1,.36,1)" });
    }
  }
  function movePaper(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType !== "mouse" || selected.text.length > 150 || reducedMotion() || !paperRef.current) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - bounds.left) / bounds.width - 0.5) * 5;
    const y = ((event.clientY - bounds.top) / bounds.height - 0.5) * -4;
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => { paperRef.current?.style.setProperty("--paper-x", `${x}deg`); paperRef.current?.style.setProperty("--paper-y", `${y}deg`); });
  }
  function resetPaper() { cancelAnimationFrame(frame.current); paperRef.current?.style.setProperty("--paper-x", "0deg"); paperRef.current?.style.setProperty("--paper-y", "0deg"); }

  return <div className="narrative-overview" ref={ref}>
    <section className="story-opening" aria-labelledby="story-opening-title">
      <div className="story-opening__copy" data-reveal>
        <span className="story-opening__context"><span aria-hidden="true" />{hasStory ? "正在创作的世界" : "你的叙事，从此开始"}</span>
        <h1 id="story-opening-title" className={`theatre-story-title story-opening__title ${title.length > 24 ? "story-opening__title--long" : ""}`}>{title}</h1>
        <p className="story-opening__premise">{premise}</p>
        <button type="button" className="primary-button story-opening__action" onClick={onContinue}>{hasStory ? "继续编织这个世界" : "写下第一个念头"}<ArrowUpRight size={20} aria-hidden="true" /></button>
        <p className="story-opening__position">{state.saveState === "loading" ? "正在打开你的本地工作副本…" : `${current.name} · ${confirmed} / ${stages.length} 阶段已确认`}</p>
      </div>
      <div className={`story-folio ${selected.text.length > 150 ? "story-folio--long" : ""}`} onPointerMove={movePaper} onPointerLeave={resetPaper} data-reveal="page">
        <div className="story-folio__back" aria-hidden="true"><span>{hasStory ? "未完\n待续" : "世界\n待启"}</span></div>
        <div className="story-folio__motion" ref={paperRef}>
          <article className="story-folio__page">
            <div className="story-folio__heading"><BookOpen size={19} aria-hidden="true" /><span>{selected.title}</span><span className="story-folio__leaf" aria-hidden="true">↗</span></div>
            <p className="story-folio__excerpt" key={selected.id}>{selected.text.length > 260 ? `${selected.text.slice(0, 260)}…` : selected.text}</p>
            <footer><span>{selected.source}</span><Feather size={18} aria-hidden="true" /></footer>
          </article>
        </div>
        {features.length > 1 && <div className="story-folio__tabs" aria-label="作品摘录">{features.map((item) => <button type="button" key={item.id} onClick={() => selectFeature(item.id)} aria-pressed={selected.id === item.id}>{item.name}</button>)}</div>}
      </div>
      <a className="story-opening__scroll" href="#story-process"><span>看见故事如何展开</span><ArrowDown size={17} aria-hidden="true" /></a>
    </section>

    {state.error && <div className="overview-recovery" role="alert"><span>{state.error}</span><button type="button" className="quiet-button" onClick={() => void controller.initialize().then(() => controller.poll())}><RefreshCw size={15} aria-hidden="true" />重新读取</button><button type="button" className="quiet-button" onClick={onContinue}>进入工作台处理</button></div>}

    <section className="story-process" id="story-process" aria-labelledby="story-process-title">
      <div className="story-process__intro" data-reveal><span className="story-process__label">创作的{stages.length === 8 ? "八" : stages.length}幕</span><h2 id="story-process-title">先看见命运，<br />再为它铺路。</h2><p>从世界规则到人物，从结局反推来路。<br />每一份设定，都由你作出最后的决定。</p></div>
      <ol className="story-process__acts">{stages.map((stage, index) => <li key={stage.id} className={`${current.id === stage.id ? "is-current" : ""} ${blueprint?.workflowState.stageConfirmations[stage.id] ? "is-confirmed" : ""}`} data-reveal data-delay={Math.min(index * 35, 180)}><span className="story-process__mark" aria-hidden="true">{blueprint?.workflowState.stageConfirmations[stage.id] ? <Check size={15} /> : index + 1}</span><div><h3>{stage.name}</h3><p>{stageNotes[index]}</p></div><span className="story-process__state">{blueprint?.workflowState.stageConfirmations[stage.id] ? "已确认" : current.id === stage.id ? "正在这里" : "待展开"}</span></li>)}</ol>
    </section>

    <section className="story-return" data-reveal="page"><div><span>{hasStory ? `${entities.filter((entity) => entity.status === "APPROVED").length} 个对象已通过作者审批` : "一份由你掌握的创作副本"}</span><h2>{hasStory ? "故事仍在，等你续写。" : "让想象，拥有自己的秩序。"}</h2></div><button className="quiet-button" type="button" onClick={onContinue}>进入创作舞台<ArrowRight size={18} aria-hidden="true" /></button></section>
    <footer className="theatre-footer"><span>Velora · 叙事剧场</span><span>设定保存在本机 · AI 请求发送至你选择的服务</span></footer>
  </div>;
}
