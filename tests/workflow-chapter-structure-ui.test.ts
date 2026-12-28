import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseChapterCounts, WorkflowChapterStructure } from "../src/client/components/WorkflowChapterStructure.tsx";

function render(raw: string, confirmedCounts: number[] = [], disabled = false) {
  return renderToStaticMarkup(createElement(WorkflowChapterStructure, { raw, confirmedCounts, disabled, onChange() {}, onApply() {}, onReset() {} }));
}

function disabledButton(html: string, text: string) {
  return new RegExp(`<button[^>]*disabled=""[^>]*>(?:(?!</button>).)*${text}</button>`).test(html);
}

test("chapter structure input accepts existing separator formats and enforces exact capacity limits", () => {
  assert.deepEqual(parseChapterCounts("10, 12，8\n1"), [10, 12, 8, 1]);
  assert.deepEqual(parseChapterCounts("100,100,100,100,100"), [100, 100, 100, 100, 100]);
  assert.equal(parseChapterCounts("100,100,100,100,100,1"), null);
  for (const raw of ["", "0", "-1", "1.5", "101", Array(31).fill("1").join(",")]) assert.equal(parseChapterCounts(raw), null, raw);
});

test("structure controls prevent edits beyond volume, chapter and total limits", () => {
  const maximumChapters = render("100,100,100,100,100");
  assert.equal(disabledButton(maximumChapters, "添加卷"), true);
  assert.equal((maximumChapters.match(/disabled="" aria-label="第 \d+ 卷增加一章"/g) ?? []).length, 5);
  const single = render("1", [1]);
  assert.equal(disabledButton(single, "减一章"), true);
  assert.equal(disabledButton(single, "删除末卷"), true);
  assert.equal(disabledButton(single, "应用卷章结构"), true);
  assert.equal(disabledButton(render(Array(30).fill("1").join(",")), "添加卷"), true);
});

test("invalid drafts remain visible and undoable while applying is blocked", () => {
  const html = render("invalid", [2, 3]);
  assert.match(html, /value="invalid"/);
  assert.match(html, /aria-invalid="true"/);
  assert.match(html, /role="alert"/);
  assert.equal(disabledButton(html, "应用卷章结构"), true);
  assert.equal(disabledButton(html, "撤销未应用调整"), false);
  assert.match(render("3, 3", [2, 3]), /待应用 2 卷 \/ 6 章/);
});
