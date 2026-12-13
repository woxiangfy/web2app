# 打包配置 JSON 契约 · 重点字段详解

> 分册 · 上级索引 [打包配置 JSON 契约](../packaging-config.md)（**章节号沿用原编号，未重排**）

---

## 3. 重点字段详解

### 3.1 `app_url` —— 直连地址 或 跳板域名数组

**形态一：字符串（直连）**

```json
{ "app_url": "https://user:pass@example.com" }
```

URL 里的 `user:pass@`（userinfo）由**本地代理**转换成 `Authorization: Basic` 注入上游，
这样凭据不出现在页面的 JS 里。

**形态二：字符串数组（DNS TXT 跳板）**

```json
{
  "app_url": ["a.com", "b.com"],
  "public_key": "HkCpkH1tMpNIxWoWAkvlX8vm93BOc5PtIKrQxl8RUDo="
}
```

运行时**并发**对每个域名做 DNS TXT 查询（3 个域名同时发起，**第一个「查询成功 + 解密验签成功」的立即使用，不等待其余**；其余查询随之中止）。TXT 值是一段 base64 密文，用 `public_key` 验签 + AES-GCM 解密得到真实 URL。某个域名解析 / 解密 / 验签失败不影响其他域名；全部失败才报 "服务器连接失败"。

> ⚠️⚠️ **记录名（域名）里的下划线只能当 label 的「首字符」**，`txt_w2a_abc.example.com` 这种
> 「下划线夹在中间」的名字在 2026-11-14 之前会**一条都查不出去**（hickory 走 IDNA/STD3 校验，
> 直接在构造查询名时拒绝，请求根本没发出），用户侧只看到「服务器连接失败，请检查网络后重试」
> —— 指向网络，实际是命名。客户端已改用 `Name::from_str_relaxed` 放宽（`_dmarc.example.com` 与
> `txt_w2a_abc.example.com` 都能查），**无需改 DNS**；但新配置仍建议用连字符
> （`txt-w2a-abc.example.com`）或首字符下划线，避免别的客户端/工具链踩同一个坑。
> 详见 `docs/changes/2026-11-14.md`。

> ⚠️ **数组形态必须提供 `public_key`** —— 没有公钥就无法验签。解析器在打包期就会强制校验。
>
> **兼容**：老配置里 `"app_url": "[\"a.com\"]"`（字符串形态的 JSON 数组文本）仍可用，
> 但会打一条 warning 提示改成真数组。

### 3.2 `app_name` vs `title` —— 安装名 / 显示名分离

两者刻意分开，为了支持「**安装包叫英文名、界面叫中文名**」：

| | `app_name`（安装名） | `title`（显示名） |
|---|---|---|
| 给谁看 | 系统 / 安装器 | 用户 |
| Windows | 安装包名、开始菜单与桌面快捷方式、安装目录、"程序和功能" | 窗口标题、托盘悬停、右键菜单"设置"标题 |
| Android | **包名（applicationId）由它派生** = `com.web2app.<清洗后的值>` | 桌面图标下的名字 |
| Electron | `productName`（zip/portable 文件名）、`%APPDATA%` 子目录名（`data_dir` 为空串时） | 窗口标题、托盘悬停 |
| 缺省 | `Web2App` | 回落 `app_name` |

> ⚠️ **`app_name` 语义过载**：它同时是「安装名」「数据目录名」和「Android 包名来源」。
> 应用发布后**改 `app_name` 等于丢掉全部登录态**（数据目录换了名字），而且会换掉 Android 包名
> —— 在手机上那就是**另一个应用**（不能覆盖升级）。改之前请想清楚。

### 3.3 布尔字段：为什么不再接受 `"true"`

旧模板写的是 `"proxy_enabled": "false"`。字符串 `"false"` 在**真值判断下是 true**，
所以两个壳各自用不同的宽容规则去"猜"它：

| 写法 | Tauri（`env_bool!`） | Electron（旧 `toBool`） |
|---|---|---|
| `"true"` / `"1"` / `"yes"` | `true` | `true` |
| `"false"` / `"0"` / `"no"` | `false` | `false` |
| `"on"` | **`false`**（不在白名单） | **`true`** |

同一份配置里写 `"on"`，两个壳的判定**相反**。这类缺陷不报错、只在运行时表现为行为差异，
是最难查的一类。**现在字符串一律拒绝**，歧义在打包期就消灭。

