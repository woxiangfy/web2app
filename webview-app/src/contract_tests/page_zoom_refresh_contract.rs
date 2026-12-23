//! 页面缩放（Ctrl+滚轮）与 F5 刷新的静态契约（双壳同步）。
//!
//! 这条功能在两壳的实现路径不同，但**用户可见行为必须一致**：
//!   · 缩放：Tauri 走 WebView2 原生 `zoom_hotkeys_enabled(true)`（`IsZoomControlEnabled`）；
//!     Electron 没有自动缩放，必须主进程接 `zoom-changed` → `setZoomLevel`（`page-behavior.ts`）。
//!     两侧都按页签/窗口隔离，范围 25%–500%。
//!   · F5：Tauri tab 内容页走 WebView2 原生浏览器加速键；Electron 内容视图/单窗口/壳页面
//!     走 `before-input-event`；双壳共用的 `shell.html` 在焦点落在标签栏时用同一判据发起
//!     `reload_tab`（Tauri：`tabs/ipc.rs`；Electron：`app-ipc.ts` 的 `tabs:reload_tab`）。
//!
//! 每一环漏掉都是**静默失效**（按键没反应 / 缩放停在 100%），所以逐环静态钉住。

use super::{count_code_lines, strip_line_comments};

/// 双壳共用的标签栏页面（F5 的「焦点在标签栏」通路）。
const SHELL_HTML: &str = include_str!("../shell.html");
/// Electron 页面行为（纯函数 + 挂载）。
const ELECTRON_PAGE_BEHAVIOR: &str =
    include_str!("../../../electron-app/src/main/page-behavior.ts");
/// Electron 主窗口挂载点（单窗口 + 多页签壳）。
const ELECTRON_INDEX: &str = include_str!("../../../electron-app/src/main/index.ts");
/// Electron 内容视图挂载点。
const ELECTRON_TAB_SPAWN: &str = include_str!("../../../electron-app/src/main/tab-spawn.ts");
/// Electron 壳页面命令处理器。
const ELECTRON_APP_IPC: &str = include_str!("../../../electron-app/src/main/app-ipc.ts");
/// Electron 壳页面 preload 白名单。
const ELECTRON_SHELL_PRELOAD: &str =
    include_str!("../../../electron-app/src/renderer/shell-preload.ts");
/// Tauri 主窗口建窗处（单窗口缩放热键）。
const LIB_RS: &str = include_str!("../lib.rs");
/// Tauri 页签窗口 / 宿主窗口建窗处（Windows）。
#[cfg(windows)]
const TABS_WINDOW_RS: &str = include_str!("../tabs/window.rs");
/// Tauri 页签 IPC 命令。
#[cfg(windows)]
const TABS_IPC_RS: &str = include_str!("../tabs/ipc.rs");
/// Tauri 页签模块重导出（含 `#[tauri::command]` 隐藏宏）。
#[cfg(windows)]
const TABS_RS: &str = include_str!("../tabs.rs");

