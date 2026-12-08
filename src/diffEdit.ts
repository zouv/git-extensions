import type { HunkInfo, ParsedPatch, PatchLine } from "./viewState";

/** 可编辑文本按行保存；`trailingNewline` 单独记录，空文件与「仅一个换行」才能区分。 */
export interface EditableTextModel {
  lines: string[];
  trailingNewline: boolean;
}

export function normalizeEol(content: string): string {
  return content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

export function parseEditableText(content: string): EditableTextModel {
  const text = normalizeEol(content);
  if (text === "") return { lines: [], trailingNewline: false };
  const parts = text.split("\n");
  const trailingNewline = parts[parts.length - 1] === "";
  if (trailingNewline) parts.pop();
  return { lines: parts, trailingNewline };
}

export function serializeEditableText(model: EditableTextModel): string {
  return model.lines.join("\n") + (model.trailingNewline ? "\n" : "");
}

export interface DiffOp {
  kind: "ctx" | "add" | "del";
  /** 当前操作在旧序列中的下标。 */
  oldIndex: number;
  /** 当前操作在新序列中的下标。 */
  newIndex: number;
}

/**
 * 行级差异（耐心算法）：先去掉公共前后缀，再用「两侧都唯一」的行做锚点递归。
 * 编辑时本地重算，只用于显示；保存后仍以 Git 返回的 patch 为准。
 */
export function diffLines(oldLines: readonly string[], newLines: readonly string[]): DiffOp[] {
  const ops: DiffOp[] = [];
  diffRange(oldLines, 0, oldLines.length, newLines, 0, newLines.length, ops);
  return ops;
}

function diffRange(
  a: readonly string[],
  a0: number,
  a1: number,
  b: readonly string[],
  b0: number,
  b1: number,
  out: DiffOp[],
): void {
  while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) {
    out.push({ kind: "ctx", oldIndex: a0, newIndex: b0 });
    a0 += 1;
    b0 += 1;
  }
  let suffix = 0;
  while (a1 - suffix > a0 && b1 - suffix > b0 && a[a1 - 1 - suffix] === b[b1 - 1 - suffix]) suffix += 1;
  const aEnd = a1 - suffix;
  const bEnd = b1 - suffix;
  if (a0 >= aEnd) {
    for (let index = b0; index < bEnd; index += 1) out.push({ kind: "add", oldIndex: a0, newIndex: index });
  } else if (b0 >= bEnd) {
    for (let index = a0; index < aEnd; index += 1) out.push({ kind: "del", oldIndex: index, newIndex: b0 });
  } else {
    const anchors = patienceAnchors(a, a0, aEnd, b, b0, bEnd);
    if (anchors.length === 0) {
      for (let index = a0; index < aEnd; index += 1) out.push({ kind: "del", oldIndex: index, newIndex: b0 });
      for (let index = b0; index < bEnd; index += 1) out.push({ kind: "add", oldIndex: aEnd, newIndex: index });
    } else {
      let oldCursor = a0;
      let newCursor = b0;
      for (const [oldIndex, newIndex] of anchors) {
        diffRange(a, oldCursor, oldIndex, b, newCursor, newIndex, out);
        out.push({ kind: "ctx", oldIndex, newIndex });
        oldCursor = oldIndex + 1;
        newCursor = newIndex + 1;
      }
      diffRange(a, oldCursor, aEnd, b, newCursor, bEnd, out);
    }
  }
  for (let index = 0; index < suffix; index += 1) {
    out.push({ kind: "ctx", oldIndex: aEnd + index, newIndex: bEnd + index });
  }
}

/** 两侧各只出现一次的公共行，按出现顺序取最长递增子序列作为锚点。 */
function patienceAnchors(
  a: readonly string[],
  a0: number,
  a1: number,
  b: readonly string[],
  b0: number,
  b1: number,
): Array<[number, number]> {
  const countA = new Map<string, number>();
  for (let index = a0; index < a1; index += 1) countA.set(a[index], (countA.get(a[index]) ?? 0) + 1);
  const countB = new Map<string, number>();
  const lastB = new Map<string, number>();
  for (let index = b0; index < b1; index += 1) {
    const line = b[index];
    countB.set(line, (countB.get(line) ?? 0) + 1);
    lastB.set(line, index);
  }
  const pairs: Array<[number, number]> = [];
  for (let index = a0; index < a1; index += 1) {
    const line = a[index];
    if (countA.get(line) !== 1 || countB.get(line) !== 1) continue;
    pairs.push([index, lastB.get(line) as number]);
  }
  if (pairs.length === 0) return [];

  const tails: number[] = [];
  const tailAt: number[] = [];
  const previous: number[] = new Array<number>(pairs.length).fill(-1);
  for (let index = 0; index < pairs.length; index += 1) {
    const value = pairs[index][1];
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (tails[mid] < value) low = mid + 1;
      else high = mid;
    }
    previous[index] = low > 0 ? tailAt[low - 1] : -1;
    tails[low] = value;
    tailAt[low] = index;
  }
  let cursor = tailAt[tails.length - 1];
  const anchors: Array<[number, number]> = [];
  while (cursor >= 0) {
    anchors.push(pairs[cursor]);
    cursor = previous[cursor];
  }
  anchors.reverse();
  return anchors;
}

