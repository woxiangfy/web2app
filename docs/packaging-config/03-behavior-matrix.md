# 打包配置 JSON 契约 · 多端行为对照

> 分册 · 上级索引 [打包配置 JSON 契约](../packaging-config.md)（**章节号沿用原编号，未重排**）

---

## 4. 多端行为对照

### 4.1 总表

| 维度 | Windows（Tauri） | Android（Tauri） | Windows 绿色版（Electron） |
|---|---|---|---|
| 配置读取时机 | 编译期常量 | 编译期常量 | 打包期写进 `app.asar` |
| 改配置 | 重新编译 | 重新编译 | 重新打包 |
| `app_name` | 安装包名 / 数据目录名 / **Android 包名**（派生） | 同左 | `productName` / `%APPDATA%` 子目录名 |
| `title` | 窗口标题 + 托盘提示 + 「设置」窗标题 | **应用名称**（桌面 label） | 窗口标题 + 托盘提示 |
| `tabs_enabled` | ✅ 有效（多 WebView 标签栏） | ✅ 有效（底栏内单 webview 页签记录；需同时开 `mobile_bar`） | ✅ 有效（多 WebContentsView） |
| `extra` | ✅ `window.web2appExtra`（窗模式 + 页签，`lib.rs` / `tabs/window.rs`） | ✅ 同左 | ✅ 同左（页签模式经 `tab-preload.ts`，2026-11-16 补；此前该模式恒为 `undefined`） |
| `mobile_bar` | ❌ 忽略（常量为 `#[cfg(mobile)]`，桌面目标无此代码路径） | ✅ 有效（底栏模式） | ❌ 忽略 |
| `debug` | ✅ 写 `<数据目录>\logs\startup.log` | ✅ 写应用私有目录下的 `logs\startup.log` | ✅ 写 `<数据目录>\logs\startup.log`；探针 / 冒烟**强制开** |
| `proxy_*` | ✅ 有效 | ⚠️ 仅 `proxy_enabled`（`nav::local_proxy_enabled` 的非 Windows 分支 = `PROXY_ENABLED`，恒走本地反向代理）；`proxy_http/https/bypass` 无消费方 | ✅ 有效 |
| `data_dir` | 见 §4.3 | ❌ 忽略（始终私有目录） | 见 §4.3 |
| `icon_url` | 构建期 `cargo tauri icon` | 同左 | 构建期交给 electron-builder 转 ico |
| `android_*`（4 个签名字段） | ❌ 忽略 | ✅ 用于签名 | ❌ 忽略（且不写进包内 config.json） |
| `android_permissions` | ❌ 忽略（写进 config.json 但无消费方） | ✅ 按需注入 Manifest 权限（见 §3.9） | ❌ 忽略（形态校验照做） |
| `public_key` | ✅ 数组模式必填 | ✅ 同左 | ✅ 同左 |
| `resolve_secret` | 编进主程序 | 编进主程序 | 编进 sidecar `w2a-proxy.exe` |

### 4.2 Android 侧的额外动作

1. **应用名称（桌面图标下的 label）取 `title`** —— `init` 之后打补丁覆盖 `strings.xml` 与
   Manifest 内联 label（未配 `title` 时回落 `app_name`）；
2. **包名（applicationId）由 `app_name` 派生** = `com.web2app.<清洗后的 app_name>`。
   必须在 `init` **之前**改写 `tauri.conf.json` 的 `identifier` —— Tauri 2 **没有**
   `bundle.android.package` 字段，安卓包名只能来自 `identifier`。
   清洗规则：只留 ASCII 字母/数字/下划线并小写；首字符是数字则加 `app` 前缀；
   一个 ASCII 字符都没有（如纯中文名）则用名字指纹兜底；命中 Java 关键字则补下划线。
   ⇒ 不同 `app_name` 得到不同包名，**可在同一台手机上共存**（此前固定 `com.example.web2app`，
   不同配置的 APK 会互相覆盖安装）。要换成自己公司的域前缀（如 `com.yourcorp.*`），
   改 workflow 里那一行 `pkg = "com.web2app." + seg`。
3. `android_*` 4 个字段落盘成 `release.keystore` + `ANDROID_KEYSTORE_*` 环境变量，
   并 `::add-mask::` 掩码密码。keystore 由 **CI 一次性生成的专用 keystore** 兜底（未提供时）。
