//! 多页签「Ctrl+Tab 切换页签」与「拖出页签成独立窗口（首页不可拖）」的静态契约守卫。
//!
//! 覆盖双壳两侧容易静默失效的接线：
//!   · 共享前端 `shell.html`：Ctrl+Tab → `cycle_tab`、拖拽 → `detach_tab`、首页不启动拖拽；
//!   · Tauri：`tab_keys.js` 的 `web2app:cycle-tab` 字面量 ↔ `TAB_CYCLE_EVENT` ↔ `lib.rs`
//!     监听；`invoke_handler` 注册 `tabs::cycle_tab` / `tabs::detach_tab`；`tabs/window.rs`
//!     的后端拒绝首页拖出与独立窗口建窗链；`capabilities/detached-window.json` 的权限；
//!   · Electron：`shell-preload` 白名单 ↔ `app-ipc.ts` 处理器 ↔ `index.ts` / `tab-spawn.ts`
//!     挂载 `attachCycleTabShortcut`；`tabs.ts` 的 `cycleActive` / `detachTab` 与纯规则
//!     `tab-order.ts` 的两条函数。
//!
//! ⚠️ 所有字面量都拆段拼接：本文件同样会被静态扫描类断言影响，避免自我满足。
//! ⚠️ 判定一律先 `strip_line_comments`（注释里写一遍同样的代码不能算数）。

use super::strip_line_comments;

const SHELL_HTML: &str = include_str!("../shell.html");
const TAB_KEYS_JS: &str = include_str!("../tab_keys.js");
const LIB_RS: &str = include_str!("../lib.rs");
const TABS_STATE_RS: &str = include_str!("../tabs/state.rs");
const TABS_WINDOW_RS: &str = include_str!("../tabs/window.rs");
const TABS_IPC_RS: &str = include_str!("../tabs/ipc.rs");
const TABS_RS: &str = include_str!("../tabs.rs");
const DETACHED_CAP: &str = include_str!("../../capabilities/detached-window.json");

const ELECTRON_INDEX: &str = include_str!("../../../electron-app/src/main/index.ts");
const ELECTRON_APP_IPC: &str = include_str!("../../../electron-app/src/main/app-ipc.ts");
const ELECTRON_TABS: &str = include_str!("../../../electron-app/src/main/tabs.ts");
const ELECTRON_TAB_ORDER: &str = include_str!("../../../electron-app/src/main/tab-order.ts");
const ELECTRON_TAB_SPAWN: &str = include_str!("../../../electron-app/src/main/tab-spawn.ts");
const ELECTRON_PAGE_BEHAVIOR: &str =
    include_str!("../../../electron-app/src/main/page-behavior.ts");
const ELECTRON_SHELL_PRELOAD: &str =
    include_str!("../../../electron-app/src/renderer/shell-preload.ts");

const CYCLE_EVENT_LITERAL: &str = concat!("web2app:cycle-", "tab");
const DETACHED_PREFIX_LITERAL: &str = concat!("win-", "");

