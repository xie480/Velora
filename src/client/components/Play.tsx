import { useEffect, useMemo, useState } from "react";
import { ReactFlow, Controls, Background } from "@xyflow/react";
import { Radio, ChevronRight, LockKeyhole } from "lucide-react";
import {
  advance,
  audit,
  options,
  replay,
  sceneAt,
  start,
  type Game,
  type Progress,
} from "../../shared/runtime";
import type { VersionSummary } from "../../shared/workflow";
import "./play.css";

const labels = {
  objective: "场景目标",
  time: "时间",
  location: "地点",
  message: "私信",
  post: "论坛动态",
  belief: "人物推测",
};
type Spec = Record<keyof typeof labels, string>;
type TextDraft = { body: string; line: string; spec?: Spec };
type Book = {
  game: Game;
  slots: Record<string, number[]>;
  texts: Record<string, TextDraft>;
};
const demo = "harbor-v1";

/** 统一发起本地试玩请求，保留后端返回的可操作错误。 */
async function request<T>(
  source: string,
  data?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch("/api/workflow/runtime/" + source, {
    signal,
    ...(data
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        }
      : {}),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error);
  return result;
}

/** 切换已定稿版本时销毁旧阅读会话，避免串档。 */
export function Play({ versions }: { versions: VersionSummary[] }) {
  const [source, setSource] = useState(demo);
  return (
    <div className="play">
      <header>
        <h1>
          <Radio />
          试玩剧场
        </h1>
        <select
          aria-label="试玩版本"
          value={source}
          onChange={(e) => setSource(e.target.value)}
        >
          <option value={demo}>雾港来信 · 七日短篇</option>
          {versions
            .filter((v) => v.finalized)
            .map((v) => (
              <option key={v.version} value={v.version}>
                定稿 v{v.version} · {v.description}
              </option>
            ))}
        </select>
      </header>
      <Reader key={source} source={source} />
    </div>
  );
}

/** 加载独立存档并处理请求过期，切换版本后不复用旧数据。 */
function Reader({ source }: { source: string }) {
  const [book, setBook] = useState<Book>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    request<Book>(source, undefined, controller.signal)
      .then(setBook)
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [source]);
  if (!book) return <p role="status">{error || "正在打开剧本…"}</p>;
  return <Session source={source} book={book} />;
}

/** 用实际场景边绘图，分列显示同层分支，当前路线高亮。 */
function Graph({ game, state }: { game: Game; state: Progress }) {
  const depth = new Map<string, number>();
  const counts = new Map<number, number>();
  const edges = game.scenes.flatMap((s) =>
    [
      ...new Set([
        ...s.choices.map((c) => c.target),
        ...(s.skip ? [s.skip] : []),
      ]),
    ].map((target) => {
      depth.set(
        target,
        Math.max(depth.get(target) ?? 0, (depth.get(s.id) ?? 0) + 1),
      );
      return {
        id: JSON.stringify([s.id, target]),
        source: s.id,
        target,
        style: {
          stroke:
            state.visits[state.visits.indexOf(s.id) + 1] === target &&
            state.visits.includes(s.id)
              ? "#d8ec97"
              : "#75867b",
        },
      };
    }),
  );
  const nodes = game.scenes.map((s) => {
    const row = depth.get(s.id) ?? 0;
    const col = counts.get(row) ?? 0;
    counts.set(row, col + 1);
    return {
      id: s.id,
      data: { label: s.title },
      position: { x: col * 185, y: row * 95 },
      style: {
        background: state.scene === s.id ? "#d8ec97" : "#25312b",
        color: state.scene === s.id ? "#151918" : "#edf0e4",
      },
    };
  });
  return (
    <div className="play-map">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodesConnectable={false}
        nodesDraggable={false}
        colorMode="dark"
        defaultViewport={{ x: 30, y: 28, zoom: 0.88 }}
      >
        <Controls />
        <Background />
      </ReactFlow>
    </div>
  );
}

