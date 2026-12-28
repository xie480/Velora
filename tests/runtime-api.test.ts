import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.DATABASE_FILE = join(
  mkdtempSync(join(tmpdir(), "velora-")),
  "play.sqlite",
);
const { runtimeRoutes } = await import("../src/server/routes/runtime.js");
const url = "/harbor-v1";
/** 模拟前端对试玩路由的 JSON 请求并返回真实响应。 */
function send(data: unknown) {
  return runtimeRoutes.request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}
test("存档重放、编辑与路径隔离", async () => {
  assert.equal(
    (await send({ action: "save", slot: 1, path: [99] })).status,
    422,
  );
  assert.equal(
    (await send({ action: "save", slot: 1, path: [0] })).status,
    200,
  );
  assert.equal(
    (
      await send({
        action: "edit",
        draft: { body: "新段落", line: "九秒。" },
        path: [0],
      })
    ).status,
    200,
  );
  const { slots, texts } = await (await runtimeRoutes.request(url)).json();
  assert.deepEqual(slots, { 1: [0] });
  assert.equal(texts["[0]"].body, "新段落");
  assert.equal(texts["[1]"], undefined);
  assert.equal((await runtimeRoutes.request("/other")).status, 400);
});
test("场景规划与角色知识边界", async () => {
  const { writerContext, checkText } =
    await import("../src/server/routes/runtime.js");
  const { replay } = await import("../src/shared/runtime.js");
  const { harbor } = await import("../src/shared/harbor.js");
  const game = harbor();
  const spec = {
    objective: "辨认声音",
    belief: "录音被剪过",
    time: "子夜",
    location: "广播室",
    message: "听左边",
    post: "来信",
  };
  const draft = { body: "海风很冷", line: "九秒。", spec };
  assert.equal((await send({ action: "edit", path: [], draft })).status, 200);
  const { texts } = await (await runtimeRoutes.request(url)).json();
  assert.deepEqual(texts["[]"], draft);
  assert.deepEqual(writerContext(game, replay(game, [0]), texts).memory, [
    { line: draft.line, belief: spec.belief },
  ]);
  assert.deepEqual(writerContext(game, replay(game, [0, 0]), texts).memory, []);
  game.scenes[0].forbidden = ["听左边"];
  assert.match(checkText(game, replay(game, []), draft)!, /未获知/);
});
test("本机兼容服务生成规划和对白，候选稿不改写已保存内容", async (context) => {
  const { createServer } = await import("node:http");
  const { sqlite } = await import("../src/server/db/index.js");
  const prompts: string[] = [];
  const server = createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const prompt = JSON.parse(data).messages[0].content;
    prompts.push(prompt);
    const result = prompt.includes("生成场景规划")
      ? {
          objective: "调查信封",
          time: "午夜",
          location: "广播室",
          message: "请回电",
          post: "渡船停航",
          belief: "也许是船员",
        }
      : { body: "主控台亮了起来。", line: "零点。开机。" };
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        choices: [
          {
            finish_reason: "stop",
            message: { content: JSON.stringify(result) },
          },
        ],
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  sqlite
    .prepare(
      "INSERT INTO provider_profiles(id,name,provider_type,base_url,model_small,model_medium,model_large,temperature,is_active,created_at,updated_at) VALUES ('local','test','openai_compatible',?,'mock','mock','mock',0.7,1,1,1)",
    )
    .run("http://127.0.0.1:" + address.port + "/v1");
  const draft = { body: "原稿", line: "" };
  const plan = await send({ action: "plan", path: [1], draft });
  assert.equal(plan.status, 200);
  const proposed = await plan.json();
  assert.equal(proposed.spec.objective, "调查信封");
  const response = await send({ action: "write", path: [1], draft: proposed });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).line, "零点。开机。");
  assert.match(prompts[1], /调查信封/);
  assert.match(prompts[1], /剪辑师/);
  const book = await (await runtimeRoutes.request(url)).json();
  assert.equal(book.texts["[1]"], undefined);
});

test("当前禁知信息不能通过旧记忆、规划、选项与论坛进入角色上下文", async () => {
  const { writerContext, checkText } = await import("../src/server/routes/runtime.js");
  const { replay, sceneAt } = await import("../src/shared/runtime.js");
  const { harbor } = await import("../src/shared/harbor.js");
  const game = harbor();
  const state = replay(game, [0]);
  const scene = sceneAt(game, state.scene);
  const secret = "沉船名单";
  scene.forbidden = [secret];
  scene.body = secret;
  scene.choices[0].label = secret;
  const spec = { objective: "", time: "", location: "", message: "", post: secret, belief: "" };
  const draft = { body: "夜航", line: "", spec };
  const context = writerContext(game, state, { "[]": { body: "夜航", line: secret } });
  assert.ok(!JSON.stringify(context).includes(secret));
  assert.match(checkText(game, state, draft)!, /未获知/);
});

test("覆盖正文并移除规划后，重新读取不能复活旧消息", async () => {
  const draft = { body: "船开了", line: "" };
  const spec = { objective: "", time: "", location: "", message: "旧消息", post: "", belief: "" };
  const edit = { action: "edit", path: [0] };
  assert.equal((await send({ ...edit, draft: { ...draft, spec } })).status, 200);
  assert.equal((await send({ ...edit, draft })).status, 200);
  const { texts } = await (await runtimeRoutes.request(url)).json();
  assert.deepEqual(texts["[0]"], draft);
});