/// 共享前端 shell.html：Ctrl+Tab 与拖出页签（首页不启动拖拽）。
#[test]
fn shell_html_wires_cycle_tab_and_detach_tab() {
    let shell = strip_line_comments(SHELL_HTML);
    // Ctrl+Tab → cycle_tab（direction 由 shift 决定 prev/next）。
    assert!(
        shell.contains("e.key === \"Tab\""),
        "shell.html 必须识别 Tab 键（Ctrl+Tab 切换页签）"
    );
    assert!(
        shell.contains("invoke(\"cycle_tab\""),
        "shell.html 必须 invoke(\"cycle_tab\")（双壳同名命令）"
    );
    assert!(
        shell.contains("e.shiftKey ? \"prev\" : \"next\""),
        "shell.html 必须把 Shift 映射为 prev，否则 Ctrl+Shift+Tab 无法反向切换"
    );
    // 拖出：非首页页签 pointerdown 才启动拖拽。
    assert!(
        shell.contains("tab.classList.contains(\"home\")"),
        "shell.html 必须在拖拽入口拦住首页页签（首页不允许拖出）"
    );
    assert!(
        shell.contains("invoke(\"detach_tab\""),
        "shell.html 必须 invoke(\"detach_tab\")（拖到标签栏外松手 → 独立窗口）"
    );
    assert!(
        shell.contains("pointerdown") && shell.contains("pointerup"),
        "shell.html 必须用 pointerdown/pointerup 实现页签拖出"
    );
    // 拖拽结束后的 click 必须被吞掉（否则拖出后还会顺带触发一次切换）。
    assert!(
        shell.contains("suppressClick"),
        "shell.html 必须吞掉拖拽结束后的那一次 click"
    );
    // 丝滑拖拽（2026-12-18 复审）：拖动中要有跟随指针的幽灵 + 拖出态提示 + 取消兜底，
    // 只把原页签变淡、松手才凭空出窗不算完整反馈。
    assert!(
        shell.contains("tab-ghost") && shell.contains("\"detach\""),
        "shell.html 必须创建跟随指针的拖拽幽灵（.tab-ghost）并切换 .detach 拖出态"
    );
    assert!(
        shell.contains("tab-dragging"),
        "shell.html 拖拽期间必须挂全局抓取光标态（html.tab-dragging）"
    );
    assert!(
        shell.contains("detach-hint"),
        "shell.html 指针离开标签栏时必须浮出「松手创建独立窗口」提示"
    );
    assert!(
        shell.contains("e.key === \"Escape\"") && shell.contains("lostpointercapture"),
        "shell.html 拖拽必须支持 Esc / 指针捕获丢失取消（不留卡住的幽灵）"
    );
}

/// Tauri：tab_keys.js 的事件字面量 ↔ Rust 常量 ↔ lib.rs 监听。
#[test]
fn tauri_cycle_tab_event_and_commands_are_wired() {
    let keys = strip_line_comments(TAB_KEYS_JS);
    assert!(
        keys.contains(&format!("'{CYCLE_EVENT_LITERAL}'")),
        "tab_keys.js 必须发 {CYCLE_EVENT_LITERAL} 核心事件"
    );
    assert!(
        keys.contains("e.ctrlKey === true") && keys.contains("e.key === 'Tab'"),
        "tab_keys.js 必须按 Ctrl+Tab 判据触发切换"
    );
    assert!(
        keys.contains("direction: e.shiftKey ? 'prev' : 'next'"),
        "tab_keys.js 必须把 Shift 映射为 prev"
    );

    let state = strip_line_comments(TABS_STATE_RS);
    assert!(
        state.contains(&format!(
            "const TAB_CYCLE_EVENT: &str = \"{CYCLE_EVENT_LITERAL}\""
        )),
        "TAB_CYCLE_EVENT 字面量必须与 tab_keys.js 逐字一致"
    );
    assert!(
        state.contains(&format!(
            "const DETACHED_PREFIX: &str = \"{DETACHED_PREFIX_LITERAL}\""
        )),
        "DETACHED_PREFIX 必须是 win-（与 detached-window.json 的 windows 匹配）"
    );
    assert!(
        state.contains("fn is_detachable_index(") && state.contains("!is_home_index(i)"),
        "首页不可拖出的规则必须复用 is_home_index（唯一真源）"
    );

    let lib = strip_line_comments(LIB_RS);
    assert!(
        lib.contains("app.listen(tabs::TAB_CYCLE_EVENT"),
        "lib.rs 必须监听 TAB_CYCLE_EVENT（tab 页面远程 origin 不能 invoke 应用命令）"
    );
    assert!(
        lib.contains("tabs::cycle_tab,"),
        "lib.rs 唯一 invoke_handler 必须注册 tabs::cycle_tab"
    );
    assert!(
        lib.contains("tabs::detach_tab,"),
        "lib.rs 唯一 invoke_handler 必须注册 tabs::detach_tab"
    );

    let ipc = strip_line_comments(TABS_IPC_RS);
    assert!(
        ipc.contains("#[tauri::command]") && ipc.contains("pub(crate) fn cycle_tab("),
        "tabs/ipc.rs 必须定义 #[tauri::command] cycle_tab"
    );
    assert!(
        ipc.contains("pub(crate) fn detach_tab("),
        "tabs/ipc.rs 必须定义 detach_tab"
    );
    assert!(
        ipc.contains("pub(crate) fn request_cycle_tab(") && ipc.contains("tab_token_matches("),
        "request_cycle_tab 必须校验 label/token（事件不带发送窗口标识）"
    );

    let rs = strip_line_comments(TABS_RS);
    assert!(
        rs.contains("cycle_tab") && rs.contains("detach_tab"),
        "tabs.rs 必须重导出 cycle_tab / detach_tab 及其命令隐藏宏"
    );
}