哪些字段是布尔：`proxy_enabled`、`tabs_enabled`、`mobile_bar`、`debug`。

> 注：真 bool 经打包解析器写入环境变量时是 Python 风格的 `True` / `False`（首字母大写，
> CI 的 `write_env` 与本地 Node 复刻同源），Tauri 的 `env_bool!` 按 **ASCII 大小写不敏感**
> 识别（`True` / `TRUE` 等价于 `true`）；`"on"` 无论如何都不认。

> ⚠️ 数据目录**曾经也是布尔**（旧字段 `data_dir_default`），现已改成**字符串** `data_dir`——
> 布尔只能表达「二选一」，而这个概念需要表达「哪个相对路径 / 哪个绝对路径 / 用系统目录」。
> 见 §4.3。

### 3.4 `resolve_secret` —— 编译期注入，改完必须重新打包

它是 `resolve-core` 里 `option_env!("RESOLVE_SECRET")` 的**编译期常量**：

- **Tauri 侧**：编进主程序；
- **Electron 侧**：编进 sidecar `w2a-proxy.exe`（它是**单独编译**的）。

⚠️ 因此 Electron 手动打包 workflow 里，「解析配置」必须**排在「编译 sidecar」之前**——
保证编译 sidecar 时 `RESOLVE_SECRET` 已在环境里。顺序错了，sidecar 内置的是公开默认
Secret，用户配的 `resolve_secret` 会**静默失效**（域名解析一律失败，且不报错）。

未配置时的行为**取决于 `app_url` 形态**（判据与 `resolve-core::parse_domains` 同源：文本以 `[` 开头即域名数组）：

- **域名数组模式**：打 warning —— 所有产物共享同一个固定密钥串，安全门槛较低；
- **单 URL 字符串模式**：**不打 warning**，只输出一行「该字段当前不参与」的说明。
  理由：客户端解密的唯一入口是 DNS TXT 那条路（Tauri `bootstrap.rs` 里 `parse_domains(APP_URL)`
  命中才走，Electron 是 `navigate.ts` 的 `needsDnsResolve` = `Array.isArray(app_url)`），
  字符串模式只走 direct / proxy 两条路，`SECRET`（`resolve-core::derive_key` 的唯一消费者）
  **没有任何调用点** ⇒ 此时告警属于「狼来了」，会把真该修的配置问题淹掉。

### 3.5 `debug` —— 诊断开关（不是「日志级别」）

两态开关，管的是「有没有诊断输出」这件事本身。**它同时管两件事**：磁盘/控制台日志，
以及**屏幕上可见的技术信息**（2026-11-21 起，见下方「屏幕可见性」）。

