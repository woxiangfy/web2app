# Android 端优化清单与实施跟踪 · 已实施项的验收要点（真机）

> 分册 · 上级索引 [Android 端优化清单与实施跟踪](../android-improvements.md)（**章节号沿用原编号，未重排**）

---

## 2. 已实施项的验收要点（真机）

### #1 文件下载接管

- 证据：wry 0.57 的 `RustWebViewClient.kt` / `android/mod.rs` 未挂 `DownloadListener`，
  Rust 层 `download_started_handler` 在 Android attributes 解构中被丢弃；
  Windows 侧的下载接管（`save_dialog.rs` / `webview_hooks.rs`）在 Android 无对应物。
- 方案：`onWebViewCreate` 里 `setDownloadListener` → 系统 `DownloadManager`
  落公共 Download 目录（Cookie / UA 头透传、文件名取 `URLUtil.guessFileName`），
  API ≤ 28 运行时申请 `WRITE_EXTERNAL_STORAGE`（Manifest `maxSdkVersion=28`），
  API 33+ 申请 `POST_NOTIFICATIONS`（不阻断下载本身）。
- 验收：①普通附件下载，通知栏有进度、Download 目录有文件；②需登录站点的下载带对
  Cookie 成功；③长按网页图片「保存图片」成功；④API ≤ 28 首次下载弹存储权限，拒绝时
  有 toast、不崩溃；⑤`blob:` 链接给明确 toast 而非静默。

### #2 外部 scheme 外跳

- 证据：wry 默认在 WebView 内 load 所有 scheme，非 http(s) 落 `ERR_UNKNOWN_URL_SCHEME` 白页。
- 方案：补丁 `RustWebViewClient.shouldOverrideUrlLoading`，
  http/https/about/data/blob/javascript/file/content 放行，其余用
  `Intent(ACTION_VIEW)` 外跳；`intent://` 走 `Intent.parseUri(..., URI_INTENT_SCHEME)`
  并支持 `browser_fallback_url`；`market://` 无应用市场时回落 Play Store 网页；
  无应用可处理时 toast 提示并**吞掉**该次导航（不留错误白页）。
- 验收：`tel:` / `mailto:` / `weixin://` / `alipays://` 能拉起对应应用；
  未安装微信时点微信支付链接有 toast、不出现 ERR_UNKNOWN_URL_SCHEME；
  正常 http(s) 跳转、splash 启动页、页面内 iframe 不受影响。

### #3 直连内嵌凭据在 Android 打包期硬失败

- 证据：`bootstrap.rs` 的 `#[cfg(not(windows))]` 导航分支不做任何鉴权注入
  （`nav.user/nav.pass` 仅 `let _ =` 压掉）；wry 0.57 `RustWebChromeClient`
  未覆写 `onReceivedHttpAuthRequest`，默认取消 ⇒ Basic Auth 站点在 Android 直连必 401。
  鉴权的唯一跨端机制是本地反向代理（`proxy_enabled=true`）。
- 方案：解析器新增 `--target android`（仅 CI android job 传）：
  - 单 URL **含 `user:pass@` 且 `proxy_enabled=false`** → 硬失败，文案给出两种修法；
  - 域名数组 + 关代理 → **不输出任何东西**（打包期解不出真实地址，无条件告警只会在每个
    默认组合的 Android 构建里刷噪声；2026-11-14 起，理由见 `docs/packaging-config.md` §5）。
  - Node 复刻侧加同名纯函数与自测，`--parity` 覆盖无 target 主路径。
- 验收：CI android job 对该组合直接红；Windows / Electron 打包不受影响；
  `parse-packaging-config.py --selftest` 与 `pack-local.mjs --selftest` 全绿。

### #4 / #8 清除浏览数据 + 底栏「更多」面板（P1）

- 证据与路径修正（取证结论，勿走回头路）：
  - tauri 在 Android 的 `PlatformWebview` **只暴露 `jni_handle()`**，没有 Windows 侧的
    controller / 清数据入口 ⇒ 原计划的 `web_data.rs` 加 `#[cfg(target_os = "android")]`
    分支走不通；Rust 侧本批**零改动**。
  - wry 0.57 自带的 Kotlin `WebView.clearAllBrowsingData()`（经 JNI / main-pipe 暴露）
    **配方不全**：只做 `deleteDatabase` + `clearCache` + `clearHistory` + `clearFormData`，
    **漏清 Cookie 与 HTML5 存储（`WebStorage`）** ⇒ 直接调它登录态不会掉。