/// Tauri：拖出建窗链 + 后端拒绝首页 + 独立窗口随宿主显隐 / 退出管理。
#[test]
fn tauri_detach_creates_window_and_refuses_home() {
    let win = strip_line_comments(TABS_WINDOW_RS);
    assert!(
        win.contains("fn detach_tab_inner(") && win.contains("is_detachable_index("),
        "detach_tab_inner 必须用 is_detachable_index 拒绝首页"
    );
    assert!(
        win.contains("WebviewWindowBuilder::new(app, &new_label"),
        "detach_tab_inner 必须新建独立 WebviewWindow"
    );
    assert!(
        win.contains("DETACHED_PREFIX"),
        "独立窗口 label 必须带 DETACHED_PREFIX（与 capability windows 匹配）"
    );
    // 先建新窗成功、再关旧页签（顺序反了会留下「旧页签关了、新窗没出来」）。
    let build_at = win
        .find("wb.build()")
        .expect("detach_tab_inner 必须调用 wb.build() 建窗");
    let close_at = win
        .find("close_tab_inner(app, label);")
        .expect("detach_tab_inner 必须关闭原页签");
    assert!(
        build_at < close_at,
        "必须先在 wb.build() 成功后再 close_tab_inner（失败时原页签保持不动）"
    );
    assert!(
        win.contains("state.detached"),
        "独立窗口必须登记到 TabManager::detached（随宿主显隐 / 退出统一管理）"
    );
    assert!(
        win.contains("for label in detached"),
        "destroy_all_tabs / set_tabs_visible 必须遍历 detached 列表"
    );

    // capability：win-* 窗口必须拿到自绘标题栏所需的窗口控制 + 事件权限。
    let v: serde_json::Value = serde_json::from_str(DETACHED_CAP)
        .expect("capabilities/detached-window.json 不是合法 JSON");
    let windows = v["windows"]
        .as_array()
        .expect("detached-window.json 缺 windows");
    assert!(
        windows.iter().any(|w| w.as_str() == Some("win-*")),
        "detached-window.json 的 windows 必须命中 win-*（与 DETACHED_PREFIX 一致）"
    );
    let perms = v["permissions"]
        .as_array()
        .expect("detached-window.json 缺 permissions");
    for want in [
        "core:window:allow-minimize",
        "core:window:allow-toggle-maximize",
        "core:window:allow-close",
        "core:window:allow-start-dragging",
        "core:window:allow-internal-toggle-maximize",
        "core:event:allow-emit",
    ] {
        assert!(
            perms.iter().any(|p| p.as_str() == Some(want)),
            "detached-window.json 缺少权限 {want}（缺了标题栏按钮 / 拖动静默失效）"
        );
    }
}

