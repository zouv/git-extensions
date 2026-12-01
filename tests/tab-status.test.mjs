import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../src/tabStatus.ts", import.meta.url), "utf8");
const url = "data:text/javascript;base64," + Buffer.from(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText).toString("base64");
const {
  publishTabStatus, removeTabStatus, subscribeTabStatus, getTabStatusSnapshot,
  subscribeRepoRefresh, triggerRepoRefresh,
} = await import(url);

test("页签状态部分更新会合并，无变化不重复通知", () => {
  let calls = 0;
  const unsubscribe = subscribeTabStatus(() => { calls += 1; });

  publishTabStatus("/repos/merge", { staged: 1, unstaged: 2, conflicted: 1 });
  assert.equal(calls, 1);
  assert.deepEqual(
    { staged: getTabStatusSnapshot()["/repos/merge"].staged, unstaged: getTabStatusSnapshot()["/repos/merge"].unstaged, conflicted: getTabStatusSnapshot()["/repos/merge"].conflicted },
    { staged: 1, unstaged: 2, conflicted: 1 },
  );

  publishTabStatus("/repos/merge", { ahead: 3, behind: 1, hasUpstream: true, upstreamResolved: true, headBranch: "feature", refsKnown: true });
  const merged = getTabStatusSnapshot()["/repos/merge"];
  assert.equal(calls, 2);
  assert.equal(merged.staged, 1);
  assert.equal(merged.ahead, 3);
  assert.equal(merged.upstreamResolved, true);
  assert.equal(merged.headBranch, "feature");
  assert.equal(merged.refsKnown, true);

  publishTabStatus("/repos/merge", { staged: 1 });
  assert.equal(calls, 2);

  removeTabStatus("/repos/merge");
  assert.equal(getTabStatusSnapshot()["/repos/merge"], undefined);
  assert.equal(calls, 3);
  unsubscribe();
});

test("watcher 触发只通知对应仓库", () => {
  let a = 0;
  let b = 0;
  const stopA = subscribeRepoRefresh("/repos/a", () => { a += 1; });
  const stopB = subscribeRepoRefresh("/repos/b", () => { b += 1; });
  triggerRepoRefresh("/repos/a");
  assert.equal(a, 1);
  assert.equal(b, 0);
  stopA();
  triggerRepoRefresh("/repos/a");
  assert.equal(a, 1);
  stopB();
});