- 方案（`patch-android-extras.py`，一份桥同时承载 #4 与 #8 的原生四动作）：
  - `MainActivity.web2appSetupExtras()` 在 `onWebViewCreate`（download 调用之后）里
    `addJavascriptInterface(object { … }, "__web2appAndroid")`，四个 `@JavascriptInterface`
    方法：`share(url,title)`（ACTION_SEND 系统分享面板）、`openBrowser(url)`
    （ACTION_VIEW，仅 http/https，无浏览器 toast）、`clearData()`、`quitApp()`
    （`finishAndRemoveTask()` + 300ms 后 `killProcess`）；方法体一律 `webView.post{}`
    回 UI 线程（接口回调在 binder 线程）。
  - `clearData()` 完整配方：`clearCache/clearHistory/clearFormData/deleteDatabase`
    + `WebStorage.getInstance().deleteAllData()` + `CookieManager.removeAllCookies{ flush() }`，
    Cookie 回调里 `evaluateJavascript("location.reload()")` —— 清完立即重载，用户直接看到登录态失效。
  - **安全模型（防第三方 iframe 冒调危险动作）**：文件尾注入顶层 `object Web2appBridge`
    （`@Volatile key` + `rotate()` = 新 UUID）；补丁 wry `RustWebViewClient.onPageFinished`
    老签名（只可能是主框架回调），方法体首行轮换密钥并经 `evaluateJavascript` 注入
    `window.__web2appAndroidKey='<uuid>'`。evaluateJavascript 只作用于主框架，
    跨源 iframe 读不到顶层变量；每个桥方法第一参 `key`，`web2appBridgeOk` 不符即静默 return。
- 页面侧（`src/mobilebar/more.js`，Tauri 移动端专属）：底栏**无条件**新增第 5 格「更多」
  （顺序 home → back → fwd → [list] → more），面板从底栏上沿升起（复用 w2m-sheet 样式语言），
  六行：刷新 / 复制链接（Clipboard API + execCommand 兜底）/ 分享 / 在浏览器打开 /
  **清除浏览数据（两步确认，3s 自动撤防）** / 退出应用；toast 浮层做反馈；
  调桥前判 `window.top === window.self` 与密钥存在，桥缺失 toast「当前版本不支持该操作」。
- 验收（§4 第 12 项细化）：
  ①面板六行齐全、顺序与文案一致；②复制链接在真实站点成功且有 toast；
  ③分享弹出系统分享面板、URL/标题正确；④浏览器打开拉起系统浏览器且仅 http(s) 可走；
  ⑤需要登录的站点：清数据 → 自动 reload → 登录态确实消失（Cookie + localStorage 都没了），
  首次点击只进入「再点一次确认清除」红字态，3s 不操作自动复原；
  ⑥退出后面板/进程不在最近任务残留；⑦第三方页面内嵌的跨源 iframe 调
  `__web2appAndroid.clearData(任意值)` 必须无效（无密钥）；⑧不打包 extras 的旧包上点原生动作
  只出 toast，不崩不静默。

### #5 相机 / 麦克风 / 定位权限声明（P1）

- 证据：wry 0.57 的授权策略是「Manifest 没声明就直接 deny」—— H5 `getUserMedia`、
  `navigator.geolocation` 不弹任何系统授权框直接失败；而全量声明又会让 Play 审核要求
  解释每项用途，不能一刀切。
- 方案（按需声明，默认零权限）：
  - 打包配置新增第 **21** 个字段 `android_permissions`（字符串数组，白名单三值
    `camera` / `microphone` / `location`；缺省 `[]`；去重保序；非法元素打包期硬失败）。
    Python 解析器与 Node 复刻双侧同语义，`--parity` 覆盖成功 4 例 / 失败 7 例；
    字段**非敏感**，会写进 Electron `config.json`（Electron 壳接受但忽略，形态校验照做）。
  - 新增 `patch-android-permissions.py`：读 `--permissions` 或环境变量
    `ANDROID_PERMISSIONS`（紧凑 JSON；空数组打印跳过、return 0），在 `</manifest>` 前
    插入带 marker 的 `<uses-permission>` 块。固定映射：
    `camera` → `CAMERA`；`microphone` → `RECORD_AUDIO`；
    `location` → `ACCESS_FINE_LOCATION` + `ACCESS_COARSE_LOCATION`。
    marker 幂等、缺 `</manifest>` 显式 raise。
  - 两个 workflow（`build-custom.yml` 手工输入 / `release.yml` repository variable
    `ANDROID_PERMISSIONS`，缺省 `'[]'`）在 fullscreen 步之后调用；两份入库 example
    均带 `"android_permissions": []`；两处内联 cfg 的契约键断言同步扩到 21 键。