/// Electron：IPC 白名单 ↔ 处理器 ↔ 挂载点 ↔ 纯规则。
#[test]
fn electron_cycle_and_detach_are_wired_on_both_focus_paths() {
    let preload = strip_line_comments(ELECTRON_SHELL_PRELOAD);
    assert!(
        preload.contains("'cycle_tab'"),
        "shell-preload.ts 的 ALLOWED 白名单必须放行 cycle_tab"
    );
    assert!(
        preload.contains("'detach_tab'"),
        "shell-preload.ts 的 ALLOWED 白名单必须放行 detach_tab"
    );

    let ipc = strip_line_comments(ELECTRON_APP_IPC);
    assert!(
        ipc.contains("'tabs:cycle_tab'"),
        "app-ipc.ts 必须处理 tabs:cycle_tab"
    );
    assert!(
        ipc.contains("'tabs:detach_tab'"),
        "app-ipc.ts 必须处理 tabs:detach_tab"
    );
    assert!(
        ipc.contains("dir !== 'next' && dir !== 'prev'"),
        "tabs:cycle_tab 必须拒绝 next / prev 之外的方向"
    );

    // 焦点两条路径：壳页面（index.ts）与每个页签内容视图（tab-spawn.ts）。
    let index = strip_line_comments(ELECTRON_INDEX);
    assert!(
        index.contains("attachCycleTabShortcut(win.webContents"),
        "index.ts 必须在壳页面 webContents 上挂 Ctrl+Tab（焦点在标签栏时）"
    );
    assert!(
        index.contains("onDetach:") && index.contains("createDetachedWindow("),
        "index.ts 必须给 TabManager 注入 onDetach（拖出页签建独立窗口）"
    );
    // 建窗显示时机：必须立即 show + focus，不得等 ready-to-show（远程页首帧慢 ⇒ 松手后空档）。
    let detach_body = index
        .split("function createDetachedWindow(")
        .nth(1)
        .expect("index.ts 必须定义 createDetachedWindow")
        .split("function isContentSender(")
        .next()
        .expect("createDetachedWindow 之后必须能定位边界（isContentSender）");
    assert!(
        !detach_body.contains("ready-to-show"),
        "createDetachedWindow 不得等 ready-to-show 才显示窗口（松手即出现）"
    );
    assert!(
        detach_body.contains("win.show()") && detach_body.contains("win.focus()"),
        "createDetachedWindow 建窗后必须立即 show() + focus()"
    );
    let spawn = strip_line_comments(ELECTRON_TAB_SPAWN);
    assert!(
        spawn.contains("attachCycleTabShortcut(view.webContents"),
        "tab-spawn.ts 必须在每个内容视图上挂 Ctrl+Tab（焦点在网页里时）"
    );

    let behavior = strip_line_comments(ELECTRON_PAGE_BEHAVIOR);
    assert!(
        behavior.contains("export function cycleTabDirection("),
        "page-behavior.ts 必须提供纯判据 cycleTabDirection"
    );
    assert!(
        behavior.contains("export function attachCycleTabShortcut("),
        "page-behavior.ts 必须提供挂载器 attachCycleTabShortcut"
    );

    let tabs = strip_line_comments(ELECTRON_TABS);
    assert!(
        tabs.contains("cycleActive(") && tabs.contains("nextActiveLabelAfterCycle("),
        "tabs.ts 的 cycleActive 必须复用纯规则 nextActiveLabelAfterCycle"
    );
    assert!(
        tabs.contains("detachTab(") && tabs.contains("canDetachTab("),
        "tabs.ts 的 detachTab 必须用 canDetachTab 拒绝首页"
    );
    assert!(
        tabs.contains("this.onDetach("),
        "tabs.ts 必须通过 onDetach 建新窗后再移除旧页签"
    );

    let order = strip_line_comments(ELECTRON_TAB_ORDER);
    assert!(
        order.contains("export function nextActiveLabelAfterCycle("),
        "tab-order.ts 必须提供纯规则 nextActiveLabelAfterCycle"
    );
    assert!(
        order.contains("export function canDetachTab(")
            && order.contains("isPinnedHome(labels, label)"),
        "tab-order.ts 的 canDetachTab 必须复用 isPinnedHome（唯一真源）"
    );
}