| 取值 | 磁盘 / 控制台 | 屏幕（失败卡 / 启动页 / 页签标题） |
|---|---|---|
| `false`（**默认**） | 不建 `logs\`、不写文件；**控制台输出也一并静默**（Electron 侧 `console.log/warn/error` 被换成空函数，Chromium 自身的 GPU / network service stderr 也关） | 只给普通用户可执行的结论（「页面无法打开，请检查网络后重试」）+ 重试按钮；地址 / UA / readyState / HTTP / 资源数 / 脚本错误 / 阶段进度 / 可达性探测结论 / net error code **一律不出现** |
| `true` | 写 `<数据目录>\logs\startup.log`，**并且**照常打印到 stdout / stderr | 失败卡带完整现场诊断（地址经脱敏）、启动阶段进度、探测结论；排障包就该长这样 |

- **为什么是布尔而不是 `off/error/info/debug` 那种级别**：分级会让默认值变成「有一条输出但不告诉你」。
  排查时最先要回答的问题是「**到底有没有日志**」，四态里没有哪一态能一眼回答，两态可以。
- **默认必须是 `false`**：默认开会在**用户的数据目录里留下交付物以外的文件**（`data\logs\`）。
  用户拿到的应该是「一个程序」，不是「一个程序 + 一份他从没要过的日志」。
  ⚠️ 两壳都曾踩过这个坑：Electron 侧此前**无条件**落盘（2026-09-18 引入），Tauri 侧则根本
  没有出口（GUI 子系统下 `eprintln!` 等于没有输出）。现在统一到同一个开关。
- **运行时逃生口**（不改配置、不重新打包，用于现场排障）：
  - 命令行加 `--debug`（**仅 Tauri 壳**；Electron 壳必须用 `--w2a-debug` —— `--debug` 会被
    Electron 转给 Node，Node 22 起直接报 `DEP0062` 并退出）；
  - 或设环境变量 `WEB2APP_DEBUG=1`（真值白名单与 `env_bool!` 逐字一致：`1` / `true` / `yes`）。
- ⚠️ **两个环境变量名不是一回事，别混**：

  | 名字 | 谁在用 | 什么时候读 |
  |---|---|---|
  | `DEBUG` | **打包期**注入（`write_env` 写一行 `DEBUG=True`），对应 `config.rs` 的编译期常量 | 编译期（`option_env!`） |
  | `WEB2APP_DEBUG` | **运行期**逃生口 | 每次启动（`debug_log::enabled()` / Electron 的 `process.env`） |

  打包期的名字沿用「字段名大写」的既有规则（`TABS_ENABLED` / `PROXY_ENABLED` 同理），
  不为此搞特例；运行期那个特意加了 `WEB2APP_` 前缀 —— `DEBUG` 是 shell / Node / Python / 大量库
  都在用的通用名，外层环境里随便一个 `DEBUG=1` 就会让交付物开始写日志，属于「莫名其妙多个文件」。
- **两壳必须同义**：Tauri 侧实现是 `webview-app/src/debug_log.rs`（`dlog!` 宏），
  Electron 侧是 `electron-app/src/main/startup-log.ts`；落点规则都遵循 §4.3 的 `data_dir` 规则
  ⇒ **`data_dir` 一改，两壳的日志位置一起改**。
- **唯一例外**：Electron 的探针（`--probe`）与冒烟（`--smoke`）**内部强制打开** debug。
  这两个模式的全部结论来自 stdout，不能因为「默认关日志」而自检失声。
- **屏幕可见性（2026-11-21 起，与日志同一条判据）**：`debug` 也是「用户能不能看到技术细节」的
  总闸，两壳同一条契约 —— 判据是「这句话对最终用户有没有可操作性」，没有的一律进诊断分支。
  - `loading.js` 读 `window.__web2appDiag`（**缺省 false**）：Tauri 由
    `loading.rs::overlay_script()` 在脚本**同一段**前面写标记（`splash_html` 也走它），
    Electron 由 `index.ts::readInject` 给 `loading.js` 前置同一行。标记没送到 = 少显示诊断
    （安全侧），不会把 UA / 地址泄漏给用户。
  - ⚠️ **标记的取值判据两壳统一为「运行时生效的 debug」**：Tauri 走
    `debug_log::enabled()`（编译期 `DEBUG` **或** `--debug` / `WEB2APP_DEBUG=1`），不是直接读
    编译期常量 —— 否则交付包加了 `--debug` 只有日志、屏幕照旧不给诊断，而手机上屏幕恰恰是
    唯一能取到的现场。Android 没有命令行/环境变量入口 ⇒ 实际只有编译期 `DEBUG`，改完要重新打包。
  - 可达性探测的**失败**详情走 `fail(t,d,soft)` 直达卡片、绕开 `pushNote` ⇒ 分级在 Rust 侧
    （`probe.rs::probe_failure_detail`）；`debug=false` 时只留标题 + 一句可执行提示，主机名、
    DNS / TLS 分类术语不出现。
  - 失败卡上的 `diagText()`（地址 / readyState / 元素数 / HTTP / 资源数 / 整条 UA / 脚本错误）、
    `pushNote`（阶段进度 + 可达性探测结论）、「仍停在启动页：导航没有提交」全部随它开关；
    `debug=false` 时连 40 秒兜底卡也只有一句可执行文案 + 重试按钮。
  - 壳侧文案同步分级：Tauri `bootstrap.rs` 的 `解析目标地址失败：{e}` / `无法打开页面：{e}` /
    `本地代理启动失败：{e}` / panic 文本 / scheme 白名单错误；Electron `navFailText` 的
    URL + net error code、`parseAppUrl` / `sidecarFailureText` 的原始异常、
    `showShellStartupError` 里的 `e.message` 与重试失败弹窗。
  - Electron 额外关掉 **Chromium 原生** stderr（`--log-level=3` + `--disable-logging`）：
    那部分不受 `silenceConsole()` 管辖。`--w2a-debug` / `WEB2APP_DEBUG` 逃生口同样打开屏幕诊断。
  - 守卫：`webview-app/src/contract_tests/diagnostics_visibility_contract.rs`（跨两壳静态断言，
    含六组反向对照：删 `!DIAG` 短路 / 注入点回退成源码常量 / 文案门控改死 / 标记回退编译期常量 /
    探测详情去掉分级 / 启动错误串回退编译期常量）。

- **sidecar（`w2a-proxy.exe`）自己不做门控**：它是**控制台进程**，`stderr` 由宿主逐行读走
  （`sidecar.ts` 的回调 → `index.ts` 的 `log: (line) => console.log(line)`），再按**宿主的**
  `debug` 决定去向 —— 关闭时宿主的 `console.log` 是空操作，这些行不落到任何地方；打开时才进
  stdout 与 `startup.log`。所以那边共享源码里的 `dlog!` 直接展开成裸 `eprintln!`：**门控归宿主**，
  在 sidecar 里再复制一份判定只会多出第二个可能与宿主不一致的真值来源（§3.3 的 `"on"` 就是这么来的）。
  > 实现坑：`macro_rules!` 不 `#[macro_export]` 时**只在定义它的 crate 内可见**，而共享源文件被
  > sidecar 用 `#[path]` 引进来算 sidecar 自己的模块 ⇒ 主 crate 那份 `dlog!` 在 sidecar 里
  > **根本看不见**（`cannot find macro dlog`，加 `crate::` 全限定也无效 —— 找不到的是宏名本身）。
  > 因此 `crates/proxy-server/src/main.rs` 里自带一个同名宏，且必须声明在 `mod proxy;` **之前**。

