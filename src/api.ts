import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { runRepoWrite } from "./repoOperations";
import type {
  AheadBehind,
  BlameLine,
  BranchInfo,
  CommitDetail,
  ContainedInfo,
  FileDiff,
  FileLogEntry,
  LogBatch,
  RepoInfo,
  RepoPathStatus,
  StashInfo,
  StatusSnapshot,
  SubmoduleInfo,
  WorktreeInfo,
  TagInfo,
  CompareResult,
  OperationState,
  ConflictFile,
  RebasePlan,
  PushInfo,
  UnpushedCommits,
  ResetMode, ResetPreview, ResetResult, RecoveryEntry,
  ExplorerIntegrationInfo, LaunchRequest, PatchPreview, ExplorerMenuItem, ExplorerAction,
  WindowBootstrap, ExplorerTarget, ScopedHistoryEntry, CommandOutput,
  RemoteInfo, CommandLogEntry, GrepMatch, MergeMode, PullMode, CloneProgress, CloneOptions, RemoteProgress,
  RepoStatusSummary, RepoChanged, WatchSync,
  Statistics,
  PatchFileInfo, PatchApplyState, FileContent, EditableFile, FileWriteResult,
  BranchDeleteStatus,
  RepoFileTarget, GitMaintenanceAction,
} from "./types";

// 只合并仍在途的同参数读取，不缓存工作区结果。
const pendingReads = new Map<string, Promise<unknown>>();
function invoke<T>(command: string, args: Record<string, unknown>): Promise<T> {
  const key = JSON.stringify([command, args]);
  const pending = pendingReads.get(key);
  if (pending) return pending as Promise<T>;
  const request = tauriInvoke<T>(command, args);
  pendingReads.set(key, request);
  const release = () => { if (pendingReads.get(key) === request) pendingReads.delete(key); };
  void request.then(release, release);
  return request;
}

function writeInvoke<T>(command: string, args: { path: string; [key: string]: unknown }): Promise<T> {
  // 写操作开始后，之前发起的读取可能读到旧状态；不要让写后的刷新复用在途旧结果。
  for (const key of [...pendingReads.keys()]) {
    try {
      const [, requestArgs] = JSON.parse(key) as [string, { path?: string }];
      if (requestArgs?.path === args.path) pendingReads.delete(key);
    } catch {
      pendingReads.delete(key);
    }
  }
  return runRepoWrite(args.path, command, () => tauriInvoke<T>(command, args));
}

