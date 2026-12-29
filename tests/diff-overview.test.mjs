import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const diffView = await readFile(new URL("../src/components/DiffView.tsx", import.meta.url), "utf8");
const styles = await readFile(new URL("../src/styles.css", import.meta.url), "utf8");

test("Diff 右侧滚动条渲染新增 / 删除差异刻线", () => {
  assert.match(diffView, /buildDiffOverviewRanges\(displayRows\)/);
  assert.match(diffView, /className="diff-patch-wrap"/);
  assert.match(diffView, /className="diff-overview"/);
  assert.match(diffView, /className=\{`diff-overview-\$\{marker\.kind\}`\}/);
  assert.match(styles, /\.diff-patch-wrap \{ position: relative;/);
  assert.match(styles, /\.diff-overview \{ position: absolute;[^}]*width: 14px/);
  assert.match(styles, /\.diff-patch::-webkit-scrollbar \{ width: 14px/);
  assert.match(styles, /\.diff-overview \.diff-overview-add \{[^}]*background: #2e8b60/);
  assert.match(styles, /\.diff-overview span \{[^}]*background: #b8434d/);
  // 单行只保留一条色带，避免一行同时出现红 / 绿两个色块。
  assert.doesNotMatch(styles, /\.diff-overview span \{[^}]*right: 50%/);
});

test("自动换行时按真实 DOM 位置测量 hunk 与概览刻线", () => {
  assert.match(diffView, /data-row-index=\{index\}/);
  assert.match(diffView, /ref=\{linesRef\}/);
  assert.match(diffView, /lines\.querySelectorAll<HTMLElement>\("\[data-row-index\]"\)/);
  assert.match(diffView, /setWrappedRowTops/);
  assert.match(diffView, /new ResizeObserver\(measure\)/);
});

test("上一处 / 下一处差异按差异块定位并标出当前块", () => {
  assert.match(diffView, /buildDiffChangeRanges\(displayRows\)/);
  assert.match(diffView, /activeHunkIndex\(targetTops, el\.scrollTop, el\.clientHeight, el\.scrollHeight\)/);
  assert.match(diffView, /const maxScroll = Math\.max\(0, el\.scrollHeight - el\.clientHeight\)/);
  assert.match(diffView, /active-hunk/);
  assert.match(diffView, /active-change/);
  assert.match(styles, /\.line-hunk\.active-hunk \{/);
  assert.match(styles, /\.diff-line\.active-change/);
  // 程序化滚动后沿用目标下标，避免末块附近的 scroll 事件把高亮拉回最后一块。
  assert.match(diffView, /hunkNavRef\.current = \{ index: next, scrollTop: top \}/);
  assert.match(diffView, /Math\.abs\(e\.currentTarget\.scrollTop - pending\.scrollTop\) <= 1/);
  // 有差异时按钮始终可点击（首尾循环），且编辑区 contenteditable 放行 Alt+↑/↓。
  assert.match(diffView, /disabled=\{!hasHunks\} onClick=\{\(\) => goDiff\(-1\)\}/);
  assert.match(diffView, /disabled=\{!hasHunks\} onClick=\{\(\) => goDiff\(1\)\}/);
  assert.match(diffView, /if \(!altArrow && target\?\.closest\("\[contenteditable='true'\]"\)\) return;/);
});
