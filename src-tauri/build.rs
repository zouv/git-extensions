use std::env;
use std::path::{Path, PathBuf};
use std::process::Command;

fn main() {
    tauri_build::build();
    println!("cargo:rerun-if-changed=shell-ext/Cargo.toml");
    println!("cargo:rerun-if-changed=shell-ext/src/lib.rs");
    println!("cargo:rerun-if-changed=shell-shared/menu.rs");

    // Windows Shell 扩展 DLL 与主程序共享 shell-shared/menu.rs；构建主程序时
    // 以独立 manifest 编译（无外部依赖），嵌入主程序后在启用菜单时释放到
    // %LOCALAPPDATA%，安装版 / 便携版 / 开发版使用同一份产物。
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let out_dir = PathBuf::from(env::var("OUT_DIR").unwrap());
    let shell_dir = manifest_dir.join("shell-ext");
    let target_dir = out_dir.join("shell-ext-target");
    let cargo = env::var("CARGO").unwrap_or_else(|_| "cargo".to_owned());
    let status = Command::new(cargo)
        .arg("build")
        .arg("--release")
        .arg("--manifest-path")
        .arg(shell_dir.join("Cargo.toml"))
        .arg("--target-dir")
        .arg(&target_dir)
        .status()
        .expect("failed to run cargo build for shell extension");
    assert!(status.success(), "shell extension DLL build failed");
    let dll = target_dir.join("release").join("git_extensions_shell.dll");
    assert!(dll.is_file(), "shell extension DLL not found at {}", dll.display());
    std::fs::copy(&dll, out_dir.join("git_extensions_shell.dll"))
        .expect("failed to copy shell extension DLL into OUT_DIR");
    let _ = Path::new(&dll);
}
