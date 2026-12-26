import test from "node:test";
import assert from "node:assert/strict";
import { harbor } from "../src/shared/harbor.js";
import { advance, audit, start, replay } from "../src/shared/runtime.js";

test("七日全部结局可重放且没有死节点", () => {
  const game = harbor();
  const report = audit(game);
  assert.deepEqual(report.issues, []);
  assert.equal(Object.keys(report.routes).length, 7);
  for (const [id, path] of Object.entries(report.routes))
    assert.equal(replay(game, path).scene, id);
});
test("无母带拒绝真结局，存档重放保持一致且不污染初始状态", () => {
  const game = harbor();
  const path = Array.from({ length: 12 }, (_, i) => (i === 0 ? 1 : 0));
  const state = replay(game, path);
  assert.throws(() => advance(game, state, 6), /不可用/);
  assert.deepEqual(replay(game, JSON.parse(JSON.stringify(state.path))), state);
  assert.equal(advance(game, start(game), 0).rules.inventory.player.tape, 1);
  assert.equal(game.initial.inventory.player.tape, 0);
});
test("拒绝成环、非法索引与未知标记", () => {
  const game = harbor();
  game.scenes[0].choices[0].target = "day1";
  game.scenes[0].choices[1].enabled = {
    kind: "flag",
    key: "missing",
    value: true,
    op: "eq",
  };
  assert.throws(() => advance(game, start(game), -1));
  assert.match(audit(game).issues.join(), /missing/);
});
