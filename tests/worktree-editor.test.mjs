import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const editor = await readFile(new URL("../src/components/FileEditorPanel.tsx", import.meta.url), "utf8");
const changes = await readFile(new URL("../src/components/ChangesPanel.tsx", import.meta.url), "utf8");
const diffView = await readFile(new URL("../src/components/DiffView.tsx", import.meta.url), "utf8");
const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
const cli = await readFile(new URL("../src-tauri/src/git/cli.rs", import.meta.url), "utf8");
const commands = await readFile(new URL("../src-tauri/src/git/commands.rs", import.meta.url), "utf8");
const lib = await readFile(new URL("../src-tauri/src/lib.rs", import.meta.url), "utf8");
const styles = await readFile(new URL("../src/styles.css", import.meta.url), "utf8");

test("提交界面 Diff 面板默认直接进入编辑", () => {
  assert.match(changes, /import FileEditorPanel from "\.\/FileEditorPanel"/);
  assert.match(changes, /const \[previewMode, setPreviewMode\] = useState<"edit" \| "diff">\("edit"\)/);
  assert.match(changes, /setPreviewMode\(preview\.side === "unstaged" \? "edit" : "diff"\)/);
  assert.match(changes, /api\.readWorktreeFile\(repoPath, file\.path\)/);
  assert.match(changes, /api\.readIndexFile\(repoPath, file\.oldPath \?\? file\.path\)/);
  assert.match(changes, /api\.saveWorktreeFile\(repoPath, editor\.path, content, editor\.fingerprint\)/);
  assert.match(changes, /preview\.file\.status !== "deleted"/);
  assert.match(changes, /preview\.file\.status !== "conflicted"/);
  assert.match(changes, /!preview\.file\.isBinary/);
  assert.match(changes, /!preview\.file\.truncated/);
  // 差异视图只是可选切换；编辑是默认视图，且切换视图不卸载编辑器（保留草稿）。
  assert.match(changes, /onEdit=\{canEditPreview \? \(\) => setPreviewMode\("edit"\) : undefined\}/);
  assert.match(changes, /onShowDiff=\{preview\?\.file \? \(\) => setPreviewMode\("diff"\) : undefined\}/);
  assert.match(changes, /display: previewMode === "edit" \|\| !preview\?\.file \? undefined : "none"/);
  assert.match(diffView, /onEdit\?: \(\) => void/);
  assert.match(diffView, /title="编辑文件（直接修改工作区）"/);
});

test("编辑器并排模式仅右侧可编辑并提供撤销 / 重做 / 保存", () => {
  // 左侧基线只读 pre，右侧 textarea 是唯一编辑控件。
  assert.match(editor, /\{mode === "split" && <div className="file-editor-pane">/);
  assert.match(editor, /<pre className="file-editor-baseline">/);
  assert.match(editor, /<textarea/);
  assert.equal((editor.match(/<textarea/g) ?? []).length, 1);
  assert.match(editor, /title="查看差异"/);
  assert.match(editor, /title="撤销 \(Ctrl\+Z\)"/);
  assert.match(editor, /title="重做 \(Ctrl\+Y\)"/);
  assert.match(editor, /key === "s"/);
  assert.match(editor, /draft\.replace\(\/\\n\/g, "\\r\\n"\)/);
  assert.match(styles, /\.file-editor-textarea \{/);
  assert.match(styles, /\.file-editor-baseline \{/);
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