/** 将当前路径绑定到存读档、作者改写与路线检查；请求期间锁定推进。 */
function Session({ source, book }: { source: string; book: Book }) {
  const { game } = book;
  const [state, setState] = useState(() => start(game));
  const [texts, setTexts] = useState(book.texts);
  const [slots, setSlots] = useState(book.slots);
  const [slot, setSlot] = useState(1);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [draft, setDraft] = useState<TextDraft>();
  const [graph, setGraph] = useState(false);
  const report = useMemo(() => (graph ? audit(game) : null), [graph, game]);
  const scene = sceneAt(game, state.scene);
  const key = JSON.stringify(state.path);
  const text = texts[key] ?? { body: scene.body, line: scene.line ?? "" };
  const actor = game.cast.find((c) => c.id === scene.speaker);
  const spec = text.spec ?? {
    objective: "",
    time: scene.time ?? "",
    location: scene.location,
    message: scene.message ?? "",
    post: scene.post ?? "",
    belief: "",
  };
  const history = state.visits.map((id, index) => {
    const entry = sceneAt(game, id);
    const saved = texts[JSON.stringify(state.path.slice(0, index))]?.spec;
    return {
      ...entry,
      message: saved?.message ?? entry.message,
      post: saved?.post ?? entry.post,
    };
  });
  let choices: ReturnType<typeof options> = [];
  let blocked = "";
  try {
    choices = options(game, state).filter((c) => c.visible);
  } catch (error) {
    blocked = String(error);
  }
  /** 只在操作成功时切换状态，保留失败前的正文和位置。 */
  function move(next: () => Progress) {
    try {
      setState(next());
      setDraft(undefined);
      setNotice("");
      window.scrollTo(0, 0);
    } catch (error) {
      setNotice(String(error));
    }
  }
  /** 保存选择路径或生成待审稿，模型返回内容不自动写入。 */
  async function submit(action: "save" | "edit" | "write" | "plan") {
    setBusy(true);
    setNotice("");
    try {
      const result = await request<TextDraft>(source, {
        action,
        path: state.path,
        slot,
        draft,
      });
      if (action === "save") {
        setSlots({ ...slots, [slot]: state.path });
        setNotice("已保存到栏位 " + slot);
      }
      if (action === "write" || action === "plan") {
        setDraft(result);
        setNotice("已生成候选稿，请检查后保存。");
      }
      if (action === "edit") {
        setTexts({ ...texts, [key]: result });
        setDraft(undefined);
        setNotice("已保存当前路径的正文。");
      }
    } catch (error) {
      setNotice(String(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="play-layout">
        <article key={key}>
          <small>
            {source === demo
              ? "第 " + scene.day + " 日"
              : "第 " + scene.day + " 章"}
            　/　{spec.time}　{spec.location}　{scene.ending}
          </small>
          <h2>{scene.title}</h2>
          <p>{text.body}</p>
          {text.line && (
            <blockquote>
              <b>{actor?.name}</b>　{text.line}
            </blockquote>
          )}
          <div className="play-options">
            {choices.map((c) => (
              <button
                key={c.index}
                disabled={busy || !!draft || !c.enabled}
                onClick={() => move(() => advance(game, state, c.index))}
              >
                {c.enabled ? <ChevronRight /> : <LockKeyhole />}
                {c.label}
              </button>
            ))}
            {!scene.ending && !choices.some((c) => c.enabled) && (
              <p role="alert">
                {blocked || "没有满足条件的选择，请回退检查路线。"}
              </p>
            )}
          </div>
          <div className="play-tools">
            <button
              disabled={busy || !!draft || !state.path.length}
              onClick={() => move(() => replay(game, state.path.slice(0, -1)))}
            >
              上一步
            </button>
            <button
              disabled={busy || !!draft}
              onClick={() => move(() => start(game))}
            >
              重新开始
            </button>
            <button
              disabled={busy || !!draft}
              onClick={() => setDraft({ ...text, spec })}
            >
              编辑场景
            </button>
          </div>
          {draft && (
            <fieldset disabled={busy}>
              <legend>当前路径 · 场景稿</legend>
              <textarea
                aria-label="旁白"
                rows={7}
                value={draft.body}
                onChange={(e) => setDraft({ ...draft, body: e.target.value })}
              />
              {actor && (
                <textarea
                  aria-label="对白"
                  rows={3}
                  value={draft.line}
                  onChange={(e) => setDraft({ ...draft, line: e.target.value })}
                />
              )}
              <details open>
                <summary>场景规划与通讯</summary>
                {(Object.keys(labels) as (keyof Spec)[]).map((field) =>
                  !actor &&
                  (field === "message" || field === "belief") ? null : (
                    <label key={field}>
                      {labels[field]}
                      <textarea
                        rows={1}
                        value={(draft.spec ?? spec)[field]}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            spec: {
                              ...(draft.spec ?? spec),
                              [field]: e.target.value,
                            },
                          })
                        }
                      />
                    </label>
                  ),
                )}
                <button onClick={() => submit("plan")}>AI 规划场景</button>
              </details>
              <button onClick={() => submit("write")}>AI 撰写候选稿</button>
              <button onClick={() => submit("edit")}>保存正文</button>
              <button onClick={() => setDraft(undefined)}>取消</button>
            </fieldset>
          )}
          <div role="status">{busy ? "处理中…" : notice}</div>
        </article>
        <aside>
          <h3>故事状态</h3>
          <div role="status">
            {spec.message && "收到私信 · " + actor?.name}{" "}
            {spec.post && "论坛有新动态"}
          </div>
          {Object.entries(state.rules.attributes).map(([id, values]) =>
            Object.entries(values).map(([k, v]) => (
              <p key={id + k}>
                {game.cast.find((c) => c.id === id)?.name}{" "}
                {game.catalog.playerAttributes.find((a) => a.key === k)
                  ?.label ?? k}
                {" · "}
                {v}
              </p>
            )),
          )}
          <p>
            背包 ·
            {game.catalog.items
              .filter((i) => state.rules.inventory.player?.[i.id] > 0)
              .map((i) => i.name + " × " + state.rules.inventory.player[i.id])
              .join("、") || "空"}
          </p>
          <div className="play-tools">
            <select
              aria-label="存档栏位"
              value={slot}
              onChange={(e) => setSlot(Number(e.target.value))}
              disabled={busy}
            >
              {[1, 2, 3].map((n) => (
                <option key={n} value={n}>
                  {n} · {slots[n] ? slots[n].length + " 步" : "空"}
                </option>
              ))}
            </select>
            <button disabled={busy} onClick={() => submit("save")}>
              存档
            </button>
            <button
              disabled={busy || !!draft || !slots[slot]}
              onClick={() => move(() => replay(game, slots[slot]))}
            >
              读档
            </button>
          </div>
          <details open>
            <summary>
              私信与论坛 · {history.filter((s) => s.message || s.post).length}
            </summary>
            {history
              .slice()
              .reverse()
              .map(
                (s) =>
                  (s.message || s.post) && (
                    <div key={s.id}>
                      <b>{game.cast.find((c) => c.id === s.speaker)?.name}</b>
                      <p>{s.message}</p>
                      {s.post && <p>论坛　{s.post}</p>}
                    </div>
                  ),
              )}
            {!history.some((s) => s.message || s.post) && <p>暂无消息</p>}
          </details>
          <details>
            <summary>状态检查</summary>
            <pre>
              {JSON.stringify(
                {
                  ...state.rules,
                  已知: scene.known,
                  推测: spec.belief,
                  目标: spec.objective,
                },
                null,
                2,
              )}
            </pre>
          </details>
        </aside>
      </div>
      <button
        className="play-toggle"
        aria-expanded={graph}
        onClick={() => setGraph(!graph)}
      >
        {graph ? "收起" : "展开"}路线图与验证
      </button>
      {report && (
        <section>
          <p>
            检查了 {report.states} 个状态 · {Object.keys(report.routes).length}{" "}
            / {game.scenes.filter((s) => s.ending).length} 个结局可达
          </p>
          {report.issues.map((issue) => (
            <p key={issue}>{issue}</p>
          ))}
          <Graph game={game} state={state} />
          {Object.entries(report.routes).map(([id, path]) => (
            <button
              key={id}
              disabled={busy || !!draft}
              onClick={() => move(() => replay(game, path))}
            >
              回放 · {sceneAt(game, id).title}
            </button>
          ))}
        </section>
      )}
    </>
  );
}
