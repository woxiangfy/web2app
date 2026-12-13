//! 安装版 / 绿色版的 WebView2 兜底契约（2026-11-26）。
//!
//! 背景：`webviewInstallMode` 是 Tauri 的**默认行为**（`downloadBootstrapper{silent:true}`），
//! 配置里不写也生效 —— 于是「有没有做 WebView2 安装检查」在代码里完全看不出来：
//! 有人为了瘦身补一行 `skip`、或将来默认值变更，都会静默丢掉安装器的兜底，
//! 直到有人在没有运行时的机器上双击安装包才发现。
//!
//! 这里把三件事钉死：
//! ① 安装器显式声明 `embedBootstrapper`（引导器打进安装包，MSI 不再依赖 PowerShell 联网下载）；
//! ② 绿色版的启动守卫必须挂在 `tauri::Builder::default()` **之前**（晚了 WebView 已经建失败）；
//! ③ 守卫必须探到三处注册表位置 + wry 的固定运行时环境变量（少一处就会对「按用户安装」误报）。
//!

/// 被测真源：`tauri.conf.json` / `src/lib.rs` / `src/webview2_guard.rs`。
const TAURI_CONF: &str = include_str!("../../tauri.conf.json");
const LIB_RS: &str = include_str!("../lib.rs");
const GUARD_RS: &str = include_str!("../webview2_guard.rs");

/// ① 安装器必须显式声明在安装包里自带 WebView2 引导器（且静默）。
#[test]
fn installer_declares_embedded_webview2_bootstrapper() {
    let conf: serde_json::Value =
        serde_json::from_str(TAURI_CONF).expect("tauri.conf.json 必须是合法 JSON");
    let mode = &conf["bundle"]["windows"]["webviewInstallMode"];
    assert_eq!(
        mode["type"], "embedBootstrapper",
        "bundle.windows.webviewInstallMode 必须显式写 embedBootstrapper：\
         缺省值会被将来升级/误改悄悄带走，skip 则等于不装（我们要求安装时兜底）"
    );
    assert_eq!(
        mode["silent"], true,
        "安装器的 WebView2 引导器必须静默安装（silent=true），不要弹出二次确认"
    );
}

/// ② 绿色版守卫必须在 Builder 之前执行（且确实只有一处调用）。
#[test]
fn runtime_guard_runs_before_the_builder() {
    let src = super::strip_line_comments(LIB_RS);
    let guard = src.find("webview2_guard::ensure_installed()").expect(
        "run() 里必须调用 webview2_guard::ensure_installed()：绿色版缺 WebView2 否则是无声失败",
    );
    let builder = src
        .find("tauri::Builder::default()")
        .expect("run() 里的 tauri::Builder::default() 不见了");
    assert!(
        guard < builder,
        "ensure_installed() 必须排在 tauri::Builder::default() 之前：WebView2 创建失败发生在 build()，晚了就来不及提示"
    );
}

/// ③ 守卫的探测面：三处注册表视图 + wry 的固定运行时覆盖，缺一不可。
#[test]
fn runtime_guard_probes_all_install_locations() {
    let src = super::strip_line_comments(GUARD_RS);
    for needle in [
        "HKEY_LOCAL_MACHINE, RRF_SUBKEY_WOW6432KEY", // 系统安装·32 位视图（WOW6432Node）
        "HKEY_LOCAL_MACHINE, RRF_SUBKEY_WOW6464KEY", // 系统安装·64 位视图
        "HKEY_CURRENT_USER, RRF_SUBKEY_WOW6464KEY",  // 按用户安装
        "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER",        // wry 的固定运行时覆盖
        "MessageBoxW",                               // 缺失时必须给用户可见提示
    ] {
        assert!(
            src.contains(needle),
            "webview2_guard.rs 缺探测/提示项：{needle}（少一项就会把已安装判成缺失，或反过来无声失败）"
        );
    }
}
