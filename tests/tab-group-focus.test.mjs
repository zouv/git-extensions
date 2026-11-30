import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../src/tabGroupFocus.ts", import.meta.url), "utf8");
const url = "data:text/javascript;base64," + Buffer.from(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText).toString("base64");
const { focusAfterGroupCollapse } = await import(url);

const repos = [
  { path: "a1" }, { path: "a2" },
  { path: "b1" }, { path: "b2" }, { path: "b3" },
  { path: "c1" },
];
const groupIds = ["a", "b", "c"];
const groups = { a1: "a", a2: "a", b1: "b", b2: "b", b3: "b", c1: "c" };
const groupOf = (path) => groups[path];
const noneCollapsed = () => false;

test("收起含活动页签的分组时聚焦左侧最近展开分组的最后一个页签", () => {
  assert.equal(focusAfterGroupCollapse(groupIds, groupOf, repos, "b", "b2", noneCollapsed), "a2");
});

test("左侧分组已收起时不自动展开，跳过它继续向左", () => {
  const collapsed = (id) => id === "b";
  const widerIds = ["a", "b", "c", "d"];
  const widerRepos = [...repos, { path: "d1" }];
  const widerGroups = { ...groups, d1: "d" };
  assert.equal(
    focusAfterGroupCollapse(widerIds, (path) => widerGroups[path], widerRepos, "c", "c1", collapsed),
    "a2",
  );
});

test("左侧没有展开分组时向右找；右侧分组也收起则进入未聚焦状态", () => {
  assert.equal(focusAfterGroupCollapse(groupIds, groupOf, repos, "b", "b1", (id) => id === "a"), "c1");
  assert.equal(focusAfterGroupCollapse(groupIds, groupOf, repos, "b", "b3", (id) => id === "a" || id === "c"), null);
});

test("收起最右分组时优先向左找", () => {
  assert.equal(focusAfterGroupCollapse(groupIds, groupOf, repos, "c", "c1", noneCollapsed), "b3");
});

test("收起最左分组且右侧有展开分组时向右找", () => {
  assert.equal(focusAfterGroupCollapse(groupIds, groupOf, repos, "a", "a1", noneCollapsed), "b1");
});

test("组外没有任何展开分组的仓库时进入未聚焦状态", () => {
  const onlyGroupRepos = [{ path: "b1" }, { path: "b2" }];
  assert.equal(focusAfterGroupCollapse(["b"], groupOf, onlyGroupRepos, "b", "b2", noneCollapsed), null);
});

test("活动页签不在被收起分组、为空或分组不可见时不改变焦点", () => {
  assert.equal(focusAfterGroupCollapse(groupIds, groupOf, repos, "b", "a1", noneCollapsed), undefined);
  assert.equal(focusAfterGroupCollapse(groupIds, groupOf, repos, "b", null, noneCollapsed), undefined);
  assert.equal(focusAfterGroupCollapse(groupIds, groupOf, repos, "missing", "a1", noneCollapsed), undefined);
});

test("页签栏在收起分组前调用回退规则并支持进入未聚焦状态", async () => {
  const tabs = await readFile(new URL("../src/components/RepositoryTabs.tsx", import.meta.url), "utf8");
  assert.match(tabs, /focusAfterGroupCollapse\(/);
  assert.match(tabs, /props\.onClearActive\(\)/);
});