### 3.6 `version` —— 打包产物版本号（默认 `0.0.1`）

只接受**三段纯数字** `"主.次.补丁"`（正则 `^\d+\.\d+\.\d+$`），且受 Windows 版本资源约束：

- 主版本、次版本 **≤ 255**，补丁版本 **≤ 65535**（边界值 `255.255.65535` 合法）；
- **不接受** `v` 前缀（`v1.2.3`）、第四段（`1.2.3.4`）、预发布/构建标签（`1.2.3-beta`）；
- 类型必须是字符串：JSON 里写数字（`"version": 1`）会在解析期直接失败；
- 首尾空白会被 trim；trim 后为空串则回落默认值。

比通用 semver 更严是有意的：Windows MSI（WiX ProductVersion）与 exe VERSIONINFO 都不认
预发布标签 / 四段 / v 前缀，在**解析期统一挡住**比让构建工具报半懂不懂的错更可诊断。
该校验在四处逐条对齐：Python 解析器 `normalize_version`、Node 复刻 `normalizeVersion`、
Electron 运行期 `toVersion`（`src/main/config.ts`），CI 模板断言保证字段不漏。

**打包期落点（两壳）**：

| 壳 | 落点 | 决定什么 |
|---|---|---|
| Tauri（Windows / Android） | 构建前改写 `tauri.conf.json` 的 `version`（打包后还原） | MSI/NSIS ProductVersion、安装包文件名（`<productName>_<version>_x64_zh-CN.msi`）、exe 文件/产品版本；Android `versionName`（`versionCode` 由其派生） |
| Electron 绿色版 | `electron-builder -c.extraMetadata.version=`（合并进打包用 package.json） | zip/portable/setup 产物文件名、exe 文件版本 |

> **不改仓库入库文件的版本**：`webview-app/Cargo.toml` 与 `electron-app/package.json` 里的
> `0.1.0` 是开发态 / crate 自身版本，`tauri build` 与 electron-builder 都以上述构建期注入值为准。
> GitHub Release（`release.yml`，按 git tag 发版）目前不经过本字段，仍以 tag 为版本。

### 3.7 日志文件契约（两壳逐字相同）

| 项 | 约定 |
|---|---|
| 文件名 | `startup.log`（轮转后的旧文件 `startup.prev.log`，**只留一代**） |
| 轮转阈值 | 1 MiB，且在**启动时**检查（运行期不 stat，避免每行一次系统调用） |
| 写失败 | **fail-open**：目录建不出 / 文件打不开 ⇒ 本次静默跳过，**不影响启动**（为了记日志让应用起不来是本末倒置） |
| 凭据 | **绝不记凭据**：地址一律去掉 `user:pass@`（`mask_url`），Secret 只报「已配置 / 未配置」 |

