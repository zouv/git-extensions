import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const groupsDialog = await readFile(new URL("../src/components/RepoGroupsDialog.tsx", import.meta.url), "utf8");
const directoryDialog = await readFile(new URL("../src/components/RepositoryDirectoryDialog.tsx", import.meta.url), "utf8");

test("组管理器仓库右键使用「设置目录…」并打开目录设置弹窗", () => {
  assert.match(groupsDialog, /label: "设置目录…"/);
  assert.doesNotMatch(groupsDialog, /label: "重新定位目录…"/);
  assert.match(groupsDialog, /RepositoryDirectoryDialog/);
});

test("目录设置弹窗支持手输路径和系统目录选择", () => {
  assert.match(directoryDialog, /pickDirectory\("选择 Git 仓库目录"\)/);
  assert.match(directoryDialog, /placeholder="C:\\path\\to\\project"/);
  assert.match(directoryDialog, /onSubmit\(directory\)/);
});
