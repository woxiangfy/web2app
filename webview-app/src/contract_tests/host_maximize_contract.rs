//! 多页签宿主窗口「最大化 / 还原」按钮的静态契约（双壳同步）。
//!
//! 链路任一环缺失都表现为**按钮点了没反应**（静默拒绝 / 命令不存在），所以两侧逐环钉住：
//!   · 共用页面 `shell.html`：按钮存在 + 调 `toggle_maximize_host` / `is_host_maximized`
//!     + 暴露 `setMaximized`（壳推状态更新图标）；
//!   · Tauri：`tabs/window.rs` 定义两条命令并在宿主 `Resized` 时推送最大化状态；
//!     `lib.rs` 唯一 `invoke_handler` 里窗口级注册（`#[cfg(windows)]`）；
//!   · Electron：`shell-preload` 白名单放行两条命令 ↔ `app-ipc.ts` 处理 `tabs:` 前缀；
//!     `index.ts` 在宿主窗口 maximize / unmaximize 时推送状态。
//!
//! 跨平台文件（`shell.html` / Electron 源码）不受 `cfg(windows)` 限制；仅 Tauri 页签模块
//! 在 Windows 外不参与编译，故涉及 `TABS_WINDOW_RS` / `LIB_RS` 的断言放在 `#[cfg(windows)]`。

use super::strip_line_comments;

/// 双壳共用的标签栏页面。
const SHELL_HTML: &str = include_str!("../shell.html");
/// Tauri 页签窗口 / 命令实现。
#[cfg(windows)]
const TABS_WINDOW_RS: &str = include_str!("../tabs/window.rs");
/// Tauri 唯一 `invoke_handler` 注册处。
const LIB_RS: &str = include_str!("../lib.rs");
/// Electron 壳页面 preload 白名单。
const SHELL_PRELOAD_TS: &str = include_str!("../../../electron-app/src/renderer/shell-preload.ts");
/// Electron 页签命令处理器。
const APP_IPC_TS: &str = include_str!("../../../electron-app/src/main/app-ipc.ts");
/// Electron 主窗口创建 / 事件挂载处。
const INDEX_TS: &str = include_str!("../../../electron-app/src/main/index.ts");

#[test]
fn shell_html_has_maximize_button_and_wiring() {
    let html = strip_line_comments(SHELL_HTML);
    assert!(
        html.contains(r#"id="max""#),
        "shell.html 缺少最大化按钮（id=\"max\"）：多页签标签栏右上角必须有最大化 / 还原入口"
    );
    assert!(
        html.contains("class=\"ico-max\"") && html.contains("class=\"ico-restore\""),
        "shell.html 最大化按钮必须同时带最大化 / 还原两枚图标（按状态切换）"
    );
    assert!(
        html.contains(r#"invoke("toggle_maximize_host")"#),
        "shell.html 最大化按钮必须调用 toggle_maximize_host"
    );
    assert!(
        html.contains(r#"invoke("is_host_maximized")"#),
        "shell.html 必须初始化查询 is_host_maximized（恢复启动即最大化的图标状态）"
    );
    assert!(
        html.contains("setMaximized") && html.contains("window.__web2appTabs"),
        "shell.html 必须把 setMaximized 挂到 window.__web2appTabs（壳推送窗口状态的入口）"
    );
    // 位置：最大化按钮夹在最小化与关闭之间（Windows 系统顺序）。
    let min_at = html.find(r#"id="min""#).expect("缺少最小化按钮");
    let max_at = html.find(r#"id="max""#).expect("缺少最大化按钮");
    let close_at = html.find(r#"id="closeHost""#).expect("缺少关闭按钮");
    assert!(
        min_at < max_at && max_at < close_at,
        "shell.html 窗口按钮顺序必须是 设置 / 最小化 / 最大化 / 关闭"
    );
}

#[cfg(windows)]
#[test]
fn tauri_registers_and_pushes_host_maximize() {
    let win = strip_line_comments(TABS_WINDOW_RS);
    assert!(
        win.contains("fn toggle_maximize_host(") && win.contains("fn is_host_maximized("),
        "tabs/window.rs 必须定义 toggle_maximize_host / is_host_maximized 命令"
    );
    assert!(
        win.contains("WindowEvent::Resized(_)") && win.contains("push_max_state_to_shell("),
        "tabs/window.rs 必须在宿主 Resized 事件里推送最大化状态（Win+↑ / 双击等入口）"
    );
    let lib = strip_line_comments(LIB_RS);
    assert!(
        lib.contains("tabs::toggle_maximize_host") && lib.contains("tabs::is_host_maximized"),
        "lib.rs 的唯一 invoke_handler 必须注册两条宿主最大化命令"
    );
}

#[test]
fn electron_whitelists_and_handles_host_maximize() {
    let preload = strip_line_comments(SHELL_PRELOAD_TS);
    for cmd in ["toggle_maximize_host", "is_host_maximized"] {
        assert!(
            preload.contains(&format!("'{cmd}'")),
            "shell-preload.ts 的 ALLOWED 必须放行 {cmd}（否则按钮静默被拒）"
        );
    }
    let ipc = strip_line_comments(APP_IPC_TS);
    for handler in [
        "ipcMain.handle('tabs:toggle_maximize_host'",
        "ipcMain.handle('tabs:is_host_maximized'",
    ] {
        assert!(ipc.contains(handler), "app-ipc.ts 缺少处理器 {handler}）");
    }
    // 两条处理器都必须过壳页面 sender 校验（与 close_host 同一条安全基线）。
    let toggle_block = ipc
        .find("ipcMain.handle('tabs:toggle_maximize_host'")
        .map(|i| &ipc[i..(i + 500).min(ipc.len())])
        .unwrap_or("");
    assert!(
        toggle_block.contains("assertShell(e)"),
        "tabs:toggle_maximize_host 必须校验 sender 为壳页面（assertShell）"
    );
    let index = strip_line_comments(INDEX_TS);
    assert!(
        index.contains("win.on('maximize'") && index.contains("win.on('unmaximize'"),
        "index.ts 必须在宿主窗口 maximize / unmaximize 时推送状态给壳页面（图标同步）"
    );
}
