# Android 端优化清单与实施跟踪 · 实施约定与总映射矩阵

> 分册 · 上级索引 [Android 端优化清单与实施跟踪](../android-improvements.md)（**章节号沿用原编号，未重排**）

---

## 0. 实施约定（与现有架构同构，不引入新插件）

1. **补丁一律走 CI Python 脚本**：`gen/android` 由 `cargo tauri android init` 每次重新生成，
   任何对生成工程（`MainActivity.kt`、wry 的 `RustWebViewClient.kt`、`AndroidManifest.xml`）的
   修改都必须落在 `.github/scripts/patch-android-*.py`，并被 **两个** workflow
   （`build-custom.yml`、`release.yml`）的 android job 在 init 后依次调用。
   **固定顺序（2026-10-15 起）**：
   **prepare-wry-kotlin → 注入 gradle 补丁任务链**（两个前置环节，2026-10-15 新增，见下）→
   insets → back → download → **extras** → schemes →
   **fullscreen → permissions → cleartext → splash-theme**（extras 复用 download 建好的
   `onWebViewCreate` 且调用必须排在其后；它改的是 `onPageFinished`，与改
   `shouldOverrideUrlLoading` 的 schemes 互不耦合；fullscreen 整体替换
   `RustWebChromeClient` 的 onShow/onHide 两方法；permissions 只动 AndroidManifest 且与
   download 各用各的 marker；cleartext 写 `res/xml` 并改 Manifest 的明文开关，与 permissions
   同文件但属性不重叠，2026-11-14 起取代原先 CI 里的全局 `usesCleartextTraffic=true` sed；
   splash-theme 只写 `res/values` 与主题 item，与 cleartext 的 `res/xml` 不重叠）。
   - **为什么需要两个前置环节**：wry 的 Kotlin 文件（RustWebViewClient 等）不是 init 产物，
     而是 wry `build.rs` 在 **Rust 编译期**才生成到 `java/<包名>/generated/`，补丁脚本在
     build 之前跑会 `FileNotFoundError`；且 build.rs 编译时还会覆盖提前打的补丁。
     `prepare-wry-kotlin.py` 先复刻 build.rs 把 9 个模板生成到 `generated/`（让首轮补丁可跑），
     `inject-gradle-patch-task.py` 往 `app/build.gradle.kts` 注入任务链，在 build.rs 覆盖后、
     Kotlin 编译前用内置 `Exec` 任务（Gradle 9 已移除 `Project#exec`，且模板开了
     configuration-cache）按 `rustBuild<变体> → patchWry<变体>Step0..2 → compile<变体>Kotlin`
     的同名变体配对重放 extras → schemes → fullscreen（MainActivity 系补丁不被覆盖，无需重放）。
     细节与排障全过程见 `docs/changes/2026-10-15.md`。
2. **每个补丁脚本必须带 `--selftest`**（合成源码夹具 + 幂等断言），并登记进
   `ci.yml` 的 `config-contract` 作业门禁。
3. 工程根解析只允许用 `.github/scripts/android_gen.py` 的 `resolve_gen_root()`，
   不再写死 `webview-app/gen/android`（2026-10-13 的静默中断教训见该模块头注释）。
4. 纯 Rust / 注入脚本的改动走双壳契约测试；Android 专属（`mobilebar.*`）只需 Tauri 门禁。
5. 打包配置语义变更必须 Python 解析器与 `scripts/packlib/parser.mjs`（Node 复刻）双侧同步，
   并跑 `node scripts/pack-local.mjs --parity`。

## 1. 总映射矩阵

> ⚠️ **改本清单任何一项之前先读 [`android-packaging-freeze.md`](../android-packaging-freeze.md)**：
> 打包链是下游项目的参照实现，只有 L0 恒需常量 / L1 可选能力 / L2 版本适配三类变化被允许；
> 产品输入面（`APP_NAME` / `TITLE` / `VERSION` / `ANDROID_PERMISSIONS`）已被契约测试 ⑨ 冻结。

