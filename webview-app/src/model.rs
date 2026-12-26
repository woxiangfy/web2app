//! 跨壳数据契约：`settings.json` 里「设置」那一段的形状（纯数据，无行为）。
//!
//! 为什么单独成模块（架构审查 2026-11-19，闭环 `docs/architecture-todo.md` P-R1）：
//! 这两个结构原先住在 `settings.rs`，而持久化层 `store.rs` 的 `Document` 又要以
//! `settings: Settings` 作为字段类型 ⇒ 依赖图成环
//! （`settings → store` 调用读写、`store → settings` 引用类型）。Rust 同 crate 内允许这种
//! 环，编译零告警，但语义上「持久化层被迫向上引用业务层的数据模型」是反的。
//!
//! 把纯数据下沉到本模块后方向变成单向：
//!   · `store → model`（持久化认识形状，不认识业务）；
//!   · `settings → model`（业务层再用 re-export 保持 `crate::settings::Settings` 这个旧路径可用，
//!     调用点无需改动）；
//!   · 本模块**不引用任何 crate 内其它模块**（只有 serde），因此不可能再造出新环。
//!
//! ⚠️ 这里只放「会落盘 / 跨壳共享」的类型。命令返回形态（如 `SettingsView`）、校验规则、
//!    窗口与副作用编排都留在 `settings.rs` —— 那些是行为，不是契约。

use serde::{Deserialize, Serialize};

/// 窗口主题偏好（跨壳契约：`"system"` / `"light"` / `"dark"`，缺省 `"system"`）。
///
/// 与 Electron 侧 `settings.ts::ThemeMode` 逐字一致：旧 `settings.json` 没有该字段时
/// 按 `System` 解析（`#[serde(default)]`），不会让整份设置回默认。
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ThemeMode {
    /// 跟随系统（默认）
    #[default]
    System,
    /// 强制浅色
    Light,
    /// 强制深色
    Dark,
}

/// serde 缺字段默认值：`password_save_enabled` 缺省必须为 true（旧配置兼容）。
fn default_true() -> bool {
    true
}

/// 应用设置（持久化到 JSON）。
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Settings {
    /// 唤醒快捷键（显示 / 隐藏主窗口）。
    pub wake_hotkey: Hotkey,
    /// 是否启用系统托盘图标。
    pub tray_enabled: bool,
    /// 关闭窗口时是否最小化到托盘（需同时启用托盘图标，否则关闭即退出）。
    pub minimize_on_close: bool,
    /// 是否启用桌面悬浮小窗（仅 Windows 桌面端有实际行为；其他平台只持久化该开关）。
    /// `#[serde(default)]`：旧版 settings.json 没有这一字段时按 false 解析，不至于整份失效。
    #[serde(default)]
    pub float_enabled: bool,
    /// 窗口主题：跟随系统（默认）/ 浅色 / 深色。旧版文件缺该字段时按 system 解析。
    #[serde(default)]
    pub theme: ThemeMode,
    /// 是否保存网页登录账号密码（默认开启）。
    /// `#[serde(default = "default_true")]`：旧版 settings.json 缺该字段时按 true 解析
    /// （不能落成 bool 默认的 false，否则已有安装升级后会静默关闭密码保存）。
    #[serde(default = "default_true")]
    pub password_save_enabled: bool,
    /// 启动时检测到「主进程判为不合法」的旧快捷键后留下的提示（给人看的原因）。
    /// `#[serde(skip)]` ⇒ **不写进 settings.json**，也不从设置页的保存载荷里读；
    /// 只经 `get_settings` 的 `SettingsView` 发给设置页一次，保存成功后自然归空。
    #[serde(skip)]
    pub(crate) hotkey_notice: String,
}

