//! 窗口主题（跟随系统 / 浅色 / 深色）与页内查找条（Ctrl+F）的静态契约（双壳同步）。
//!
//! 两条功能都是「少接一处就静默失效」的典型：
//!   · 主题：设置页多一个下拉，但保存后没接到窗口 / 新建窗口没套用 / 设置窗自己漏套 /
//!     悬浮球是原生 Win32 窗口不跟着 `prefers-color-scheme` 走 —— 每一处都只在某个场景下
//!     表现为「还是白的」，编译与既有测试全绿；
//!   · 查找条：脚本本身是共用单一真源，但注入点分散在两壳四个建窗路径 + Electron 两条
//!     preload 通道 —— 漏一条就等于「那个模式没有 Ctrl+F」。
//!
//! 断言一律先剥注释（`//` 与 HTML `<!-- -->`），避免注释里的字面量造成假绿。

use super::{count_code_lines, strip_line_comments};

const SETTINGS_HTML: &str = include_str!("../../dist/settings.html");
const MODEL_RS: &str = include_str!("../model.rs");
const SETTINGS_RS: &str = include_str!("../settings.rs");
const LIB_RS: &str = include_str!("../lib.rs");
#[cfg(windows)]
const TABS_WINDOW_RS: &str = include_str!("../tabs/window.rs");
const FINDBAR_JS: &str = include_str!("../findbar.js");
#[cfg(windows)]
const FLOATWIN_RS: &str = include_str!("../floatwin.rs");
#[cfg(windows)]
const FLOATWIN_NATIVE_RS: &str = include_str!("../floatwin/native.rs");

const ELECTRON_INDEX: &str = include_str!("../../../electron-app/src/main/index.ts");
const ELECTRON_SETTINGS_CTL: &str =
    include_str!("../../../electron-app/src/main/settings-controller.ts");
const ELECTRON_APP_IPC: &str = include_str!("../../../electron-app/src/main/app-ipc.ts");
const ELECTRON_PRELOAD: &str = include_str!("../../../electron-app/src/renderer/preload.ts");
const ELECTRON_TAB_PRELOAD: &str =
    include_str!("../../../electron-app/src/renderer/tab-preload.ts");
const STAGED_INJECT: &str = include_str!("../../../electron-app/scripts/staged-inject.cjs");

/// 去掉 HTML 注释块（`<!-- … -->`）后再剥行注释 —— 文件头的接口 id 清单就写在 HTML 注释里。
fn strip_html_comments(src: &str) -> String {
    let mut out = String::with_capacity(src.len());
    let mut rest = src;
    while let Some(start) = rest.find("<!--") {
        out.push_str(&rest[..start]);
        match rest[start + 4..].find("-->") {
            Some(end) => rest = &rest[start + 4 + end + 3..],
            None => {
                rest = "";
                break;
            }
        }
    }
    out.push_str(rest);
    out
}

fn html_code(src: &str) -> String {
    strip_line_comments(&strip_html_comments(src))
}

/// ① 主题三值 + 缺省 `system`：Rust 模型与序列化形式必须与 Electron 侧逐字一致。
#[test]
fn theme_mode_is_three_lowercase_values_and_defaults_to_system() {
    use crate::model::ThemeMode;
    assert_eq!(
        ThemeMode::default(),
        ThemeMode::System,
        "默认必须是跟随系统"
    );
    for (mode, wire) in [
        (ThemeMode::System, "\"system\""),
        (ThemeMode::Light, "\"light\""),
        (ThemeMode::Dark, "\"dark\""),
    ] {
        assert_eq!(
            serde_json::to_string(&mode).unwrap(),
            wire,
            "ThemeMode 必须以小写字符串落盘（与 Electron ThemeMode 同形）"
        );
        let back: ThemeMode = serde_json::from_str(wire).unwrap();
        assert_eq!(back, mode);
    }
    // 旧 settings.json 缺字段时按 system 解析（不是整份回默认）
    let s: crate::model::Settings = serde_json::from_str(
        r#"{"wake_hotkey":{"ctrl":false,"alt":false,"shift":false,"key":""},"tray_enabled":false,"minimize_on_close":false,"float_enabled":false}"#,
    )
    .expect("缺 theme 的旧设置必须仍可解析");
    assert_eq!(s.theme, ThemeMode::System);

    let model = strip_line_comments(MODEL_RS);
    let field_at = model
        .find("pub theme: ThemeMode,")
        .expect("model.rs 的 Settings 必须含 theme 字段");
    let before = &model[..field_at];
    let attr_at = before
        .rfind("#[serde(default)]")
        .expect("theme 字段必须带 #[serde(default)]（否则旧配置文件整份解析失败）");
    // `#[serde(default)]` 与字段之间不应隔着别的字段（中间只能是空白 / 文档注释）
    let between = &before[attr_at + "#[serde(default)]".len()..];
    assert!(
        !between.contains("pub ") && !between.contains("};"),
        "theme 的 #[serde(default)] 必须紧贴在 theme 字段上，实际隔了：{between:?}"
    );
    assert!(
        model.contains("#[serde(rename_all = \"lowercase\")]"),
        "ThemeMode 必须小写序列化（跨壳契约）"
    );
}