- 验收：①配置 `["camera","microphone","location"]` 出包后，网页首次调摄像头 / 麦克风 /
  定位弹系统授权框，拒绝后 H5 拿到的是权限错误而非静默失败；②配置为空（默认）的包
  Manifest 不含这四条权限，系统设置里看不到对应授权项；③非法值（如 `"gps"`）打包期红。

### #6 网页视频全屏（P1）

- 证据：wry 0.57 的 `RustWebChromeClient.kt` 里 `onShowCustomView` 的实现是进来就
  `callback.onCustomViewHidden()` + super —— 等于立刻通知 Chromium「已退出全屏」，
  H5 `<video>` / `requestFullscreen()` 的全屏按钮点了没反应。
- 方案（`patch-android-fullscreen.py`，**整体替换** onShow + onHide 两个方法；
  只改首行不行，残留的立即取消回调仍会撤销全屏）：
  - onShow：重复全屏请求直接拒绝并回调；`android.R.id.content` 下第 0 个子 view
    （webview）置 GONE，新建 `FrameLayout` 以 MATCH_PARENT 承载 custom view；
    朝向锁 `SCREEN_ORIENTATION_SENSOR_LANDSCAPE`（用户横/竖拿都跟随传感器，不硬钉正向横屏）；
    进沉浸式。
  - onHide：移除承载容器、webView 恢复 VISIBLE、还原保存的朝向、退沉浸式、
    **最后**才 `callback?.onCustomViewHidden()` 通知 Chromium；任一步缺对象都安全降级。
  - 沉浸：API 30+ 走 `window.insetsController` + `WindowInsets.Type.systemBars()` +
    `BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE`；低版本走已废弃的 `systemUiVisibility`
    标志位（`@Suppress("DEPRECATION")`），minSdk 24 两套都要。
  - 漂移守卫：正则定位后要求 onShow 体内必须含 `onCustomViewHidden()`（即仍是 wry 0.57
    的空实现），否则显式报错「上游已实现真全屏」，不静默替换；新增四条 import 后
    **重算** regex 下标再做区间替换；marker 幂等。
- 验收：①横屏 H5 视频点全屏按钮：画面铺满、系统栏隐藏、横屏；②退出（视频控件 /
  系统返回 / Esc 等价操作）后还原竖屏与 webview，连续进出不黑屏不残影；
  ③`requestFullscreen()` 的非视频元素同样可全屏；④全屏下来电 / 切后台回来状态正常。

### #7 `target=_blank` / `window.open` 进移动页签（P1）

- 证据：wry 多窗口策略下页面 `target="_blank"` 链接与 `window.open()` 默认不产生新窗口，
  表现为点击无反应或被丢在原页；而移动底栏已有页签记录（#8 同批落地的单 webview 多页签），
  正好承接「打开新页」。
- 方案（纯注入层 + Rust 新事件，不动 Kotlin）：
  - `src/mobilebar/tabs.js` 新增 `installBlankGuard()`，仅 `HAS_TABS`（多页签开启）且非内置页时
    在 document-start 安装：①document **捕获阶段** click 监听，从点击目标向上找最近
    `<a>`，命中 `target="_blank"`（词边界匹配，防 `x_blank` 误伤）且 href 是 http(s)
    则 preventDefault + stopPropagation，发 `web2app:open-tab` 事件 `{url}`；
    ②包 `window.open`：http(s) URL 改发同一事件并返回 `null`（页面侧新窗口引用本就不可用），
    非 http(s) 回落原 `window.open`（交给 #2 schemes 链路）。
  - `mobilebar.rs` 新增事件常量 `OPEN_TAB_EVENT = "web2app:open-tab"`（与无 payload、
    落首页的 `web2app:new-tab` 区分）：`open_tab_url_of` 解 payload `{url}`，
    `create_tab_with_url` 复用现有页签记录（trim、空 / 非法 URL / 非 http(s) 一律记日志
    放弃——tel/mailto 等留给 schemes 补丁），绑定 current_url 后 `new_tab(url)` 并导航、
    刷新底栏列表。
  - 非页签模式（`tabs_enabled=false`）不装 guard，行为与旧版一致。
