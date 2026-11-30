import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const settings = await readFile(new URL("../src/explorer/RepositorySettingsWindow.tsx", import.meta.url), "utf8");
const dialog = await readFile(new URL("../src/components/RepositorySettingsDialog.tsx", import.meta.url), "utf8");
const workspace = await readFile(new URL("../src/RepoWorkspace.tsx", import.meta.url), "utf8");
const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
const styles = await readFile(new URL("../src/styles.css", import.meta.url), "utf8");
const repoAvatar = await readFile(new URL("../src/components/RepoAvatar.tsx", import.meta.url), "utf8");

test("仓库设置可编辑 origin URL 并调用 remote_set_url", () => {
  assert.match(settings, /const origin = remotes\?\.find\(\(remote\) => remote\.name === "origin"\)/);
  assert.match(settings, /aria-label="Origin URL"/);
  assert.match(settings, /api\.remoteSetUrl\(repoPath, "origin", url, false\)/);
  assert.match(settings, /originUrl\.trim\(\) === origin\.fetchUrl/);
  assert.match(dialog, /onChanged=\{onChanged\}/);
  assert.match(workspace, /<RepositorySettingsDialog[\s\S]{0,200}onChanged=\{refreshAll\}/);
  assert.match(api, /remoteSetUrl:/);
});

test("仓库页签徽标改为圆形，并用底色提亮外框与分组图标区分", () => {
  assert.match(styles, /\.repo-avatar \{[^}]*border-radius: 50%/);
  assert.match(styles, /\.repo-avatar \{[^}]*var\(--repo-avatar-color\)/);
  assert.match(repoAvatar, /"--repo-avatar-color": background/);
  // 分组图标保持圆角方形。
  assert.match(styles, /\.group-avatar \{[^}]*border-radius: 5px/);
});