/// 唤醒快捷键结构。key 为 JS KeyboardEvent.code（如 "Digit4" / "F1" / "KeyA"），
/// 可与 Code::from_str 互转；修饰键由三个布尔开关表示。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Hotkey {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub key: String,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            // 默认【不设置】唤醒快捷键：key 为空字符串表示“未启用”。
            // 用户可在设置页自行捕获一个组合键，保存后立即生效。
            wake_hotkey: Hotkey {
                ctrl: false,
                alt: false,
                shift: false,
                key: String::new(),
            },
            // 默认【不启用】系统托盘。
            tray_enabled: false,
            // 默认【关闭窗口即退出程序】，而非最小化到托盘（无托盘时本也无从最小化）。
            minimize_on_close: false,
            // 默认【不启用】桌面悬浮小窗。
            float_enabled: false,
            // 默认【跟随系统】主题。
            theme: ThemeMode::System,
            // 默认【开启】网页登录密码保存（已有安装升级后也按开启处理）。
            password_save_enabled: true,
            // 进程内提示：默认没有。
            hotkey_notice: String::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 旧版 `settings.json` 缺 `float_enabled` 时按 false 解析，其余字段不受影响。
    #[test]
    fn missing_float_enabled_defaults_to_false() {
        let v: serde_json::Value = serde_json::json!({
            "wake_hotkey": {"ctrl": true, "alt": false, "shift": false, "key": "KeyQ"},
            "tray_enabled": true,
            "minimize_on_close": true
        });
        let s: Settings = serde_json::from_value(v).expect("旧文件必须仍可解析");
        assert!(!s.float_enabled);
        assert!(s.tray_enabled);
        assert_eq!(s.wake_hotkey.key, "KeyQ");
    }

    /// 旧版 `settings.json` 缺 `theme` 时按跟随系统解析（与 Electron parseSettings 同语义）。
    #[test]
    fn missing_theme_defaults_to_system() {
        let v: serde_json::Value = serde_json::json!({
            "wake_hotkey": {"ctrl": false, "alt": false, "shift": false, "key": ""},
            "tray_enabled": false,
            "minimize_on_close": false,
            "float_enabled": true
        });
        let s: Settings = serde_json::from_value(v).expect("旧文件必须仍可解析");
        assert_eq!(s.theme, ThemeMode::System);
        // 主题序列化为小写字符串，与 Electron 侧逐字一致
        assert_eq!(serde_json::to_string(&ThemeMode::Dark).unwrap(), "\"dark\"");
    }

    /// 旧版 `settings.json` 缺 `password_save_enabled` 时按**开启**解析（不改变已有安装行为）。
    #[test]
    fn missing_password_save_enabled_defaults_to_true() {
        let v: serde_json::Value = serde_json::json!({
            "wake_hotkey": {"ctrl": false, "alt": false, "shift": false, "key": ""},
            "tray_enabled": true,
            "minimize_on_close": false,
            "float_enabled": false,
            "theme": "dark"
        });
        let s: Settings = serde_json::from_value(v).expect("旧文件必须仍可解析");
        assert!(s.password_save_enabled, "缺字段必须默认开启密码保存");
        assert_eq!(s.theme, ThemeMode::Dark);
    }

    /// 显式关闭必须原样落盘 / 读回，且默认值确实是 true。
    #[test]
    fn password_save_enabled_roundtrip_and_default() {
        assert!(
            Settings::default().password_save_enabled,
            "默认必须开启密码保存"
        );
        let s = Settings {
            password_save_enabled: false,
            ..Settings::default()
        };
        let json = serde_json::to_string(&s).unwrap();
        assert!(json.contains("\"password_save_enabled\":false"), "{json}");
        let back: Settings = serde_json::from_str(&json).unwrap();
        assert!(!back.password_save_enabled);
    }

    /// `hotkey_notice` 是进程内提示：不落盘、也不从保存载荷里读。
    #[test]
    fn hotkey_notice_is_not_serialized() {
        let s = Settings {
            hotkey_notice: "旧快捷键已失效".to_string(),
            ..Settings::default()
        };
        let json = serde_json::to_string(&s).unwrap();
        assert!(
            !json.contains("hotkey_notice"),
            "进程内提示不得写进 settings.json：{json}"
        );
        let back: Settings = serde_json::from_str(&json).unwrap();
        assert!(back.hotkey_notice.is_empty());
    }
}