| # | 优先级 | 事项 | 状态 | 落地位置 |
| --- | --- | --- | --- | --- |
| 1 | P0 | 文件下载接管（DownloadManager + 长按存图） | ✅ 已实施（2026-10-14） | `patch-android-download.py` |
| 2 | P0 | 外部 scheme 外跳（tel/mailto/weixin/intent…） | ✅ 已实施（2026-10-14） | `patch-android-schemes.py` |
| 3 | P0 | Android + URL 内嵌账号密码 + 直连 = 打包期硬失败 | ✅ 已实施（2026-10-14） | `parse-packaging-config.py --target android` + Node 复刻 |
| 4 | P1 | Android 清除浏览数据入口（桥内补全配方，详见 §2 #4/#8） | ✅ 已实施（2026-10-14） | `patch-android-extras.py`（JS 原生桥，**非** `web_data.rs`）+ 更多面板 |
| 5 | P1 | 相机 / 麦克风 / 定位权限声明 | ✅ 已实施（2026-10-14） | 打包字段 `android_permissions`（21 键）+ `patch-android-permissions.py` |
| 6 | P1 | 网页视频全屏（wry 0.57 的 onShowCustomView 是空实现） | ✅ 已实施（2026-10-14） | `patch-android-fullscreen.py`（整体替换 onShow/onHide） |
| 7 | P1 | `target=_blank` / `window.open` 拦截进移动页签 | ✅ 已实施（2026-10-14） | `src/mobilebar/tabs.js` blank guard + `mobilebar.rs` 新事件 `web2app:open-tab` |
| 8 | P1 | 底栏「更多」面板（刷新 / 复制链接 / 分享 / 浏览器打开 / 清数据 / 退出） | ✅ 已实施（2026-10-14）；2026-11-20 按产品需求精简为**只留清数据 / 退出**（含地址展示在内的其余全部下线） | `src/mobilebar/more.js` + `patch-android-extras.py`（Kotlin 桥；`mobilebar.rs` 零改动） |
| 9 | P2 | 返回键优先关闭页签列表面板等浮层 | ✅ 已实施（2026-11-14） | `patch-android-back.py`（`evaluateJavascript` 续延）+ `core.js::closeSheetIfOpen` |
| 10 | P2 | 无历史时「再按一次退出」而不是立即 finish | ✅ 已实施（2026-11-14） | `patch-android-back.py`（Toast + 2s 窗口） |
| 11 | P2 | 页签切换重载丢状态：先文案明示，后评估快照 | ✅ 文案已实施（2026-11-14）；❌ 快照不做（与 #17 同判据）；2026-11-20 文案行与「＋ 新建标签」一并按产品需求下线 | `src/mobilebar/tabs.js` 面板 `.w2m-hint`（已删） |
| 12 | P2 | 软键盘弹出时底栏让位（visualViewport） | ✅ 已实施（2026-11-14） | `src/mobilebar/bottom_space.js::installKeyboardAvoid` |
| 13 | P2 | 暗色启动底色（原生主题 `windowBackground` 随系统日夜） | ✅ 已实施（2026-11-14） | `patch-android-splash-theme.py`（纯资源；Rust 侧一行未改） |
| 14 | P2 | DNS TXT 解析结果持久化（冷启动秒开 + 后台静默更新） | ❌ 不做（2026-11-14 决策，理由见 §5） | — |
| 15 | P2 | 代理模式可达性探测穿到真实上游（而非只探 127.0.0.1） | ✅ 已实施（2026-11-14） | `bootstrap.rs::probe_target` + `probe_auth_message` |
| 16 | P2 | 平板 / 横屏底栏限宽居中 | ✅ 已实施（2026-11-14） | `src/mobilebar/core.js` 宽屏断点 |
| 17 | P2 | 移动页签记录跨启动持久化 | ❌ 不做（2026-11-14 决策，理由见 §5） | — |
| 18 | 兼容 | 明文流量放行：本地代理与 http 站点直连均可用（networkSecurityConfig） | ✅ 已实施（2026-11-14；收紧后当日回退） | `patch-android-cleartext.py`（替代 workflow 内 sed） |
| 19 | 分发 | 增加 x86_64 / universal APK；评估 AAB | ❌ 不做（2026-11-14 决策，理由见 §5） | — |
| 20 | 流程 | 真机能力验收清单入回归（见 [03 分册](03-backlog-and-closures.md) §4） | 进行中（§4 即清单） | 每次打包后人工执行 |
| 21 | P0 | 恒需 `ACCESS_NETWORK_STATE`：hickory 读系统 DNS 走 JNI `getActiveNetwork()`，缺权限 ⇒ 启动期「解析目标地址失败」整页失败 | ✅ 已实施（2026-11-19） | `patch-android-permissions.py` 恒需块 + `src/resolve.rs::fallback_config` 兜底 |
| 22 | P2 | 顶 / 底配色跟随页面（状态栏区不再固定 #f7f8fa 白条，底栏不再固定中性灰） | ✅ 已实施（2026-11-20） | `src/mobilebar/chrome.js`（接缝取色 + 轻混色）+ `patch-android-extras.py::setChrome`（窗口背景上色，35+ 唯一生效路径） |

状态取值：待办 / 进行中 / ✅ 已实施（日期）/ ❌ 不做（日期 + 理由见 §5）。

---
