# Android 专项 · 启动问题排障史

> 分册 · 上级索引 [Android 专项](../android.md)（**章节号沿用原编号，未重排**）

---

## 启动问题排障史（v1.60–v1.65，改 Android 启动流程前必读）

**Android 打开后转圈十几秒 → 白屏 / 失败卡**：**不能直接断定是设备网络不通**（v1.60 曾这样误判，被真机反馈纠正：手机浏览器访问同一网址完全正常）。v1.61 起失败卡自带「现场诊断」（当前地址 / readyState / HTTP 状态 / 子资源数 / WebView UA / 页面脚本错误），凭一张截图即可分层定位：

1. 「地址」仍是 `http://splash.localhost/`：导航根本没离开启动页 → 壳内导航链问题（不是网络）；已是目标域名：外链文档已开始加载但没渲染出正文 → 网络 / TLS / WebView 内核层。
2. 「HTTP」为 0 / 无记录且手机浏览器能打开同一网址：先看「UA」行的 WebView 版本——无 GMS 的国产 ROM 上 **Android System WebView 可能长期不更新**，过旧内核在新证书链（TLS 1.3 / 现代根证书）或 HTTP/2 上会失败，而手机自带浏览器多为独立更新的内核，二者不矛盾；可到「设置 → 应用 → Android System WebView」更新或启用后重试。
3. 失败卡上「无法连接服务器 / 连接超时 / 安全连接失败」是 v1.60 Rust 侧 reqwest 探测的**独立**结论（与 WebView 不是同一网络栈），仅作参考；浏览器能打开时以诊断卡为准。
4. 仍需逐字网络错误时再抓 `adb logcat | findstr /i "chromium net::"`（或 Android Studio Logcat 过滤 `chromium` / `net::`）；旧打包产物不含诊断卡，必须用当前代码**重新打包**。

### v1.62 修正的两条「必然」路径（与网络无关，出问题时可据此排除）

1. **启动页的加载层语义**：启动页必须走 splash 语义（SLOW 5s / FAIL 40s 的「启动超时 + 重试」、不装就绪监听）。模式标记 `window.__web2appLoadingMode` 由建窗时的初始化脚本在 `OVERLAY_SCRIPT` **之前**注入；漏掉它不会报错，只会让启动页装上 overlay 的空白文档硬上限（CAP 15s；启动页 body 只有 `<script>`，`bodyEmpty()` 恒真）⇒ 一次正常但偏慢的启动被判「页面长时间为空白」。静态守卫 `contract_tests::loading_mode_contract`。
2. **启动页「重试」的落点**：wry 在 Windows/Android 上把 `splash://localhost/` 改写成 `http://splash.localhost/`，页内 `location.protocol` 是 `http:` ⇒ 判定必须看 hostname（`splash.localhost`），跳转必须用**相对路径** `/retry`（绝对 URL 的 scheme 内核不认）。判错时的表象是「点重试只刷新启动页、永远起不来」。契约测试 `loading::tests::retry_uses_relative_path_and_rewritten_hostname`。

### v1.63 让启动期「自己把现场说清」

1. **壳层对主框架加载失败是「必然失明」的**：wry 在 Android 上把 `load_url` / `eval` 实现成「投递 main-pipe 消息后直接 `Ok(())`」⇒ `window.navigate()` / `wv.eval()` **恒返回 Ok、永不报错**（`bootstrap.rs::navigate_main` 里那条 `Err(e) => show_error` 在 Android 上是死代码），且 `RustWebViewClient.onReceivedError` 只对 `ERROR_CONNECT` 做协议重定向特例、**不向壳层透出任何网络错误**。后果：主框架加载失败时 WebView 把启动页留在屏幕上，壳侧一无所知，最后只剩 40s 兜底卡。根因在 wry 上游，本版改为**让卡片自己说清**。
2. **兜底卡现在带现场**：40s 的「启动超时」卡补了 `diagText()`，并在仍停在 splash 时提示「目标地址的导航没有提交」——配合新增的进度行 `正在解析目标地址（N 个域名）…` / `正在打开 <host>…` / `正在启动本地反向代理…` / **`已发起导航，等待页面响应…`**，一眼即可区分「根本没导航」「导航了但没提交」「网络不通」「内核不渲染」四类。⚠️ 判读：卡上**没有**「已发起导航」⇒ `prepare_navigation` 还没走到导航（解析 / 代理阶段）；有这一行却仍停在 splash ⇒ 导航已发出但文档未提交（多半落在 WebView 内核层）。
3. **可达性探测成功时也会上报**：卡上出现「可达性探测：<域名> 已连通（HTTP 200，xxxms），但页面未渲染」时，说明 Rust 侧（reqwest + rustls/webpki-roots）能通而 WebView 不能 ⇒ 问题在**内核**（版本 / TLS 协商 / 渲染），不在网络，优先升级系统「Android System WebView」或换机比对；反过来显示「无法连接服务器 / 连接超时 / 安全连接失败」时才是传输层问题。（此前探测成功时**什么都不推**，最需要的那条判据恰好被丢掉。）
4. **启动期错误不再被静默吃掉**：加载层在挂载完成前是**缓冲队列**（挂载后回放），壳侧在启动早期推来的失败会照常显示，不必再靠「等一下看会不会卡」来判断。另：解析阶段有 25s 总预算（`RESOLVE_BUDGET_SECS`，超时给明确文案而不是一直挂着），解析失败文案保留具体原因（读系统 DNS 配置失败 / 查询某域名失败 / 全部密文解不开 / 预算超时）。

