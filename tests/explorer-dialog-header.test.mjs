import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const styles = await readFile(new URL("../src/styles.css", import.meta.url), "utf8");
const explorer = await readFile(new URL("../src/explorer/ExplorerWindow.tsx", import.meta.url), "utf8");
const main = await readFile(new URL("../src/main.tsx", import.meta.url), "utf8");

test("轻量窗口只对内容区 Dialog 隐藏标题栏，确认框保持居中浮层", () => {
  // 作为窗口内容挂载的 Dialog 铺满 .portable-content。
  assert.match(styles, /body\.portable-window \.portable-content > \.modal-backdrop \{ position: static;/);
  assert.match(styles, /body\.portable-window \.portable-content > \.modal-backdrop > \.modal > \.modal-header \{ display: none; \}/);
  assert.match(styles, /body\.portable-window \.portable-content > \.modal-backdrop > \.modal > \.modal-header \+ \.modal-body \{ flex: 1; min-height: 0; \}/);
  // ConfirmProvider 的确认框挂在 #root 末尾，是 .portable-window 的兄弟节点；
  // 不能被铺满内容区的规则命中，否则会排到 100vh 之外变成“点了没反应”。
  assert.doesNotMatch(styles, /body\.portable-window \.modal-backdrop/);
  assert.match(main, /<ConfirmProvider><ExplorerWindow launch=\{launch\} \/><\/ConfirmProvider>/);
  assert.match(explorer, /document\.body\.classList\.add\("portable-window"\)/);
  assert.match(explorer, /return \(\) => document\.body\.classList\.remove\("portable-window"\)/);
});