export const api = {
  openRepo: (path: string) => invoke<RepoInfo>("open_repo", { path }),
  checkRepoPaths: (paths: string[]) => invoke<RepoPathStatus[]>("check_repo_paths", { paths }),
  getBranches: (path: string) => invoke<BranchInfo[]>("get_branches", { path }),
  startLog: (path: string, requestId: number, maxCount?: number, revspec?: string | null) =>
    invoke<void>("start_log", { path, requestId, maxCount, revspec }),
  cancelLog: (path: string, requestId: number) => invoke<void>("cancel_log", { path, requestId }),
  reportFrontendState: (state: string) => invoke<void>("report_frontend_state", { state }),
  getCommit: (path: string, oid: string) =>
    invoke<CommitDetail>("get_commit", { path, oid }),
  getCommitDiff: (path: string, oid: string) =>
    invoke<FileDiff[]>("get_commit_diff", { path, oid }),
  getCommitFiles: (path: string, oid: string) => invoke<FileDiff[]>("get_commit_files", { path, oid }),
  getCommitFileDiff: (path: string, oid: string, file: string, oldFile?: string | null, fullContext = false) => invoke<FileDiff[]>("get_commit_file_diff", { path, oid, file, oldFile, fullContext }),
  getWorktreeFileDiff: (path: string, staged: boolean, file: string, oldFile?: string | null, fullContext = false) => invoke<FileDiff[]>("get_worktree_file_diff", { path, staged, file, oldFile, fullContext }),
  getWorktreeDiff: (path: string, staged: boolean) =>
    invoke<FileDiff[]>("get_worktree_diff", { path, staged }),
  getStatus: (path: string) => invoke<StatusSnapshot>("get_status", { path }),
  getRepoStatusSummary: (path: string) => invoke<RepoStatusSummary>("get_repo_status_summary", { path }),
  setRepoWatchers: (paths: string[]) => invoke<WatchSync>("set_repo_watchers", { paths }),
  stageFiles: (path: string, paths: string[]) =>
    writeInvoke<string>("stage_files", { path, paths }),
  unstageFiles: (path: string, paths: string[]) =>
    writeInvoke<string>("unstage_files", { path, paths }),
  commit: (path: string, message: string, amend = false, scope: string | null = null) =>
    writeInvoke<string>("commit", { path, message, amend, scope }),
  commitFixup: (path: string, targetOid: string, squash = false) =>
    writeInvoke<string>("commit_fixup", { path, targetOid, squash }),
  applyDiffPatch: (path: string, patch: string, cached: boolean, reverse: boolean) =>
    writeInvoke<string>("apply_diff_patch", { path, patch, cached, reverse }),
  createBranch: (path: string, name: string, startPoint?: string, checkout = false, orphan = false) =>
    writeInvoke<string>("create_branch", { path, name, startPoint, checkout, orphan }),
  checkoutBranch: (path: string, name: string, strategy = "default") =>
    writeInvoke<string>("checkout_branch", { path, name, strategy }),
  checkoutRemoteBranch: (path: string, remoteBranch: string, localName?: string, strategy = "default") =>
    writeInvoke<string>("checkout_remote_branch", { path, remoteBranch, localName, strategy }),
  renameBranch: (path: string, oldName: string, newName: string) =>
    writeInvoke<string>("rename_branch", { path, oldName, newName }),
  deleteBranch: (path: string, name: string, force: boolean) =>
    writeInvoke<string>("delete_branch", { path, name, force }),
  deleteBranches: (path: string, names: string[], force = false) =>
    writeInvoke<string>("delete_branches", { path, names, force }),
  getBranchDeleteStatus: (path: string, names: string[]) =>
    invoke<BranchDeleteStatus[]>("get_branch_delete_status", { path, names }),
  deleteRemoteBranch: (path: string, remoteBranch: string) =>
    writeInvoke<string>("delete_remote_branch", { path, remoteBranch }),
  mergeBranch: (path: string, target: string, mode: MergeMode = "default", message?: string) =>
    writeInvoke<string>("merge_branch", { path, target, mode, message }),
  remoteList: (path: string) => invoke<RemoteInfo[]>("remote_list", { path }),
  remoteAdd: (path: string, name: string, url: string) =>
    writeInvoke<string>("remote_add", { path, name, url }),
  remoteSetUrl: (path: string, name: string, url: string, push = false) =>
    writeInvoke<string>("remote_set_url", { path, name, url, push }),
  remoteRename: (path: string, oldName: string, newName: string) =>
    writeInvoke<string>("remote_rename", { path, oldName, newName }),
  remoteRemove: (path: string, name: string) =>
    writeInvoke<string>("remote_remove", { path, name }),
  setBranchUpstream: (path: string, branch: string, remote: string, remoteBranch?: string | null) =>
    writeInvoke<string>("set_branch_upstream", { path, branch, remote, remoteBranch }),
  getMergedBranches: (path: string) => invoke<string[]>("get_merged_branches", { path }),
  getAheadBehind: (path: string) => invoke<AheadBehind | null>("get_ahead_behind", { path }),
  fetch: (path: string, remote?: string, prune = false) =>
    writeInvoke<string>("fetch", { path, remote, prune }),
  fetchWithProgress: (path: string, options: { remote?: string; prune?: boolean; force?: boolean; noTags?: boolean }, operationId: string) =>
    writeInvoke<string>("fetch_with_progress", { path, remote: options.remote, prune: options.prune ?? false, force: options.force ?? false, noTags: options.noTags ?? false, operationId }),
  pull: (path: string, mode: PullMode = "default", autostash = false, remote?: string, branch?: string, fetchOnly = false, prune = false, tagsMode: "auto" | "all" | "none" = "auto") =>
    writeInvoke<string>("pull", { path, mode, autostash, remote, branch, fetchOnly, prune, tagsMode }),
  pullWithProgress: (path: string, mode: PullMode, autostash: boolean, remote: string | undefined, branch: string | undefined, prune: boolean, tagsMode: "auto" | "all" | "none", operationId: string, fetchOnly = false) =>
    writeInvoke<string>("pull_with_progress", { path, mode, autostash, remote, branch, fetchOnly, prune, tagsMode, operationId }),
  pullWithOutput: (path: string) => writeInvoke<CommandOutput>("pull_with_output", { path }),
  getPushInfo: (path: string) => invoke<PushInfo>("get_push_info", { path }),
  getUnpushedCommits: (path: string, remote?: string | null, branch?: string | null) =>
    invoke<UnpushedCommits>("get_unpushed_commits", { path, remote: remote ?? null, branch: branch ?? null }),
  push: (
    path: string,
    remote?: string,
    branch?: string,
    preview?: PushInfo,
    forceWithLease = false,
    pushTags = false,
    force = false,
    recurseSubmodules = false,
  ) =>
    writeInvoke<string>("push", {
      path,
      remote,
      branch,
      expectedHead: preview?.headOid,
      expectedBranch: preview?.branchRef,
      forceWithLease,
      pushTags,
      force,
      recurseSubmodules,
    }),
  pushWithProgress: (
    path: string,
    remote: string | undefined,
    branch: string | undefined,
    preview: PushInfo | undefined,
    forceWithLease: boolean,
    pushTags: boolean,
    force: boolean,
    recurseSubmodules: boolean,
    noVerify: boolean,
    operationId: string,
  ) =>
    writeInvoke<string>("push_with_progress", {
      path,
      remote,
      branch,
      expectedHead: preview?.headOid,
      expectedBranch: preview?.branchRef,
      forceWithLease,
      pushTags,
      force,
      recurseSubmodules,
      noVerify,
      operationId,
    }),
  stashList: (path: string) => invoke<StashInfo[]>("stash_list", { path }),
  stashPush: (path: string, message: string, includeUntracked: boolean, keepIndex = false, paths: string[] = []) =>
    writeInvoke<string>("stash_push", { path, message, includeUntracked, keepIndex, paths }),
  stashApply: (path: string, name: string, pop: boolean, expectedOid?: string) =>
    writeInvoke<string>("stash_apply", { path, name, pop, expectedOid }),
  stashDrop: (path: string, name: string, expectedOid?: string) => writeInvoke<string>("stash_drop", { path, name, expectedOid }),
  cherryPick: (path: string, oid: string) => writeInvoke<string>("cherry_pick", { path, oid }),
  revert: (path: string, oid: string) => writeInvoke<string>("revert", { path, oid }),
  rebase: (path: string, onto: string) => writeInvoke<string>("rebase", { path, onto }),
  getContainedIn: (path: string, oid: string) =>
    invoke<ContainedInfo>("get_contained_in", { path, oid }),
  getStatistics: (path: string, revspec?: string | null, author?: string | null) =>
    invoke<Statistics>("get_statistics", { path, revspec: revspec ?? null, author: author ?? null }),
  tagList: (path: string) => invoke<TagInfo[]>("tag_list", { path }),
  createTag: (path: string, name: string, oid?: string, message?: string) =>
    writeInvoke<string>("create_tag", { path, name, oid, message }),
  deleteTag: (path: string, name: string) => writeInvoke<string>("delete_tag", { path, name }),
  submoduleList: (path: string) => invoke<SubmoduleInfo[]>("submodule_list", { path }),
  submoduleUpdate: (path: string) => writeInvoke<string>("submodule_update", { path }),
  submoduleSync: (path: string) => writeInvoke<string>("submodule_sync", { path }),
  gitMaintenance: (path: string, action: GitMaintenanceAction) =>
    writeInvoke<string>("git_maintenance", { path, action }),
  worktreeList: (path: string) => invoke<WorktreeInfo[]>("worktree_list", { path }),
  worktreeAdd: (
    path: string,
    worktreePath: string,
    branch?: string,
    newBranch = false,
    startPoint?: string,
  ) => writeInvoke<string>("worktree_add", { path, worktreePath, branch, newBranch, startPoint }),
  worktreeRemove: (path: string, name: string, force = false) =>
    writeInvoke<string>("worktree_remove", { path, name, force }),
  worktreeLock: (path: string, name: string, lock: boolean) =>
    writeInvoke<string>("worktree_lock", { path, name, lock }),
  worktreePrune: (path: string) => writeInvoke<string>("worktree_prune", { path }),
  ignoreFile: (path: string, pattern: string) =>
    writeInvoke<string>("ignore_file", { path, pattern }),
  ignoreFileAt: (path: string, directory: string | null, pattern: string) =>
    writeInvoke<string>("ignore_file_at", { path, directory, pattern }),
  getCommandLog: (path?: string) => invoke<CommandLogEntry[]>("get_command_log", { path }),
  clearCommandLog: () => invoke<void>("clear_command_log", {}),
  searchCommits: (
    path: string,
    query?: string,
    author?: string,
    file?: string,
    allRefs = false,
    maxCount = 200,
  ) => invoke<ScopedHistoryEntry[]>("search_commits", { path, query, author, file, allRefs, maxCount }),
  gitGrep: (
    path: string,
    pattern: string,
    revision?: string,
    ignoreCase = true,
    maxCount = 500,
  ) => invoke<GrepMatch[]>("git_grep", { path, pattern, revision, ignoreCase, maxCount }),
  bisectStart: (path: string, badRev?: string, goodRev?: string) =>
    writeInvoke<string>("bisect_start", { path, badRev, goodRev }),
  bisectMark: (path: string, verdict: "good" | "bad" | "skip", target?: string) =>
    writeInvoke<string>("bisect_mark", { path, verdict, target }),
  bisectReset: (path: string) => writeInvoke<string>("bisect_reset", { path }),
  formatPatch: (path: string, oid: string, outputPath: string) =>
    invoke<string>("format_patch", { path, oid, outputPath }),
  archiveCommit: (path: string, oid: string, outputPath: string, format?: string) =>
    invoke<string>("archive_commit", { path, oid, outputPath, format }),
  blameFile: (path: string, file: string, oid?: string) =>
    invoke<BlameLine[]>("blame_file", { path, file, oid }),
  fileLog: (path: string, file: string, maxCount?: number) =>
    invoke<FileLogEntry[]>("file_log", { path, file, maxCount }),
  getCompareFiles: (path: string, base: string, target: string) => invoke<CompareResult>("get_compare_files", { path, base, target }),
  getCompareFileDiff: (path: string, base: string, target: string, file: string, oldFile?: string | null, fullContext = false) => invoke<FileDiff[]>("get_compare_file_diff", { path, base, target, file, oldFile, fullContext }),
  getCompareDiff: (path: string, base: string, target: string) =>
    invoke<CompareResult>("get_compare_diff", { path, base, target }),
  getOperationState: (path: string) => invoke<OperationState>("get_operation_state", { path }),
  getConflictFile: (path: string, file: string) => invoke<ConflictFile>("get_conflict_file", { path, file }),
  saveResolvedFile: (path: string, file: string, content: string, resolveAsDeletion = false, expected?: ConflictFile) =>
    writeInvoke<OperationState>("save_resolved_file", { path, file, content, resolveAsDeletion, expected }),
  continueOperation: (path: string) => writeInvoke<string>("continue_operation", { path }),
  skipOperation: (path: string, expected: OperationState) => writeInvoke<string>("skip_operation", { path, expected }),
  abortOperation: (path: string) => writeInvoke<string>("abort_operation", { path }),
  discardFiles: (path: string, paths: string[]) => writeInvoke<string>("discard_files", { path, paths }),
  resetChanges: (path: string, paths: string[], deleteNew = false) =>
    writeInvoke<string>("reset_changes", { path, paths, deleteNew }),
  deleteUntrackedFiles: (path: string, paths: string[]) => writeInvoke<string>("delete_untracked_files", { path, paths }),
  renamePath: (path: string, relative: string, newName: string) =>
    writeInvoke<string>("rename_path", { path, relative, newName }),
  openPath: (path: string, file: string) => invoke<void>("open_path", { path, file }),
  revealPath: (path: string, file?: string) => invoke<void>("reveal_path", { path, file }),
  editRepoFile: (path: string, target: RepoFileTarget) =>
    writeInvoke<void>("edit_repo_file", { path, target }),
  getResetPreview: (path: string, target: string, mode: ResetMode) => invoke<ResetPreview>("get_reset_preview", { path, target, mode }),
  reset: (path: string, preview: ResetPreview) => writeInvoke<ResetResult>("reset", { path, preview }),
  getRecoveryEntries: (path: string) => invoke<RecoveryEntry[]>("get_recovery_entries", { path }),
  prepareInteractiveRebase: (path: string, oid: string) =>
    invoke<RebasePlan>("prepare_interactive_rebase", { path, oid }),
  startInteractiveRebase: (path: string, plan: RebasePlan) =>
    writeInvoke<string>("start_interactive_rebase", { path, plan }),
  getWindowBootstrap: () => invoke<WindowBootstrap>("get_window_bootstrap", {}),
  takePendingLaunches: () => invoke<LaunchRequest[]>("take_pending_launches", {}),
  showCurrentWindow: () => invoke<void>("show_current_window", {}),
  focusMainWindow: () => invoke<void>("focus_main_window", {}),
  openRepositoryInMain: (path: string) => invoke<void>("open_repository_in_main", { path }),
  resolveExplorerTarget: (path: string) => invoke<ExplorerTarget>("resolve_explorer_target", { path }),
  resolveIgnoreTarget: (path: string) => invoke<ExplorerTarget>("resolve_ignore_target", { path }),
  scopedHistory: (path: string, file: string | null, follow: boolean, maxCount = 500) =>
    invoke<ScopedHistoryEntry[]>("scoped_history", { path, file, follow, maxCount }),
  getExplorerIntegrationInfo: () => invoke<ExplorerIntegrationInfo>("get_explorer_integration_info", {}),
  getExplorerActionIcon: (action: ExplorerAction) =>
    invoke<string | null>("get_explorer_action_icon", { action }),
  setExplorerContextMenuEnabled: (enabled: boolean, items: ExplorerMenuItem[], alwaysShowAllCommands: boolean) =>
    invoke<void>("set_explorer_context_menu_enabled", { enabled, items, alwaysShowAllCommands }),
  cloneRepository: (path: string, url: string, options: CloneOptions) =>
    writeInvoke<string>("clone_repository", { path, url, options }),
  cloneRepositoryWithProgress: (path: string, url: string, options: CloneOptions, operationId: string) =>
    writeInvoke<string>("clone_repository_with_progress", { path, url, options, operationId }),
  listRemoteBranches: (url: string) =>
    invoke<string[]>("list_remote_branches", { url }),
  createRepository: (path: string, bare = false) => writeInvoke<string>("create_repository", { path, bare }),
  previewAddFiles: (path: string, filter: string, force = false) =>
    invoke<CommandOutput>("preview_add_files", { path, filter, force }),
  addFiles: (path: string, filter: string, force = false) =>
    writeInvoke<CommandOutput>("add_files", { path, filter, force }),
  resolveRevision: (path: string, revision: string) => invoke<string>("resolve_revision", { path, revision }),
  checkoutRevision: (path: string, oid: string, force = false) => writeInvoke<string>("checkout_revision", { path, oid, force }),
  openDifftool: (path: string, file: string, staged: boolean) => invoke<string>("open_difftool", { path, file, staged }),
  getFileContent: (path: string, file: string, oid?: string) => invoke<FileContent>("get_file_content", { path, file, oid }),
  readWorktreeFile: (path: string, file: string) => invoke<EditableFile>("read_worktree_file", { path, file }),
  readIndexFile: (path: string, file: string) => invoke<FileContent>("read_index_file", { path, file }),
  saveWorktreeFile: (path: string, file: string, content: string, expectedFingerprint?: string) =>
    writeInvoke<FileWriteResult>("save_worktree_file", { path, file, content, expectedFingerprint: expectedFingerprint ?? null }),
  listTrackedFiles: (path: string) => invoke<string[]>("list_tracked_files", { path }),
  listHeadFiles: (path: string) => invoke<string[]>("list_head_files", { path }),
  previewPatch: (path: string, patchPath: string) => invoke<PatchPreview>("preview_patch", { path, patchPath }),
  applyPatch: (path: string, patchPath: string, expectedPatchOid: string) =>
    writeInvoke<string>("apply_patch", { path, patchPath, expectedPatchOid }),
  listPatchDirectory: (path: string, directory: string) =>
    invoke<PatchFileInfo[]>("list_patch_directory", { path, directory }),
  applyPatchFile: (path: string, patchPath: string, ignoreWhitespace = false, signOff = false) =>
    writeInvoke<CommandOutput>("apply_patch_file", { path, patchPath, ignoreWhitespace, signOff }),
  applyPatchDirectory: (path: string, directory: string, ignoreWhitespace = false, signOff = false) =>
    writeInvoke<CommandOutput>("apply_patch_directory", { path, directory, ignoreWhitespace, signOff }),
  getPatchApplyState: (path: string) => invoke<PatchApplyState>("get_patch_apply_state", { path }),
  continuePatch: (path: string) => writeInvoke<CommandOutput>("continue_patch", { path }),
  skipPatch: (path: string) => writeInvoke<CommandOutput>("skip_patch", { path }),
  abortPatch: (path: string) => writeInvoke<CommandOutput>("abort_patch", { path }),
};

