import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const windowHost = await readFile(new URL("../src-tauri/src/window_host.rs", import.meta.url), "utf8");
const main = await readFile(new URL("../src/main.tsx", import.meta.url), "utf8");

test("轻量窗口在恢复保存尺寸后再居中显示", () => {
  const show = windowHost.slice(windowHost.indexOf("pub fn show_current_window"), windowHost.indexOf("pub fn open_repository_in_main"));
  assert.match(show, /window\.center\(\)/);
  // 前端先应用保存尺寸，再调用显示命令，避免创建时居中后被 setSize 挤偏。
  assert.match(main, /await restoreExplorerWindowSize\(launch\.action\);[\s\S]{0,400}await api\.showCurrentWindow\(\)/);
});

test("主窗口首次创建时默认居中", () => {
  const createMain = windowHost.slice(windowHost.indexOf("fn create_main_window"), windowHost.indexOf("fn show_after_timeout"));
  assert.match(createMain, /window\.center\(\)/);
});
