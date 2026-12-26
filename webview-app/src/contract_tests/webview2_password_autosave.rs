//! WebView2 网页密码自动保存开关的静态契约（Windows）。
//!
//! 背景：WebView2 的 `IsPasswordAutosaveEnabled` **默认 false** —— 不弹「保存/更新密码？」
//! 气泡、不保存新密码（一般表单自动填充是另一个独立开关、默认 true），与 Electron 壳的
//! 默认开启不对齐。`webview_hooks.rs` 必须在每个 CoreWebView2 的钩子注册阶段按
//! `settings.json` 的 `password_save_enabled`（默认 true）显式设置（2026-12-25 起可关闭）。
//! COM 调用无法在单测里执行，这里用源码断言把「开关确实接上、默认开启、切换立即生效」钉死，
//! 防止误删或写死成常量。
//! 被测真源：Windows WebView2 钩子注册代码本体、`settings.rs::save_settings`、`model.rs`。
//! ⚠️ 唯一使用点的测试是 `#[cfg(windows)]`，Linux / Android 下常量无消费方 ⇒ dead_code
//!    （架构审查 P2-2 已取消 crate 级豁免），故常量与测试同挂 `cfg(windows)`。
#[cfg(windows)]
const HOOKS_RS: &str = include_str!("../webview_hooks.rs");
#[cfg(windows)]
const SETTINGS_RS: &str = include_str!("../settings.rs");
#[cfg(windows)]
const MODEL_RS: &str = include_str!("../model.rs");

#[cfg(windows)]
#[test]
fn enabled_via_settings4_on_every_webview() {
    assert!(
        HOOKS_RS.contains("ICoreWebView2Settings4"),
        "密码自动保存必须通过 ICoreWebView2Settings4（Runtime 1.0.902+）操作；\
             不要换成门槛更高的 ICoreWebView2Profile6（1.0.1823+）"
    );
    assert!(
        HOOKS_RS.contains("SetIsPasswordAutosaveEnabled(enabled)"),
        "register_webview_hooks 必须按开关显式设置 IsPasswordAutosaveEnabled：\
             WebView2 该属性默认 false，不设置就不会弹「保存密码」"
    );
    assert!(
        HOOKS_RS.contains("password_save_enabled(app)"),
        "窗口注册钩子时必须读当前设置（默认开启），不得写死 true / false"
    );
    assert!(
        HOOKS_RS.contains("pub(crate) fn apply_password_autosave"),
        "必须有「把开关应用到全部已存在窗口」的入口（该属性是 per-webview 的）"
    );
    assert!(
        SETTINGS_RS.contains("apply_password_autosave(&app, new_settings.password_save_enabled)"),
        "save_settings 必须在 password_save_enabled 变化时立即应用到全部窗口，不能等重启"
    );
    assert!(
        MODEL_RS.contains("#[serde(default = \"default_true\")]"),
        "旧版 settings.json 缺 password_save_enabled 时必须按 true 解析（不影响已有安装）"
    );
}
