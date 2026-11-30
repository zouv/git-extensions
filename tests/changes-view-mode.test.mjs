import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../src/changesViewMode.ts", import.meta.url), "utf8");
const url = "data:text/javascript;base64," + Buffer.from(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText).toString("base64");
const {
  CHANGES_VIEW_KEY,
  DEFAULT_CHANGES_VIEW_MODE,
  getChangesViewMode,
  reloadChangesViewMode,
  setChangesViewMode,
  subscribeChangesViewMode,
} = await import(url);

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
  reloadChangesViewMode();
  try {
    run(globalThis.localStorage);
  } finally {
    if (original === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = original;
  }
};

test("变更列表默认按路径显示，选择会写入并重新读取", () => {
  withStorage((storage) => {
    assert.equal(DEFAULT_CHANGES_VIEW_MODE, "path");
    assert.equal(getChangesViewMode(), "path");
    setChangesViewMode("tree");
    assert.equal(storage.getItem(CHANGES_VIEW_KEY), "tree");
    assert.equal(getChangesViewMode(), "tree");
    reloadChangesViewMode();
    assert.equal(getChangesViewMode(), "tree");
    setChangesViewMode("file-dir");
    assert.equal(getChangesViewMode(), "file-dir");
  });
});

test("只接受 path / file-dir / tree，非法存储值回退默认值", () => {
  withStorage((storage) => {
    for (const value of ["bogus", "", "list"]) {
      storage.setItem(CHANGES_VIEW_KEY, value);
      assert.equal(reloadChangesViewMode(), "path", value);
    }
    storage.setItem(CHANGES_VIEW_KEY, "file-dir");
    assert.equal(reloadChangesViewMode(), "file-dir");
  });
});

test("订阅者收到共享状态变化，重复设置同一模式不通知，退订后不再收到", () => {
  withStorage(() => {
    const seen = [];
    const stop = subscribeChangesViewMode(() => seen.push(getChangesViewMode()));
    setChangesViewMode("tree");
    assert.deepEqual(seen, ["tree"]);
    setChangesViewMode("tree");
    assert.deepEqual(seen, ["tree"]);
    stop();
    setChangesViewMode("path");
    assert.deepEqual(seen, ["tree"]);
  });
});

test("其它窗口的 storage 事件刷新共享状态", () => {
  withStorage((storage) => {
    const handlers = new Set();
    const originalWindow = globalThis.window;
    globalThis.window = {
      addEventListener: (type, handler) => { if (type === "storage") handlers.add(handler); },
      removeEventListener: (type, handler) => { if (type === "storage") handlers.delete(handler); },
    };
    try {
      const seen = [];
      const stop = subscribeChangesViewMode(() => seen.push(getChangesViewMode()));
      assert.equal(handlers.size, 1);
      storage.setItem(CHANGES_VIEW_KEY, "file-dir");
      for (const handler of handlers) handler({ key: CHANGES_VIEW_KEY });
      assert.deepEqual(seen, ["file-dir"]);
      stop();
      assert.equal(handlers.size, 0);
    } finally {
      if (originalWindow === undefined) delete globalThis.window;
      else globalThis.window = originalWindow;
    }
  });
});
