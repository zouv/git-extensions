import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../src/progressFormat.ts", import.meta.url), "utf8");
const url = "data:text/javascript;base64," + Buffer.from(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText).toString("base64");
const { newRemoteOperationId, parseProgressPercent } = await import(url);

const pull = await readFile(new URL("../src/components/PullDialog.tsx", import.meta.url), "utf8");
const push = await readFile(new URL("../src/components/PushDialog.tsx", import.meta.url), "utf8");
const changes = await readFile(new URL("../src/components/ChangesPanel.tsx", import.meta.url), "utf8");
const operationProgress = await readFile(new URL("../src/components/OperationProgress.tsx", import.meta.url), "utf8");
const remoteProgress = await readFile(new URL("../src/remoteProgress.ts", import.meta.url), "utf8");

test("Git 进度百分比只接受 0–100，其余行返回 null", () => {
  assert.equal(parseProgressPercent("Receiving objects: 42% (10/24)"), 42);
  assert.equal(parseProgressPercent("Resolving deltas: 100% (10/10)"), 100);
  assert.equal(parseProgressPercent("Counting objects: 101%"), null);
  assert.equal(parseProgressPercent("remote: Enumerating objects"), null);
});

test("operationId 每次生成都不同且带 remote 前缀", () => {
  const first = newRemoteOperationId();
  const second = newRemoteOperationId();
  assert.match(first, /^remote-/);
  assert.notEqual(first, second);
});

test("Pull / Push 弹窗使用带进度 API 并展示进度面板", () => {
  assert.match(pull, /api\.pullWithProgress\(/);
  assert.match(pull, /useRemoteProgress\(\)/);
  assert.match(pull, /<OperationProgress/);
  assert.match(pull, /fetchOnly\)/);
  assert.match(push, /api\.pushWithProgress\(/);
  assert.match(push, /useRemoteProgress\(\)/);
  assert.match(push, /<OperationProgress/);
});

test("提交面板显示提交中 / 完成 / 失败进度与输出", () => {
  assert.match(changes, /<OperationProgress/);
  assert.match(changes, /正在提交…/);
  assert.match(changes, /setCommitProgress\(\{ phase: "done"/);
  assert.match(changes, /setCommitProgress\(\{ phase: "error"/);
});

test("共享进度组件复用主界面进度条、日志与错误样式", () => {
  assert.match(operationProgress, /remote-panel-track/);
  assert.match(operationProgress, /remote-panel-fill/);
  assert.match(operationProgress, /remote-panel-log/);
  assert.match(operationProgress, /role="progressbar"/);
  assert.match(remoteProgress, /progress\.operationId !== activeOperation\.current/);
  assert.match(remoteProgress, /parseProgressPercent/);
});