- 验收：①多页签包内点 `target="_blank"` 外链：底栏新增页签并落在该 URL，原页签保留；
  ②页面脚本 `window.open('https://…')` 同样开新页签；③`_self` / `target` 缺省链接
  仍在当前页签导航，不被拦截；④`window.open('tel:10086')` 走外跳而非吞掉；
  ⑤单页签包（tabs_enabled=false）不拦截、不报错。

### P2 批次（2026-11-14，本机可验证部分已闭环，真机项见 §4）

先说明判定口径：本机**没有 Android SDK/NDK**，这批改动只做到「静态契约 + 纯逻辑单测 +
补丁链按序试打」；凡需真机才能判定的行为一律列进 §4，不拿「测试绿」当「功能已验」。

**#9 返回键优先关浮层 + #10 再按一次退出**（同一脚本 `patch-android-back.py`）

- 形态：`handleOnBackPressed` 先 `evaluateJavascript` 问页面
  `window.__web2appMobileBar.closeSheet()`，返回 `1` 即消费本次返回；否则进 `web2appBack()`
  （真实历史 → `goBack()`；没有 → 2s 窗口内双按才 `finish()`，首次只 Toast「再按一次退出」）。
- 两个易回退点：① eval 串必须返回**数字**（布尔/字符串会被回调再包一层引号，`r == "1"`
  永远不成立）；② 浮层判定必须在后退**之前**（反了 = 面板开着时按返回直接离开页面）。
- 本机取证：`--selftest` 7 组 + 3 条反向对照（数字返回值 / 顺序 / 双按窗口各自改坏均 FAIL）；
  契约测试 `back_key_closes_sheet_before_navigating`、`back_key_requires_double_press_to_exit`；
  补丁链实测 back → download → extras 共用**唯一** `onWebViewCreate` 且叠加正确。
- 真机验收：§4 第 7 项。

**#11 页签切换 = 重新加载（只做文案）**

- 面板「新建标签」下方固定一行「切换标签会重新加载页面（移动端同时只保留一个页面）」。
  （⚠️ 2026-11-20 按产品需求，该说明行与「＋ 新建标签」行一并下线；「切换 = 重载」的行为
  本身未变。）
- 不做状态快照：单 webview 下要序列化 `history.state` + 表单 + 滚动位置，收益与风险不对等
  （§5 记为「不建议做」）。
- 真机验收：§4 第 6 项顺带看一眼。

**#12 软键盘让位**（`bottom_space.js::installKeyboardAvoid`）

- 判据是 `visualViewport` 与 `innerHeight` 差值 ≥ 60px（地址栏伸缩远小于此）；`adjustResize`
  模式下 layout viewport 本身变矮、差值为 0，天然无操作 —— 不需要按 `windowSoftInputMode` 分支。
- 抬升只改底栏 inline `bottom`，**不动** body 的底部让位（键盘覆盖的是 layout 视口下沿，
  那是页面滚动的事）。
- 真机验收：§4 第 8 项。

**#15 代理模式探测真实上游**（`bootstrap.rs::probe_target`）

- 旧实现探 `nav.url`，代理模式下是 `127.0.0.1:<port>` ⇒ 只能证明本地代理活着。现在：代理 +
  上游 origin 已知 → 探上游并标记 `via_proxy`；否则退回导航地址。
- 401/403 在代理模式下单独成类（`probe_auth_message`）：「上游可达但鉴权未通过」——
  不能再把用户引去查 WebView 内核。
- 本机取证：`probe_target_prefers_upstream_origin_when_proxied`（4 例）、
  `probe_auth_message_separates_unauthorized_from_render_failure`、`probe_ok_message` 的
  via_proxy 变体。
- 真机验收：§4 第 11 项（失败卡指向真实上游主机名；密码错时给 401 结论）。

**#16 宽屏底栏限宽居中**（`core.js` 的 `@media (min-width:600px)`）

- 底栏与面板 `max-width:560px` + `left:50%` + `translateX(-50%)`。`syncBarWidth` 仍钉
  `innerWidth`，max-width 会把它收在上限内 —— 因此**不用改 JS**（少一处状态就少一类不同步）。
- 真机验收：§4 第 9 项（平板 / 横屏下底栏居中不拉满，面板与底栏同宽）。

**#18 明文流量放行**（`patch-android-cleartext.py`）

- 生成 `res/xml/network_security_config.xml`：`base-config cleartextTrafficPermitted="true"`
  （**全放行**）；Manifest 的 `android:usesCleartextTraffic="…"` 换成
  `android:networkSecurityConfig="@xml/…"`。
