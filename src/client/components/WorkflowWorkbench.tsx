import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import { ArrowRight, BookOpen, Check, CheckCircle2, ChevronDown, Circle, CircleAlert, Clock3, Download, FileJson, Focus, GitBranch, History, ListTree, Maximize2, PanelLeftClose, PanelRightClose, Plus, RefreshCw, Save, Settings2, ShieldCheck, Sparkles, Square, Trash2, Upload, X } from "lucide-react";
import { allEntities, allowedReferenceEntities, characterIntentName, diffBlueprints, entityApprovalErrors, entityFields, entityStage, MAX_IMPORT_BYTES, missingRequiredStoryInputFields, normalizeCharacterName, stages, storyInputFields } from "../../shared/workflow";
import type { Blueprint, EntityKind, ImportPreview, OutlineItem, OutlinePlan, StageId, VersionSnapshot, WorkflowEntity } from "../../shared/workflow";
import { assertCanGenerate, canFinalize, getStageEntities, getStageStatus } from "../../shared/workflowEngine";
import { assertCanFormFill, getFormFillFields } from "../../shared/workflowFormAI";
import { useWorkflowController, workflowRequest } from "./workflowApi";
import { workflowController as controller } from "./workflowWorkspace";
import { stageScenes, WorkflowScene } from "./WorkflowScene";
import { FormField, ReferenceChoices, StructuredField } from "./WorkflowFieldEditors";
import { CharacterItemSummary } from "./ItemCatalogEditor";
import { BranchPlanEditor } from "./BranchPlanEditor";
import { InitialRuleSummary, NumberDraftContext, RuleConditionEditor } from "./RuleEditors";
import type { RuleCondition } from "../../shared/workflowRules";
import { branchPlanErrors } from "../../shared/workflowQuality";
import { friendlyFieldLabel } from "./workflowFields";
import { RequirementEvidenceEditor, RequirementCoverageSummary } from "./RequirementEvidenceEditor";
import { parseChapterCounts, WorkflowChapterStructure } from "./WorkflowChapterStructure";
import { buildChapterOutline, CHAPTER_STRUCTURE_SELECTION, persistedChapterSelection } from "./workflowChapterNavigation";
import { LatestRequest, nextWorkflowTab, useWorkflowAISettings, visibleWorkflowNotice } from "./workflowViewState";
import type { ProviderProfile } from "../../shared/providers";
import "./workflow.css";
import { ScriptDraftScopeContext } from "./scriptDraftScope";

const stageLabels: Record<string, string> = { NOT_STARTED: "未开始", PLANNING: "正在规划", OUTLINE_REVIEW: "清单待审核", IN_PROGRESS: "进行中", READY_TO_CONFIRM: "可确认阶段", CONFIRMED: "已确认", NEEDS_REVIEW: "需要重新审核", DRAFT: "未生成 / 草稿", GENERATING: "正在生成", PENDING_REVIEW: "待审核", APPROVED: "已通过", REJECTED: "已拒绝" };
const kindLabels: Record<EntityKind, string> = { storyBible: "Story Bible", character: "人物", relationships: "人物关系与规则底座", itemCatalog: "道具与获取路径", ending: "结局", volume: "卷级规划", chapter: "章节走向", chapterCharacterPlan: "章节人物变化", criticalBranch: "关键分支", gameSystem: "SLG 系统", initialWorldState: "初始世界状态" };
const saveLabels = { loading: "正在读取", saved: "已保存", dirty: "存在未保存修改", saving: "保存中", failed: "保存失败", conflict: "版本冲突 · 草稿已保留" };
const LEGACY_CHAPTER_COUNTS_BUFFER = "chronicle.workflow.chapterCountsRaw.v1";
function readCountsBuffer(key: string, scriptId: string): string | null { try { return localStorage.getItem(key) ?? (scriptId === "script-legacy" ? localStorage.getItem(LEGACY_CHAPTER_COUNTS_BUFFER) : null); } catch { return null; } }

function Status({ status }: { status: string }) {
  const Icon = status === "APPROVED" || status === "CONFIRMED" ? CheckCircle2 : status === "NEEDS_REVIEW" || status === "REJECTED" ? CircleAlert : status === "DRAFT" || status === "NOT_STARTED" ? Circle : Clock3;
  return <span className={`workflow-status workflow-status--${status}`}><Icon size={13} aria-hidden="true" />{stageLabels[status] ?? status}</span>;
}

function formatGenerationFailureTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "时间未知" : new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function Modal({ title, children, footer, onClose, canRestoreFocus }: { title: string; children: ReactNode; footer?: ReactNode; onClose: () => void; canRestoreFocus: () => boolean }) {
  const ref = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    ref.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); closeRef.current(); return; }
      if (event.key !== "Tab" || !ref.current) return;
      const targets = [...ref.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex="0"]')];
      if (!targets.length) return;
      if (event.shiftKey && (document.activeElement === targets[0] || document.activeElement === ref.current)) { event.preventDefault(); targets[targets.length - 1].focus(); }
      else if (!event.shiftKey && (document.activeElement === targets[targets.length - 1] || document.activeElement === ref.current)) { event.preventDefault(); targets[0].focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => { document.body.style.overflow = overflow; document.removeEventListener("keydown", onKey); if (canRestoreFocus() && previousFocus?.isConnected) previousFocus.focus(); };
  }, []);
  return <div className="workflow-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><section className="workflow-modal" ref={ref} role="dialog" aria-modal="true" aria-labelledby="workflow-modal-title" tabIndex={-1}><header className="workflow-modal__header"><div><span className="eyebrow">BLUEPRINT WORKSPACE</span><h2 id="workflow-modal-title">{title}</h2></div><button type="button" className="icon-button" onClick={onClose} aria-label="关闭弹窗"><X size={17} aria-hidden="true" /></button></header><div className="workflow-modal__body">{children}</div>{footer && <footer className="workflow-modal__footer">{footer}</footer>}</section></div>;
}

function overlayDrafts(blueprint: Blueprint, pending: ReturnType<typeof controller.getSnapshot>["pending"]): Blueprint {
  if (!pending.length) return blueprint;
  const copy = structuredClone(blueprint);
  for (const { command } of pending) {
    if (command.type === "updateStoryInput") copy.storyInput = command.input as Blueprint["storyInput"];
    if (command.type === "updateEntity") {
      const entity = allEntities(copy).find((row) => row.id === command.entityId);
      if (entity) { entity.name = command.name as string; entity.content = command.content as WorkflowEntity["content"]; entity.userModified = true; }
    }
    if (command.type === "updateOutline") {
      const plan = copy.workflowState.outlinePlans.find((row) => row.id === command.outlineId);
      if (plan) { plan.items = command.items as OutlineItem[]; plan.userModified = true; }
    }
  }
  return copy;
}

interface OutlineRow { id: string; name: string; entity?: WorkflowEntity; plan?: OutlinePlan; group?: string; virtual?: boolean }
function stageOutline(blueprint: Blueprint, stageId: StageId): OutlineRow[] {
  const entities = getStageEntities(blueprint, stageId);
  const plans = blueprint.workflowState.outlinePlans.filter((plan) => plan.stageId === stageId);
  if (stageId === "story") return [{ id: "story-input", name: "基础创作表单" }, ...entities.map((entity) => ({ id: entity.id, name: entity.name, entity }))];
  if (stageId === "review") return [{ id: "blueprint-review", name: "Blueprint 总体检查" }];
  if (stageId === "chapters") return buildChapterOutline(blueprint);
  if (stageId === "branches") return blueprint.chapters.flatMap((chapter) => {
    const plan = plans.find((row) => row.parentId === chapter.id);
    const changes = entities.filter((row) => row.kind === "chapterCharacterPlan" && row.parentId === chapter.id);
    const branches = entities.filter((row) => row.kind === "criticalBranch" && row.parentId === chapter.id);
    return [...changes.map((entity) => ({ id: entity.id, name: entity.name, entity, group: chapter.name })), { id: plan?.id ?? `outline-branches-${chapter.id}`, name: plan?.name ?? "本章关键分支清单", plan, group: chapter.name, virtual: !plan }, ...branches.map((entity) => ({ id: entity.id, name: entity.name, entity, group: chapter.name }))];
  });
  if (stageId === "characters" || stageId === "endings" || stageId === "systems") {
    const plan = plans[0];
    return [{ id: plan?.id ?? `outline-${stageId}`, name: plan?.name ?? `${stages.find((stage) => stage.id === stageId)?.name} Outline Plan`, plan, virtual: !plan }, ...entities.map((entity) => ({ id: entity.id, name: entity.name, entity }))];
  }
  return entities.map((entity) => ({ id: entity.id, name: entity.name, entity, ...(entity.kind === "chapter" ? { group: blueprint.volumes.find((volume) => volume.id === entity.parentId)?.name } : {}) }));
}

function generationProblem(blueprint: Blueprint, targetId: string): string | null {
  try { assertCanGenerate(blueprint, targetId); return null; }
  catch (error) { return error instanceof Error ? error.message : "请先完成前置审批"; }
}

