//! Windows 产物「不依赖外部运行库」的静态契约（2026-12-23）。
//!
//! 背景：Rust 默认动态链接 MSVC CRT ⇒ exe 导入 `VCRUNTIME140.dll`；干净 Windows（没装
//! VC++ 2015-2022 运行库）加载期即以 0xC0000135（`STATUS_DLL_NOT_FOUND`）退出。
//! 2026-12-23 某用户电脑 Electron 版 sidecar 先踩到（`code=3221225781`），Tauri 主程序与
//! resolve-tool 同一 toolchain / 同一默认，故两边都改静态 CRT：
//!   · Tauri 侧（本 workspace）：`webview-app/.cargo/config.toml` 的 `cfg(windows)` rustflags
//!     （cargo 按**工作目录**发现配置；CI 与本地打包的 cwd 都是 webview-app/）；
//!   · Electron sidecar：从 electron-app/ 调 cargo 读不到本目录配置，由
//!     `electron-app/scripts/build-sidecar.mjs` 用 RUSTFLAGS 设同一开关并在构建后复核导入表。
//!
//! 本守卫钉三件事：① workspace 配置在位且真的开了 `+crt-static`；② Electron 侧脚本仍在；
//! ③ 三个会出 Tauri 包的 workflow 不得设置 `RUSTFLAGS`（env 会**覆盖** config 的 target rustflags
//!    ⇒ 静态链接被静默关掉，打包机装过运行库完全无感）。
//!
//! 实测基线（2026-12-23，本机 `cargo build --release`）：
//!   · `target/release/web2app.exe` 导入表已无 `VCRUNTIME140.dll`（仅剩系统 DLL + UWP 自带的
//!     `api-ms-win-crt-*`，Win10+ 内置）；
//!   · `target/release/w2a-proxy.exe` 仅剩系统 DLL（无 VCRUNTIME / 无 api-ms-win-crt）。

/// workspace 的 cargo 配置：cwd = webview-app/ 时对 Windows 目标生效。
const CARGO_CONFIG: &str = include_str!("../../.cargo/config.toml");
/// Electron sidecar 构建脚本（cwd = electron-app/，读不到上面的配置，靠 RUSTFLAGS）。
const BUILD_SIDECAR_MJS: &str = include_str!("../../../electron-app/scripts/build-sidecar.mjs");
const WF_BUILD_CUSTOM: &str = include_str!("../../../.github/workflows/build-custom.yml");
const WF_RELEASE: &str = include_str!("../../../.github/workflows/release.yml");
const WF_CI: &str = include_str!("../../../.github/workflows/ci.yml");

/// TOML / YAML：剥掉 `#` 行内注释（本文件的配置与 workflow 都用 `#` 注释）。
fn strip_hash_comments(src: &str) -> String {
    src.lines()
        .map(|l| l.split('#').next().unwrap_or(""))
        .collect::<Vec<_>>()
        .join("\n")
}

/// JS / Rust 风格：剥掉 `//` 行内注释。
fn strip_slash_comments(src: &str) -> String {
    src.lines()
        .map(|l| l.split("//").next().unwrap_or(""))
        .collect::<Vec<_>>()
        .join("\n")
}

#[test]
fn windows_workspace_build_links_crt_statically() {
    let code = strip_hash_comments(CARGO_CONFIG);
    assert!(
        code.contains("[target.'cfg(windows)']"),
        "webview-app/.cargo/config.toml 必须保留 [target.'cfg(windows)'] 段"
    );
    assert!(
        code.contains("rustflags") && code.contains("target-feature=+crt-static"),
        "Windows 目标必须带 -C target-feature=+crt-static（否则 exe 重新依赖 VCRUNTIME140.dll，\
         干净 Windows 上加载期 0xC0000135）"
    );
    // cfg(windows) 而非写死 x64 triple：ARM64 Windows 宿主也要覆盖（见配置注释）。
    assert!(
        !code.contains("x86_64-pc-windows-msvc"),
        "不要写死 x64 triple；用 cfg(windows) 才能同时覆盖 ARM64 Windows"
    );
}

#[test]
fn electron_sidecar_build_also_forces_static_crt() {
    let code = strip_slash_comments(BUILD_SIDECAR_MJS);
    assert!(
        code.contains("target-feature=+crt-static"),
        "electron-app/scripts/build-sidecar.mjs 必须继续为 -p w2a-proxy 设 crt-static"
    );
    assert!(
        code.contains("forbiddenRuntimeImports"),
        "build-sidecar.mjs 必须在构建后复核导入表（出现 VCRUNTIME/MSVCP/UCRT 即失败）"
    );
}

#[test]
fn tauri_packaging_workflows_do_not_shadow_config_rustflags() {
    // RUSTFLAGS（及 CARGO_ENCODED_RUSTFLAGS）env 优先级高于 config 的 target rustflags：
    // 一旦 workflow 里设了其中任意一个，静态 CRT 会静默失效，故一律禁止。
    let wfs = [
        ("build-custom.yml", WF_BUILD_CUSTOM),
        ("release.yml", WF_RELEASE),
        ("ci.yml", WF_CI),
    ];
    // 自校验：原始文本里确实存在 `#` 注释，剥注释逻辑不是空转（防「剥错字段」假绿）。
    assert!(
        WF_BUILD_CUSTOM.contains("#") && CARGO_CONFIG.contains("#"),
        "输入文件必须含注释，才能证明 strip_hash_comments 真的在剥"
    );
    for (name, src) in wfs {
        let code = strip_hash_comments(src);
        for banned in ["RUSTFLAGS", "CARGO_ENCODED_RUSTFLAGS"] {
            assert!(
                !code.contains(banned),
                "{name} 不得设置 {banned}：env 会覆盖 .cargo/config.toml 的 target rustflags，\
                 让 Tauri exe 静默退回动态 CRT（用户机器 0xC0000135）"
            );
        }
    }
}
