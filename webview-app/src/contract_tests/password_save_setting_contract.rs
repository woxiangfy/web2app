//! 「保存网页登录账号密码」设置开关的跨壳静态契约（2026-12-25）。
//!
//! 需求：密码保存默认开启，但设置页可以取消；**已有安装（旧 `settings.json` 缺字段）必须
//! 继续按开启处理**。最容易静默退化的三类点：
//!   ① 旧文件缺字段被反序列化成 `false`（升级后用户突然不保存密码）；
//!   ② 共用设置页漏掉勾选框 / 读回 / 保存载荷（界面勾了不生效，或保存把开关重置）；
//!   ③ 两壳各自漏接：Tauri `save_settings` 不应用到已开窗口 / Electron `w2a:pwd-*` 不拦。
//! 断言一律先剥注释，避免注释里的字面量造成假绿。

use super::{has_code_line, strip_line_comments};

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

const SETTINGS_HTML: &str = include_str!("../../dist/settings.html");
const MODEL_RS: &str = include_str!("../model.rs");
const SETTINGS_RS: &str = include_str!("../settings.rs");
const ELECTRON_SETTINGS_TS: &str = include_str!("../../../electron-app/src/main/settings.ts");
const ELECTRON_APP_IPC_TS: &str = include_str!("../../../electron-app/src/main/app-ipc.ts");

#[test]
fn default_is_true_and_missing_field_stays_enabled_on_both_shells() {
    // Rust：真实反序列化验证（旧文件没有该字段）
    let s: crate::model::Settings = serde_json::from_str(
        r#"{"wake_hotkey":{"ctrl":false,"alt":false,"shift":false,"key":""},"tray_enabled":true,"minimize_on_close":false,"float_enabled":false,"theme":"dark"}"#,
    )
    .expect("旧 settings.json 必须仍可解析");
    assert!(
        s.password_save_enabled,
        "旧文件缺 password_save_enabled 时必须按 true 解析（不影响已有安装）"
    );
    assert!(
        crate::model::Settings::default().password_save_enabled,
        "默认必须开启密码保存"
    );

    // Rust 字段级：必须是「缺省 true」而不是 bool 默认 false
    let model = strip_line_comments(MODEL_RS);
    assert!(
        model.contains("#[serde(default = \"default_true\")]"),
        "model.rs 的 password_save_enabled 必须带 #[serde(default = \"default_true\")]"
    );
    assert!(
        model.contains("password_save_enabled: true,"),
        "model.rs 的 Default 实现必须把 password_save_enabled 置 true"
    );

    // Electron：DEFAULT_SETTINGS 与 parseSettings 缺省都必须是 true
    let ts = strip_line_comments(ELECTRON_SETTINGS_TS);
    assert!(
        ts.contains("password_save_enabled: true,"),
        "settings.ts 的 DEFAULT_SETTINGS 必须含 password_save_enabled: true"
    );
    assert!(
        ts.contains(
            "password_save_enabled: toBool(o.password_save_enabled, DEFAULT_SETTINGS.password_save_enabled)"
        ),
        "parseSettings 缺字段时必须回落到默认值 true"
    );
    assert!(
        ts.contains(
            "password_save_enabled: bool(o.password_save_enabled, current.password_save_enabled)"
        ),
        "mergeIncomingSettings 缺省字段必须沿用当前值（兜底页不得重置开关）"
    );
}

#[test]
fn settings_page_offers_checkbox_and_submits_it() {
    let html = strip_line_comments(&strip_html_comments(SETTINGS_HTML));
    assert!(
        html.contains("id=\"passwordSaveEnabled\""),
        "设置页必须有密码保存勾选框 #passwordSaveEnabled"
    );
    assert!(
        html.contains("s.password_save_enabled !== false"),
        "设置页加载时必须回显开关，且缺省 / undefined 按开启处理"
    );
    assert!(
        html.contains(
            "password_save_enabled: document.getElementById(\"passwordSaveEnabled\").checked"
        ),
        "保存载荷必须带上 password_save_enabled（漏掉 = 保存后开关不落盘）"
    );
}

#[test]
fn both_shells_apply_the_switch() {
    // Tauri：保存设置时立刻把开关变化应用到全部已存在窗口（新窗口在注册钩子时读设置）
    assert!(
        SETTINGS_RS.contains("apply_password_autosave(&app, new_settings.password_save_enabled)"),
        "Tauri save_settings 必须在 password_save_enabled 变化时应用开关"
    );
    // Electron：主进程 IPC 按开关拒绝暂存 / 落盘（lookup 仍放行，已保存密码继续自动填充）
    let ipc = strip_line_comments(ELECTRON_APP_IPC_TS);
    assert!(
        has_code_line(
            ELECTRON_APP_IPC_TS,
            "if (!deps.getSettings().password_save_enabled)"
        ),
        "Electron w2a:pwd-stage / w2a:pwd-commit 必须按 password_save_enabled 拦住保存"
    );
    let lookup = ipc
        .split("ipcMain.handle('w2a:pwd-lookup'")
        .nth(1)
        .and_then(|s| s.split("ipcMain.handle('w2a:pwd-stage'").next())
        .expect("app-ipc.ts 必须保留 w2a:pwd-lookup / w2a:pwd-stage");
    assert!(
        !lookup.contains("password_save_enabled"),
        "查询不得被开关拦截：关闭保存后已保存的密码仍应自动填充（与 WebView2 一致）"
    );
}