4. **`version` 写成 `tauri.conf.json.version`（android init 之前）** ⇒ 烘焙成 Android 的
   `versionName`（`versionCode` 由其派生）。两条流水线都有这个能力：
   - `build-custom.yml`：取配置 JSON 的 `version`（解析器缺省注入 `0.0.1`）；
   - `release.yml`：取仓库变量 `VERSION`；为空则回落本次 Release 的 tag（自动剥前导 `v`）；再为空
     则**不改写**（保留 `tauri.conf.json` 里的值）。
5. **运行时权限按 `android_permissions` 按需注入**（见 §3.9）：补丁步把白名单值映射成
   `<uses-permission>` 块，空数组跳过；另有 `patch-android-fullscreen.py`
   （H5 视频全屏，无配置项，固定执行）整体替换 wry 0.57 的空实现 onShow/onHide。

> ⚠️ **所有 `gen/android` 改写都是 `.github/scripts/` 下的共享脚本，两个 workflow 只调用它们**
> （2026-10-13 起）：`prepare-android-conf.py`（上面第 2、4 条）、`apply-android-labels.py`（第 1 条）、
> `patch-android-insets.py`、`set-android-apk-name.py`、`patch-android-back.py`、
> `patch-android-download.py`（下载接管 + 存储/通知权限）、`patch-android-extras.py`
> （JS 原生桥：分享/浏览器打开/清除浏览数据/退出 + 主框架密钥轮换）、
> `patch-android-schemes.py`（外部 scheme 外跳）、`patch-android-fullscreen.py`
> （H5 视频全屏）、`patch-android-permissions.py`（上面第 5 条），
> 详见 `docs/android-improvements.md` #1/#2/#4/#5/#6/#8；
> `install-android-ndk.sh`。
> 补丁固定顺序：insets → back → download → extras → schemes → fullscreen → permissions。
> 它们各自带 `--selftest`，由 CI 的 `config-contract` 作业执行；
> 工程根解析走 `android_gen.py`（CI 的 cwd 是 `webview-app/`，故首选 `gen/android`）。
> 在此之前，前四条改写曾以**内联 python** 的形式在两个 workflow 里各存一份，只靠人肉同步。

### 4.3 `data_dir`：四种取值，两壳同一套规则

