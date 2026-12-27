/** 试玩剧场浏览器验收。仅对本进程启动的空库服务执行合成蓝图导入。 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const { chromium } = createRequire(import.meta.url)("playwright");
const port = Number(process.env.API_PORT);
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, "请提供空闲的 API_PORT");
const origin = `http://127.0.0.1:${port}`;
const directory = await mkdtemp(join(tmpdir(), "velora-play-"));
const fixture = new URL("../tests/fixtures/runtime-campus.json", import.meta.url);
const data = JSON.parse(await readFile(fixture, "utf8"));

/** 对隔离 Workflow 发起请求，返回 JSON，状态不符合预期时终止。 */
async function request(path, body, expected = 200) {
  const response = await fetch(origin + "/api/workflow" + path, body && {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, expected, path);
  return response.json();
}

/** 在空库中创建两个定稿和一个草稿，验证未定稿版本不能试玩。 */
async function prepare() {
  const initial = await request("");
  assert.equal(initial.revision, 0);
  assert.deepEqual(initial.versions, []);
  const input = { kind: "blueprint", data };
  assert.equal((await request("/import/preview", input)).valid, true);
  let state = await request("/import", { ...input, confirmed: true, revision: initial.revision });
  for (const finalize of [true, true, false]) {
    state = await request("/versions", {
      revision: state.revision,
      description: data.storyInput.name,
      userNote: "合成验收",
      finalize,
    }, 201);
  }
  await request("/runtime/3", undefined, 409);
}

/** 用独立浏览器页面核对七条回放、两个手动结局、读档及移动视口。 */
async function verify(page) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  /** 按完整名称定位按钮，避免选择同名标题。 */
  const button = (name) => page.getByRole("button", { name, exact: true });
  /** 点击指定的可用按钮。 */
  const click = (name) => button(name).click();
  /** 等待玩家可见的文字出现。 */
  const check = (text) => page.getByText(text).first().waitFor();
  /** 切换到指定定稿并等待第一章。 */
  async function version(number) {
    await page.getByLabel("试玩版本").selectOption(String(number));
    await check("Chapter 1");
  }

  await page.goto(origin + "/?view=play");
  await check("拆开信封，留下母带");
  await click("展开路线图与验证");
  await check("7 / 7 个结局可达");
  const routes = await page.getByRole("button", { name: /^回放 ·/ }).allInnerTexts();
  assert.equal(new Set(routes).size, 7);
  for (const name of routes) {
    await click(name);
    await page.getByRole("heading", { name: name.replace(/^回放 · /, ""), exact: true }).waitFor();
  }

  await version(1);
  await click("继续");
  await check("是否公开照片");
  assert.equal(await button("暂时保密").count(), 0);
  await check("档案笔记 × 1");
  await click("公开照片");
  await check("Chapter 2");
  await click("继续");
  await check("暂时保密");
  await check("Alice trust · 30");
  await click("编辑场景");
  const line = page.getByLabel("对白", { exact: true });
  await line.fill("旧案真相");
  await click("保存正文");
  await check("未获知");
  await line.fill("你还记得底片上的日期吗？");
  await page.getByRole("textbox", { name: /^私信/ }).fill("我在档案室等你。");
  await click("保存正文");
  await check("已保存当前路径");
  await click("存档");
  await check("已保存到栏位 1");
  await click("公开照片");
  assert.ok(await button("封存照片").isDisabled());
  await click("公开档案");
  await check("排起长队");

  await page.reload();
  await version(2);
  assert.ok(await button("读档").isDisabled());
  await version(1);
  await click("读档");
  await check("我在档案室等你");
  await check("底片上的日期");
  await check("Alice trust · 30");
  await click("暂时保密");
  assert.ok(await button("公开档案").isDisabled());
  await click("封存照片");
  await check("走进雨幕");
  await click("展开路线图与验证");
  await check("2 / 2 个结局可达");
  await click("回放 · 公开档案");
  await check("排起长队");
  await click("回放 · 封存照片");
  await check("走进雨幕");
  await click("上一步");
  await check("终幕");
  await click("重新开始");
  await check("Chapter 1");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await click("收起路线图与验证");
  await click("读档");
  await check("底片上的日期");
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  await click("暂时保密");
  await click("封存照片");
  await check("走进雨幕");
  assert.deepEqual(errors, []);
}

// 等待子进程自身的监听成功日志，端口占用时不能向已有服务导入蓝图。
const server = spawn(process.execPath, ["dist/server/index.js"], {
  env: {
    ...process.env,
    DATABASE_FILE: join(directory, "play.sqlite"),
    EMBEDDING_LOCAL_ENABLED: "false",
  },
  stdio: ["ignore", "pipe", "inherit"],
  windowsHide: true,
});
try {
  const lines = createInterface({ input: server.stdout });
  const [line] = await once(lines, "line", { signal: AbortSignal.timeout(15000) });
  assert.equal(line, "Project Chronicle local API listening at " + origin);
  await prepare();
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    await verify(await browser.newPage({ viewport: { width: 1440, height: 950 } }));
    console.log("通过雾港七结局和学院双结局复验", directory);
  } finally {
    await browser.close();
  }
} finally {
  if (server.exitCode === null) server.kill();
}
