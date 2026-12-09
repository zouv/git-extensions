import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const commitInfo = await readFile(new URL("../src/components/CommitInfo.tsx", import.meta.url), "utf8");
const historyWindow = await readFile(new URL("../src/explorer/HistoryWindow.tsx", import.meta.url), "utf8");
const historyRefsSource = await readFile(new URL("../src/historyRefs.ts", import.meta.url), "utf8");
const styles = await readFile(new URL("../src/styles.css", import.meta.url), "utf8");
const historyRefsUrl = "data:text/javascript;base64," + Buffer.from(ts.transpileModule(historyRefsSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText).toString("base64");
const { buildHistoryRefs } = await import(historyRefsUrl);

test("提交详情只折叠正文，主题与元数据常驻", () => {
  assert.match(commitInfo, /className="commit-summary"/);
  assert.match(commitInfo, /aria-expanded=\{expanded\}/);
  assert.match(commitInfo, /const \{ subject, body \} = messageParts\(commit\.message\)/);
  // 主题按钮先于元数据渲染；元数据不在展开条件内。
  assert.ok(commitInfo.indexOf("commit-summary") < commitInfo.indexOf("commit-meta"));
  assert.match(commitInfo, /\{expanded && body && <pre className="commit-message-body">/);
  assert.match(commitInfo, /<div className="commit-meta">/);
  assert.doesNotMatch(commitInfo, /commit-detail/);
  assert.match(commitInfo, /className="commit-summary static"/);
  assert.match(styles, /\.commit-summary \{/);
  assert.match(styles, /\.commit-message-body \{/);
  // 展开后的正文完整铺开，不再限制高度或出现内层滚动条。
  const messageBodyRule = styles.match(/\.commit-message-body \{[^}]*\}/)?.[0] ?? "";
  assert.doesNotMatch(messageBodyRule, /max-height|overflow:\s*auto/);
  assert.doesNotMatch(commitInfo, /className="commit-message"/);
});

test("View history 提交图显示当前分支与 upstream 所在提交", () => {
  assert.match(historyWindow, /buildHistoryRefs\(branches, pushInfo/);
  assert.match(historyWindow, /refs: refsByOid\.get\(entry\.oid\) \?\? \[\]/);
  assert.match(historyRefsSource, /kind: "head"/);
  assert.match(historyRefsSource, /kind: "remote"/);
  // 分支 / 远程提交不在当前过滤范围时，工具栏仍给出名称与短 SHA。
  assert.match(historyWindow, /history-ref-note/);
  assert.match(historyWindow, /（范围外）/);
});

test("buildHistoryRefs 挂接当前分支与 upstream，未配置时回退同名远程分支", () => {
  const branches = [
    { name: "main", isHead: true, isRemote: false, oid: "aaaa" },
    { name: "feature", isHead: false, isRemote: false, oid: "bbbb" },
    { name: "origin/main", isHead: false, isRemote: true, oid: "cccc" },
    { name: "origin/feature", isHead: false, isRemote: true, oid: "dddd" },
  ];
  const pushInfo = {
    branch: "main", branchRef: "refs/heads/main", headOid: "aaaa",
    hasUpstream: true, upstream: "origin/main", remotes: ["origin"],
  };
  const refs = buildHistoryRefs(branches, pushInfo, { branch: "feature", oid: "bbbb" });
  assert.equal(refs.headBranch, "main");
  assert.equal(refs.headOid, "aaaa");
  assert.deepEqual(refs.byOid.get("aaaa"), [{ name: "main", kind: "head" }]);
  assert.deepEqual(refs.byOid.get("cccc"), [{ name: "origin/main", kind: "remote" }]);

  const noUpstream = buildHistoryRefs(branches, { ...pushInfo, hasUpstream: false, upstream: null }, { branch: "main", oid: "aaaa" });
  assert.deepEqual(noUpstream.byOid.get("aaaa"), [{ name: "main", kind: "head" }]);
  assert.deepEqual(noUpstream.byOid.get("cccc"), [{ name: "origin/main", kind: "remote" }]);

  const noPush = buildHistoryRefs(branches, null, { branch: "feature", oid: "bbbb" });
  assert.equal(noPush.upstreamName, null);
  assert.deepEqual(noPush.byOid.get("bbbb"), [{ name: "feature", kind: "head" }]);
  assert.deepEqual(noPush.byOid.get("dddd"), [{ name: "origin/feature", kind: "remote" }]);
});
