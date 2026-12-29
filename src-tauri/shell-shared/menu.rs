//! 资源管理器右键菜单的共享描述：主程序（写配置 / 注册表）与 Shell 扩展 DLL
//! 共同编译这一份文件，避免菜单项、分组、默认位置漂移。

pub const SHELL_CLSID: &str = "8F2A5C1E-6D4B-4E3A-9A7C-1B2D3E4F5A6B";

pub struct ShellActionSpec {
    pub id: &'static str,
    pub label: &'static str,
    pub group: u8,
    pub icon: &'static str,
    pub default_placement: &'static str,
}

/// 分组顺序：0 仓库与同步、1 分支与仓库、2 文件与历史、3 设置。
pub const SHELL_ACTIONS: &[ShellActionSpec] = &[
    ShellActionSpec { id: "clone", label: "Clone...", group: 0, icon: "clone.ico", default_placement: "top" },
    ShellActionSpec { id: "commit", label: "Commit...", group: 0, icon: "commit.ico", default_placement: "top" },
    ShellActionSpec { id: "pull", label: "Pull...", group: 0, icon: "pull.ico", default_placement: "cascade" },
    ShellActionSpec { id: "push", label: "Push...", group: 0, icon: "push.ico", default_placement: "cascade" },
    ShellActionSpec { id: "view-stash", label: "View stash", group: 0, icon: "view-stash.ico", default_placement: "cascade" },
    ShellActionSpec { id: "view-changes", label: "View changes", group: 0, icon: "view-changes.ico", default_placement: "cascade" },
    ShellActionSpec { id: "create-repository", label: "Create new repository...", group: 1, icon: "create-repository.ico", default_placement: "top" },
    ShellActionSpec { id: "open-repository", label: "Open repository", group: 1, icon: "open-repository.ico", default_placement: "top" },
    ShellActionSpec { id: "checkout-branch", label: "Checkout branch...", group: 1, icon: "checkout-branch.ico", default_placement: "cascade" },
    ShellActionSpec { id: "checkout-revision", label: "Checkout revision...", group: 1, icon: "checkout-revision.ico", default_placement: "cascade" },
    ShellActionSpec { id: "create-branch", label: "Create branch...", group: 1, icon: "create-branch.ico", default_placement: "cascade" },
    ShellActionSpec { id: "open-with-difftool", label: "Open with difftool", group: 2, icon: "open-with-difftool.ico", default_placement: "cascade" },
    ShellActionSpec { id: "file-history", label: "View history", group: 2, icon: "file-history.ico", default_placement: "cascade" },
    ShellActionSpec { id: "view-files", label: "View files", group: 2, icon: "view-files.ico", default_placement: "cascade" },
    ShellActionSpec { id: "reset-file-changes", label: "Reset file changes...", group: 2, icon: "reset-file-changes.ico", default_placement: "cascade" },
    ShellActionSpec { id: "add-files", label: "Add files...", group: 2, icon: "add-files.ico", default_placement: "cascade" },
    ShellActionSpec { id: "apply-patch", label: "Apply patch...", group: 2, icon: "apply-patch.ico", default_placement: "cascade" },
    ShellActionSpec { id: "rename", label: "Rename...", group: 2, icon: "rename.ico", default_placement: "cascade" },
    ShellActionSpec { id: "ignore", label: "Add to ignore...", group: 2, icon: "ignore.ico", default_placement: "cascade" },
    ShellActionSpec { id: "repository-settings", label: "Repository settings...", group: 3, icon: "repository-settings.ico", default_placement: "cascade" },
    ShellActionSpec { id: "settings", label: "Settings", group: 3, icon: "settings.ico", default_placement: "cascade" },
];

const DIRECTORY_ONLY: &[&str] = &[
    "clone", "create-repository", "commit", "pull", "push", "view-stash",
    "view-changes", "checkout-branch", "checkout-revision", "create-branch",
];
const FILE_ONLY: &[&str] = &["open-with-difftool", "apply-patch"];
const NOT_BACKGROUND: &[&str] = &["rename", "ignore"];

/// 与主程序 `Context::supports` 保持一致。
pub fn shell_action_supported(id: &str, file_context: bool, background: bool) -> bool {
    if FILE_ONLY.contains(&id) {
        return file_context;
    }
    if DIRECTORY_ONLY.contains(&id) {
        return !file_context;
    }
    if NOT_BACKGROUND.contains(&id) {
        return !background;
    }
    true
}

pub fn default_placement(id: &str) -> &'static str {
    SHELL_ACTIONS
        .iter()
        .find(|spec| spec.id == id)
        .map(|spec| spec.default_placement)
        .unwrap_or("hidden")
}