/// ② 共用设置页：三选项、读回、随保存载荷提交，旧数据缺省回落到 system。
#[test]
fn settings_page_offers_theme_select_and_submits_it() {
    let html = html_code(SETTINGS_HTML);
    assert!(
        html.contains("id=\"themeSelect\""),
        "设置页必须有 themeSelect 下拉"
    );
    for opt in [
        "<option value=\"system\">跟随系统</option>",
        "<option value=\"light\">浅色</option>",
        "<option value=\"dark\">深色</option>",
    ] {
        assert!(html.contains(opt), "设置页主题下拉缺少选项：{opt}");
    }
    assert!(
        html.contains("document.getElementById(\"themeSelect\").value = s.theme || \"system\";"),
        "设置页加载时必须读回 s.theme（缺省回落 system）"
    );
    assert!(
        html.contains("theme: document.getElementById(\"themeSelect\").value"),
        "保存载荷必须带上 theme（漏掉 = 保存后主题被重置回旧值 / 根本不落盘）"
    );
}

/// ③ Tauri 侧主题接线：先落盘后应用、三处建窗点套用、设置窗自己套用、启动收尾统一套用、
/// 悬浮球盘面同步覆写。
#[cfg(desktop)]
#[test]
fn tauri_theme_applied_after_persist_and_on_every_window() {
    use crate::settings::{theme_opt, ThemeMode};

    assert_eq!(
        theme_opt(ThemeMode::System),
        None,
        "跟随系统 = set_theme(None)"
    );
    assert_eq!(theme_opt(ThemeMode::Light), Some(tauri::Theme::Light));
    assert_eq!(theme_opt(ThemeMode::Dark), Some(tauri::Theme::Dark));

    let settings = strip_line_comments(SETTINGS_RS);
    let start = settings
        .find("pub(crate) fn save_settings(")
        .expect("settings.rs 缺少 save_settings");
    let body = &settings[start..];
    let persist_at = body
        .find("persist_settings(&app, &new_settings)")
        .expect("save_settings 必须调用 persist_settings");
    let apply_at = body
        .find("apply_theme_mode(&app, new_settings.theme)")
        .expect("save_settings 保存后必须应用窗口主题");
    assert!(
        persist_at < apply_at,
        "主题切换必须在落盘成功之后（写盘失败不得改外观）"
    );
    assert!(
        body.contains("if new_settings.theme != old.theme {"),
        "主题只在值变化时才应用（避免每次保存都重刷全部窗口）"
    );
    assert!(
        settings.contains("apply_theme_to_window(&window, current_theme_mode(app));"),
        "设置窗创建后必须套用当前主题（否则深色下打开设置是白底）"
    );
    assert!(
        settings.contains("window.set_theme(theme_opt(mode))"),
        "apply_theme_to_window 必须落到 WebviewWindow::set_theme"
    );

    let lib = strip_line_comments(LIB_RS);
    assert!(
        lib.contains("settings::apply_theme_to_window(&built, settings::current_theme_mode(app));"),
        "主窗口 build 后必须立刻套用主题（单窗口模式首屏）"
    );
    assert!(
        lib.contains("settings::apply_theme_mode(app.handle(), initial_settings.theme);"),
        "启动收尾必须对全部已建窗口 + 悬浮球统一套用主题"
    );

    #[cfg(windows)]
    {
        let win = strip_line_comments(TABS_WINDOW_RS);
        assert_eq!(
            count_code_lines(TABS_WINDOW_RS, "apply_theme_to_window("),
            3,
            "tabs/window.rs 三处建窗点（tab 窗口 / 拖出窗 / 宿主窗）都必须套用主题"
        );
        assert!(
            win.contains(
                "apply_theme_to_window(&detached, crate::settings::current_theme_mode(app))"
            ) && win
                .contains("apply_theme_to_window(&host, crate::settings::current_theme_mode(app))"),
            "拖出窗与宿主窗建后必须套用主题"
        );

        let fw = strip_line_comments(FLOATWIN_RS);
        assert!(
            fw.contains("fn apply_theme_override("),
            "floatwin.rs 必须提供悬浮球主题覆写入口"
        );
        assert!(
            settings.contains("crate::floatwin::apply_theme_override(app, mode)"),
            "apply_theme_mode 必须同步悬浮球盘面（原生 Win32 窗口不吃 prefers-color-scheme）"
        );
        let native = strip_line_comments(FLOATWIN_NATIVE_RS);
        assert!(
            native.contains("fn set_theme_override("),
            "floatwin/native.rs 必须提供盘面主题覆写入口"
        );
        assert!(
            native.contains("THEME_OVERRIDE"),
            "悬浮球盘面主题必须以静态覆写优先于系统注册表"
        );
    }
}

