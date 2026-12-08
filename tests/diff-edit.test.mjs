import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../src/diffEdit.ts", import.meta.url), "utf8");
const url = "data:text/javascript;base64," + Buffer.from(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText).toString("base64");
const { parseEditableText, serializeEditableText, diffLines, buildEditablePatch } = await import(url);

test("文本模型区分空文件与仅换行，可无损往返", () => {
  assert.deepEqual(parseEditableText(""), { lines: [], trailingNewline: false });
  assert.deepEqual(parseEditableText("\n"), { lines: [""], trailingNewline: true });
  assert.deepEqual(parseEditableText("a\r\nb\r\n"), { lines: ["a", "b"], trailingNewline: true });
  for (const text of ["", "\n", "a", "a\n", "a\n\n", "a\nb"]) {
    assert.equal(serializeEditableText(parseEditableText(text)), text);
  }
});

test("行级差异：修改 / 插入 / 删除保持行号", () => {
  const ops = diffLines(["a", "b", "c", "d"], ["a", "B", "c", "d", "e"]);
  assert.deepEqual(ops.map((op) => op.kind), ["ctx", "del", "add", "ctx", "ctx", "add"]);
  assert.deepEqual(ops.filter((op) => op.kind === "ctx").map((op) => [op.oldIndex, op.newIndex]), [[0, 0], [2, 2], [3, 3]]);
  const removed = diffLines(["a", "b", "c"], ["a", "c"]);
  assert.deepEqual(removed.map((op) => op.kind), ["ctx", "del", "ctx"]);
});

test("本地 patch：hunk 头、新侧行下标与空差异", () => {
  const patch = buildEditablePatch("src/a.ts", "a\nb\nc\n", "a\nB\nc\n");
  const kinds = patch.lines.map((line) => line.kind);
  assert.deepEqual(kinds, ["meta", "meta", "meta", "hunk", "ctx", "del", "add", "ctx"]);
  assert.equal(patch.hunks.length, 1);
  assert.match(patch.hunks[0].header, /^@@ -1,3 \+1,3 @@/);
  const add = patch.lines.find((line) => line.kind === "add");
  assert.equal(add.newIndex, 1);
  assert.equal(add.newLine, 2);
  assert.equal(serializeEditableText(parseEditableText("a\nb\nc\n")), "a\nb\nc\n");

  const empty = buildEditablePatch("src/a.ts", "same\n", "same\n");
  assert.deepEqual(empty, { lines: [], hunks: [] });
  const added = buildEditablePatch("src/new.ts", "", "x\ny\n");
  assert.ok(added.lines.some((line) => line.kind === "add" && line.newIndex === 1));
});
