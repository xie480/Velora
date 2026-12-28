import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  CheckCircle2,
  CircleAlert,
  Clock3,
  Cpu,
  KeyRound,
  Layers3,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import type { DiagnosticGroup, DiagnosticItem, DiagnosticReport } from "../shared/diagnostics";
import { NarrativeShell } from "./components/NarrativeShell";

const frontendItems: DiagnosticItem[] = [
  {
    id: "react-vite",
    label: "React + Vite",
    group: "local",
    state: "connected",
    detail: `界面已运行 · React ${import.meta.env.DEV ? "开发模式" : "生产构建"}`,
  },
  {
    id: "react-flow",
    label: "React Flow",
    group: "local",
    state: "connected",
    detail: "叙事图依赖已配置；当前前置创作使用结构化规划视图。",
  },
  {
    id: "svg-icons",
    label: "Lucide SVG 图标",
    group: "local",
    state: "connected",
    detail: "界面图标由内联 SVG 渲染。",
  },
];

function checkIndexedDb(): Promise<DiagnosticItem> {
  const id = `pc-diagnostic-${crypto.randomUUID()}`;
  return new Promise((resolve) => {
    if (!("indexedDB" in window)) {
      resolve({
        id: "indexeddb",
        label: "浏览器 IndexedDB",
        group: "local",
        state: "failed",
        detail: "当前浏览器未提供 IndexedDB。",
      });
      return;
    }

    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(id, 1);
    } catch {
      resolve({
        id: "indexeddb",
        label: "浏览器 IndexedDB",
        group: "local",
        state: "failed",
        detail: "浏览器拒绝创建本地存档检查库。",
      });
      return;
    }

    request.onupgradeneeded = () => request.result.createObjectStore("probe");
    request.onerror = () =>
      resolve({
        id: "indexeddb",
        label: "浏览器 IndexedDB",
        group: "local",
        state: "failed",
        detail: "本地数据库无法打开；请检查浏览器存储权限。",
      });
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction("probe", "readwrite");
      transaction.objectStore("probe").put("ok", "status");
      transaction.oncomplete = () => {
        database.close();
        const cleanup = indexedDB.deleteDatabase(id);
        cleanup.onsuccess = () =>
          resolve({
            id: "indexeddb",
            label: "浏览器 IndexedDB",
            group: "local",
            state: "connected",
            detail: "临时本地库已成功读写并清理；玩家存档可使用 IndexedDB。",
          });
        cleanup.onerror = cleanup.onblocked = () =>
          resolve({
            id: "indexeddb",
            label: "浏览器 IndexedDB",
            group: "local",
            state: "connected",
            detail: "本地数据库读写检查通过；浏览器未能立即清理临时检查库。",
          });
      };
      transaction.onerror = () => {
        database.close();
        resolve({
          id: "indexeddb",
          label: "浏览器 IndexedDB",
          group: "local",
          state: "failed",
          detail: "本地数据库打开成功，但写入检查失败。",
        });
      };
    };
  });
}

function makeUnavailableReport(): DiagnosticReport {
  return {
    checkedAt: new Date().toISOString(),
    items: [
      {
        id: "hono-api",
        label: "Hono 本机 API",
        group: "local",
        state: "failed",
        detail: "无法连接本机 API；请确认项目服务已启动。",
      },
      {
        id: "backend-checks",
        label: "服务端依赖检查",
        group: "local",
        state: "failed",
        detail: "API 不可用，SQLite、Drizzle、USearch 与 AI 服务检查未执行。",
      },
    ],
  };
}

function formatCheckedAt(value: string): string {
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date(value));
}

function StatusGlyph({ state }: { state: DiagnosticItem["state"] }) {
  if (state === "connected") return <CheckCircle2 size={16} aria-hidden="true" />;
  if (state === "failed") return <CircleAlert size={16} aria-hidden="true" />;
  return <Clock3 size={16} aria-hidden="true" />;
}

function StatusText({ state }: { state: DiagnosticItem["state"] }) {
  const labels = {
    connected: "连接成功",
    failed: "检查失败",
    not_configured: "待配置",
  };
  return <span className={`status-pill status-pill--${state}`}><StatusGlyph state={state} />{labels[state]}</span>;
}

function WeaveLoader() {
  return (
    <div className="weave-loader" role="status" aria-live="polite" aria-label="正在检查本机环境">
      <svg className="weave-loader__art" viewBox="0 0 520 120" fill="none" aria-hidden="true">
        <path className="weave-loader__track" d="M22 60H498" />
        <path className="weave-loader__line weave-loader__line--one" d="M22 60C70 60 67 27 116 27S162 94 212 94 260 43 309 43 356 76 406 76 452 60 498 60" />
        <path className="weave-loader__line weave-loader__line--two" d="M22 60C70 60 67 94 116 94S162 27 212 27 260 76 309 76 356 43 406 43 452 60 498 60" />
        {[22, 116, 212, 309, 406, 498].map((x, index) => (
          <g className={`weave-loader__node weave-loader__node--${index}`} key={x}>
            <circle cx={x} cy={60} r={index === 0 || index === 5 ? 8 : 6} />
            <circle cx={x} cy={60} r="14" />
          </g>
        ))}
      </svg>
      <div className="weave-loader__copy">
        <span>正在编织本机技术脉络</span>
        <span>逐项验证运行时、数据库、索引与服务连接</span>
      </div>
    </div>
  );
}

