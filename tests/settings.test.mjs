import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const menuSource = await readFile(new URL("../src/explorerMenu.ts", import.meta.url), "utf8");
const menuUrl = "data:text/javascript;base64," + Buffer.from(ts.transpileModule(menuSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText).toString("base64");
const source = await readFile(new URL("../src/settings.ts", import.meta.url), "utf8");
const output = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText
  .replace('from "./explorerMenu"', `from "${menuUrl}"`);
const url = "data:text/javascript;base64," + Buffer.from(output).toString("base64");
const { DEFAULT_SETTINGS, loadSettings, saveSettings, DEFAULT_LAYOUT, LAYOUT_KEY, loadLayout, saveLayout, resetLayout } = await import(url);
const SETTINGS_KEY = "git-extensions.settings";

const memoryStorage = () => {
  const store = new Map();
  return {
    get length() { return store.size; },
    key: (index) => [...store.keys()][index] ?? null,
    getItem: (key) => store.has(key) ? store.get(key) : null,
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: (key) => { store.delete(key); },
  };
};

const withStorage = (run) => {
  const hadStorage = "localStorage" in globalThis;
  const original = globalThis.localStorage;
  globalThis.localStorage = memoryStorage();
  try {
    run(globalThis.localStorage);
  } finally {
    if (hadStorage) globalThis.localStorage = original;
    else delete globalThis.localStorage;
  }
};

test("资源管理器右键菜单默认关闭", () => {
  assert.equal(DEFAULT_SETTINGS.explorerContextMenuEnabled, false);
  withStorage((storage) => {
    storage.setItem(SETTINGS_KEY, "{}");
    assert.equal(loadSettings().explorerContextMenuEnabled, false);
  });
});

test("旧设置缺少新字段时保留原有合法值并补充默认值", () => {
  withStorage((storage) => {
    storage.setItem(SETTINGS_KEY, JSON.stringify({
      autoRefresh: false,
      pollIntervalSeconds: 30,
      highlightEnabled: false,
      showLeftPanel: false,
      maxLogCount: 50_000,
      unknownSetting: "discard",
    }));
    assert.deepEqual(loadSettings(), {
      ...DEFAULT_SETTINGS,
      autoRefresh: false,
      pollIntervalSeconds: 30,
      highlightEnabled: false,
      showLeftPanel: false,
      maxLogCount: 50_000,
    });
  });
});

test("全部设置字段只接受白名单类型和选项", () => {
  withStorage((storage) => {
    storage.setItem(SETTINGS_KEY, JSON.stringify({
      autoRefresh: "false",
      pollIntervalSeconds: 7,
      highlightEnabled: 1,
      showLeftPanel: null,
      maxLogCount: 123,
      explorerContextMenuEnabled: "true",
    }));
    assert.deepEqual(loadSettings(), DEFAULT_SETTINGS);
  });
});

test("损坏或非对象 JSON 回退到完整默认设置", () => {
  for (const value of ["broken", "null", "[]", "42"]) {
    withStorage((storage) => {
      storage.setItem(SETTINGS_KEY, value);
      assert.deepEqual(loadSettings(), DEFAULT_SETTINGS, value);
    });
  }
});

test("菜单三态配置按固定动作白名单迁移并忽略非法值", () => {
  withStorage((storage) => {
    storage.setItem(SETTINGS_KEY, JSON.stringify({
      explorerContextMenuPlacements: {
        clone: "hidden",
        pull: "top",
        push: "cascade",
        commit: "invalid",
        unknown: "top",
      },
      explorerAlwaysShowAllCommands: "yes",
    }));
    const loaded = loadSettings();
    assert.equal(loaded.explorerContextMenuPlacements.clone, "hidden");
    assert.equal(loaded.explorerContextMenuPlacements.pull, "top");
    assert.equal(loaded.explorerContextMenuPlacements.push, "cascade");
    assert.equal(loaded.explorerContextMenuPlacements.commit, "top");
    assert.equal(loaded.explorerContextMenuPlacements.settings, "cascade");
    assert.equal(loaded.explorerAlwaysShowAllCommands, false);
    assert.equal("unknown" in loaded.explorerContextMenuPlacements, false);
  });
});

test("损坏设置和多次读取不会共享可变的菜单默认对象", () => {
  withStorage((storage) => {
    storage.setItem(SETTINGS_KEY, "null");
    const first = loadSettings();
    first.explorerContextMenuPlacements.clone = "hidden";
    const second = loadSettings();
    assert.equal(second.explorerContextMenuPlacements.clone, "top");
    assert.equal(DEFAULT_SETTINGS.explorerContextMenuPlacements.clone, "top");
  });
});

test("设置保存往返一致，未知字段不会通过读取白名单", () => {
  withStorage((storage) => {
    const expected = {
      ...DEFAULT_SETTINGS,
      autoRefresh: false,
      pollIntervalSeconds: 60,
      highlightEnabled: false,
      showLeftPanel: false,
      maxLogCount: 200_000,
      explorerContextMenuEnabled: true,
      explorerAlwaysShowAllCommands: true,
      explorerContextMenuPlacements: {
        ...DEFAULT_SETTINGS.explorerContextMenuPlacements,
        pull: "top",
        push: "hidden",
      },
    };
    saveSettings({ ...expected, unknownSetting: "discard" });
    assert.deepEqual(loadSettings(), expected);
    assert.equal(JSON.parse(storage.getItem(SETTINGS_KEY)).explorerContextMenuEnabled, true);
  });
});

test("主界面布局全仓库共用一份，旧布局缺少字段时补齐默认值", () => {
  withStorage((storage) => {
    storage.setItem(LAYOUT_KEY, JSON.stringify({ leftWidth: 300, showInspector: false }));
    const loaded = loadLayout(DEFAULT_SETTINGS);
    assert.equal(loaded.leftWidth, 300);
    assert.equal(loaded.showInspector, false);
    assert.equal(loaded.showRemoteBranches, true);
    assert.equal(loaded.showTags, true);
    assert.equal(loaded.showGraphColumn, true);
    assert.equal(loaded.showAuthorColumn, true);
    assert.equal(loaded.showDateColumn, true);
    assert.equal(loaded.showShaColumn, true);
    assert.equal(loaded.relativeDate, false);

    saveLayout({ ...loaded, showRemoteBranches: false, showTags: false, relativeDate: true, showShaColumn: false });
    const saved = loadLayout(DEFAULT_SETTINGS);
    assert.equal(saved.showRemoteBranches, false);
    assert.equal(saved.showTags, false);
    assert.equal(saved.relativeDate, true);
    assert.equal(saved.showShaColumn, false);
    assert.equal(saved.showGraphColumn, true);
    // 不再写入任何按仓库键。
    assert.equal([...Array(storage.length)].map((_, i) => storage.key(i)).some((key) => key.startsWith("git-extensions.layout.v2:")), false);
  });
});

test("旧版按仓库布局在首次读取时迁移为全局布局并清理旧键", () => {
  withStorage((storage) => {
    storage.setItem("git-extensions.layout.v2:/repo-a", JSON.stringify({ leftWidth: 512 }));
    storage.setItem("git-extensions.layout.v2:/repo-b", JSON.stringify({ leftWidth: 640 }));
    const loaded = loadLayout(DEFAULT_SETTINGS);
    assert.equal(loaded.leftWidth, 512);
    assert.notEqual(storage.getItem(LAYOUT_KEY), null);
    assert.equal(storage.getItem("git-extensions.layout.v2:/repo-a"), null);
    assert.equal(storage.getItem("git-extensions.layout.v2:/repo-b"), null);
  });
});

test("重置布局写回全局默认值，并清理旧版按仓库键", () => {
  withStorage((storage) => {
    storage.setItem(LAYOUT_KEY, JSON.stringify({ leftWidth: 900, changesListSplit: 0.7 }));
    storage.setItem("git-extensions.layout.v2:/repo", JSON.stringify({ leftWidth: 1200 }));
    const reset = resetLayout(DEFAULT_SETTINGS);
    assert.equal(reset.leftWidth, DEFAULT_LAYOUT.leftWidth);
    assert.equal(storage.getItem("git-extensions.layout.v2:/repo"), null);
    assert.equal(loadLayout(DEFAULT_SETTINGS).leftWidth, DEFAULT_LAYOUT.leftWidth);
  });
});

test("View 显示选项只接受布尔值，非法类型回退默认值", () => {
  withStorage((storage) => {
    storage.setItem(LAYOUT_KEY, JSON.stringify({
      showRemoteBranches: "false",
      showTags: 0,
      relativeDate: "yes",
      showGraphColumn: null,
    }));
    const loaded = loadLayout(DEFAULT_SETTINGS);
    assert.equal(loaded.showRemoteBranches, DEFAULT_LAYOUT.showRemoteBranches);
    assert.equal(loaded.showTags, DEFAULT_LAYOUT.showTags);
    assert.equal(loaded.relativeDate, DEFAULT_LAYOUT.relativeDate);
    assert.equal(loaded.showGraphColumn, DEFAULT_LAYOUT.showGraphColumn);
  });
});

test("变更文件列表宽度不设上限，仅挡住非法值", () => {
  withStorage((storage) => {
    storage.setItem(LAYOUT_KEY, JSON.stringify({ changesWidth: 1600 }));
    assert.equal(loadLayout(DEFAULT_SETTINGS).changesWidth, 1600);
    storage.setItem(LAYOUT_KEY, JSON.stringify({ changesWidth: 120 }));
    assert.equal(loadLayout(DEFAULT_SETTINGS).changesWidth, 120);
    storage.setItem(LAYOUT_KEY, JSON.stringify({ changesWidth: 0 }));
    assert.equal(loadLayout(DEFAULT_SETTINGS).changesWidth, 0);
    storage.setItem(LAYOUT_KEY, JSON.stringify({ changesWidth: "wide" }));
    assert.equal(loadLayout(DEFAULT_SETTINGS).changesWidth, DEFAULT_LAYOUT.changesWidth);
    storage.setItem(LAYOUT_KEY, JSON.stringify({ changesWidth: -5 }));
    assert.equal(loadLayout(DEFAULT_SETTINGS).changesWidth, 0);
  });
});

test("左侧导航宽度不设上限，仅挡住非法值", () => {
  withStorage((storage) => {
    storage.setItem(LAYOUT_KEY, JSON.stringify({ leftWidth: 900 }));
    assert.equal(loadLayout(DEFAULT_SETTINGS).leftWidth, 900);
    storage.setItem(LAYOUT_KEY, JSON.stringify({ leftWidth: 0 }));
    assert.equal(loadLayout(DEFAULT_SETTINGS).leftWidth, 0);
    storage.setItem(LAYOUT_KEY, JSON.stringify({ leftWidth: "wide" }));
    assert.equal(loadLayout(DEFAULT_SETTINGS).leftWidth, DEFAULT_LAYOUT.leftWidth);
    storage.setItem(LAYOUT_KEY, JSON.stringify({ leftWidth: -5 }));
    assert.equal(loadLayout(DEFAULT_SETTINGS).leftWidth, 0);
  });
});

test("右侧检查器宽度不设上限，仅挡住非法值", () => {
  withStorage((storage) => {
    storage.setItem(LAYOUT_KEY, JSON.stringify({ inspectorSize: 1400 }));
    assert.equal(loadLayout(DEFAULT_SETTINGS).inspectorSize, 1400);
    storage.setItem(LAYOUT_KEY, JSON.stringify({ inspectorSize: 0 }));
    assert.equal(loadLayout(DEFAULT_SETTINGS).inspectorSize, 0);
    storage.setItem(LAYOUT_KEY, JSON.stringify({ inspectorSize: "wide" }));
    assert.equal(loadLayout(DEFAULT_SETTINGS).inspectorSize, DEFAULT_LAYOUT.inspectorSize);
    storage.setItem(LAYOUT_KEY, JSON.stringify({ inspectorSize: -20 }));
    assert.equal(loadLayout(DEFAULT_SETTINGS).inspectorSize, 0);
  });
});

test("分组显示方式默认群组模式，只接受 tab / pin", () => {
  assert.equal(DEFAULT_SETTINGS.groupNavMode, "tab");
  withStorage((storage) => {
    storage.setItem(SETTINGS_KEY, JSON.stringify({ groupNavMode: "pin" }));
    assert.equal(loadSettings().groupNavMode, "pin");
    storage.setItem(SETTINGS_KEY, JSON.stringify({ groupNavMode: "tab" }));
    assert.equal(loadSettings().groupNavMode, "tab");
    storage.setItem(SETTINGS_KEY, JSON.stringify({ groupNavMode: "bogus" }));
    assert.equal(loadSettings().groupNavMode, "tab");
    storage.setItem(SETTINGS_KEY, "{}");
    assert.equal(loadSettings().groupNavMode, "tab");
  });
});

test("分组显示方式使用统一模式名称并提供双模式提示", async () => {
  const component = await readFile(new URL("../src/components/SettingsDialog.tsx", import.meta.url), "utf8");
  assert.match(component, /<option value="tab" title=\{GROUP_NAV_MODE_HINTS\.tab\}>群组模式<\/option>/);
  assert.match(component, /<option value="pin" title=\{GROUP_NAV_MODE_HINTS\.pin\}>钉组模式<\/option>/);
  assert.match(component, /title=\{GROUP_NAV_MODE_HINTS\[draft\.groupNavMode\]\}/);
  assert.match(component, /aria-describedby="group-nav-mode-hints"/);
  assert.match(component, /id="group-nav-mode-hints"/);
  assert.match(component, /群组模式：/);
  assert.match(component, /钉组模式：/);
});

test("检查器详情高度全局持久化，底部 Diff 高度改为共享状态", () => {
  withStorage((storage) => {
    storage.setItem(LAYOUT_KEY, JSON.stringify({ inspectorInfoHeight: 340, historyDiffHeight: 280 }));
    const loaded = loadLayout(DEFAULT_SETTINGS);
    assert.equal(loaded.inspectorInfoHeight, 340);
    // 旧字段被忽略：底部 Diff 高度不再随布局保存。
    assert.equal("historyDiffHeight" in loaded, false);
    storage.setItem(LAYOUT_KEY, JSON.stringify({ inspectorInfoHeight: "tall" }));
    const fallback = loadLayout(DEFAULT_SETTINGS);
    assert.equal(fallback.inspectorInfoHeight, DEFAULT_LAYOUT.inspectorInfoHeight);
  });
});

test("未暂存 / 已暂存列表分割比例全局持久化并夹取到 0.15–0.85", () => {
  withStorage((storage) => {
    storage.setItem(LAYOUT_KEY, JSON.stringify({ changesListSplit: 0.7 }));
    assert.equal(loadLayout(DEFAULT_SETTINGS).changesListSplit, 0.7);
    storage.setItem(LAYOUT_KEY, JSON.stringify({ changesListSplit: 9 }));
    assert.equal(loadLayout(DEFAULT_SETTINGS).changesListSplit, 0.85);
    storage.setItem(LAYOUT_KEY, JSON.stringify({ changesListSplit: 0 }));
    assert.equal(loadLayout(DEFAULT_SETTINGS).changesListSplit, 0.15);
    storage.setItem(LAYOUT_KEY, JSON.stringify({ changesListSplit: "half" }));
    assert.equal(loadLayout(DEFAULT_SETTINGS).changesListSplit, DEFAULT_LAYOUT.changesListSplit);
    saveLayout({ ...loadLayout(DEFAULT_SETTINGS), changesListSplit: 0.62 });
    assert.equal(loadLayout(DEFAULT_SETTINGS).changesListSplit, 0.62);
  });
});

test("主界面布局由 App 统一持有并传给所有仓库工作区", async () => {
  const appSource = await readFile(new URL("../src/App.tsx", import.meta.url), "utf8");
  const workspaceSource = await readFile(new URL("../src/RepoWorkspace.tsx", import.meta.url), "utf8");
  assert.match(appSource, /const \[workspaceLayout, setWorkspaceLayout\] = useState<UILayout>\(\(\) => loadLayout\(settings\)\)/);
  assert.match(appSource, /saveLayout\(workspaceLayout\)/);
  assert.match(appSource, /layout=\{workspaceLayout\}/);
  assert.match(appSource, /setLayout=\{setWorkspaceLayout\}/);
  assert.doesNotMatch(workspaceSource, /loadLayout\(|saveLayout\(/);
  assert.match(workspaceSource, /const \{ repo, active, settings, layout, setLayout \} = props/);
});