### v1.63.1 让诊断「真的看得见」（v1.63 的补丁）

v1.63 把现场**拼进**了卡片，但「拼进去」≠「看得见」——这类形态本项目已经栽过三次，故补三处并各配静态守卫（`loading::tests::failed_card_must_be_scrollable_and_selectable` / `diag_address_is_redacted_before_display`）：

1. **进度行前置**（实测生效）：`toFail` 里 notes 由「追加到末尾」改为「置于最前」。分诊靠的就是「已发起导航」这类行，地址 / UA 属第二步才看的技术细节；拼在末尾时它们会随长诊断一起沉到滚动区最底下。
2. **失败态可滚动 + 可选中**：失败态改为 `justify-content:flex-start` + `overflow-y:auto`，并放开 `user-select`（根规则是 `none` ⇒ 用户选不中、复制不了，而卡片用途恰恰是「把信息反馈给打包者」）。⚠️ **实测 360×640 / 320×480 下内容并未溢出（`overflowPx=0`）**，故滚动是**防御性**修复（极端小屏 / 更多进度行才触发）；「可选中复制」是当场生效的改进。
3. **地址脱敏**（实测生效）：诊断行的地址经 `redact()` 处理，把 `w2a_key` / `key` / `token` 等查询参数值换成 `***`。启用本地代理时入口形如 `http://127.0.0.1:<port>/auth.html?w2a_key=<门禁密钥>`，而这张卡的用途就是**截图外发**——不脱敏等于把门禁密钥一起发出去。

取证脚本：`electron-app/scripts/diag/splash-fail-card.cjs` —— 按真实窗口尺寸渲染同一份 `splash.html` + `loading.js`（把 40s 兜底卡提前到 1.4s，其余逻辑逐字不动），客观测「进度行是否在最前 / 地址是否脱敏 / 能否滚动 / 关键行在首屏的 y」并出 PNG。

### v1.64 启动期「发得太早」（真机取证定到的根因）

1. **根因不是「导航没发」，而是「导航被覆盖」**：Android 上壳侧对 WebView 的一切操作都走 wry 的 main-pipe（`wry/src/android/main_pipe.rs`），而 `WebViewMessage::LoadUrl` / `WebViewMessage::Eval` 的处理体都是 `if let Some(webview) = get_webview(activity_id) { … }` —— **取不到就静默丢弃**（那个 webview 只在 `CreateWebView` 处理完才写入）。更要命的是**初始 splash 导航是异步排队的**：`CreateWebView` 内走 `load_url(…, main_thread = true)` → Kotlin `loadUrlMainThread`（`RustWebView.kt` 里是 `post { loadUrl(url) }`，排到 UI 队列尾），而之后的 `navigate` 走**同步** `loadUrl`。直连配置下 `prepare_navigation` 只需毫秒级 ⇒ 导航先执行、随后被那条 post 出去的 splash 加载**整体覆盖**；同期那几条进度 `eval` 又落在 splash 文档 document-start **之前**（`window.__web2appLoading` 还没定义）被 `&&` 短路吃掉。⇒ 真机卡上「地址仍是 `splash.localhost`」+「零进度行」是**同一个机制**。
2. **修复：非 Windows 启动期先等首个文档加载完成**，再做解析 / 推送 / 导航（`bootstrap::BootReady` + `wait_first_page_ready`，预算 `SPLASH_READY_BUDGET_MS = 5000`）。就绪信号来自建窗时注册的 `on_page_load`（wry Android 的 `ON_LOAD_HANDLER` ← `RustWebViewClient.onPageStarted / onPageFinished`，`tauri-runtime-wry` 无条件接线）—— 这是本壳在 Android 侧唯一可靠的「文档就绪」判据（轮询 URL 不行，`GetUrl` 同样走 main-pipe）。⚠️ `Started` 必须**清**标记，否则 `/retry` 重载启动页后会沿用旧标记、变成「首启修好、重试仍卡死」；⚠️ 超时**不阻断启动**（退化成旧行为），但会在卡片上留一行「启动页未在 5000ms 内报告加载完成（页面加载事件缺失）」—— 这一行本身即判据。Windows 完全不加（WebView2 时序由 wry 保证），故新增代码全部 `#[cfg(not(windows))]`。
3. **判读下一版真机结果**：卡上出现进度行 ⇒ 修复生效（再按 v1.63 的判读表分层定因）；连进度行都没有、且出现上面那句「页面加载事件缺失」 ⇒ `on_page_load` 在真机没送达，问题回到 wry 上游。
4. 静态守卫：`contract_tests::startup_visibility_contract::android_boot_waits_for_first_page_load` / `page_load_event_is_wired_on_main_window`（均做过反向对照）。⚠️ 本版新增代码全在 `#[cfg(not(windows))]` 下、**本机是盲区**，已用 cfg 互换强制编译验证（8 处翻成 `#[cfg(all())]` 后 `cargo check --all-targets` 退出码 0，随后逐字节还原）。

