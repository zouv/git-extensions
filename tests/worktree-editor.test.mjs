import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const changes = await readFile(new URL("../src/components/ChangesPanel.tsx", import.meta.url), "utf8");
const diffView = await readFile(new URL("../src/components/DiffView.tsx", import.meta.url), "utf8");
const diffEdit = await readFile(new URL("../src/diffEdit.ts", import.meta.url), "utf8");
const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
const cli = await readFile(new URL("../src-tauri/src/git/cli.rs", import.meta.url), "utf8");
const commands = await readFile(new URL("../src-tauri/src/git/commands.rs", import.meta.url), "utf8");
const lib = await readFile(new URL("../src-tauri/src/lib.rs", import.meta.url), "utf8");
const styles = await readFile(new URL("../src/styles.css", import.meta.url), "utf8");

test("提交界面 Diff 直接在差异对比模式下编辑，不再切换独立编辑模式", () => {
  // 旧的独立编辑器组件与预览模式已移除。
  assert.doesNotMatch(changes, /FileEditorPanel|previewMode|setPreviewMode/);
  assert.doesNotMatch(diffView, /onEdit\?:|title="编辑文件（直接修改工作区）"/);
  // 未暂存文件读取工作区内容与暂存区基线，交给 DiffView 原地编辑。
  assert.match(changes, /api\.readWorktreeFile\(repoPath, file\.path\)/);
  assert.match(changes, /api\.readIndexFile\(repoPath, file\.oldPath \?\? file\.path\)/);
  assert.match(changes, /api\.saveWorktreeFile\(repoPath, worktreeFile\.path, content, worktreeFile\.fingerprint\)/);
  assert.match(changes, /editing=\{canEditPreview && worktreeFile \? \{/);
  assert.match(changes, /onSave: \(content\) => void saveWorktreeFile\(content\)/);
  assert.match(changes, /onDirtyChange: setEditorDirty/);
  // DiffView 用 contenteditable 渲染新侧行，并提供保存 / 放弃与撤销重做快捷键。
  assert.match(diffView, /contentEditable/);
  assert.match(diffView, /data-edit-line=\{lineIndex\}/);
  assert.match(diffView, /title="保存到工作区 \(Ctrl\+S\)"/);
  assert.match(diffView, /aria-label="放弃修改"/);
  assert.match(diffView, /key === "z"/);
  assert.match(diffView, /key === "s"/);
  assert.match(styles, /\.diff-text-editable \{/);
});

test("只有未暂存的提交类 Diff 可编辑，已暂存与历史 Diff 只读", async () => {
  // 可编辑条件限定在未暂存侧。
  assert.match(changes, /preview\?\.side === "unstaged" && !!preview\.file/);
  // 历史 / 对比 / 提交内容弹窗均未传 editing，保持只读。
  for (const file of ["CompareView.tsx", "FileHistoryDialog.tsx", "CommitContentDialog.tsx"]) {
    const source = await readFile(new URL(`../src/components/${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /\bediting=/);
  }
  assert.match(diffView, /const editableLine = !!editing && \(line\.kind === "add" \|\| line\.kind === "ctx"\)/);
  assert.match(diffView, /side === "new" && \(line\.kind === "add" \|\| line\.kind === "ctx"\)/);
  // 只读差异区仍可聚焦与选中文本。
  assert.match(diffView, /tabIndex=\{0\} aria-label=\{editing \? "差异编辑区" : "差异内容"\}/);
});

test("本地重算 Diff 用耐心算法，只在结构变化时重建", () => {
  assert.match(diffEdit, /export function diffLines/);
  assert.match(diffEdit, /patienceAnchors/);
  assert.match(diffEdit, /export function buildEditablePatch/);
  assert.match(diffEdit, /newIndex: op\.newIndex/);
  assert.match(diffView, /structuralRev/);
  assert.match(diffView, /buildEditablePatch\(editing\.path, editing\.baseline/);
});

test("工作区编辑后端命令完整注册并校验路径 / 外部修改", () => {
  assert.match(commands, /pub async fn read_worktree_file/);
  assert.match(commands, /pub async fn read_index_file/);
  assert.match(commands, /pub async fn save_worktree_file/);
  assert.match(lib, /git::commands::read_worktree_file,/);
  assert.match(lib, /git::commands::read_index_file,/);
  assert.match(lib, /git::commands::save_worktree_file,/);
  assert.match(cli, /file changed on disk since it was opened/);
  assert.match(cli, /resolve_worktree_path\(&repo, &file\)/);
  assert.match(api, /readWorktreeFile:/);
  assert.match(api, /readIndexFile:/);
  assert.match(api, /saveWorktreeFile:/);
});