function DiagnosticRow({ item }: { item: DiagnosticItem }) {
  return (
    <article className={`diagnostic-row diagnostic-row--${item.state}`}>
      <div className="diagnostic-row__icon" aria-hidden="true">
        {item.group === "ai" ? <KeyRound size={17} /> : <Cpu size={17} />}
      </div>
      <div className="diagnostic-row__body">
        <div className="diagnostic-row__heading">
          <strong>{item.label}</strong>
          {typeof item.latencyMs === "number" && <span className="diagnostic-row__latency">{item.latencyMs} ms</span>}
        </div>
        <p>{item.detail}</p>
      </div>
      <StatusText state={item.state} />
    </article>
  );
}

function DiagnosticsDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState<DiagnosticReport | null>(null);
  const [notice, setNotice] = useState("");

  async function runCheck() {
    setLoading(true);
    setNotice("");
    const [browserItem, apiResponse] = await Promise.all([
      checkIndexedDb(),
      fetch("/api/system/diagnostics", { headers: { Accept: "application/json" } }).catch(() => null),
    ]);

    if (!apiResponse?.ok) {
      setReport({
        ...makeUnavailableReport(),
        items: [...frontendItems, browserItem, ...makeUnavailableReport().items],
      });
      setLoading(false);
      return;
    }

    try {
      const backendReport = (await apiResponse.json()) as DiagnosticReport;
      setReport({
        checkedAt: backendReport.checkedAt,
        items: [...frontendItems, browserItem, ...backendReport.items],
      });
    } catch {
      setNotice("服务已响应，但返回的诊断数据无法读取。请查看本机 API 终端日志。");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialogRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )];
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialogRef.current)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    void runCheck();
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", handleKeyDown);
      previousFocus?.focus();
    };
  }, [open, onClose]);

  const groupedItems = useMemo(() => {
    const items = report?.items ?? [];
    return {
      local: items.filter((item) => item.group === "local"),
      ai: items.filter((item) => item.group === "ai"),
    } satisfies Record<DiagnosticGroup, DiagnosticItem[]>;
  }, [report]);

  const connectedCount = report?.items.filter((item) => item.state === "connected").length ?? 0;
  const totalCount = report?.items.length ?? 0;

  if (!open) return null;

  return (
    <div className="diagnostics-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div
        className="diagnostics-dialog"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="diagnostics-title"
        tabIndex={-1}
      >
      <div className="diagnostics-dialog__inner">
        <header className="dialog-header">
          <div className="dialog-header__title">
            <span className="dialog-header__mark"><Activity size={18} aria-hidden="true" /></span>
            <div>
              <span className="eyebrow">SYSTEM DIAGNOSTICS</span>
              <h2 id="diagnostics-title">技术栈与环境检查</h2>
            </div>
          </div>
          <button className="icon-button" type="button" onClick={onClose} aria-label="关闭环境检查">
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        <div className="dialog-summary">
          <div className="dialog-summary__icon"><ShieldCheck size={20} aria-hidden="true" /></div>
          <div>
            <strong>{report ? `${connectedCount} / ${totalCount} 项已连接` : "检查本机创作环境"}</strong>
            <span>
              {report
                ? `最近检查 ${formatCheckedAt(report.checkedAt)} · 凭据不会发送到浏览器`
                : "本机服务、数据库与 AI 提供方状态将在此显示。"}
            </span>
          </div>
          <button className="quiet-button dialog-summary__refresh" type="button" onClick={() => void runCheck()} disabled={loading}>
            <RefreshCw size={15} className={loading ? "refresh-icon--active" : ""} aria-hidden="true" />
            重新检查
          </button>
        </div>

        {loading ? (
          <WeaveLoader />
        ) : (
          <div className="diagnostic-sections">
            <section aria-labelledby="local-checks-title">
              <div className="diagnostic-section-heading">
                <span className="diagnostic-section-heading__icon"><Layers3 size={15} aria-hidden="true" /></span>
                <h3 id="local-checks-title">本机运行环境</h3>
                <span>{groupedItems.local.length} 项</span>
              </div>
              <div className="diagnostic-list">
                {groupedItems.local.map((item) => <DiagnosticRow item={item} key={item.id} />)}
              </div>
            </section>
            <section aria-labelledby="ai-checks-title">
              <div className="diagnostic-section-heading">
                <span className="diagnostic-section-heading__icon diagnostic-section-heading__icon--ai"><Sparkles size={15} aria-hidden="true" /></span>
                <h3 id="ai-checks-title">模型与授权服务</h3>
                <span>{groupedItems.ai.length} 项</span>
              </div>
              <div className="diagnostic-list">
                {groupedItems.ai.map((item) => <DiagnosticRow item={item} key={item.id} />)}
              </div>
              <p className="dialog-footnote">
                <KeyRound size={13} aria-hidden="true" />
                外部服务只在此处于本机发起连接；Embedding 检查会发送一条固定短文本。
              </p>
            </section>
          </div>
        )}
        {notice && <p className="dialog-notice" role="alert">{notice}</p>}
      </div>
      </div>
    </div>
  );
}

export function App() {
  const [dialogOpen, setDialogOpen] = useState(false);
  const closeDiagnostics = useCallback(() => setDialogOpen(false), []);
  return <>
    <NarrativeShell onOpenDiagnostics={() => setDialogOpen(true)} />
    <DiagnosticsDialog open={dialogOpen} onClose={closeDiagnostics} />
  </>;
}