#[test]
fn shell_html_f5_reloads_active_tab_with_same_key_rule() {
    let html = strip_line_comments(SHELL_HTML);
    assert!(
        html.contains(r#"e.key === "F5""#),
        "shell.html 必须处理 F5（焦点在标签栏时刷新当前激活页签）"
    );
    assert!(
        html.contains(r#"invoke("reload_tab")"#),
        "shell.html 的 F5 必须调用 reload_tab（双壳同名命令）"
    );
    // F5 与 Ctrl+W 都必须排除修饰键 + 长按（双壳判据逐条一致）。
    assert!(
        count_code_lines(
            SHELL_HTML,
            "e.ctrlKey || e.shiftKey || e.altKey || e.metaKey"
        ) >= 2,
        "shell.html 的 F5 分支也必须排除 Ctrl/Shift/Alt/Meta（与 Electron isReloadKey 一致）"
    );
    assert!(
        html.contains("if (e.repeat) return;"),
        "shell.html 的 F5 必须排除长按重复（与 Electron isAutoRepeat 一致）"
    );
}

#[test]
fn electron_reload_and_zoom_shortcuts_defined_and_wired() {
    let pb = strip_line_comments(ELECTRON_PAGE_BEHAVIOR);
    for needle in [
        "export function isReloadKey",
        "export function attachReloadShortcut",
        "export function attachZoomShortcut",
        "export function nextZoomLevel",
        "export function isDuplicateZoom",
    ] {
        assert!(
            pb.contains(needle),
            "page-behavior.ts 缺少 `{needle}`（F5 / Ctrl+滚轮缩放的纯函数或挂载器）"
        );
    }
    assert!(
        pb.contains("input.key === 'F5'"),
        "isReloadKey 必须按逻辑键位判 F5（与 shell.html 的 e.key === \"F5\" 同一判据）"
    );
    assert!(
        pb.contains("wc.setZoomMode('isolated')"),
        "attachZoomShortcut 必须设 zoomMode='isolated'（缩放按页签独立，不影响同源其它页签）"
    );

    let idx = strip_line_comments(ELECTRON_INDEX);
    assert!(
        idx.contains("attachReloadShortcut(win.webContents"),
        "index.ts 必须在主窗 webContents 上挂 F5（单窗口刷新 / 多页签壳刷新激活页签）"
    );
    // 单窗口的刷新 / 缩放 / 右键 / F12 已统一收口到 `attachContentBehaviors`（2026-12-19 复查），
    // 由 page-behavior.ts 内部逐项挂载；这里钉「index 调了统一入口 + 该入口确实挂了缩放」。
    assert!(
        idx.contains("attachContentBehaviors(win.webContents"),
        "index.ts 必须在单窗口主窗上挂内容页通用行为（含 Ctrl+滚轮缩放）"
    );
    assert!(
        pb.contains("attachZoomShortcut(wc)"),
        "attachContentBehaviors 必须挂 Ctrl+滚轮缩放（否则统一入口里漏掉缩放）"
    );
    assert!(
        idx.contains("tabManager?.reloadActive()"),
        "index.ts 的多页签壳 F5 必须刷新当前激活页签（reloadActive），不能重载壳页面"
    );

    let spawn = strip_line_comments(ELECTRON_TAB_SPAWN);
    // 内容视图的 F5 / 缩放同样收口到 `attachContentBehaviors`（2026-12-19 复查）；
    // 这里钉「tab-spawn 调了统一入口 + 该入口确实挂了 F5 与缩放」。
    assert!(
        spawn.contains("attachContentBehaviors(view.webContents"),
        "tab-spawn.ts 必须在每个内容视图上挂内容页通用行为（含 F5 与 Ctrl+滚轮缩放）"
    );
    assert!(
        pb.contains("attachReloadShortcut(wc, () => wc.reload())"),
        "attachContentBehaviors 必须挂 F5 刷新（焦点在网页内时的通路）"
    );
    assert!(
        pb.contains("attachZoomShortcut(wc)"),
        "attachContentBehaviors 必须挂 Ctrl+滚轮缩放"
    );

    assert!(
        strip_line_comments(ELECTRON_APP_IPC).contains("'tabs:reload_tab'"),
        "app-ipc.ts 必须处理 tabs:reload_tab（双壳共用 shell.html 的 F5 命令）"
    );
    assert!(
        strip_line_comments(ELECTRON_SHELL_PRELOAD).contains("'reload_tab'"),
        "shell-preload.ts 的 ALLOWED 白名单必须放行 reload_tab"
    );
}

#[cfg(windows)]
#[test]
fn tauri_enables_native_zoom_and_registers_reload_tab() {
    let lib = strip_line_comments(LIB_RS);
    assert_eq!(
        lib.matches(".zoom_hotkeys_enabled(true)").count(),
        1,
        "lib.rs 单窗口主窗建窗链必须恰好打开一次 zoom_hotkeys_enabled(true)（WebView2 原生 \
         Ctrl+滚轮缩放；默认被 tauri 关着，漏掉则缩放完全无效）"
    );
    assert!(
        lib.contains("tabs::reload_tab,"),
        "lib.rs 唯一 invoke_handler 必须注册 tabs::reload_tab（shell.html F5 的 Tauri 命令）"
    );

    let win = strip_line_comments(TABS_WINDOW_RS);
    assert_eq!(
        win.matches(".zoom_hotkeys_enabled(true)").count(),
        2,
        "tabs/window.rs 只允许「页签窗口」与「拖出的独立窗口」打开 zoom_hotkeys_enabled(true)；\
         宿主窗口（标签栏）不得开启缩放，否则 Ctrl+滚轮会把标签栏缩放"
    );

    let ipc = strip_line_comments(TABS_IPC_RS);
    assert!(
        ipc.contains("#[tauri::command]") && ipc.contains("pub(crate) fn reload_tab("),
        "tabs/ipc.rs 必须定义 #[tauri::command] reload_tab（F5 刷新当前激活页签）"
    );
    assert!(
        ipc.contains("window.reload()"),
        "reload_tab 必须真的调用 WebviewWindow::reload()"
    );
    assert!(
        strip_line_comments(TABS_RS).contains("reload_tab"),
        "tabs.rs 必须重导出 reload_tab 及其命令隐藏宏（generate_handler![tabs::reload_tab] 依赖）"
    );
    // 宿主窗口（create_host_window）不能误开缩放：上面 count==1 已钉住；这里再确认存在宿主建窗。
    assert!(
        win.contains("fn create_host_window("),
        "tabs/window.rs 缺少宿主窗口建窗函数（契约测试的上下文变了，需同步复核）"
    );
}
