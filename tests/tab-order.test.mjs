import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../src/tabOrder.ts", import.meta.url), "utf8");
const url = "data:text/javascript;base64," + Buffer.from(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText).toString("base64");
const { groupIndexAt, insertionIndex, insertPath, movePath, replaceFiltered } = await import(url);

const tab = (left, width = 160) => ({ left, width });

test("插入位置只统计其他页签的中心点", () => {
  const others = [tab(0), tab(160), tab(320)];
  assert.equal(insertionIndex(others, 10), 0);
  assert.equal(insertionIndex(others, 80), 0);
  assert.equal(insertionIndex(others, 90), 1);
  assert.equal(insertionIndex(others, 240), 1);
  assert.equal(insertionIndex(others, 250), 2);
  assert.equal(insertionIndex(others, 500), 3);
  assert.equal(insertionIndex([], 100), 0);
});

test("按插入下标重排：开头 / 中间 / 末尾", () => {
  const paths = ["/a", "/b", "/c", "/d"];
  assert.deepEqual(movePath(paths, "/a", 0), ["/a", "/b", "/c", "/d"]);
  assert.deepEqual(movePath(paths, "/a", 2), ["/b", "/c", "/a", "/d"]);
  assert.deepEqual(movePath(paths, "/a", 3), ["/b", "/c", "/d", "/a"]);
  assert.deepEqual(movePath(paths, "/d", 0), ["/d", "/a", "/b", "/c"]);
  assert.deepEqual(movePath(paths, "/c", 1), ["/a", "/c", "/b", "/d"]);
});

test("越界下标夹紧，未知路径保持原顺序", () => {
  assert.deepEqual(movePath(["/a", "/b"], "/a", -5), ["/a", "/b"]);
  assert.deepEqual(movePath(["/a", "/b"], "/a", 99), ["/b", "/a"]);
  assert.deepEqual(movePath(["/a", "/b"], "/x", 1), ["/a", "/b"]);
  assert.deepEqual(movePath([], "/a", 0), []);
});

test("跨组拖拽把页签插入目标组顺序", () => {
  assert.deepEqual(insertPath(["/a", "/b"], "/x", 0), ["/x", "/a", "/b"]);
  assert.deepEqual(insertPath(["/a", "/b"], "/x", 1), ["/a", "/x", "/b"]);
  assert.deepEqual(insertPath(["/a", "/b"], "/x", 2), ["/a", "/b", "/x"]);
  assert.deepEqual(insertPath(["/a", "/b"], "/x", 99), ["/a", "/b", "/x"]);
  assert.deepEqual(insertPath(["/a", "/b"], "/x", -1), ["/x", "/a", "/b"]);
  assert.deepEqual(insertPath(["/a", "/b"], "/a", 1), ["/b", "/a"]);
  assert.deepEqual(insertPath([], "/x", 3), ["/x"]);
});

test("分组命中：矩形内命中，间隙与两侧取水平最近的分组", () => {
  const spans = [{ left: 0, right: 100 }, { left: 106, right: 206 }, { left: 212, right: 312 }];
  assert.equal(groupIndexAt(spans, 50), 0);
  assert.equal(groupIndexAt(spans, 100), 0);
  assert.equal(groupIndexAt(spans, 106), 1);
  assert.equal(groupIndexAt(spans, 150), 1);
  assert.equal(groupIndexAt(spans, 103), 0, "间隙里靠近左组时保持左组");
  assert.equal(groupIndexAt(spans, 104), 1, "间隙里靠近右组时切换到右组");
  assert.equal(groupIndexAt(spans, 209), 1);
  assert.equal(groupIndexAt(spans, 210), 2);
  assert.equal(groupIndexAt(spans, 500), 2);
  assert.equal(groupIndexAt(spans, -20), 0);
  assert.equal(groupIndexAt([], 10), -1);
});

test("按过滤条件替换子集：只改匹配项的槽位", () => {
  const items = ["a1", "b1", "a2", "b2", "a3"];
  assert.deepEqual(replaceFiltered(items, ["a3", "a1", "a2"], (item) => item.startsWith("a")), ["a3", "b1", "a1", "b2", "a2"]);
  assert.deepEqual(replaceFiltered(items, ["x"], (item) => item.startsWith("a")), items, "数量不匹配保持原样");
  assert.deepEqual(replaceFiltered(items, [], () => false), items);
});