| 取值 | Windows（Tauri） | Windows 绿色版（Electron） |
|---|---|---|
| `"data"`（**默认**） | `<exe 目录>\data\` | `<exe 目录>\data\` |
| `""`（空串） | `%LOCALAPPDATA%\<app_name>` | `%APPDATA%\<app_name>` |
| 其它相对路径 | `<exe 目录>\<该路径>` | `<exe 目录>\<该路径>` |
| 绝对路径 | 原样使用 | 原样使用 |

**四条要点**：

1. **相对路径的基准是 exe 所在目录，不是 `cwd`。** 进程工作目录会随启动方式变化（快捷方式的
   「起始位置」、命令行 `cd` 后启动、从资源管理器拖拽启动），用它会让同一个包在不同启动方式下
   把数据落到不同地方 —— 用户表现为「设置丢了 / 又要重新登录」。两壳都取「程序自身所在目录」
   （Tauri：`std::env::current_exe()` 的父目录；Electron：`installRoot()`）。
2. **空串是「有含义的取值」，不是「未设置」。** 它表达「用系统默认程序目录，别跟着程序跑」。
   ⚠️ 这条在意料之外的地方埋了两个坑，两处都已按「保留空串」实现：
   - Rust 侧**不能**用 `env_str!` —— 它把空串当未设置并回落到默认值，必须用裸 `option_env!`；
   - shell / GitHub 变量侧**不能**用带冒号的 `${DATA_DIR:-data}` 或 `vars.DATA_DIR || 'data'`
     —— 它们把「已设置但为空」也替换掉，必须用 `${DATA_DIR-data}`。
3. **不可写会自动回退**，保证「能启动」优先于「够绿色」。安装版（MSI）默认装进
   `Program Files`，标准用户在那里没有写权限；若不回退，WebView2 初始化会失败、
   **窗口直接打不开**。两壳都用**真写文件探测**（建目录 → 写探针文件 → 删除），
   失败则退回系统默认目录并打印一行原因。
   > 只调 `create_dir_all` / `access(W_OK)` 是不够的：写保护 U 盘、只读网络盘、
   > 企业策略下的 `Program Files` 都可能「建目录成功但写文件失败」。
4. **两壳的「系统默认」不是同一个磁盘位置**（Tauri 在 `%LOCALAPPDATA%`、Electron 在
   `%APPDATA%`），这是各自框架的惯例位置；但**语义完全相同**：由 `app_name` 命名、
   与程序位置无关。⚠️ **两壳的日志目录 `<dataDir>\logs` 都随之移动** —— 这不再是 Electron 独有
   （见 §3.5）：`data_dir` 一改，两边的日志位置**一起**改。Android 不走这套规则，用应用私有目录。
5. **运行期的 `settings.json`（设置 + 窗口几何）也在这个目录里**（2026-09-23 起）：
   `<data_dir>\settings.json` —— 由 `config::store_dir`（Tauri）/ `storeLocation`（Electron）
   统一决定，与 WebView2 用户数据目录、日志目录**同一个**。此前它固定放在
   `%APPDATA%\<app_name>\`，于是选了绿色版（`data_dir = "data"`）之后，cookie / 缓存 / 日志
   都跟着 exe 走，**唯独设置文件留在系统盘** —— 同一套「程序的数据」里唯一不听话的一项。
   ⚠️ 旧位置保留为**读取候选**（升级兼容）：新位置还没有文件时读它、第一次写盘即落到新位置，
   此后旧文件是死文件（不迁移、不删除，可手工删）。
   ⚠️ `data_dir = ""` 时两壳的系统默认目录不同（见上一条）⇒ 那种模式下这个 JSON 各自落在
   自己那份数据目录里，属数据目录既有差异的自然结果。
   ⚠️ Android 不适用：它是应用私有目录，文件在 `/data/data/<pkg>/<app_name>/settings.json`。

> **与旧字段的对照**：旧的 `data_dir_default`（布尔）两壳**同名反义** —— Tauri `false` =
> `%LOCALAPPDATA%`、Electron `false` = exe 同级 `data\`，仅凭 JSON 看不出来。
> 新方案把「跟着程序走」变成两壳的**同一个默认值且同名同义**：
> `false` ⇒ `"data"`、`true` ⇒ `""`。

### 4.4 `proxy_bypass` 的默认值十处必须一致（已被自测钉住）

同一个串 `localhost;127.0.0.1;<-loopback>` 是跨壳、跨阶段的**单一字面量契约**，同时出现在
以下 10 个入库文件里。`node scripts/pack-local.mjs --selftest` 会逐个读这些文件校验，
改掉一个其余没跟上 ⇒ 本地与 CI 的自测直接失败（CI 见 `.github/workflows/ci.yml`）。

**① 运行期默认（程序读取，2 处）**

1. `webview-app/src/config.rs` 的 `env_str!("PROXY_BYPASS", …)`（Tauri 编译期默认）；
2. `electron-app/src/main/config.ts` 的 `DEFAULTS.proxy_bypass`（Electron 运行期默认）。

**② 打包期默认（脚本读取，3 处）**

3. `.github/scripts/parse-packaging-config.py` 的 `DEFAULTS`（CI 真源，值由字段表加载；
   同文件顶部字段表注释与文件尾部内置自测还各出现一次字面量）；
4. [`scripts/packaging-fields.json`](../../scripts/packaging-fields.json) 的 `proxy_bypass.default`
   （机器可读真源，两个解析器 `DEFAULTS` 的共同来源；`scripts/packlib/constants.mjs` 与第 3 项
   都从它加载，断言在 `scripts/packlib/selftest.mjs`，`--parity` 另钉住两解析器逐字等价）；
5. `electron-app/scripts/stage-assets.cjs` —— 没有 `config.json` 时生成的全字段兜底模板。

**③ 示例 / 工作流 / 文档片段（5 处）**

6. `webview-app/config.example.json`；
7. `electron-app/config.example.json`；
8. `.github/workflows/generate-signing-key.yml`（签名密钥向导生成给用户的配置模板）；
9. `.github/workflows/build-custom.yml`（手工触发工作流输入框的注释说明）；
10. `webview-app/AGENTS.md`（硬约束第 3 条的 `const PROXY_BYPASS` 注记）。

⚠️ `electron-app/config.json`（**未入库**、本地调试用）由 pack-local 按字段表（第 4 项）规范化
生成，是产物不是真源，不在此清单内。

**留空 = 不下发 bypass 参数**（即空值不覆盖 Chromium 默认）。任一真源不一致都会导致
「没配 bypass 时两个壳的直连范围不同」。

---
