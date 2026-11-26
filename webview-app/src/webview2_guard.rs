//! Windows 专属：启动前检查 WebView2 运行时是否可用，缺失时给出可执行的提示。
//!
//! ## 为什么需要（安装器已有一层，但绿色版没有）
//! 安装包（MSI / NSIS）里的 WebView2 兜底由 Tauri 打包器生成（`bundle.windows.webviewInstallMode`
//! 显式配成 `embedBootstrapper`，见 `tauri.conf.json`）：安装时探测注册表，缺失就静默装。
//! 但 **`--no-bundle` 出来的单文件绿色版不经过安装器**：缺运行时的时候 `tauri::Builder::build`
//! 直接失败，而 `main.rs` 带 `windows_subsystem = "windows"` ⇒ stderr 无处可去，用户看到的是
//! 「双击没有任何反应」。这里把那条无声失败换成一句能看懂的提示 + 官方下载入口。
//!
//! ## 判据与 Tauri / wry 保持一致
//! 1. `WEBVIEW2_BROWSER_EXECUTABLE_FOLDER` 指向存在的目录（wry 的固定运行时覆盖方式）；
//! 2. 注册表三处客户端键之一有非空 `pv`（与安装器 WXS/NSIS 模板探测的三处完全一致）：
//!    - `HKLM\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-…}`（32 位视图）
//!    - `HKLM\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-…}`（64 位视图）
//!    - `HKCU\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-…}`（按用户安装）
//!
//! ## 约束
//! 只在 `web2app_lib::run()` 的**最前面**调用一次（早于任何 WebView 创建）；本模块不持有状态，
//! 也不参与 Tauri 生命周期。Windows 以外的目标整模块不编译（`lib.rs` 的 `#[cfg(windows)]`）。

use std::ffi::{c_void, OsStr};
use std::path::Path;

use windows::core::PCWSTR;
use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::System::Registry::{
    RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, REG_ROUTINE_FLAGS, RRF_RT_REG_SZ,
    RRF_SUBKEY_WOW6432KEY, RRF_SUBKEY_WOW6464KEY,
};
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::{
    MessageBoxW, IDOK, MB_ICONWARNING, MB_OKCANCEL, SW_SHOWNORMAL,
};

/// WebView2 客户端注册表键（与 Tauri 安装器模板里的探测位置逐字一致）。
const CLIENT_KEY: &str =
    r"SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
/// 固定运行时覆盖（wry 同样认这个环境变量）：非空且目录存在即视为可用。
const FIXED_RUNTIME_ENV: &str = "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER";
/// 微软官方 Evergreen Bootstrapper 的固定跳转链接（与安装器里用的是同一个）。
const DOWNLOAD_URL: &str = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";

/// 启动守卫：缺 WebView2 时弹窗提示并打开官方下载链接；已安装则什么都不做。
///
/// ⚠️ 必须在 `tauri::Builder` 构建**之前**调用，否则 WebView 创建已经先失败了。
pub fn ensure_installed() {
    let installed = runtime_present(
        std::env::var_os(FIXED_RUNTIME_ENV).as_deref(),
        &[
            read_pv(HKEY_LOCAL_MACHINE, RRF_SUBKEY_WOW6432KEY),
            read_pv(HKEY_LOCAL_MACHINE, RRF_SUBKEY_WOW6464KEY),
            read_pv(HKEY_CURRENT_USER, RRF_SUBKEY_WOW6464KEY),
        ],
    );
    if !installed {
        warn_and_open_download();
    }
}

/// 纯判据（可单测）：固定运行时目录存在，或任一处注册表 `pv` 非空，都算已安装。
fn runtime_present(fixed_runtime: Option<&OsStr>, pv_values: &[Option<String>]) -> bool {
    let fixed_ok = fixed_runtime
        .filter(|s| !s.is_empty())
        .is_some_and(|s| Path::new(s).is_dir());
    fixed_ok || pv_values.iter().flatten().any(|v| !v.trim().is_empty())
}

/// 读一处客户端的 `pv` 值（空串按「未安装」处理，与安装器里的 `NOT(INSTALLED_WEBVIEW2_VERSION)` 同义）。
fn read_pv(root: HKEY, view: REG_ROUTINE_FLAGS) -> Option<String> {
    let subkey = to_wide(CLIENT_KEY);
    let value = to_wide("pv");
    let mut buf = [0u16; 128];
    let mut size = (buf.len() * std::mem::size_of::<u16>()) as u32;
    let status = unsafe {
        RegGetValueW(
            root,
            PCWSTR(subkey.as_ptr()),
            PCWSTR(value.as_ptr()),
            RRF_RT_REG_SZ | view,
            None,
            Some(buf.as_mut_ptr().cast::<c_void>()),
            Some(&mut size),
        )
    };
    if status != ERROR_SUCCESS {
        return None;
    }
    // `size` 是字节数且含结尾 NUL；实际字符数按第一个 NUL 截断更稳妥。
    let len = buf.iter().position(|&c| c == 0).unwrap_or(0);
    let v = String::from_utf16_lossy(&buf[..len]).trim().to_string();
    (!v.is_empty()).then_some(v)
}

/// 缺失时的提示：确定 → 打开官方下载；取消 → 安静退出（不再往下建窗口）。
fn warn_and_open_download() {
    // 标题/文案用编译期的显示名（`TITLE`，缺省回落 `APP_NAME`），白标包不会显示「Web2App」。
    let title = crate::config::TITLE;
    let text = to_wide(&format!(
        "未检测到 WebView2 运行时，{title} 无法启动。\n\n\
         WebView2 是 Windows 上的浏览器内核组件，绝大多数 Windows 10/11 已自带；\n\
         本机缺失时请安装后再打开本应用。\n\n\
         点击「确定」打开微软官方下载（运行下载到的 MicrosoftEdgeWebview2Setup.exe 即可）。"
    ));
    let caption = to_wide(title);
    let choice = unsafe {
        MessageBoxW(
            None,
            PCWSTR(text.as_ptr()),
            PCWSTR(caption.as_ptr()),
            MB_OKCANCEL | MB_ICONWARNING,
        )
    };
    if choice != IDOK {
        return;
    }
    let url = to_wide(DOWNLOAD_URL);
    let verb = to_wide("open");
    unsafe {
        ShellExecuteW(
            None,
            PCWSTR(verb.as_ptr()),
            PCWSTR(url.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        );
    }
}

fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_registry_hit_and_no_fixed_runtime_means_missing() {
        assert!(!runtime_present(None, &[None, None, None]));
        // 空串 / 纯空白 = 未安装（安装器的 NOT(INSTALLED_WEBVIEW2_VERSION) 同义）
        assert!(!runtime_present(
            None,
            &[Some(String::new()), Some("  ".into())]
        ));
    }

    #[test]
    fn any_registry_pv_counts_as_installed() {
        assert!(runtime_present(
            None,
            &[None, Some("120.0.2210.144".into()), None]
        ));
        // 按用户安装（HKCU）也算
        assert!(runtime_present(
            None,
            &[None, None, Some("120.0.2210.144".into())]
        ));
    }

    #[test]
    fn existing_fixed_runtime_folder_counts_as_installed() {
        let dir = std::env::temp_dir();
        assert!(runtime_present(Some(dir.as_os_str()), &[None, None, None]));
        // 指向不存在的目录仍然是缺失
        let missing = dir.join("web2app-webview2-not-here");
        assert!(!runtime_present(
            Some(missing.as_os_str()),
            &[None, None, None]
        ));
    }
}
