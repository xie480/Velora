import test from "node:test";
import assert from "node:assert/strict";
import { harbor } from "../src/shared/harbor.js";
import { advance, audit, start, replay, options } from "../src/shared/runtime.js";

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
test("同一路径的交易成本与产出只结算一次，禁止重复领取", () => {
  const game = harbor();
  const tape = game.catalog.items[0];
  tape.acquisitionPaths = [
    {
      id: "buy",
      name: "购买母带",
      kind: "purchase",
      source: { kind: "world", description: "商店" },
      recipientId: "player",
      quantity: 1,
      once: true,
      missable: false,
      eventIds: [],
      notes: "",
      condition: { kind: "always" },
    },
  ];
  game.catalog.items.push({
    id: "coin",
    name: "硬币",
    description: "支付",
    unique: false,
    stackable: true,
    consumable: true,
    initialOwners: [{ ownerId: "player", quantity: 2 }],
  });
  game.initial.inventory.player.coin = 2;
  const choice = game.scenes[0].choices[0];
  choice.effects = [
    {
      kind: "consumeItem",
      ownerId: "player",
      itemId: "coin",
      quantity: 1,
      acquisitionPathId: "buy",
    },
    {
      kind: "grantItem",
      ownerId: "player",
      itemId: "tape",
      quantity: 1,
      acquisitionPathId: "buy",
    },
  ];
  const paid = advance(game, start(game), 0);
  assert.deepEqual(paid.rules.inventory.player, { coin: 1, tape: 1 });
  assert.deepEqual(paid.used, ["tape:buy"]);
  game.scenes[1].choices[0].effects = choice.effects;
  assert.throws(() => advance(game, paid, 0), /未满足获取路径/);
});

test("结局按本次选择结算后的状态判定，不允许绕过门槛", () => {
  const game = harbor();
  const entry = game.scenes[0];
  const ending = game.scenes.find((scene) => scene.ending)!;
  ending.gate = { kind: "item", ownerId: "player", itemId: "tape", op: "gte", value: 1 };
  for (const choice of entry.choices) choice.target = ending.id;
  assert.deepEqual(options(game, start(game)).map((option) => option.enabled), [true, false]);
  assert.equal(replay(game, [0]).scene, ending.id);
  assert.throws(() => replay(game, [1]), /不可用/);
});

test("不可结算的选项不阻断同场可行路线，审计保留错误原因", () => {
  const game = harbor();
  game.scenes[0].choices[0].effects = [
    { kind: "transferItem", itemId: "tape", quantity: 1, fromId: "player", toId: "lin" },
  ];
  assert.equal(options(game, start(game))[0].enabled, false);
  const report = audit(game);
  assert.match(report.issues.join(), /数量不足/);
  assert.ok(Object.keys(report.routes).length);
});
