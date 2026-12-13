# Android 专项 · 数据落点、包名与 tauri.conf 字段

> 分册 · 上级索引 [Android 专项](../android.md)（**章节号沿用原编号，未重排**）

---

## 数据存在哪 / 包名 / tauri.conf 字段

**Android 端应用的数据存在哪？**（下文中 `<pkg>` = 构建时的应用包名，即打包工作流在 `android init` 前
由 `app_name` 清洗后写入 `tauri.conf.json` 的 `identifier` = **`com.web2app.<app_name 清洗值>`**
（仓库里 `tauri.conf.json` 的静态值只是占位；本地不跑工作流直接 `cargo tauri android` 构建时才会用到它）；
`<app_name>` = 打包配置里的 `app_name`，清洗掉非法字符后的值）

- **设置文件**：`/data/data/<pkg>/<app_name>/settings.json`
- **WebView 数据**（Cookie / localStorage / IndexedDB）：`/data/data/<pkg>/app_webview/`
- **缓存**：`/data/data/<pkg>/cache/`
- **日志**：`/data/data/<pkg>/logs/`

注意 Tauri 移动端的 `app_config_dir()` **不会再拼 identifier**，它直接返回应用私有根目录
`/data/data/<pkg>`（见 `tauri/src/path/android.rs` → `PathPlugin.kt` 的 `getConfigDir` =
`activity.dataDir`），与桌面端「基础目录 + identifier」的行为不同——所以取值后**不能再取 parent**，
否则会跳到 `/data/data`（不可写，且与其它包名冲突）。代码已按平台分别处理（见 `src/settings.rs`）。

这些目录都是**应用私有目录**：未 root / 非 debug 包在文件管理器里看不到，**卸载应用即被系统清空**。
排查时可用 `adb shell run-as <pkg> ls files/` 查看。
（构建产物 APK 不在手机上，而在构建机的 `gen/android/app/build/outputs/apk/`，CI 签名后上传为 artifact。）

**`cargo run` 报 `unknown field package` / `targetSdkVersion` / `permissions`（build script 阶段）**：
`tauri-build` 对 `bundle.android` 只识别少量字段，本仓的 `tauri.conf.json` 因此**只写 `minSdkVersion`**（实测当前依赖 `tauri-utils 2.10.1` 的 `AndroidConfig` 只认 `minSdkVersion` / `versionCode` / `autoIncrementVersionCode` / `debugApplicationIdSuffix` 四个键，且 `deny_unknown_fields`；**应用包名只能取自 `identifier`**）。
`package` / `targetSdkVersion` / `useKotlin` / `permissions` 写进去会在**桌面**构建时同样报错（`tauri-build`
始终解析整份 `tauri.conf.json`）。处理方式是**保持精简**，其余在 `cargo tauri android init` 生成
`gen/android` 后于原生工程里配置 —— **不要为了凑这些字段去升级依赖**。

> ⚠️ 但这不等于「Tauri 版本不许动」：**v1.80 已把 tauri 升到 2.12.1**（wry 0.57 / tao 0.37），
> 目的是让 `tauri-runtime-wry` 透传 `no_redirection_bitmap`（球窗真逐像素 alpha，见 [float-ball.md](../float-ball.md)）。
> 升级本身不是禁区，代价是必须逐项复验 WebView2 钩子（`webview_hooks.rs` 的初始化脚本、新窗口、下载、
> 右键）与多页签链路；本仓 v1.80 的升级经 `cargo check` 零涟漪 + 全量测试通过，尚未在真机复验。

**换产品名 / 包名**：改 `Cargo.toml` 的 `package.name`（决定 exe / 进程名）、`tauri.conf.json` 的
`productName`（决定窗口标题 / 托盘提示）即可。**Android 应用包名不再手改 `identifier`**：打包工作流会在
`android init` 之前按打包配置里的 `app_name` 自动把 `identifier` 改写成 `com.web2app.<清洗值>`
（清洗规则见 `docs/packaging-config.md` §4.2）。若直接跑 `cargo tauri android`（不经工作流），才会用到
`tauri.conf.json` 里的静态 `identifier`——此时请自行确保它已是你要的包名（Tauri 2 的 `bundle.android`
尚不支持 `package` 字段，包名只能取自 `identifier`）。不同 `app_name` 的 APK 包名不同、可以在同一台手机共存（否则全都叫 `com.example.web2app` 会互相覆盖安装）。