> 文件名、轮转阈值两处常量与 Electron 侧刻意**同值**（`debug_log.rs::LOG_FILE_NAME` /
> `MAX_BYTES` ↔ `startup-log.ts::LOG_FILE_NAME` / `MAX_BYTES`）——「同一份契约」不能只写在文档里。

### 3.8 `mobile_bar` —— 移动端底栏模式（仅移动端）

`true` 时移动端屏幕**底部**常驻一条导航条，四个入口：

| 按钮 | 行为 | 备注 |
|---|---|---|
| 首页 | 回到入口地址 `app_url` | 已在首页时**重新加载**；未就绪（还在启动页）时重走一次完整 bootstrap |
| 后退 / 前进 | 驱动当前文档的浏览历史 | 落点守卫与桌面端标题栏**同一条规则**：上/下一条不是真实网页（或是内置启动页）时不动作，按钮同时置灰；移动端的系统返回键同样受这条规则约束（见 `.github/scripts/patch-android-back.py`） |
| 列表 | 打开页签面板：新建 / 切换 / 关闭标签 | **只在 `tabs_enabled=true` 时才渲染**（见约束 2） |

三条必须一起记住的约束：

1. **仅移动端生效**：Rust 侧常量 `config.rs::MOBILE_BAR` 整体是 `#[cfg(mobile)]` —— 桌面目标
   （Windows Tauri / Electron）**连这个常量都不存在**，所以「配了 `true` 却在桌面端长出一条
   底栏」不可能发生，也不会退化成一条看不见的静默行为。
2. **列表按钮 = `tabs_enabled` 开关**（2026-10-13 起）：移动端页签落地为【单 webview 页签记录】
   —— Tauri/wry 在 Android 不支持同一窗口挂多个子 webview，壳侧（`mobilebar.rs`）只维护每个
   标签的 `{label,url,title}`：
   · 打开新页签：网页 `target=_blank` / `window.open` 命中后压一条记录并导航到目标地址
     （面板顶部的「＋ 新建标签」入口 2026-11-20 已下线，新建只剩这一条路）；
   · 切换：按目标标签记录的 url **重新加载**（与桌面端「多 webview 并行、状态保留」不同，
     移动端切换后页面状态不保留，这是平台限制下的刻意取舍）；
   · 关闭：关当前标签则导航到左邻；**首页固定在位次 0、不可关闭**（与桌面端同一约定）；
   · 当前文档的 url / 标题由 `mobilebar/tabs.js` 经 `web2app:mobile-doc` 事件上报（DCL/load/
     pageshow/popstate/hashchange/title 变化/pushState 包装），壳侧经 eval `setTabs` 推回面板。

   只开 `tabs_enabled`、不开 `mobile_bar` 时移动端**没有任何入口**（按钮画在底栏里）；
   只开 `mobile_bar` 则只画前三个按钮 —— 两种错配都不会产生死按钮或异常界面。
3. **底栏会占掉屏幕底部空间**：注入脚本按「底部空间契约」把 `body` 缩高一格底栏并让出
   `env(safe-area-inset-bottom)`（手势导航条），同时把页面自己的「贴底固定条」上移，
   否则页面页脚会被底栏盖住 —— 与桌面端标题栏的「顶部空间契约」是镜像关系。
   · 贴底识别对 `position:fixed` 元素**不设宽度门槛**：悬浮按钮（FAB）/ 客服球通常只有
     40–64px 宽，半屏宽门槛会把它们整类漏掉（真机上被底栏切掉半截的就是 FAB）；元素原有的
     px `bottom` 边距会以 `calc(52px + safe-area + Npx)` 保留，不会把悬浮按钮顶死在栏边上。
   · **加载转圈层会让出底栏**：`mobilebar/` 挂好后设置 `window.__web2appMobileBarH` 并
     广播 `web2app:chrome-ready`，`loading.js` 据此把遮罩的 `bottom` / `height` 缩到「底栏
     之上」—— 页面转圈期间底栏始终可见、可直接操作（回首页 / 后退 / 切换标签）。