/// ④ Electron 侧主题接线：保存后应用 + 建窗前先写入 `nativeTheme.themeSource`。
#[test]
fn electron_theme_source_wired_on_save_and_startup() {
    let ctl = strip_line_comments(ELECTRON_SETTINGS_CTL);
    assert!(
        ctl.contains("deps.applyTheme(next.theme)"),
        "settings-controller 保存成功后必须调用 applyTheme"
    );
    let idx = strip_line_comments(ELECTRON_INDEX);
    assert!(
        idx.contains("nativeTheme.themeSource = mode"),
        "index.ts 的 applyTheme 实现必须写 nativeTheme.themeSource"
    );
    assert!(
        idx.contains("nativeTheme.themeSource = runtimeSettings.theme"),
        "启动时必须在建窗之前就写入主题（否则首窗先按系统主题闪一下）"
    );
}

/// ⑤ 查找条注入点：Tauri 三处建窗 + Electron 单窗口 / 页签两条 preload 通道 + 打包清单。
#[test]
fn findbar_is_injected_on_every_content_path_in_both_shells() {
    let lib = strip_line_comments(LIB_RS);
    assert!(
        lib.contains(".initialization_script(include_str!(\"findbar.js\"))"),
        "Tauri 主窗口（单窗口模式）必须注入 findbar.js"
    );
    assert!(
        lib.contains("window.eval(include_str!(\"findbar.js\"))"),
        "主窗口页面加载完成必须有兜底重注入（脚本自带防重，正常路径是 no-op）"
    );

    #[cfg(windows)]
    {
        let win = strip_line_comments(TABS_WINDOW_RS);
        assert_eq!(
            count_code_lines(
                TABS_WINDOW_RS,
                ".initialization_script(include_str!(\"../findbar.js\"))"
            ),
            2,
            "tabs/window.rs 的页签窗口与拖出窗口都必须注入 findbar.js"
        );
        assert!(win.contains("include_str!(\"../findbar.js\")"));
    }

    let ipc = strip_line_comments(ELECTRON_APP_IPC);
    assert!(
        ipc.contains("'w2a:tab-findbar'"),
        "app-ipc.ts 必须注册页签内容页的查找条脚本通道"
    );
    assert!(
        ipc.contains("findbarJs: deps.bootstrap.readInject('findbar.js') ?? ''"),
        "bootstrap 载荷必须带 findbarJs（单窗口模式注入用）"
    );
    assert!(
        ipc.contains("registerTabFindbarIpc(deps)"),
        "registerTabFindbarIpc 必须在 registerAppIpc 里真的被注册（只定义不调用 = 通道不存在）"
    );

    let preload = strip_line_comments(ELECTRON_PRELOAD);
    assert!(
        preload.contains("runInject('findbar.js', boot.findbarJs)"),
        "preload.ts 必须注入 findbar.js（单窗口内容页）"
    );

    let tab_preload = strip_line_comments(ELECTRON_TAB_PRELOAD);
    assert!(
        tab_preload.contains("ipcRenderer.sendSync('w2a:tab-findbar')"),
        "tab-preload.ts 必须同步取 findbar.js 源码"
    );
    assert!(
        tab_preload.contains("webFrame.executeJavaScript(findbarJs, true)"),
        "tab-preload.ts 必须在主世界执行 findbar.js（隔离世界看不见页面 DOM 的高亮/选区）"
    );

    let staged = strip_line_comments(STAGED_INJECT);
    assert!(
        staged.contains("['webview-app/src/findbar.js', 'findbar.js']"),
        "staged-inject.cjs 清单必须包含 findbar.js（否则打包后 readInject 拿到 null，Ctrl+F 静默失效）"
    );
}

/// ⑥ 查找条脚本自身的关键行为锚点（共用单一真源）。
#[test]
fn findbar_script_guards_and_shortcuts() {
    let js = strip_line_comments(FINDBAR_JS);
    for (needle, why) in [
        (
            "if (window.self !== window.top) return;",
            "只作用于顶层框架（init script 会注入子框架）",
        ),
        (
            "if (window.__web2appFindInstalled) return;",
            "重复注入必须是 no-op",
        ),
        (
            "stopImmediatePropagation()",
            "捕获阶段必须抢在页面自己的 Ctrl+F 之前",
        ),
        ("e.key === 'Escape'", "Esc 关闭查找条"),
        ("e.key === 'Enter'", "Enter / Shift+Enter 翻页"),
        ("CSS.highlights", "高亮走 CSS Custom Highlight API"),
        ("window.__web2appFind =", "暴露调试 / 自动化入口"),
    ] {
        assert!(
            js.contains(needle),
            "findbar.js 缺少关键锚点 `{needle}`：{why}"
        );
    }
    assert!(
        count_code_lines(FINDBAR_JS, "stopImmediatePropagation()") >= 3,
        "Ctrl+F / Esc / Enter / F3 都必须阻止页面自己继续处理这个按键"
    );
}
