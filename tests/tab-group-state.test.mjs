import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../src/tabGroupState.ts", import.meta.url), "utf8");
const url = "data:text/javascript;base64," + Buffer.from(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText).toString("base64");
const { TAB_GROUP_COLLAPSED_KEY, loadCollapsedTabGroups, saveCollapsedTabGroups } = await import(url);

const memoryStorage = () => {
  const store = new Map();
  return {
    getItem: (key) => store.has(key) ? store.get(key) : null,
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: (key) => { store.delete(key); },
  };
};

const withStorage = (run) => {
  const original = globalThis.localStorage;
  globalThis.localStorage = memoryStorage();
  try {
    run(globalThis.localStorage);
  } finally {
    if (original === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = original;
  }
};

test("页签分组收起状态默认空，写入后可重新读取", () => {
  withStorage((storage) => {
    assert.deepEqual(loadCollapsedTabGroups(), []);
    saveCollapsedTabGroups(new Set(["group-b", "group-a", "group-b"]));
    assert.equal(storage.getItem(TAB_GROUP_COLLAPSED_KEY), JSON.stringify(["group-a", "group-b"]));
    assert.deepEqual(loadCollapsedTabGroups(), ["group-a", "group-b"]);
  });
});

test("非法或非数组的收起状态回退为空，忽略空 id", () => {
  withStorage((storage) => {
    for (const value of ["broken", "null", "{}", "42"]) {
      storage.setItem(TAB_GROUP_COLLAPSED_KEY, value);
      assert.deepEqual(loadCollapsedTabGroups(), [], value);
    }
    storage.setItem(TAB_GROUP_COLLAPSED_KEY, JSON.stringify([" group-a ", "", 3, null, "group-a"]));
    assert.deepEqual(loadCollapsedTabGroups(), ["group-a"]);
  });
});

test("页签栏从本地加载收起状态并持久化后续变化", async () => {
  const tabs = await readFile(new URL("../src/components/RepositoryTabs.tsx", import.meta.url), "utf8");
  assert.match(tabs, /loadCollapsedTabGroups\(\)/);
  assert.match(tabs, /saveCollapsedTabGroups\(collapsedGroups\)/);
  assert.match(tabs, /initialActiveGroupSeen\.current/);
  assert.match(tabs, /if \(props\.restoring \|\| activeGroupId\) return/);
});