### v1.65 导航「落点校验 + 有限重发」（v1.64 的检验与自愈，两者互补）

1. **为什么还需要它**：v1.64 做的是「等首个文档就绪再导航」，那是**时序预防**；而 Android 上**没有任何返回值能证明导航生效** —— `navigate()` 恒返回 `Ok(())`（它只是往 main-pipe 投一条消息）。所以真机上仍可能出现「导航确实发起了、地址却停在 `splash.localhost`」。v1.65 改为**直接检验结果**：导航后隔 `NAV_COMMIT_CHECK_MS = 500` 读一次真实地址，仍停在启动页就**重发导航**（最多 `NAV_COMMIT_MAX_RETRY = 2` 次）。`loadUrl` 语义幂等、重发只以最后一次为准，无副作用；正常启动只是一次「读地址 + 返回」。
2. ⚠️ **判据必须同时认两种形态**：`splash://`（`loading::splash_url()` 构造的）与 `http://splash.localhost/` —— wry 的 `custom_protocol_workaround` 会把前者改写掉，**WebView 里真实存在的地址是后者**，只认自定义协议会在真机漏判（v1.62 栽过同类坑）。`is_splash_url()` 两个都认。
3. ⚠️ **必须跑在独立线程**：`navigate_main` 在主线程，而读地址走 main-pipe（webview 未就绪时最长阻塞 `MAIN_PIPE_TIMEOUT` = 10s），放主线程会冻 UI。
4. **下一版真机怎么读这张卡**：出现「重发导航已生效（第 N 次）」⇒ 根因确实是导航被挤掉、重发救回来了；出现「重发导航 2 次后仍未离开启动页（导航未提交，与网络无关）」⇒ 与网络无关，要往 wry 上游走；两条都没有且页面正常 ⇒ 走的正常启动路径。
5. 静态守卫 `android_navigation_is_verified_and_retried`（4 条断言：判据双形态 / 调用点 / 重发上限 / 独立线程）。⚠️ **反向对照抓出守卫自身的盲区**：第一版用裸 `contains("ensure_navigation_committed(app, label, &url);")`，把调用点改成**注释**（`// …`）后守卫**仍然通过** —— 注释里含同样文字，`contains` 被满足；改为 `has_code_line()`（排除 `//`、`*` 开头的行）后，同样的改坏方式**如期 FAILED**。这是本项目「守卫的针被注释满足」的**第四种形态**（前三：注释里写裸 hostname、说明文字含同一字面量、反向断言被自身注释干扰）。

### 2026-11-01 打开白屏 → 约 10 秒后自动退出（**UI 线程调阻塞型 getter**，改动 mobilebar 前必读）

1. **现象**：APK 安装正常、打开白屏、约 10 秒后进程自己消失（`tabs_enabled=true` + `mobile_bar=true` 的包首次暴露）。
2. **机制**（三段，全部可在依赖源码里核对）：
   - `window.url()` 在 Android = `MainPipe::send(GetUrl)` + `rx.recv_timeout(10s)`（`wry/src/android/mod.rs`）；
   - 管道的消费方就是**建 Activity 的那条 UI 线程**（`binding.rs::onFirstActivityCreateWry` 把它注册成
     `ThreadLooper::for_thread()` 的 fd 回调）⇒ 在 UI 线程上问地址，回执永远没人处理 ⇒ 必然僵 10 秒超时；
   - 超时后那条 `GetUrl` 仍在管道里，等 UI 线程腾出来处理时，`main_pipe.rs` 的收尾
     **`tx.send(url).unwrap()`** 撞上已丢弃的接收端 ⇒ panic ⇒ 跨 FFI ⇒ abort。