let logRequestId = 0;
export function nextLogRequestId(): number {
  logRequestId += 1;
  return logRequestId;
}

/** 订阅日志流；回调内按 requestId 过滤过期批次。 */
export function onLogBatch(handler: (batch: LogBatch) => void) {
  return listen<LogBatch>("log-batch", (event) => handler(event.payload));
}

/** 订阅克隆进度；回调内按 operationId 过滤其它窗口的克隆。 */
export function onCloneProgress(handler: (progress: CloneProgress) => void) {
  return listen<CloneProgress>("clone-progress", (event) => handler(event.payload));
}

/** 订阅 Fetch / Pull / Push 进度；调用方按 operationId 过滤其它窗口 / 仓库的操作。 */
export function onRemoteProgress(handler: (progress: RemoteProgress) => void) {
  return listen<RemoteProgress>("remote-progress", (event) => handler(event.payload));
}

/** 订阅后端文件监听事件；只监听当前可见页签的仓库。 */
export function onRepoChanged(handler: (event: RepoChanged) => void) {
  return listen<RepoChanged>("repo-changed", (event) => handler(event.payload));
}

export function formatDate(seconds: number): string {
  const d = new Date(seconds * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** View 菜单「显示相对时间」：以本地当前时间为基准，粗略到分钟 / 小时 / 天。 */
export function formatRelativeDate(seconds: number, now = Date.now()): string {
  const delta = Math.max(0, Math.floor(now / 1000) - seconds);
  if (delta < 60) return "刚刚";
  const minutes = Math.floor(delta / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} 个月前`;
  return `${Math.floor(months / 12)} 年前`;
}