const CONTEXT_LINES = 3;

/** 根据旧 / 新全文生成本地 display patch；结构与 Git unified diff 足够接近，供 DiffView 渲染。 */
export function buildEditablePatch(path: string, oldText: string, newText: string, fullContext = false): ParsedPatch {
  const oldModel = parseEditableText(oldText);
  const newModel = parseEditableText(newText);
  const ops = diffLines(oldModel.lines, newModel.lines);
  const changed = ops.reduce<number[]>((indexes, op, index) => {
    if (op.kind !== "ctx") indexes.push(index);
    return indexes;
  }, []);
  if (changed.length === 0) return { lines: [], hunks: [] };

  const lines: PatchLine[] = [];
  const hunks: HunkInfo[] = [];
  const push = (line: Omit<PatchLine, "sourceIndex">) => lines.push({ ...line, sourceIndex: lines.length });
  push({ kind: "meta", text: `diff --git a/${path} b/${path}`, content: `diff --git a/${path} b/${path}`, hunkIndex: null, oldLine: null, newLine: null });
  push({ kind: "meta", text: `--- a/${path}`, content: `--- a/${path}`, hunkIndex: null, oldLine: null, newLine: null });
  push({ kind: "meta", text: `+++ b/${path}`, content: `+++ b/${path}`, hunkIndex: null, oldLine: null, newLine: null });

  const context = fullContext ? Math.max(oldModel.lines.length, newModel.lines.length) : CONTEXT_LINES;
  const ranges: Array<[number, number]> = [];
  let start = Math.max(0, changed[0] - context);
  let end = Math.min(ops.length, changed[0] + context + 1);
  for (const index of changed.slice(1)) {
    const nextStart = Math.max(0, index - context);
    const nextEnd = Math.min(ops.length, index + context + 1);
    if (nextStart <= end) end = Math.max(end, nextEnd);
    else {
      ranges.push([start, end]);
      start = nextStart;
      end = nextEnd;
    }
  }
  ranges.push([start, end]);

  for (const [rangeStart, rangeEnd] of ranges) {
    const slice = ops.slice(rangeStart, rangeEnd);
    const oldCount = slice.filter((op) => op.kind !== "add").length;
    const newCount = slice.filter((op) => op.kind !== "del").length;
    const firstOld = slice.find((op) => op.kind !== "add");
    const firstNew = slice.find((op) => op.kind !== "del");
    // 纯插入 / 纯删除时 Git 的起始行取插入点本身（如 @@ -0,0 +1,3 @@），而不是下一行。
    const oldStart = firstOld ? firstOld.oldIndex + 1 : slice[0].oldIndex;
    const newStart = firstNew ? firstNew.newIndex + 1 : slice[0].newIndex;
    const header = `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`;
    const hunkIndex = hunks.length;
    hunks.push({ index: hunkIndex, row: lines.length, header, oldStart, newStart });
    push({ kind: "hunk", text: header, content: header, hunkIndex, oldLine: null, newLine: null });
    for (const op of slice) {
      if (op.kind === "add") {
        const text = `+${newModel.lines[op.newIndex] ?? ""}`;
        push({ kind: "add", text, content: text.slice(1), hunkIndex, oldLine: null, newLine: op.newIndex + 1, newIndex: op.newIndex });
      } else if (op.kind === "del") {
        const text = `-${oldModel.lines[op.oldIndex] ?? ""}`;
        push({ kind: "del", text, content: text.slice(1), hunkIndex, oldLine: op.oldIndex + 1, newLine: null });
      } else {
        const text = ` ${newModel.lines[op.newIndex] ?? ""}`;
        push({ kind: "ctx", text, content: text.slice(1), hunkIndex, oldLine: op.oldIndex + 1, newLine: op.newIndex + 1, newIndex: op.newIndex });
      }
    }
  }
  return { lines, hunks };
}