> 底栏高度与按钮清单的**真源在 `webview-app/src/mobilebar/`**（core 分片），由
> `webview-app/src/mobilebar.rs` 把「高度 / 是否有页签」两个值注入给它；
> 契约测试 `mobile_bar_contract` 钉住按钮顺序、列表按钮的渲染条件与底部空间契约。

### 3.9 `android_permissions` —— 按需声明运行时权限（仅 Android）

wry 0.57 对 H5 权限请求（`getUserMedia` / `navigator.geolocation`）的策略是
**Manifest 没声明就直接 deny**（不弹系统授权框）；但全量声明又会在应用商店审核时被要求
逐项解释用途。因此权限**不做一刀切**，由打包配置按需声明：

```json
{ "android_permissions": ["camera", "microphone", "location"] }
```

- 白名单只有三值（trim、去重保序；非数组 / 元素非字符串 / 白名单外一律打包期硬失败），
  映射到 4 条 Manifest 权限：

| 配置值 | 注入的 `<uses-permission>` |
|---|---|
| `camera` | `android.permission.CAMERA` |
| `microphone` | `android.permission.RECORD_AUDIO` |
| `location` | `android.permission.ACCESS_FINE_LOCATION` + `ACCESS_COARSE_LOCATION` |

- 缺省 / `[]` = **零额外可选项**（补丁步仍会执行：恒需权限 `INTERNET` / `ACCESS_NETWORK_STATE`
  恒声明、与打包配置无关，见下条）；运行时授权弹窗本身仍由系统在网页首次调用时弹出，
  本字段只决定「有没有资格弹」。
- ⚠️ **恒需权限不在本字段里**（2026-11-19 起）：`ACCESS_NETWORK_STATE` 是 hickory 经 JNI 读
  系统 DNS 的前置权限（缺它 Android 启动期「解析目标地址」必失败），由同一个补丁脚本的
  恒需块按「缺失才补」注入，独立 marker `web2app-android-required`；本字段只表达**可选能力**。
- 非敏感字段：会写进 Electron 包内 `config.json`（桌面壳接受但忽略），
  与 4 个 `android_*` 签名字段（不进 config.json）不同。
- 注入由 `.github/scripts/patch-android-permissions.py` 在 fullscreen 补丁之后执行，
  与下载接管的权限块各用各的 marker，可共存；详见
  `docs/android-improvements.md` #5。

### 3.10 `extra` —— 注入给网页的公开配置（`window.web2appExtra`）

同一份网页被多个 app 复用时，用 `extra` 区分部署环境 / 渠道 / 皮肤：

```json
{ "extra": { "deploy_env": "prod", "tenant": { "id": 1001 }, "features": ["export"] } }
```

网页里读：

```js
const extra = window.web2appExtra || {}   // ⚠️ 必须带兜底，见下
if (extra.deploy_env === 'prod') { /* … */ }
```

**注入点（两壳都在 document-start，页面自身脚本之前）**：

| 壳 | 实现 |
| --- | --- |
| Tauri 窗 / 页签 | `window.web2appExtra = <JSON>;`（`lib.rs` 与 `tabs/window.rs` 各一处 `initialization_script`） |
| Electron 窗模式 | `renderer/preload.ts` → `contextBridge.exposeInMainWorld('web2appExtra', …)` |
| Electron 页签模式 | `renderer/tab-preload.ts`（2026-11-16 补：此前页签内容页无 preload ⇒ 恒为 `undefined`） |

**三条边界**：

1. **`{}` 的行为两壳不同**：Tauri 定义 `window.web2appExtra = {}`；Electron **不定义**该全局
   （`preload.ts` / `tab-preload.ts` 都以「非空对象」为暴露条件）。⇒ 前端一律 `|| {}`。
2. **必须是对象**：Electron 侧非对象（数组 / 字符串）告警并回落 `{}`；非法 JSON 同样静默回落。
   Tauri 侧只校验「是合法 JSON」。为双壳一致，请始终写对象。
3. **编译期内联**：Tauri 编进 exe 常量（明文）、Electron 进 `app.asar` 内 `out/config.json`。
   运行期不可改，改值必须重新打包；**不要放密钥**（两边都能被解出来）。

序列化走 `json.dumps(ensure_ascii=False)`（CI）与 `JSON.stringify`（本地打包），中文不转义。

---