export function WorkflowWorkbench({ onOpenProviders, onOpenScripts, onRegisterSave, versionsRequest = 0, locked = false, active = true }: { onOpenProviders: () => void; onOpenScripts?: () => void; onRegisterSave?: (save: (() => Promise<void>) | null) => void; versionsRequest?: number; locked?: boolean; active?: boolean }) {
  const activeRef = useRef(active);
  activeRef.current = active;
  const state = useWorkflowController(controller, (value) => Boolean(value.workflowState.activeGeneration));
  const scriptId = state.response?.activeScriptId ?? "script-legacy";
  const CHAPTER_COUNTS_BUFFER = `${LEGACY_CHAPTER_COUNTS_BUFFER}.${scriptId}`;
  function clearCountsBuffer() {
    localStorage.removeItem(CHAPTER_COUNTS_BUFFER);
    if (scriptId === "script-legacy") localStorage.removeItem(LEGACY_CHAPTER_COUNTS_BUFFER);
  }
  const blueprint = useMemo(() => state.response ? overlayDrafts(state.response.blueprint, controller.hasForeignDrafts() ? [] : state.pending) : null, [state.response, state.pending]);
  const [notice, setNotice] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [modal, setModal] = useState<"import" | "versions" | "createVersion" | "resolveConflict" | "regenerateOutline" | null>(null);
  const [regenerationMode, setRegenerationMode] = useState<"generate" | "revise">("generate");
  const [importKind, setImportKind] = useState<"story" | "blueprint">("story");
  const [importText, setImportText] = useState("");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [version, setVersion] = useState<VersionSnapshot | null>(null);
  const [compareVersion, setCompareVersion] = useState<VersionSnapshot | null>(null);
  const [compareTarget, setCompareTarget] = useState<number | "working">("working");
  const [versionDescription, setVersionDescription] = useState("");
  const [versionNote, setVersionNote] = useState("");
  const [finalize, setFinalize] = useState(false);
  const [countsRaw, setCountsRaw] = useState(() => readCountsBuffer(CHAPTER_COUNTS_BUFFER, scriptId) ?? "");
  const countsEdited = useRef(readCountsBuffer(CHAPTER_COUNTS_BUFFER, scriptId) !== null);
  const fileInput = useRef<HTMLInputElement>(null);
  const versionRequest = useRef(new LatestRequest());
  const compareRequest = useRef(new LatestRequest());
  const storyTabFocusRequest = useRef(new LatestRequest());
  const providerNavigationRequest = useRef(new LatestRequest());
  const directoryFocusRequest = useRef(new LatestRequest());
  const [versionBusy, setVersionBusy] = useState(false);
  const [compareBusy, setCompareBusy] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(() => window.innerWidth >= 1100);
  const [inspectorOpen, setInspectorOpen] = useState(() => window.innerWidth >= 1380);
  const [focusMode, setFocusMode] = useState(false);
  const [activeProvider, setActiveProvider] = useState<ProviderProfile | null>(null);
  const [activeProviderState, setActiveProviderState] = useState<"loading" | "ready" | "failed">("loading");
  const editorRef = useRef<HTMLElement>(null);
  const outlineRef = useRef<HTMLElement>(null);
  const inspectorRef = useRef<HTMLElement>(null);
  const importRequest = useRef(0);
  const hasFieldErrors = Object.keys(fieldErrors).length > 0;
  const countsDirty = countsEdited.current && (Boolean(countsRaw.trim() && !parseChapterCounts(countsRaw)) || JSON.stringify(parseChapterCounts(countsRaw) ?? []) !== JSON.stringify(blueprint?.storyInput.volumeChapterCounts ?? []));
  const currentStage = blueprint?.workflowState.currentStage ?? "story";
  const activeGeneration = blueprint?.workflowState.activeGeneration;
  const generationFailure = blueprint?.workflowState.generationFailure;
  const failureProviderContext = generationFailure?.providerContext;
  const failureProviderChanged = Boolean(failureProviderContext && activeProviderState === "ready" && (
    !activeProvider
    || activeProvider.id !== failureProviderContext.profileId
    || activeProvider.providerType !== failureProviderContext.providerType
    || activeProvider.name !== failureProviderContext.profileName
    || activeProvider.models.medium !== failureProviderContext.model
  ));
  const missingStoryInputFields = blueprint ? missingRequiredStoryInputFields(blueprint.storyInput) : [];
  const storyBibleGenerated = Boolean(blueprint && !["DRAFT", "GENERATING"].includes(blueprint.storyBible.status));
  const storyBibleGenerating = Boolean(blueprint && activeGeneration?.targetId === blueprint.storyBible.id);
  const canAccessStoryBible = storyBibleGenerated && missingStoryInputFields.length === 0 && !storyBibleGenerating;
  const outlines = useMemo(() => blueprint ? stageOutline(blueprint, currentStage) : [], [blueprint, currentStage]);
  const requestedSelection = outlines.find((row) => row.id === blueprint?.workflowState.selectedObjectId);
  const selected = requestedSelection?.entity?.kind === "storyBible" && !canAccessStoryBible
    ? outlines.find((row) => row.id === "story-input") ?? outlines[0] ?? null
    : requestedSelection ?? outlines[0] ?? null;
  const storyForm = currentStage === "story" && selected?.id === "story-input";
  const chapterStructureForm = currentStage === "chapters" && selected?.id === CHAPTER_STRUCTURE_SELECTION;
  const entity = selected?.entity ?? null;
  const approvalErrors = blueprint && entity ? entityApprovalErrors(blueprint, entity) : [];
  const plan = selected?.plan ?? null;
  const referenceCandidates = blueprint && (entity || plan) ? allowedReferenceEntities(blueprint, entity ?? plan!) : [];
  const protectedPresetNames = new Set(((blueprint?.storyBible.content.presetCharacters as string[] | undefined) ?? []).map((value) => normalizeCharacterName(characterIntentName(value))));
  const characterCandidateInputs = plan?.stageId === "characters" ? ((blueprint?.storyBible.content.sourceCharacterCandidates as string[] | undefined) ?? []) : [];
  const characterCandidateNames = new Set(characterCandidateInputs.map((value) => normalizeCharacterName(characterIntentName(value))));
  const plannedCharacterNames = new Set((plan?.items ?? []).filter((item) => item.kind === "character").map((item) => normalizeCharacterName(item.name)));
  const omittedCharacterCandidates = characterCandidateInputs.filter((value) => !plannedCharacterNames.has(normalizeCharacterName(characterIntentName(value))));
  const fillFields = useMemo(() => { try { return blueprint && selected ? getFormFillFields(blueprint, selected.id) : []; } catch { return []; } }, [blueprint, selected?.id]);
  const { instructions, selectedFields, setInstructions, setSelectedFields } = useWorkflowAISettings(blueprint && selected ? `${scriptId}:${blueprint.metadata.id}:${selected.id}` : null, fillFields.map((field) => field.key), (text) => setNotice({ kind: "error", text }));

  useEffect(() => {
    if (!active) return;
    let disposed = false;
    let requestController: AbortController | null = null;
    const loadActiveProvider = async () => {
      requestController?.abort();
      const controller = new AbortController();
      requestController = controller;
      setActiveProviderState("loading");
      try {
        const response = await fetch("/api/providers/profiles/active", {
          headers: { Accept: "application/json" },
          signal: controller.signal,
        });
        const result = await response.json().catch(() => ({})) as { profile?: ProviderProfile | null; error?: string };
        if (!response.ok) throw new Error(result.error ?? `请求失败（HTTP ${response.status}）`);
        if (!disposed) {
          setActiveProvider(result.profile ?? null);
          setActiveProviderState("ready");
        }
      } catch {
        if (!disposed && !controller.signal.aborted) {
          setActiveProvider(null);
          setActiveProviderState("failed");
        }
      }
    };
    void loadActiveProvider();
    const onFocus = () => void loadActiveProvider();
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void loadActiveProvider();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      disposed = true;
      requestController?.abort();
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [active]);
  const visibleNotice = visibleWorkflowNotice(state.error, notice);
  const draftReadOnly = locked || state.busy || Boolean(activeGeneration);
  const readOnly = draftReadOnly || state.saveState === "conflict";
  const stageStatus = blueprint ? getStageStatus(blueprint, currentStage) : "NOT_STARTED";
  const targetProblem = blueprint && selected ? generationProblem(blueprint, selected.id) : "请选择对象";
  const initialCharacterPlan = blueprint?.workflowState.outlinePlans.find((row) => row.id === "outline-characters");
  const willAutoPlanCharacters = currentStage === "story" && Boolean(blueprint && !blueprint.workflowState.stageConfirmations.story && initialCharacterPlan?.status === "DRAFT" && initialCharacterPlan.revision === 0 && !initialCharacterPlan.userModified && initialCharacterPlan.items.length === 0);
  const fillProblem = useMemo(() => { if (!blueprint || !selected || !fillFields.length) return null; try { assertCanFormFill(blueprint, selected.id); return null; } catch (error) { return error instanceof Error ? error.message : "请先完成前置审批"; } }, [blueprint, selected?.id, fillFields.length]);

  useEffect(() => {
    if (versionsRequest) setModal("versions");
  }, [versionsRequest]);
  useEffect(() => {
    onRegisterSave?.(async () => {
      if (hasFieldErrors) throw new Error("请回到创作舞台修正表单错误后再切换，未提交内容已保留。");
      await saveWorkingFields();
    });
    return () => onRegisterSave?.(null);
  }, [onRegisterSave, hasFieldErrors, countsDirty, countsRaw]);

  useEffect(() => {
    if (active) return;
    closeModal();
    storyTabFocusRequest.current.invalidate();
    providerNavigationRequest.current.invalidate();
    directoryFocusRequest.current.invalidate();
  }, [active]);
  useEffect(() => {
    const narrow = window.matchMedia("(max-width: 1099px)");
    const onResize = () => { if (narrow.matches) { setOutlineOpen(false); setInspectorOpen(false); } };
    narrow.addEventListener("change", onResize);
    return () => narrow.removeEventListener("change", onResize);
  }, []);

  // Animate the existing editor. Its fields stay mounted when the scene or panels move.
  useEffect(() => {
    if (!active || !editorRef.current || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const heading = editorRef.current.querySelector(".workflow-editor__heading");
    const body = editorRef.current.querySelector(".workflow-editor__body");
    const approved = entity?.status === "APPROVED" || plan?.status === "APPROVED";
    const animations = [
      heading?.animate([{ opacity: .35, transform: `translateY(${approved ? -9 : 13}px)` }, { opacity: 1, transform: "translateY(0)" }], { duration: approved ? 280 : 400, easing: "cubic-bezier(.22,1,.36,1)" }),
      body?.animate([{ opacity: .45, transform: "translateX(14px)" }, { opacity: 1, transform: "translateX(0)" }], { duration: 300, easing: "cubic-bezier(.22,1,.36,1)" }),
    ];
    return () => animations.forEach((animation) => animation?.cancel());
  }, [active, selected?.id, currentStage, entity?.status, plan?.status]);
  useEffect(() => {
    if (!active || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const animations = [outlineOpen && !focusMode ? outlineRef.current : null, inspectorOpen ? inspectorRef.current : null].flatMap((panel, index) => panel ? [panel.animate([{ opacity: 0, transform: `translateX(${index === 0 ? -18 : 18}px)` }, { opacity: 1, transform: "translateX(0)" }], { duration: 280, easing: "cubic-bezier(.22,1,.36,1)" })] : []);
    return () => animations.forEach((animation) => animation.cancel());
  }, [active, outlineOpen, inspectorOpen, focusMode]);
  useEffect(() => {
    if (!active || !editorRef.current || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const animation = editorRef.current.animate([{ opacity: .65, transform: `translateY(${focusMode ? 16 : -12}px)` }, { opacity: 1, transform: "translateY(0)" }], { duration: 380, easing: "cubic-bezier(.22,1,.36,1)" });
    return () => animation.cancel();
  }, [active, focusMode]);

  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => { if (!hasFieldErrors && !countsDirty) return; event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [hasFieldErrors, countsDirty]);
  useEffect(() => {
    if (!blueprint) return;
    const counts = blueprint.storyInput.volumeChapterCounts;
    if (countsEdited.current && JSON.stringify(parseChapterCounts(countsRaw)) !== JSON.stringify(counts)) return;
    countsEdited.current = false;
    try { clearCountsBuffer(); } catch { /* The server contains the confirmed structure. */ }
    setCountsRaw(counts.join(", "));
  }, [blueprint?.storyInput.volumeChapterCounts.join(",")]);
  function editCountsRaw(raw: string) {
    countsEdited.current = true;
    setCountsRaw(raw);
    try { localStorage.setItem(CHAPTER_COUNTS_BUFFER, raw); }
    catch { setNotice({ kind: "error", text: "卷章结构草稿无法备份到浏览器，请应用结构后再离开。" }); }
  }
  function resetChapterCounts() {
    countsEdited.current = false;
    setCountsRaw(blueprint?.storyInput.volumeChapterCounts.join(", ") ?? "");
    try { clearCountsBuffer(); }
    catch { setNotice({ kind: "error", text: "结构已恢复为已应用的内容，但浏览器中的结构草稿未能清除。" }); }
  }
  async function applyChapterCounts() {
    const counts = parseChapterCounts(countsRaw);
    if (!counts) throw new Error("请填写有效的每卷章节数，且总章节数不超过 500。");
    await controller.command({ type: "configureChapters", counts });
    countsEdited.current = false;
    try { clearCountsBuffer(); } catch { /* The server now owns this confirmed structure. */ }
    setCountsRaw(counts.join(", "));
  }
  async function saveWorkingFields() {
    await controller.flush();
    if (countsDirty) await applyChapterCounts();
  }

  function setFieldError(key: string, message: string | null) {
    setFieldErrors((current) => { const next = { ...current }; if (message) next[key] = message; else delete next[key]; return next; });
  }
  async function act(operation: () => Promise<unknown>, success?: string, validateFields = true) {
    if (validateFields && hasFieldErrors) { setNotice({ kind: "error", text: "请先修正编辑器中的 JSON 或名称错误。未提交内容已保留。" }); return; }
    try { setNotice(null); await operation(); if (success) setNotice({ kind: "success", text: success }); }
    catch (error) { setNotice({ kind: "error", text: error instanceof Error ? error.message : "操作失败" }); }
  }
  function select(stageId: StageId, objectId: string | null, focusEditor = false) {
    const requestId = directoryFocusRequest.current.begin();
    void act(async () => {
      await controller.command({ type: "select", stageId, objectId: stageId === "chapters" ? persistedChapterSelection(objectId) : objectId });
      if (!focusEditor || !activeRef.current || !directoryFocusRequest.current.isCurrent(requestId)) return;
      setOutlineOpen(false);
      requestAnimationFrame(() => {
        if (activeRef.current && directoryFocusRequest.current.isCurrent(requestId)) editorRef.current?.querySelector<HTMLElement>("#workflow-object-title")?.focus();
      });
    });
  }
  function editEntity(update: Partial<Pick<WorkflowEntity, "name" | "content">>) {
    if (!entity || draftReadOnly) return;
    const name = update.name ?? entity.name;
    if (!name.trim()) { setFieldError(`${entity.id}.name`, "名称不能为空"); return; }
    setFieldError(`${entity.id}.name`, null);
    controller.setDraft(`entity:${entity.id}`, { type: "updateEntity", entityId: entity.id, name, content: update.content ?? entity.content });
  }
  function editPlan(items: OutlineItem[]) {
    if (!plan || draftReadOnly) return;
    controller.setDraft(`outline:${plan.id}`, { type: "updateOutline", outlineId: plan.id, items });
  }
  function updatePlanItem(id: string, update: Partial<OutlineItem>) { if (plan) editPlan(plan.items.map((item) => item.id === id ? { ...item, ...update, userModified: true } : item)); }
  function addPlanItem() {
    if (!plan || plan.items.length >= 100) return;
    const kind = plan.stageId === "characters" ? "character" : plan.stageId === "endings" ? "ending" : plan.stageId === "systems" ? "gameSystem" : "criticalBranch";
    editPlan([...plan.items, { id: `user_${crypto.randomUUID().replaceAll("-", "")}`, name: "新增项目", kind, source: "USER", purpose: "", required: true, enabled: true, relatedIds: [], userModified: true }]);
  }
  function addCharacterCandidate(candidate: string) {
    if (!plan || plan.stageId !== "characters" || plan.items.length >= 100) return;
    const name = characterIntentName(candidate);
    if (plannedCharacterNames.has(normalizeCharacterName(name))) return;
    editPlan([...plan.items, { id: `user_${crypto.randomUUID().replaceAll("-", "")}`, name, kind: "character", source: "USER", purpose: `作者提供的人物候选，已手动纳入清单。候选要求：${candidate}`, required: true, enabled: true, relatedIds: [], userModified: true }]);
  }
  async function startGeneration(mode: "generate" | "revise"): Promise<void> {
    if (!selected) return;
    await act(() => controller.mutate("/generate", { targetId: selected.id, instructions, mode }), mode === "revise" ? "修订任务已开始，完成后需重新审批。" : "生成任务已开始，完成后请审核结果。" );
  }
  async function generate(mode: "generate" | "revise" = "generate") {
    if (!selected) return;
    if (plan?.userModified && plan.items.length > 0) {
      setRegenerationMode(mode);
      setModal("regenerateOutline");
      return;
    }
    await startGeneration(mode);
  }
  async function confirmCurrentStage() {
    await act(() => controller.command({ type: "confirmStage", stageId: currentStage }), willAutoPlanCharacters ? "基础设定已确认，人物清单规划已自动开始；完成后请审核结果。" : "当前阶段已确认。");
  }
  async function generateStoryBible() {
    if (!blueprint || missingStoryInputFields.length) return;
    const mode = storyBibleGenerated ? "revise" : "generate";
    const prompt = [
      instructions.trim() || "请把基础创作表单整理为完整、连贯、可供后续阶段引用的 Story Bible。",
      "保留基础创作表单中的全部用户意图、必须保留的预设人物、可取舍的人物候选、事件、分支、结局、必需内容与禁止设定；不得遗漏或擅自改写。",
    ].join("\n\n");
    await act(async () => {
      await controller.flush();
      await controller.mutate("/generate", { targetId: blueprint.storyBible.id, instructions: prompt, mode });
    }, "Story Bible 已开始生成；完成后会自动打开审核。" );
  }
  async function fillSelectedFields() {
    if (!selected) return;
    await act(() => controller.mutate("/fill", { targetId: selected.id, prompt: instructions, fields: selectedFields }), "AI 填充任务已提交；完成后请检查所选字段，未选内容保持原值。");
  }
  async function fillCurrentForm() {
    if (!selected || !fillFields.length) return;
    const prompt = instructions.trim() || "请根据当前表单、已确认的上游设定和相关对象，补全当前表单的全部空白字段。保留已有内容，给出明确且一致的创作结论；确实不存在的文字内容填写‘无’，不得用‘尚未明确’‘待定’等表述占位。";
    await act(() => controller.mutate("/fill", { targetId: selected.id, prompt, fields: fillFields.map((field) => field.key), mode: "fillMissing" }), "当前表单的 AI 补全任务已提交；已有内容已保留，完成后请检查空白字段的生成结果。");
  }
  async function previewImport() {
    const requestId = ++importRequest.current;
    const kind = importKind;
    const data = importText;
    setPreviewBusy(true); setPreview(null);
    try {
      const result = await workflowRequest<ImportPreview>("/import/preview", { method: "POST", body: JSON.stringify({ kind, data }) });
      if (requestId === importRequest.current) setPreview(result);
    } catch (error) { if (requestId === importRequest.current) setPreview({ valid: false, errors: [error instanceof Error ? error.message : "导入预览失败"], warnings: [], summary: [] }); }
    finally { if (requestId === importRequest.current) setPreviewBusy(false); }
  }
  function invalidateImport() { importRequest.current += 1; setPreview(null); setPreviewBusy(false); }
  function closeModal() { invalidateImport(); versionRequest.current.invalidate(); compareRequest.current.invalidate(); setVersionBusy(false); setCompareBusy(false); setModal(null); }
  async function readFile(file?: File) {
    if (!file) return;
    invalidateImport();
    const requestId = importRequest.current;
    if (file.size > MAX_IMPORT_BYTES) { setPreview({ valid: false, errors: ["JSON 文件超过 5 MiB"], warnings: [], summary: [] }); return; }
    try { const data = await file.text(); if (requestId === importRequest.current) setImportText(data); }
    catch { if (requestId === importRequest.current) setPreview({ valid: false, errors: ["无法读取此文件"], warnings: [], summary: [] }); }
  }
  async function openVersion(value: number, compare = false) {
    const requests = compare ? compareRequest.current : versionRequest.current;
    const requestId = requests.begin();
    if (compare) { setCompareTarget(value); setCompareBusy(true); }
    else { compareRequest.current.invalidate(); setCompareBusy(false); setCompareTarget("working"); setCompareVersion(null); setVersionBusy(true); }
    try {
      const response = await workflowRequest<VersionSnapshot>(`/versions/${value}?scriptId=${encodeURIComponent(scriptId)}`);
      if (!requests.isCurrent(requestId)) return;
      if (compare) setCompareVersion(response); else { setVersion(response); setCompareVersion(null); }
    } catch (error) { if (requests.isCurrent(requestId)) { if (compare) setCompareTarget(compareVersion?.version ?? "working"); setNotice({ kind: "error", text: error instanceof Error ? error.message : "版本读取失败" }); } }
    finally { if (requests.isCurrent(requestId)) { if (compare) setCompareBusy(false); else setVersionBusy(false); } }
  }
  function handleStoryTabKey(event: ReactKeyboardEvent<HTMLDivElement>) {
    const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not([disabled])')];
    const next = nextWorkflowTab(tabs.indexOf(event.target as HTMLButtonElement), event.key, tabs.length);
    if (next === null) return;
    event.preventDefault();
    const target = tabs[next];
    if (!target || !blueprint) return;
    const objectId = target.id === "workflow-tab-story-input" ? "story-input" : blueprint.storyBible.id;
    const focusRequest = storyTabFocusRequest.current.begin();
    void act(async () => {
      await controller.command({ type: "select", stageId: "story", objectId });
      requestAnimationFrame(() => {
        const current = controller.getSnapshot();
        if (!activeRef.current || !storyTabFocusRequest.current.isCurrent(focusRequest) || current.busy || current.response?.blueprint.workflowState.currentStage !== "story" || current.response.blueprint.workflowState.selectedObjectId !== objectId || !target.isConnected || target.disabled) return;
        target.focus();
      });
    });
  }
  async function exportJson() {
    await act(async () => {
      await saveWorkingFields();
      const anchor = document.createElement("a");
      anchor.href = `/api/workflow/export?scriptId=${encodeURIComponent(scriptId)}`;
      anchor.download = "game-blueprint.json";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    }, "已发起 Blueprint JSON 下载。");
  }

  if (!blueprint) return <div className="page-content workflow-page"><div className="workflow-empty"><ListTree size={38} aria-hidden="true" /><strong>{state.saveState === "loading" ? "正在恢复本地创作进度" : "无法读取本地 Blueprint"}</strong><p>{state.error ?? "正在读取工作副本、清单、审批状态与历史版本。"}</p>{state.error && <button type="button" className="primary-button" onClick={() => void controller.initialize()}><RefreshCw size={15} aria-hidden="true" />重新读取</button>}</div></div>;

  return <ScriptDraftScopeContext.Provider value={scriptId}><div className={`page-content workflow-page ${focusMode ? "workflow-page--focus" : ""}`} data-stage={currentStage}>
    <header className="workflow-header"><div className="workflow-header__identity"><span className="eyebrow">THE NARRATIVE STUDIO <span aria-hidden="true">/</span> 创作工作台</span><h1 className="theatre-story-title">{blueprint.storyInput.name || blueprint.metadata.title || "未命名的故事"}</h1></div><div className="workflow-header__actions"><span className={`workflow-save workflow-save--${state.saveState}`} role="status" aria-live="polite"><Save size={13} aria-hidden="true" />{saveLabels[state.saveState === "saved" && (countsDirty || hasFieldErrors) ? "dirty" : state.saveState]}</span><button className="quiet-button workflow-save-script" type="button" disabled={readOnly} onClick={() => void act(saveWorkingFields, "剧本已保存。可在剧本中心继续管理。") }><Save size={14} aria-hidden="true" />保存剧本</button><button className="quiet-button workflow-save-version" type="button" disabled={readOnly || hasFieldErrors} onClick={() => { setFinalize(false); setModal("createVersion"); }}><History size={14} aria-hidden="true" />保存版本</button><details className="workflow-document-menu"><summary><FileJson size={15} aria-hidden="true" /><span>作品文件</span><ChevronDown size={14} aria-hidden="true" /></summary><div className="workflow-document-menu__items">{onOpenScripts && <button className="quiet-button" type="button" onClick={onOpenScripts}><BookOpen size={14} aria-hidden="true" />剧本中心 / 新建空白剧本</button>}<button className="quiet-button" type="button" disabled={readOnly} onClick={() => void act(saveWorkingFields, "工作副本已保存。")}><Save size={14} aria-hidden="true" />保存</button><button className="quiet-button" type="button" onClick={() => { invalidateImport(); setModal("import"); }} disabled={readOnly}><Upload size={14} aria-hidden="true" />导入</button><button className="quiet-button" type="button" onClick={() => void exportJson()} disabled={readOnly}><Download size={14} aria-hidden="true" />导出</button><button className="quiet-button" type="button" onClick={() => setModal("versions")}><History size={14} aria-hidden="true" />历史版本 · {state.response?.versions.length ?? 0}</button></div></details></div></header>
    {visibleNotice && <div className={`workflow-notice workflow-notice--${visibleNotice.kind}`} role={visibleNotice.kind === "success" ? "status" : "alert"}>{visibleNotice.kind === "success" ? <CheckCircle2 size={16} aria-hidden="true" /> : <CircleAlert size={16} aria-hidden="true" />}<span>{visibleNotice.text}</span>{state.saveState === "conflict" && <button className="quiet-button" type="button" onClick={() => setModal("resolveConflict")}>查看冲突</button>}{notice && !state.error && <button className="icon-button" type="button" onClick={() => setNotice(null)} aria-label="关闭提示"><X size={13} aria-hidden="true" /></button>}</div>}
    {blueprint.workflowState.generationError && <div className="workflow-notice workflow-notice--error workflow-failure-notice" role="status" aria-live="polite"><CircleAlert size={16} aria-hidden="true" /><div className="workflow-failure-notice__copy"><strong>上次生成失败</strong><span>{blueprint.workflowState.generationError}</span><small>{generationFailure ? <>发生时间：<time dateTime={generationFailure.occurredAt}>{formatGenerationFailureTime(generationFailure.occurredAt)}</time></> : "旧版失败记录未保存发生时间。"}{failureProviderContext ? <> · 当时使用 {failureProviderContext.profileName}（{failureProviderContext.providerType === "chatgpt_plan" ? "ChatGPT 计划额度" : "OpenAI 兼容中转"}）· <code translate="no">{failureProviderContext.model}</code></> : " · 未记录当时模型配置，无法据此判断当前模型是否有问题。"}{failureProviderChanged && " · 当前激活配置已切换；这条旧错误不代表当前配置故障。"}{failureProviderContext && activeProviderState === "loading" && " · 正在读取当前配置以判断是否已切换。"}{failureProviderContext && activeProviderState === "failed" && " · 当前配置读取失败，暂时无法判断是否已切换。"}</small></div><button className="quiet-button workflow-failure-notice__dismiss" type="button" aria-label="关闭历史生成失败提示" title="关闭历史生成失败提示" disabled={state.busy} onClick={() => void act(() => controller.command({ type: "dismissGenerationError" }), undefined, false)}><X size={15} aria-hidden="true" /></button></div>}
    {activeGeneration && <div className="workflow-task" role="status" aria-live="polite"><div className="workflow-task__row"><svg viewBox="0 0 110 45" fill="none" aria-hidden="true"><path className="workflow-task__path" d="M8 23C32 23 27 8 52 8S77 36 103 23" /><circle cx="8" cy="23" r="4" /><circle cx="52" cy="8" r="4" /><circle cx="103" cy="23" r="4" /></svg><div><strong>{activeGeneration.targetId.startsWith("outline-") ? "正在规划本阶段内容" : activeGeneration.targetId === "blueprint-review" ? "正在执行 Blueprint 总体检查" : activeGeneration.targetId === "story-input" ? "正在填写基础创作表单" : activeGeneration.targetId === blueprint.storyBible.id ? "正在生成 Story Bible" : "正在填写当前表单"}</strong><p>{activeGeneration.targetId === "story-input" ? "基础创作表单" : allEntities(blueprint).find((row) => row.id === activeGeneration.targetId)?.name ?? blueprint.workflowState.outlinePlans.find((row) => row.id === activeGeneration.targetId)?.name ?? activeGeneration.targetId}{activeGeneration.targetId === blueprint.storyBible.id ? " · 生成完成后自动打开并等待审批" : " · 完成后等待用户审批"}</p></div><button type="button" className="quiet-button" onClick={() => void act(() => controller.cancelGeneration(activeGeneration.token, (value) => value.workflowState.activeGeneration?.token ?? null), "生成已取消，保留已有内容。", false)} disabled={state.busy}><Square size={13} aria-hidden="true" />取消生成</button></div></div>}
    <div className="workflow-act"><div className="workflow-act__caption"><span className="workflow-act__number">{String(stages.findIndex((stage) => stage.id === currentStage) + 1).padStart(2, "0")}</span><span><span className="eyebrow">{stageScenes[currentStage].act}</span><strong>{stageScenes[currentStage].title}</strong></span></div><p>{stageScenes[currentStage].invitation}</p><span className="workflow-act__progress">{stages.filter((stage) => Boolean(blueprint.workflowState.stageConfirmations[stage.id])).length} / {stages.length} 阶段已确认</span></div>
    <label className="workflow-stage-picker"><span>当前阶段</span><select className="workflow-select" value={currentStage} disabled={readOnly} onChange={(event) => select(event.target.value as StageId, null)}>{stages.map((stage, index) => { const status = getStageStatus(blueprint, stage.id); const locked = index > 0 && !blueprint.workflowState.stageConfirmations[stages[index - 1].id] && status === "NOT_STARTED"; return <option key={stage.id} value={stage.id} disabled={locked}>{String(index + 1).padStart(2, "0")} · {stage.name} · {stageLabels[status]}{locked ? "（请先确认上一阶段）" : ""}</option>; })}</select><ChevronDown size={16} aria-hidden="true" /></label>
    <nav className="workflow-stages" aria-label="创作阶段">{stages.map((stage, index) => { const status = getStageStatus(blueprint, stage.id); const locked = index > 0 && !blueprint.workflowState.stageConfirmations[stages[index - 1].id] && status === "NOT_STARTED"; return <button key={stage.id} type="button" className={`workflow-stage ${currentStage === stage.id ? "workflow-stage--active" : ""} ${status === "CONFIRMED" ? "workflow-stage--confirmed" : ""}`} disabled={readOnly || locked} onClick={() => select(stage.id, null)} aria-current={currentStage === stage.id ? "step" : undefined} title={locked ? "请先确认上一阶段" : stage.description}><span className="workflow-stage__number">{status === "CONFIRMED" ? <Check size={14} aria-hidden="true" /> : index + 1}</span><span className="workflow-stage__copy"><strong>{stage.name}</strong><small>{stageLabels[status]}</small></span></button>; })}</nav>
    {countsDirty && <div className="workflow-notice" role="status"><Save size={16} aria-hidden="true" /><span>卷章结构草稿已暂存在本机，尚未应用。应用结构或点击“保存”后，才会更新 Blueprint 的固定大纲。</span><button className="quiet-button" type="button" disabled={readOnly} onClick={() => select("chapters", null)}>查看卷章结构</button></div>}
    {blueprint.workflowState.additionSuggestions.some((suggestion) => suggestion.status === "PENDING_REVIEW") && <section className="workflow-suggestions" aria-label="AI 新增项目建议"><div className="workflow-panel-heading"><div><span className="eyebrow">ADDITION SUGGESTIONS / EXPLICIT APPROVAL</span><h2>AI 建议新增项目</h2></div><Sparkles size={18} aria-hidden="true" /></div><p className="workflow-outline__hint">建议尚未加入任何大纲。批准后只追加清单项，仍须回到对应清单确认，才创建待生成草稿。</p><div className="workflow-suggestion-list">{blueprint.workflowState.additionSuggestions.filter((suggestion) => suggestion.status === "PENDING_REVIEW").map((suggestion) => { const scope = blueprint.workflowState.outlinePlans.find((outline) => outline.id === suggestion.outlineId); const chapter = scope?.parentId ? blueprint.chapters.find((row) => row.id === scope.parentId) : null; return <article className="workflow-suggestion" key={suggestion.id}><div className="workflow-suggestion__heading"><strong>{suggestion.item.name}</strong><Status status={suggestion.status} /></div><small>{kindLabels[suggestion.item.kind]} · {chapter ? `${chapter.name} / ` : ""}{scope?.name ?? suggestion.outlineId}</small><p>{suggestion.item.purpose}</p><div className="workflow-actions"><button className="quiet-button" type="button" disabled={readOnly || !scope} onClick={() => { if (scope) select(scope.stageId, scope.id); }}>查看作用清单</button><button className="primary-button" type="button" disabled={readOnly || hasFieldErrors || !scope} onClick={() => void act(async () => { await controller.command({ type: "approveAddition", suggestionId: suggestion.id }); if (scope) await controller.command({ type: "select", stageId: scope.stageId, objectId: scope.id }); }, "新增建议已加入清单，请检查并重新确认清单；尚未生成详情。") }><Check size={13} aria-hidden="true" />批准加入清单</button><button className="quiet-button" type="button" disabled={readOnly} onClick={() => void act(() => controller.command({ type: "rejectAddition", suggestionId: suggestion.id }), "新增建议已拒绝，没有扩展项目范围。") }><X size={13} aria-hidden="true" />拒绝建议</button></div></article>; })}</div></section>}
    <div className="workflow-stage-tools" aria-label="工作台视图"><div className="workflow-stage-tools__views"><button id="workflow-outline-toggle" className="quiet-button" type="button" aria-expanded={outlineOpen && !focusMode} aria-controls="workflow-stage-outline" onClick={() => { if (focusMode) { setFocusMode(false); setOutlineOpen(true); } else setOutlineOpen((value) => !value); }}><ListTree size={16} aria-hidden="true" /><span>对象目录</span><span className="workflow-tool-count">{outlines.length}</span></button><button className={`quiet-button ${focusMode ? "workflow-tool--active" : ""}`} type="button" aria-pressed={focusMode} onClick={() => { setFocusMode((value) => !value); setInspectorOpen(false); }} >{focusMode ? <Maximize2 size={16} aria-hidden="true" /> : <Focus size={16} aria-hidden="true" />}<span>{focusMode ? "返回编排" : "专注编辑"}</span></button></div><button id="workflow-inspector-toggle" className={`quiet-button ${inspectorOpen ? "workflow-tool--active" : ""}`} type="button" aria-expanded={inspectorOpen} aria-controls="workflow-ai-inspector" onClick={() => setInspectorOpen((value) => !value)}><Sparkles size={16} aria-hidden="true" /><span>{chapterStructureForm ? "结构与阶段" : "AI 与审批"}</span>{(entity?.status === "PENDING_REVIEW" || entity?.status === "NEEDS_REVIEW" || plan?.status === "PENDING_REVIEW" || stageStatus === "READY_TO_CONFIRM") && <span className="workflow-tool-review">待处理</span>}</button></div>
    <div className={`workflow-layout ${outlineOpen && !focusMode ? "workflow-layout--outline" : ""} ${inspectorOpen ? "workflow-layout--inspector" : ""}`}>

      <aside ref={outlineRef} id="workflow-stage-outline" className="workflow-outline" aria-label="阶段大纲" hidden={!outlineOpen || focusMode}><div className="workflow-panel-heading"><div><span className="eyebrow">THE CONTENTS</span><h2>{stages.find((stage) => stage.id === currentStage)?.name}</h2></div><button type="button" className="icon-button" aria-label="收起对象目录" onClick={() => { setOutlineOpen(false); document.getElementById("workflow-outline-toggle")?.focus(); }}><PanelLeftClose size={18} aria-hidden="true" /></button></div><div className="workflow-panel-body"><p className="workflow-outline__hint">{stages.find((stage) => stage.id === currentStage)?.description}</p><Status status={stageStatus} /></div><div className="workflow-outline-list">{outlines.length ? outlines.map((row, index) => <div key={row.id}>{row.group && row.group !== outlines[index - 1]?.group && <div className="workflow-group">{row.group}</div>}<button className={`workflow-outline-item ${selected?.id === row.id ? "workflow-outline-item--selected" : ""}`} type="button" disabled={readOnly || (row.entity?.kind === "storyBible" && !canAccessStoryBible)} title={row.entity?.kind === "storyBible" && !canAccessStoryBible ? (missingStoryInputFields.length ? `请先填写基础创作表单：${missingStoryInputFields.map((field) => field.label).join("、")}` : "请先生成 Story Bible，生成完成后即可进入审核") : undefined} onClick={() => select(currentStage, row.id, window.innerWidth < 1100)} aria-pressed={selected?.id === row.id}>{row.entity ? <BookOpen size={14} aria-hidden="true" /> : <ListTree size={14} aria-hidden="true" />}<span className="workflow-outline-item__copy"><strong>{row.name}</strong><small>{row.entity ? `${kindLabels[row.entity.kind]} · ${row.entity.source === "USER" ? "用户" : "AI"}${row.entity.userModified ? " / 用户已修改" : ""}` : row.plan ? `AI 规划清单 · ${row.plan.items.length} 项${row.plan.userModified ? " / 用户已修改" : ""}` : row.virtual ? "尚未规划" : row.id === CHAPTER_STRUCTURE_SELECTION ? "统一设置总卷数与每卷章节数" : row.id === "story-input" ? "用户创作意图 / 可手动或 AI 辅助填写" : "一致性审核"}</small>{row.id === CHAPTER_STRUCTURE_SELECTION ? <span className="workflow-status">{blueprint.volumes.length ? "已配置" : "待配置"}</span> : <Status status={row.entity?.status ?? row.plan?.status ?? (currentStage === "review" ? blueprint.workflowState.review.status : "DRAFT")} />}</span></button></div>) : <p className="workflow-note">{currentStage === "chapters" ? "输入总卷数与每卷章节数后，即可直接展开固定大纲。" : "完成前置阶段后将在此显示审核对象。"}</p>}</div></aside>
      <aside ref={inspectorRef} id="workflow-ai-inspector" className="workflow-inspector" aria-label={chapterStructureForm ? "结构与阶段" : "AI 生成与审批"} hidden={!inspectorOpen}><div className="workflow-panel-heading"><div><span className="eyebrow">THE CO-AUTHOR</span><h2>{chapterStructureForm ? "结构与阶段" : "AI 与作者决定"}</h2></div><button className="icon-button" type="button" aria-label={chapterStructureForm ? "收起结构与阶段" : "收起 AI 与审批"} onClick={() => { setInspectorOpen(false); document.getElementById("workflow-inspector-toggle")?.focus(); }}><PanelRightClose size={18} aria-hidden="true" /></button></div><div className="workflow-inspector__context"><span>当前对象</span><strong>{selected?.name ?? "卷与章节"}</strong>{chapterStructureForm ? <span className="workflow-status">{blueprint.volumes.length ? `已配置 ${blueprint.volumes.length} 卷 / ${blueprint.chapters.length} 章` : "等待配置卷章结构"}</span> : <Status status={entity?.status ?? plan?.status ?? (currentStage === "review" ? blueprint.workflowState.review.status : "DRAFT")} />}</div><div className="workflow-inspector__context workflow-inspector__provider" aria-label="当前 AI 模型" hidden={chapterStructureForm}><span>Workflow 实际调用</span>{activeProviderState === "loading" ? <strong>正在读取当前配置…</strong> : activeProviderState === "failed" ? <strong>暂时无法读取，请检查模型与 API 设置</strong> : activeProvider ? <><strong>{activeProvider.name}</strong><small>{activeProvider.providerType === "chatgpt_plan" ? "ChatGPT 计划额度" : "OpenAI 兼容中转"} · 标准模型</small><code>{activeProvider.models.medium}</code></> : <strong>尚未激活模型预设</strong>}</div><div className="workflow-panel-body" hidden={chapterStructureForm}><label className="workflow-field"><span>AI 生成</span><small>{storyForm ? "描述故事想法，AI 会据此填写勾选字段；生成 Story Bible 时也会作为补充要求。" : currentStage === "review" ? "说明希望检查的重点；检查会发现问题，不会改写主要内容。" : "写清希望新增或调整的内容；已有内容也可以按你的要求修改。"}</small><textarea className="workflow-textarea" rows={5} value={instructions} maxLength={30000} onChange={(event) => setInstructions(event.target.value)} placeholder={storyForm ? "例如：创作一个温暖的校园悬疑故事，请补全名称、类型和大纲。" : plan ? "例如：让现有角色的剧情定位更鲜明，保留已有条目数量。" : "例如：保留已有设定，完善主角目标和世界规则，让冲突更清晰。"} disabled={draftReadOnly} /></label>{fillFields.length > 0 && <fieldset className="workflow-fill-selection"><legend>选择希望 AI 填写的字段</legend><div className="workflow-actions"><button type="button" className="quiet-button" disabled={draftReadOnly} onClick={() => setSelectedFields(fillFields.map((field) => field.key))}>全选</button><button type="button" className="quiet-button" disabled={draftReadOnly} onClick={() => setSelectedFields([])}>取消全选</button><span className="workflow-status">已选 {selectedFields.length} / {fillFields.length}</span></div><div className="workflow-fill-selection__fields">{fillFields.map((field) => <label key={field.key} className="workflow-checkbox"><input type="checkbox" checked={selectedFields.includes(field.key)} disabled={draftReadOnly} onChange={(event) => setSelectedFields((current) => event.target.checked ? [...current, field.key] : current.filter((key) => key !== field.key))} />{friendlyFieldLabel(field)}</label>)}</div><small>开始前先保存当前表单；只覆盖勾选的字段，未选内容保持原值。{plan ? "填写现有条目不会增删清单，完成后需重新确认。" : "生成结果仍需你检查，不会自动审批。"}</small></fieldset>}<div className="workflow-actions">{fillFields.length > 0 && <button className="primary-button" type="button" disabled={readOnly || hasFieldErrors || !instructions.trim() || !selectedFields.length || Boolean(fillProblem)} onClick={() => void fillSelectedFields()}><Sparkles size={14} aria-hidden="true" />生成所选字段</button>}{fillProblem && <p className="workflow-note">{fillProblem}</p>}{(plan || selected?.virtual || currentStage === "review") && <><button className={fillFields.length ? "quiet-button" : "primary-button"} type="button" disabled={readOnly || hasFieldErrors || Boolean(targetProblem)} onClick={() => void generate()}><ListTree size={14} aria-hidden="true" />{currentStage === "review" ? "执行总体检查" : plan?.items.length ? "重新规划整个清单" : "AI 规划生成清单"}</button>{targetProblem && <p className="workflow-note">{targetProblem}</p>}</>}</div></div>
        <div className="workflow-inspector__section" hidden={chapterStructureForm}><h3>{plan ? "清单审批" : currentStage === "review" ? "检查结果审批" : "当前对象审批"}</h3>{storyForm && <p>基础创作表单用于提供创作意图。必填项完成后点击“生成 Story Bible”，系统生成完会自动打开；你需要在 Story Bible 中检查并审批整体设定。</p>}{plan && <><p>{plan.status === "APPROVED" ? "清单已确认。点击左侧详情逐项生成，追加项目需先重新审批清单。" : plan.items.length === 0 ? "清单为空；先让 AI 规划或手动添加项目，再审核清单。" : "先确认准备生成什么，确认不会触发批量生成。"}</p><div className="workflow-actions"><button className="primary-button" type="button" disabled={readOnly || hasFieldErrors || plan.status === "APPROVED" || plan.items.some((item) => item.enabled && item.kind === "criticalBranch" && branchPlanErrors(item.branchPlan).length > 0) || plan.items.length === 0 || (plan.stageId !== "branches" && !plan.items.some((item) => item.enabled && item.required))} onClick={() => void act(() => controller.command({ type: "approveOutline", outlineId: plan.id }), "清单已确认。请选择一个对象开始生成。") }><Check size={14} aria-hidden="true" />确认清单</button></div></>}{entity && <><p>{entity.status === "NEEDS_REVIEW" ? "前置数据改变。可检查后保持内容并重新通过、手动修改、AI 修订或重新生成。" : "审批通过后再处理下一个必需项。手动修改也可以直接送审。"}</p><div className="workflow-actions"><button className="primary-button" type="button" disabled={readOnly || hasFieldErrors || entity.status === "APPROVED"} onClick={() => void act(() => controller.command({ type: "approveEntity", entityId: entity.id }), "当前对象已通过审批。") }><CheckCircle2 size={14} aria-hidden="true" />{entity.status === "NEEDS_REVIEW" ? "保持内容并重新通过" : "审批通过"}</button><button className="quiet-button" type="button" disabled={readOnly || !instructions.trim()} onClick={() => void act(() => controller.command({ type: "rejectEntity", entityId: entity.id, reason: instructions }), "对象已拒绝，内容已保留。") }><X size={14} aria-hidden="true" />拒绝并保留内容</button><p className="workflow-outline__hint">拒绝前请填写具体原因。</p></div></>}{currentStage === "review" && <div className="workflow-actions"><button className="primary-button" type="button" disabled={readOnly || blueprint.workflowState.review.status === "APPROVED" || blueprint.workflowState.review.issues.some((issue) => issue.severity === "ERROR") || !blueprint.workflowState.review.reviewedAt} onClick={() => void act(() => controller.command({ type: "approveReview" }), "总体检查已审批通过。") }><CheckCircle2 size={14} aria-hidden="true" />审批检查结果</button></div>}</div>
        <div className="workflow-inspector__section workflow-inspector__section--stage"><span className="eyebrow">THE NEXT ACT</span><h3>阶段确认</h3><p>{willAutoPlanCharacters ? "确认后会使用当前激活模型自动规划人物清单；结果仍需审核，不会生成详情。" : "所有必需项通过后，由你明确确认再进入下一阶段。"}</p>{currentStage === "story" && <p className="workflow-note">确认基础设定后，未编辑的空白人物清单会自动开始规划；已有内容或修改记录会保留，进入人物阶段后可显式重规划。</p>}<div className="workflow-actions"><button className="primary-button" type="button" disabled={readOnly || hasFieldErrors || stageStatus !== "READY_TO_CONFIRM"} onClick={() => void confirmCurrentStage()}>{currentStage === "review" ? "确认最终检查" : willAutoPlanCharacters ? "确认并开始人物规划" : "确认并进入下一阶段"}<ArrowRight size={14} aria-hidden="true" /></button><button className="quiet-button" type="button" disabled={readOnly} onClick={() => { setFinalize(false); setModal("createVersion"); }}><History size={14} aria-hidden="true" />保存版本</button><button className="primary-button" type="button" disabled={readOnly || !canFinalize(blueprint)} onClick={() => { setFinalize(true); setModal("createVersion"); }}><ShieldCheck size={14} aria-hidden="true" />定稿并保存版本</button></div></div><div className="workflow-inspector__section"><button className="quiet-button" type="button" onClick={() => void act(async () => { const requestId = providerNavigationRequest.current.begin(); await controller.flush(); if (activeRef.current && providerNavigationRequest.current.isCurrent(requestId)) onOpenProviders(); })}><Settings2 size={14} aria-hidden="true" />模型与 API 设置</button><p>生成使用当前激活的本机模型预设，完成后不自动审批或扩展范围。</p></div></aside>
      <section ref={editorRef} className={`workflow-editor workflow-editor--${entity?.kind ?? (plan || selected?.virtual ? "outline" : currentStage)}`} aria-labelledby="workflow-object-title"><div className="workflow-editor__heading"><div className="workflow-editor__topline"><span className="eyebrow">{chapterStructureForm ? "STRUCTURE / 全局卷章配置" : storyForm ? "YOUR FIRST WORDS / 创作意图" : plan || selected?.virtual ? "THE PLAN / 内容清单" : currentStage === "review" ? "THE FINAL READ / 整体审阅" : `${kindLabels[entity?.kind ?? "storyBible"]} / ${entity?.source === "USER" ? "用户来源" : "AI 提案"}`}</span><span className="workflow-folio">{String(Math.max(0, outlines.findIndex((row) => row.id === selected?.id)) + 1).padStart(2, "0")} <span aria-hidden="true">—</span> {String(outlines.length || 1).padStart(2, "0")}</span></div><h2 id="workflow-object-title" tabIndex={-1}>{storyForm ? "写下故事的第一个念头" : selected?.name ?? "展开你的卷与章节"}</h2><div className="workflow-editor__status">{chapterStructureForm ? <span className="workflow-status">{blueprint.volumes.length ? `已配置 ${blueprint.volumes.length} 卷 / ${blueprint.chapters.length} 章` : "等待配置卷章结构"}</span> : <Status status={entity?.status ?? plan?.status ?? (currentStage === "review" ? blueprint.workflowState.review.status : "DRAFT")} />}{entity && <span className="workflow-source-note">{entity.userModified ? "作者已修改" : entity.source === "AI" ? "AI 来源" : "作者设定"} · 修订 {entity.revision}</span>}{storyForm && <span className="workflow-source-note">基础创作表单 · 手动书写或让 AI 协助</span>}</div><WorkflowScene blueprint={blueprint} entity={entity} stageId={currentStage} />{(entity?.reviewReasons.length || plan?.reviewReasons.length) ? <p className="workflow-note workflow-note--warning">需要重新审核：{(entity?.reviewReasons ?? plan?.reviewReasons ?? []).join("；")}</p> : null}</div>
        <div className="workflow-editor__body">
          {currentStage === "chapters" && entity && <div className="workflow-actions" style={{ marginBottom: 16 }}><button className="quiet-button" type="button" disabled={readOnly} onClick={() => select("chapters", CHAPTER_STRUCTURE_SELECTION, window.innerWidth < 1100)}><ListTree size={15} aria-hidden="true" />返回卷章结构配置</button></div>}
          {fillFields.length > 0 && <div className="workflow-form-fill"><button className="quiet-button" type="button" disabled={readOnly || hasFieldErrors || Boolean(fillProblem)} onClick={() => void fillCurrentForm()}><Sparkles size={15} aria-hidden="true" />{activeGeneration?.targetId === selected?.id ? "AI 正在处理当前表单…" : "一键 AI 填充当前表单"}</button><small>仅补全当前表单的空白字段，保留已有内容；可直接使用，也可先在“AI 与审批”中填写补充要求。</small>{fillProblem && <p className="workflow-note">{fillProblem}</p>}</div>}
          {entity && approvalErrors.length > 0 && <details className="workflow-note workflow-note--warning" style={{ marginBottom: 18 }}><summary>当前仍有 {approvalErrors.length} 项字段 / 引用需要补全，审批以服务端校验为准</summary><ul>{approvalErrors.map((message, index) => <li key={index}>{message}</li>)}</ul></details>}
          {currentStage === "story" && <><div className="workflow-form-tabs" role="tablist" aria-label="基础设定表单切换" onKeyDown={handleStoryTabKey}><button type="button" role="tab" id="workflow-tab-story-input" aria-controls="workflow-panel-story-input" tabIndex={storyForm ? 0 : -1} aria-selected={storyForm} className={storyForm ? "workflow-form-tab workflow-form-tab--active" : "workflow-form-tab"} disabled={readOnly} onClick={() => select("story", "story-input")}>基础创作表单<span>你的创作意图</span></button><button type="button" role="tab" id="workflow-tab-story-bible" aria-controls="workflow-panel-story-bible" tabIndex={!storyForm && canAccessStoryBible ? 0 : -1} aria-selected={!storyForm && canAccessStoryBible} className={!storyForm && canAccessStoryBible ? "workflow-form-tab workflow-form-tab--active" : "workflow-form-tab"} disabled={readOnly || !canAccessStoryBible} title={!canAccessStoryBible ? (missingStoryInputFields.length ? "请先填写基础创作表单中的必填项" : "请先生成 Story Bible") : undefined} onClick={() => select("story", "story-bible")}>Story Bible<span>{storyBibleGenerating ? "正在生成…" : canAccessStoryBible ? "整体故事设定 · 需要审批" : missingStoryInputFields.length ? "补齐基础表单后生成" : "生成完成后开放"}</span></button></div>{!storyForm && <div role="tabpanel" id="workflow-panel-story-input" aria-labelledby="workflow-tab-story-input" hidden />}{storyForm && <div role="tabpanel" id="workflow-panel-story-bible" aria-labelledby="workflow-tab-story-bible" hidden />}{storyForm && <div role="tabpanel" id="workflow-panel-story-input" aria-labelledby="workflow-tab-story-input" tabIndex={0}><details className="workflow-note workflow-writing-note"><summary>从名称、类型和大纲开始</summary><p>其余设定可以慢慢展开；点击“AI 与审批”可让 AI 协助填写勾选字段。</p></details><div className="workflow-fields" style={{ marginTop: 20 }}>{storyInputFields.map((field) => <FormField key={field.key} field={field} kind="storyInput" scope="story-input" value={blueprint.storyInput[field.key]} disabled={draftReadOnly} candidates={[]} onChange={(value) => controller.setDraft("story-input", { type: "updateStoryInput", input: { ...blueprint.storyInput, [field.key]: value } })} />)}</div>{missingStoryInputFields.length > 0 && <p className="workflow-note workflow-note--warning">先补齐必填项再生成 Story Bible：{missingStoryInputFields.map((field) => field.label).join("、")}</p>}<div className="workflow-actions" style={{ marginTop: 16, alignItems: "flex-start" }}><button className="primary-button" type="button" disabled={readOnly || hasFieldErrors || missingStoryInputFields.length > 0} onClick={() => void generateStoryBible()}><Sparkles size={14} aria-hidden="true" />{storyBibleGenerating ? "正在生成 Story Bible…" : storyBibleGenerated ? (blueprint.storyBible.status === "NEEDS_REVIEW" ? "更新 Story Bible" : "重新生成 Story Bible") : "生成 Story Bible"}</button><small>系统会将基础表单及预设完整整理进 Story Bible。生成完成后自动打开审核；审核通过后，后续创作才会使用它。</small></div></div>}</>}
          {chapterStructureForm && <><p className="workflow-note">先在这里统一配置总卷数与每卷章节数，再进入各卷、各章填写内容。后续调整也从目录最前方的“卷与章节结构”进入。</p><WorkflowChapterStructure raw={countsRaw} confirmedCounts={blueprint.storyInput.volumeChapterCounts} disabled={readOnly} onChange={editCountsRaw} onReset={resetChapterCounts} onApply={() => { void act(applyChapterCounts, "卷章大纲已更新；已有内容保留，受影响对象需重新审核。"); }} /><div className="workflow-actions" style={{ marginTop: 20 }}><button type="button" className="primary-button" disabled={readOnly || countsDirty || !blueprint.volumes.length} onClick={() => select("chapters", blueprint.volumes[0].id, window.innerWidth < 1100)}>进入卷章详情<ArrowRight size={14} aria-hidden="true" /></button>{countsDirty && <small>请先应用或撤销结构调整，再进入详情。</small>}</div></>}
          {plan && <>
            <p className="workflow-note">{plan.stageId === "characters" ? "预设人物必须保留；AI 可补充新人物，并自行取舍可选候选。清单确认后才逐项生成详情。" : plan.stageId === "branches" ? "先确定每个分支的具体选项、触发时机和触发类型；条件触发还需填写对应条件。确认清单后，详情将沿用这些安排。" : "先确认准备生成什么，才创建详情。右侧可填写现有条目的选中列；调整数量请手动增删或先审核新增建议。"}</p>
            {plan.items.length === 0 && <div className="workflow-empty"><ListTree size={36} aria-hidden="true" /><strong>{plan.stageId === "characters" ? "人物清单还没有内容" : "清单还没有内容"}</strong><p>{plan.stageId === "characters" ? "首次确认基础设定会自动规划人物。若这份清单仍为空，可以在这里显式重新生成；预设人物会保留，AI 候选可以取舍。" : "先生成清单，检查准备创建的项目后再开始详情。"}</p><button className="primary-button" type="button" disabled={readOnly || Boolean(targetProblem)} onClick={() => void generate()}><Sparkles size={14} aria-hidden="true" />{plan.stageId === "characters" ? "AI 生成人物清单" : "AI 生成清单"}</button>{targetProblem && <p>{targetProblem}</p>}</div>}
            {omittedCharacterCandidates.length > 0 && <div className="workflow-summary"><strong>AI 未纳入的候选人物</strong><p>这些候选仍保留在基础设定中；需要时可以加入本清单。</p><ul>{omittedCharacterCandidates.map((candidate) => <li key={candidate}><span>{candidate}</span><button className="quiet-button" type="button" disabled={readOnly || plan.items.length >= 100} onClick={() => addCharacterCandidate(candidate)}><Plus size={13} aria-hidden="true" />加入清单</button></li>)}</ul></div>}
            {plan.items.map((item, index) => {
              const isProtectedPreset = plan.stageId === "characters" && protectedPresetNames.has(normalizeCharacterName(item.name));
              const isLastRequired = plan.stageId !== "branches" && item.enabled && item.required && !plan.items.some((other) => other.id !== item.id && other.enabled && other.required);
              const sourceLabel = plan.stageId === "characters" ? isProtectedPreset ? "预设必留" : characterCandidateNames.has(normalizeCharacterName(item.name)) ? "作者候选" : item.source === "USER" ? "作者添加" : "AI 新增" : item.source === "USER" ? "用户预设" : "AI 建议";
              return <div className="workflow-plan-row" key={item.id}><div className="workflow-plan-row__top"><strong>{index + 1}. {item.name}</strong><span>{sourceLabel}</span><button className="danger-icon-button" type="button" disabled={draftReadOnly || isProtectedPreset || isLastRequired} title={isProtectedPreset ? "基础设定中的预设人物必须保留" : isLastRequired ? "至少保留一个启用的必需项" : undefined} onClick={() => editPlan(plan.items.filter((row) => row.id !== item.id))} aria-label={`删除清单项 ${item.name}`}><Trash2 size={13} aria-hidden="true" /></button></div><div className="workflow-fields"><label className="workflow-field"><span>名称</span><small>{isProtectedPreset ? "此名称来自必须保留的预设人物；如需修改，请回到基础设定调整。" : "简短、易辨认的项目名称，用于后续大纲导航。"}</small><input className="workflow-input" value={item.name} disabled={draftReadOnly || isProtectedPreset} maxLength={300} placeholder="例如：林遥" onChange={(event) => { if (event.target.value.trim()) updatePlanItem(item.id, { name: event.target.value }); }} /></label><label className="workflow-field workflow-field--wide"><span>定位与存在理由</span><small>说明这个项目承担什么剧情功能或玩法价值，避免仅写一个名称。</small><textarea className="workflow-textarea" rows={3} maxLength={31000} value={item.purpose} disabled={draftReadOnly} placeholder="例如：提供事故亲历者视角，让主角的调查与信任选择发生冲突" onChange={(event) => updatePlanItem(item.id, { purpose: event.target.value })} /></label></div>{item.kind === "criticalBranch" && <BranchPlanEditor value={item.branchPlan} scope={`${plan.id}-${item.id}`} disabled={draftReadOnly} enabled={item.enabled} onChange={(branchPlan) => updatePlanItem(item.id, { branchPlan })} />}{item.kind === "criticalBranch" && item.branchPlan && item.branchPlan.triggerMode !== "ALWAYS" && <NumberDraftContext.Provider value={{ scope: `${plan.id}.${item.id}.triggerRule`, onError: setFieldError }}><RuleConditionEditor label="分支出现规则" value={(item.branchPlan.triggerRule ?? null) as RuleCondition | null} blueprint={blueprint} disabled={draftReadOnly} scope={`${plan.id}.${item.id}.triggerRule`} onChange={(triggerRule) => updatePlanItem(item.id, { branchPlan: { ...item.branchPlan!, triggerRule } })} /></NumberDraftContext.Provider>}<div className="workflow-checkboxes" style={{ marginTop: 10 }}><label className="workflow-checkbox"><input type="checkbox" checked={item.enabled} disabled={draftReadOnly || isProtectedPreset || isLastRequired} onChange={(event) => updatePlanItem(item.id, { enabled: event.target.checked })} />启用此项目</label><label className="workflow-checkbox"><input type="checkbox" checked={item.required} disabled={draftReadOnly || isProtectedPreset || isLastRequired} onChange={(event) => updatePlanItem(item.id, { required: event.target.checked })} />阶段必需项</label>{item.userModified && <span className="workflow-status">用户已修改</span>}</div><div className="workflow-field" style={{ marginTop: 15 }}><span>关联的前置对象</span><small>只选择当前阶段允许引用的已存在对象。没有候选时可留空，不需要预填未来章节或结局。</small><ReferenceChoices label="关联的前置对象" value={item.relatedIds} candidates={referenceCandidates} disabled={draftReadOnly} onChange={(value) => updatePlanItem(item.id, { relatedIds: value })} /></div></div>;
            })}
            <button type="button" className="quiet-button" disabled={draftReadOnly || plan.items.length >= 100} onClick={addPlanItem} style={{ marginTop: 14 }}><Plus size={14} aria-hidden="true" />新增清单项</button><small className="workflow-entry-hint">本清单 {plan.items.length} / 100 项。</small>
          </>}
          {selected?.virtual && <div className="workflow-empty"><ListTree size={36} aria-hidden="true" /><strong>先规划清单，再生成内容</strong><p>AI 先提出准备创建的项目、理由和定位。你可编辑并确认清单，然后逐项生成和审批。</p><button className="primary-button" type="button" disabled={readOnly || Boolean(targetProblem)} onClick={() => void generate()}><Sparkles size={15} aria-hidden="true" />AI 生成 Outline Plan</button>{targetProblem && <p>{targetProblem}</p>}</div>}
          {entity && <div role={entity.kind === "storyBible" ? "tabpanel" : undefined} id={entity.kind === "storyBible" ? "workflow-panel-story-bible" : undefined} aria-labelledby={entity.kind === "storyBible" ? "workflow-tab-story-bible" : undefined} tabIndex={entity.kind === "storyBible" ? 0 : undefined}>{entity.kind === "storyBible" && <p className="workflow-outline__hint">Story Bible 汇总基础表单意图和整理后的故事规则。请在这里审核整体设定；后续阶段只依赖已审批的 Story Bible 与已审批前置对象。</p>}<FormField field={{ key: "name", label: "审核对象名称", type: "text", required: true }} kind={entity.kind} value={entity.name} scope={entity.id} candidates={referenceCandidates} disabled={draftReadOnly} onChange={(value) => editEntity({ name: String(value) })} /><div className="workflow-fields" style={{ marginTop: 20 }}>{entityFields[entity.kind].map((field) => entity.kind === "initialWorldState" && ["inventory", "itemInventory", "historicalEvents"].includes(field.key) ? <div key={`${entity.id}:${field.key}`} className="workflow-field workflow-field--wide workflow-structured"><span>{field.label}</span><InitialRuleSummary fieldKey={field.key} value={entity.content[field.key]} blueprint={blueprint} /></div> : field.type === "json" ? <StructuredField key={`${entity.id}:${field.key}`} field={field} entity={entity} value={entity.content[field.key]} disabled={draftReadOnly} blueprint={blueprint} candidates={referenceCandidates} onChange={(value) => editEntity({ content: { ...entity.content, [field.key]: value } })} onError={setFieldError} /> : <FormField key={`${entity.id}:${field.key}`} field={field} kind={entity.kind} scope={entity.id} onError={setFieldError} value={entity.content[field.key]} locations={(blueprint.storyBible.content.locations ?? []) as string[]} disabled={draftReadOnly} candidates={referenceCandidates} onChange={(value) => editEntity({ content: { ...entity.content, [field.key]: value } as WorkflowEntity["content"] })} />)}</div>{entity.kind === "character" && <CharacterItemSummary blueprint={blueprint} characterId={entity.id} />}{entity.kind === "initialWorldState" && <div className="workflow-note workflow-rule-sync"><p>人物属性、玩家属性、背包、标记和已发生事件统一由前置规则定义。请对照各字段的前置定义与已保存初态；点击同步将使用前置定义替换对应初态旧值。道具数量和开局分布请到道具目录维护；叙事关系仍可在本阶段维护。</p><button type="button" className="quiet-button" disabled={readOnly || hasFieldErrors} onClick={() => void act(() => controller.command({ type: "syncInitialRuleState" }), "初态已按前置规则同步，请检查并重新审批。")}>按前置规则同步初态</button><button type="button" className="workflow-link" disabled={readOnly || !blueprint.relationships} onClick={() => { if (blueprint.relationships) select("characters", blueprint.relationships.id); }}>返回人物与规则底座</button><button type="button" className="workflow-link" disabled={readOnly || !blueprint.itemCatalog} onClick={() => { if (blueprint.itemCatalog) select("items", blueprint.itemCatalog.id); }}>返回道具与获取路径</button></div>}{(entity.kind === "chapter" || entity.kind === "criticalBranch") && <RequirementEvidenceEditor blueprint={blueprint} entity={entity} disabled={draftReadOnly} onChange={(requirementEvidence) => editEntity({ content: { ...entity.content, requirementEvidence } })} />}<div className="workflow-columns-note">{entity.source === "USER" ? "用户来源" : "AI 来源"}{entity.userModified ? " · 用户已修改" : ""} · 修改后需审批。<details><summary>查看引用标识</summary><code>{entity.id}</code>{entity.parentId ? ` · 父级 ${entity.parentId}` : ""}</details></div></div>}
          {currentStage === "review" && <><RequirementCoverageSummary blueprint={blueprint} /><p className="workflow-note">总体检查只发现问题和修复建议，不增加主要内容。所有 ERROR 解决，并审批最新检查结果后，才能 Finalize。</p><div className="workflow-actions" style={{ margin: "16px 0" }}><span className="workflow-status">ERROR {blueprint.workflowState.review.issues.filter((issue) => issue.severity === "ERROR").length}</span><span className="workflow-status">WARNING {blueprint.workflowState.review.issues.filter((issue) => issue.severity === "WARNING").length}</span><span className="workflow-status">SUGGESTION {blueprint.workflowState.review.issues.filter((issue) => issue.severity === "SUGGESTION").length}</span></div>{blueprint.workflowState.review.issues.map((issue) => <article key={issue.id} className={`workflow-review-issue workflow-review-issue--${issue.severity}`}><div className="workflow-review-issue__category">{issue.severity} / {issue.category}</div><h3>{issue.message}</h3><p>{issue.suggestion}</p><div className="workflow-links">{issue.entityIds.map((id) => { const target = allEntities(blueprint).find((row) => row.id === id); const stageId = target ? entityStage(target.kind) : "review"; return <button key={id} type="button" className="workflow-link" disabled={readOnly} onClick={() => select(stageId, id)}>{target?.name ?? id}</button>; })}</div></article>)}{!blueprint.workflowState.review.issues.length && <div className="workflow-empty"><ShieldCheck size={36} aria-hidden="true" /><strong>{blueprint.workflowState.review.reviewedAt ? "当前检查未发现问题" : "等待执行总体检查"}</strong><p>覆盖 Story、Characters、Ending、Branch、Foreshadowing、Chapter 与系统定义。</p></div>}</>}
        </div></section>

    </div>
    {active && modal === "import" && <Modal canRestoreFocus={() => activeRef.current} title={importKind === "story" ? "导入基础设定 JSON" : "导入 Blueprint JSON"} onClose={closeModal} footer={<><button className="quiet-button" type="button" onClick={closeModal}>取消</button><button className="quiet-button" type="button" disabled={previewBusy || !importText.trim()} onClick={() => void previewImport()}><FileJson size={14} aria-hidden="true" />{previewBusy ? "正在校验" : "校验并预览"}</button><button className="primary-button" type="button" disabled={readOnly || !preview?.valid || !preview.data} onClick={() => void act(async () => { await controller.mutate("/import", { kind: importKind, data: preview!.data, confirmed: true }); setModal(null); }, "已导入并保存。当前工作副本已替换，历史版本保留。") }><Check size={14} aria-hidden="true" />确认覆盖当前{importKind === "story" ? "基础输入" : "工作副本"}</button></>}><div className="workflow-import-options"><button type="button" className="quiet-button" aria-pressed={importKind === "story"} onClick={() => { setImportKind("story"); invalidateImport(); }}>基础设定</button><button type="button" className="quiet-button" aria-pressed={importKind === "blueprint"} onClick={() => { setImportKind("blueprint"); invalidateImport(); }}>完整 Blueprint</button><button type="button" className="quiet-button" onClick={() => fileInput.current?.click()}><Upload size={14} aria-hidden="true" />选择 JSON 文件</button><input ref={fileInput} type="file" accept="application/json,.json" hidden onChange={(event) => { void readFile(event.target.files?.[0]); event.target.value = ""; }} /></div><label className="workflow-field"><span>粘贴 JSON（最大 5 MiB）</span><textarea className="workflow-textarea workflow-textarea--json" value={importText} onChange={(event) => { invalidateImport(); setImportText(event.target.value); }} spellCheck={false} /></label>{preview && <div className="workflow-summary"><strong>{preview.valid ? "校验通过 · 导入摘要" : "校验未通过"}</strong><ul>{preview.summary.map((message, index) => <li key={`summary-${index}`}>{message}</li>)}{preview.errors.map((message, index) => <li key={`error-${index}`} style={{ color: "var(--danger)" }}>{message}</li>)}{preview.warnings.map((message, index) => <li key={`warning-${index}`} style={{ color: "var(--warning)" }}>{message}</li>)}</ul></div>}<p className="workflow-note workflow-note--warning">只有点击“确认覆盖”才会导入。请先核对内容；导入前可创建版本保存当前工作副本。</p></Modal>}
    {active && modal === "createVersion" && <Modal canRestoreFocus={() => activeRef.current} title={finalize ? "定稿并保存版本" : "保存剧本版本"} onClose={closeModal} footer={<><button className="quiet-button" type="button" onClick={closeModal}>取消</button><button className="primary-button" type="button" disabled={readOnly} onClick={() => void act(async () => { await saveWorkingFields(); await controller.mutate("/versions", { description: versionDescription, userNote: versionNote, finalize }); setModal(null); setVersionDescription(""); setVersionNote(""); }, finalize ? "Blueprint 已 Finalize 并保存不可变版本。" : "已创建不可变版本。") }><ShieldCheck size={14} aria-hidden="true" />{finalize ? "确认 Finalize" : "创建版本"}</button></>}><p className="workflow-note">Snapshot 将保存当前 Blueprint、Workflow 状态、父版本、时间和说明。历史版本只能查看、比较或复制为新的工作副本。</p><label className="workflow-field" style={{ marginTop: 18 }}><span>版本说明</span><input className="workflow-input" value={versionDescription} onChange={(event) => setVersionDescription(event.target.value)} /></label><label className="workflow-field" style={{ marginTop: 18 }}><span>用户备注</span><textarea className="workflow-textarea" value={versionNote} onChange={(event) => setVersionNote(event.target.value)} /></label></Modal>}
    {active && modal === "versions" && <Modal canRestoreFocus={() => activeRef.current} title="剧本历史版本" onClose={closeModal} footer={<><button className="quiet-button" type="button" onClick={closeModal}>关闭</button>{version && <button className="primary-button" type="button" disabled={readOnly || versionBusy} onClick={() => void act(async () => { await controller.mutate(`/versions/${version.version}/restore`, { confirmed: true }); setModal(null); }, `已将 v${version.version} 复制为新的 Working Blueprint。`) }><GitBranch size={14} aria-hidden="true" />复制为工作副本</button>}</>}>{versionBusy && <p className="workflow-note" role="status">正在读取版本…</p>}<div className="workflow-version-layout" aria-busy={versionBusy}><div className="workflow-version-list">{state.response?.versions.length ? state.response.versions.map((row) => <button className="workflow-version-item" type="button" key={row.version} aria-pressed={version?.version === row.version} onClick={() => void openVersion(row.version)}><strong>v{row.version}{row.finalized ? " · Finalized" : ""}</strong><small>{row.description || "未填写版本说明"}<br />{new Date(row.createdAt).toLocaleString("zh-CN")}<br />父版本：{row.parentVersion ? `v${row.parentVersion}` : "无"}</small></button>) : <p className="workflow-note">尚无历史版本。使用“保存版本”保留第一个不可变快照。</p>}</div><div>{version ? <><h3 className="workflow-section-title">v{version.version} · 只读 Snapshot</h3><p className="workflow-outline__hint">{version.userNote || "无用户备注"}</p><label className="workflow-field"><span>比较基准</span><select className="workflow-select" disabled={versionBusy} value={compareTarget} onChange={(event) => { if (event.target.value === "working") { compareRequest.current.invalidate(); setCompareBusy(false); setCompareTarget("working"); setCompareVersion(null); } else void openVersion(Number(event.target.value), true); }}><option value="working">当前 Working Blueprint</option>{state.response?.versions.filter((row) => row.version !== version.version).map((row) => <option key={row.version} value={row.version}>v{row.version}</option>)}</select></label>{compareBusy ? <p className="workflow-note" role="status">正在读取比较版本…</p> : <div className="workflow-summary"><strong>v{version.version} → {compareVersion ? `v${compareVersion.version}` : "当前工作副本"}</strong>{diffBlueprints(version.blueprint, compareVersion?.blueprint ?? blueprint).length ? <ul>{diffBlueprints(version.blueprint, compareVersion?.blueprint ?? blueprint).map((change) => <li key={change.id}>{change.change === "ADDED" ? "新增" : change.change === "REMOVED" ? "删除" : "修改"}：{change.name}</li>)}</ul> : <p>未发现差异</p>}</div>}<details><summary>查看完整 Blueprint JSON</summary><pre className="workflow-code">{JSON.stringify(version.blueprint, null, 2)}</pre></details></> : <div className="workflow-empty"><History size={36} aria-hidden="true" /><strong>选择一个版本查看</strong><p>历史内容不可直接修改。复制后可继续编辑工作副本。</p></div>}</div></div>{version && <p className="workflow-note workflow-note--warning" style={{ marginTop: 18 }}>“复制为工作副本”会替换当前 Working Blueprint，请先保存或创建版本；现有历史版本不会删除。</p>}</Modal>}
    {active && modal === "resolveConflict" && <Modal canRestoreFocus={() => activeRef.current} title="处理版本冲突" onClose={closeModal} footer={<><button className="quiet-button" type="button" onClick={() => void act(() => controller.reloadKeepingDrafts(), "已读取最新服务器版本，草稿仍保留。", false)}>读取最新版本</button><button className="quiet-button" type="button" onClick={() => { controller.discardDrafts(); setModal(null); }}>放弃本机未提交草稿</button><button className="primary-button" type="button" onClick={() => void act(async () => { await controller.reloadKeepingDrafts(); await controller.applyRecoveredDrafts(); setModal(null); }, "已显式应用本机草稿。")}>确认将草稿应用到最新版本</button></>}><p className="workflow-note workflow-note--warning">其他窗口或恢复状态改变了服务器 revision，自动保存已停止。本机未提交草稿不会静默覆盖服务器。检查以下命令后，再选择放弃或显式应用。</p><pre className="workflow-code" style={{ marginTop: 18 }}>{JSON.stringify(state.pending.map((entry) => entry.command), null, 2)}</pre></Modal>}
    {active && modal === "regenerateOutline" && <Modal canRestoreFocus={() => activeRef.current} title={plan?.stageId === "characters" ? "确认重新规划人物清单" : "确认重新规划清单"} onClose={closeModal} footer={<><button className="quiet-button" type="button" onClick={closeModal}>取消</button><button className="primary-button" type="button" disabled={readOnly || Boolean(targetProblem)} onClick={() => { setModal(null); void startGeneration(regenerationMode); }}><Sparkles size={14} aria-hidden="true" />确认并重新规划</button></>}><p className="workflow-note workflow-note--warning">AI 将重新生成整张清单，当前作者修改可能被替换。人物阶段的预设人物会自动保留；候选人物可以被纳入或舍弃。生成后仍需你审核，详情不会自动生成。</p></Modal>}
  </div></ScriptDraftScopeContext.Provider>;
}
