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