- **为什么不直接用 `usesCleartextTraffic="true"`**：只为把策略收成**单一落点** —— 两个 workflow
  共用同一份脚本、不再各写一份 sed，日后按域收紧也只改一处常量。
- **曾收紧、当日回退**：首版为「仅 `127.0.0.1` / `localhost`」，导致直连 `http://` 目标站点被系统
  拦下（`ERR_CLEARTEXT_NOT_PERMITTED`），而目标站点大量只有 http ⇒ 产品侧判定不可接受，改回全放行。
  ⚠️ **若日后重新收紧，`domain-config` 必须保留回环例外**，否则本地代理链路先断。
- 本机取证：`--selftest` 9 组（含「两属性并存只留一个」「自闭合 application」「缺标签报错」），
  并含一条反例断言（XML 本体出现 `cleartextTrafficPermitted="false"` 即失败）；契约测试
  `cleartext_http_stays_allowed` 只取 `<network-security-config>` 本体判定，避免脚本注释 / 自测
  字面量把用例顶成假红（该用例已做反向对照：改回 `false` 必 FAILED）。
- 真机验收：§4 第 11 项 + 直接输入 `http://` 外站应能正常打开（不得出现 `ERR_CLEARTEXT_NOT_PERMITTED`）。

**#13 暗色启动底色**（`patch-android-splash-theme.py`，纯资源）

- 写 `res/values/web2app_splash.xml`（`#f7f8fa`）与 `res/values-night/web2app_splash.xml`
  （`#14181f`）；再往 Manifest 引用的主题（`@style/...`）里插
  `<item name="android:windowBackground">@color/web2app_splash</item>`，已有该项则只换值。
- ⚠️ **Rust 侧一行未改**：tao 0.37.1 的 `background_color` 在 Android 是空实现（文档亦写明
  Unsupported）⇒ `nav::SPLASH_BG` 那几处调用在安卓上从未生效，闪的是主题底色。改常量属于
  打空靶，所以这一项只剩资源补丁。
- 本机取证：`--selftest` 8 组（插入 / 替换已有值 / 幂等 / 空 style 缩进 / 缺同名 style 报错 /
  框架主题报错 / application 与 activity 两种主题位置 / 文件级集成）；契约测试
  `splash_theme_colors_match_splash_html` 跨文件比色值（已做反向对照：改暗色值 → FAILED，
  还原后 sha256 一致）；`tests/android-template-rehearsal/rehearse.py` 按真模板顺序重放整条链。
- 真机验收：§4 第 14 项（暗色系统下冷启动不得先闪白）。

### P0 / P1 落地后的静态验证记录（2026-10-14，真机验收待出包）

- 补丁脚本在临时目录对**真实 wry 0.57 / tauri-cli 2.12.2 模板**按序试打
  （insets → back → download → extras → schemes → fullscreen → permissions），
  **七个**脚本各跑两遍全部通过且幂等；extras 后 `onWebViewCreate` 内调用顺序
  super → downloads → extras，顶层 `object Web2appBridge` 确认在 class 之外；
  fullscreen 后 onShow/onHide 的「立即取消」stub 已整体替换；全权限时 Manifest 同时含
  download（maxSdk=28 / POST_NOTIFICATIONS）与 permissions 两个独立 marker 块；
  模板方法签名漂移时补丁显式报错而非静默跳过。
- `config-contract` 门禁全绿：**7** 个安卓补丁脚本 selftest（download / extras / schemes
  / fullscreen / permissions 等）、解析器 selftest、`pack-local.mjs --selftest`、
  `check-workflows.py`（7 workflow / 107 脚本片段 / 13 个 .py）；Rust 侧契约测试新增
  3 条本批断言（`android_permissions` 全真源 / fullscreen 接线 / blank guard 双侧要素），
  `cargo test --workspace` **205** 测试全绿、rustfmt 干净；Electron 侧
  `pnpm run unit` **101** 全绿（含 `toAndroidPermissions` 新用例）；parity 55/55。
- `--target android` CLI 端到端四组合验证：内嵌凭据+直连硬失败（URL 经 mask 脱敏）、
  内嵌凭据+代理通过、无 target（Windows 路径）不受影响、域名数组+直连**零注解**（2026-11-14 起）。
- 真机行为以上面各条「验收」为准，列入 §4 第 1、2、4、5、6、12 项。

---