3. **触发点**：`mobilebar::on_page_finished` 在 UI 线程（wry `onPageFinished` → JNI → tauri `on_page_load`，
   同一条调用栈，**同步**）里调了 `window.url()`；而它只在 `tabs_available()`（打包字段 `tabs_enabled`）
   为真时才走到 ⇒ 2026-10-13 页签落地起就存在，直到第一份开了页签的移动包才上真机显形。
4. **修法（已落地）**：移动端当前地址一律走缓存 `mobilebar::CurrentUrl`，写入方是
   `on_page_finished`（url 由 `on_page_load` payload 给出）与 `web2app:mobile-doc`（覆盖 SPA `pushState`）；
   判定「是否已在同一落点」用 `at_same_target()`。守卫
   `contract_tests::mobile_bar_contract::mobile_bar_never_queries_webview_on_ui_thread`。
5. **通用纪律**：**任何在 `on_page_load` / 前端事件回调里执行的代码，都不得调 webview 的 getter**
   （`url()` / `cookies_for_url()` / `can_go_back()` / `position()` …）—— 它们全走 main-pipe，
   在 UI 线程上等于「僵 10 秒 + 之后的 `unwrap()` abort」。取值请从事件 payload 或缓存拿。
   ⚠️ 反面先例：`bootstrap::ensure_navigation_committed` 早就因此**单开独立线程**读地址（v1.65）。
6. **仍复现时怎么取证**：`adb logcat -b crash -d`（进程死亡原因）+ 
   `adb logcat -d | grep -iE "panic|AndroidRuntime|libweb2app"`；「白屏但不退出」= 只剩 UI 冻结，
   继续找别处同一形态。

### 2026-11-19 域名数组包启动即「解析目标地址失败」（缺 `ACCESS_NETWORK_STATE`）

1. **现象**：`app_url` 为域名数组的包，打开就停在失败卡，正文是
   `解析目标地址失败：读取系统 DNS 配置失败：JNI call error: Caught Java exception:
   ConnectivityService: Neither user 10358 nor current process has
   android.permission.ACCESS_NETWORK_STATE`。字符串 `app_url` 的包完全正常。
2. **机制**：`resolve.rs` 走 `hickory_resolver::system_conf::read_system_conf()`；该 crate 在
   Android 的实现是 JNI 调 `ConnectivityManager.getActiveNetwork()` / `getLinkProperties()` /
   `LinkProperties.getDnsServers()` 取 DNS 服务器（`hickory-resolver-0.26.1/src/system_conf/android.rs`），
   这三个接口受 `ACCESS_NETWORK_STATE` 保护 ⇒ 未声明时抛 `SecurityException`，整轮解析直接失败。
   `patch-android-permissions.py` 当时是「`android_permissions` 为空就整步跳过」，默认空数组 ⇒
   Manifest 里从来没有这条权限。
3. **修法（两处，已落地）**：
   - 打包侧：`patch-android-permissions.py` 增加**恒需权限块**（`INTERNET` + `ACCESS_NETWORK_STATE`，
     缺失才补、与打包配置无关，独立 marker `web2app-android-required`）；
   - 运行期：`resolve.rs::build_resolver()` 读系统配置失败**不再判死**，改用 `fallback_config()`
     （阿里 223.5.5.5 / DNSPod 119.29.29.29）继续查，日志留一行
     `读取系统 DNS 配置失败（…），改用内置公共 DNS 兜底`。
4. **判读要点**：正文出现 `JNI call error` + `permission.` ⇒ 一定是 Manifest 缺权限，不是网络问题；
   此时连「域名不存在 / TXT 不对」都还没轮到。先看 `adb shell dumpsys package <pkg> | grep -i permission`
   确认 `ACCESS_NETWORK_STATE` 是否在清单里。
5. **通用纪律**：**谁在 Rust 侧读系统资源，谁就要核对 Android Manifest 权限**（hickory →
   `ACCESS_NETWORK_STATE`；未来换解析库同理）。`android_permissions` 只表达「可选能力」，
   恒需权限一律进恒需块，不借道打包配置。
