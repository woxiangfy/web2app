//! 多页签「建窗 / 布局 / 生命周期」子模块 —— P4 大文件拆分自 tabs.rs（零行为变更纯代码搬家）。
//!
//! ⚠️ include_str! 的相对路径已随文件层级改为 ../（资源仍只有 src/ 一份真源）。

//! 条目与拆分前逐字一致；与根模块经 use super::* 互访。原模块内私有的条目一律 pub(super)：
//! 可见范围（tabs 模块树）与拆分前的模块内私有完全相同，只是搬家、不放宽对外可见性。

use super::*;

use std::time::Instant;

/// 判断多页签能力是否启用。纯计算，供 lib.rs / webview_hooks 在编译期分支复用。
pub(crate) fn tabs_enabled() -> bool {
    TABS_ENABLED
}

/// 生成下一个 tab 的 label（`tab-0` / `tab-1` …）。
pub(super) fn next_tab_label(app: &tauri::AppHandle) -> String {
    let state = app.state::<TabManager>();
    let mut counter = state.counter.lock().unwrap_or_else(|p| p.into_inner());
    let n = *counter;
    *counter += 1;
    format!("{TAB_PREFIX}{n}")
}

/// 生成 128-bit 标题回传令牌（32 字符小写 hex）。
///
/// CSPRNG 取随机数失败属于环境级故障：返回 None，调用方据此**拒绝建 tab**
///（宁可开不出来，也不接受「任何页面都能回传标题」的降级 —— 那等于没有令牌）。
/// ⚠️ 复用 [`crate::proxy::random_hex_token`]（sidecar 共享的单一真源），不再本地重复实现。
pub(super) fn new_tab_token() -> Option<String> {
    crate::proxy::random_hex_token()
}

/// 宿主窗口的标签栏页地址。
pub(crate) fn shell_url() -> WebviewUrl {
    let url = url::Url::parse("shell://localhost/").expect("构造 shell 协议 URL 失败");
    WebviewUrl::CustomProtocol(url)
}

/// shell 自定义协议处理器：返回内嵌的标签栏 HTML（前端）。
///
/// 与 settings:// 同理，编译期内嵌，不依赖 devUrl，dev / release 行为一致。
pub(crate) fn handle_shell(
    _ctx: tauri::UriSchemeContext<'_, tauri::Wry>,
    _req: tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    let html = include_str!("../shell.html");
    tauri::http::Response::builder()
        .header("Content-Type", "text/html; charset=utf-8")
        .body(html.as_bytes().to_vec())
        .unwrap()
}

/// 宿主窗口「内容区」（标签栏下方）的物理像素矩形：左上角 `(x, y)` 与尺寸 `(w, h)`。
///
/// 用宿主**客户区**（inner_position/inner_size）作为基准：宿主与 tab 统一 `shadow(false)`
/// 后窗口矩形 == 客户区，两者等价；客户区语义在特殊窗口状态下更稳（如窗口刚创建、
/// 尚未显示时），且与 [`place_tab`] 里 `inner_position/inner_size` 的读回值同一坐标系。
pub(super) fn host_content_rect(app: &tauri::AppHandle) -> Option<(i32, i32, u32, u32)> {
    let host = app.get_webview_window(HOST_LABEL)?;
    // 最小化时 Windows 会把客户区尺寸报成 0（或极小的最小化尺寸），此时不能拿它去
    // `set_size` —— 否则 tab 窗口会被压成一条缝，恢复后位置/尺寸全乱。
    if host.is_minimized().unwrap_or(false) {
        return None;
    }
    let pos = host.inner_position().ok()?;
    let size = host.inner_size().ok()?;
    // shell.html 的标签栏是 38 **逻辑**像素；客户区坐标/尺寸是物理像素 → 按 DPI 换算再相减。
    // 用 floor 而不是 round：分数缩放（如 125% → 47.5）时向下取整让 tab 窗口与标签栏**重叠
    // 半个像素**，而不是留出半像素缝隙（缝里会露出宿主窗口的浅色底，形成一条白线）。
    let scale = host.scale_factor().unwrap_or(1.0);
    let bar_phys = ((TAB_BAR_HEIGHT as f64) * scale).floor() as i32;
    let content_top = pos.y + bar_phys;
    let content_height = (size.height as i32 - bar_phys).max(0) as u32;
    Some((pos.x, content_top, size.width, content_height))
}

/// 把 tab 窗口的**客户区**精确摆放到物理像素矩形 `(x, y, width, height)`。
///
/// 用**闭环校准**而不是一次性换算：`set_position` / `set_size` 各自还要经过 tao → Win32
/// 的一层换算（无边框窗口的 insets、DPI 取整、`min_inner_size` 约束等），任何一步与实际
/// 不符都会让 tab 偏出宿主边缘（即用户看到的「两个窗体不一致」）。这里直接
/// 「设置 → 读回 → 补偿误差」，不依赖任何关于边框厚度的假设，几轮内必然收敛。
///
/// 前提：宿主与 tab 都 `shadow(false)`，窗口矩形 == 客户区。若某天恢复阴影，
/// `set_position`（窗口矩形语义）与 `inner_position`（客户区语义）不再等值，本函数也照样
/// 收敛，只是多迭代一次。
pub(super) fn place_tab(window: &WebviewWindow, x: i32, y: i32, width: u32, height: u32) {
    // ① 尺寸：先设一次，再按读回的客户区尺寸补偿误差。
    let mut tw = width as i32;
    let mut th = height as i32;
    for _ in 0..3 {
        let _ = window.set_size(tauri::PhysicalSize::new(tw.max(1) as u32, th.max(1) as u32));
        match window.inner_size() {
            Ok(size) => {
                let ew = width as i32 - size.width as i32;
                let eh = height as i32 - size.height as i32;
                if ew == 0 && eh == 0 {
                    break;
                }
                tw += ew;
                th += eh;
            }
            Err(_) => break,
        }
    }

    // ② 位置：让**客户区**左上角正好落在 (x, y)。
    let mut tx = x;
    let mut ty = y;
    for _ in 0..3 {
        let _ = window.set_position(tauri::PhysicalPosition::new(tx, ty));
        match window.inner_position() {
            Ok(inner) => {
                let ex = x - inner.x;
                let ey = y - inner.y;
                if ex == 0 && ey == 0 {
                    break;
                }
                tx += ex;
                ty += ey;
            }
            Err(_) => break,
        }
    }
}

/// 取当前在册 tab 的 label 快照（**调用期间不持锁**，避免锁跨 FFI 调用）。
pub(super) fn tab_labels(app: &tauri::AppHandle) -> Vec<String> {
    let state = app.state::<TabManager>();
    let tabs = state.tabs.lock().unwrap_or_else(|p| p.into_inner());
    tabs.iter().map(|t| t.label.clone()).collect()
}

/// 把某个 label 从在册列表与标题缓存中移除（窗口销毁由调用方负责）。
pub(super) fn unregister_tab(app: &tauri::AppHandle, label: &str) {
    let state = app.state::<TabManager>();
    {
        let mut tabs = state.tabs.lock().unwrap_or_else(|p| p.into_inner());
        tabs.retain(|t| t.label != label);
    }
    state
        .titles
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .remove(label);
}

/// 清理「幽灵 tab 窗口」：label 以 `tab-` 开头、但已不在在册列表中的窗口一律强制销毁。
///
/// 这类窗口来自历史 bug（关闭被 `CloseRequested` 拦截后未销毁），会残留成“第二个窗体”：
/// 既不受 [`relayout`] 管理（尺寸与宿主不一致），又占着一个 WebView2 渲染进程。
/// 作为自愈手段，在激活 / 关闭 tab 时顺手清理。
pub(super) fn purge_orphan_tabs(app: &tauri::AppHandle) {
    let tracked: HashSet<String> = tab_labels(app).into_iter().collect();
    for (label, window) in app.webview_windows() {
        if label.starts_with(TAB_PREFIX) && !tracked.contains(&label) {
            // destroy 是强制销毁（不派发 CloseRequested），不会与关闭事件处理互相重入。
            let _ = window.destroy();
        }
    }
}

/// 在指定 tab 窗口内打开（导航到）目标地址。
///
/// 新 tab 建窗后调用：复用 `TabManager.navigation` 缓存（首次启动已解析好），
/// 避免每个 tab 重复 DNS 解析 + 重启本地代理。缓存不存在（尚未就绪）时回落到
/// 完整 bootstrap 流程。
///
/// `start`：`None` = 用缓存的入口地址；`Some(url)` = 用该地址替换入口地址做**一次**导航
/// （`target="_blank"` 弹窗的落点，见 [`open_new_tab_from_request`]）。历史实现是“先建窗导航
/// 到主地址，再发起第二次导航改到目标地址”，既多一次请求，也存在与首次导航的竞态。
pub(super) fn navigate_tab(app: &tauri::AppHandle, label: &str, start: Option<String>) {
    let nav = app
        .state::<TabManager>()
        .navigation
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .clone();

    match nav {
        Some(mut nav) => {
            if let Some(url) = start {
                nav.url = url;
            }
            // 缓存命中：直接导航。代理句柄是共享的（单实例），不需要再入库，
            // 因为 ProxyTask 已由首次 bootstrap 持有；这里只做导航 + 挂 WebView2 钩子。
            let Some(window) = app.get_webview_window(label) else {
                return;
            };
            crate::nav::navigate_window(app, &window, nav);
        }
        None => {
            // 缓存未就绪要先区分两种情形（这是「首次打开极慢 / 新 tab 落回首页」的根因，
            // 见字段 [`TabManager::bootstrap_started`] 的文档）：
            let first = {
                let state = app.state::<TabManager>();
                // swap 返回旧值：旧值 false ⇒ 本调用是第一个来的 ⇒ 由它负责启动 bootstrap。
                !state.bootstrap_started.swap(true, Ordering::SeqCst)
            };
            if first {
                // 首个 tab：直接起完整 bootstrap（解析真实地址 / 启动本地代理，完成后写入
                // `navigation` 缓存并在主线程导航本 tab）。旧实现在这里改成「只等缓存」，
                // 却没有人启动 bootstrap ⇒ 首个 tab 只能空等 30s 超时才回落，用户侧表现为
                // 「首次打开很慢」。首个 tab 由 lib.rs 以 `start = None` 创建，故无需携带落点。
                dlog!("[tabs] 首屏导航缓存未就绪，启动完整 bootstrap：{label}");
                crate::nav::bootstrap_for_label(app.clone(), label.to_string());
            } else {
                // 已有 bootstrap 在途（首屏尚未就绪时的极早期 window.open 会走到这里）：
                // ⚠️ 不能直接再起一轮 bootstrap_for_label —— 两个 bootstrap 会互相 abort
                // 代理（B 成功后掐掉 A 刚给在用 tab 起好的代理，旧 tab 立刻断连）。改成
                // 后台轮询【等缓存】，就绪后回到本函数走缓存命中分支；超时（首轮 bootstrap
                // 失败、缓存永远不会写入）才回落完整 bootstrap。
                // ⚠️ 轮询期间必须原样保留 `start`（弹窗落点）：历史实现回调时硬编码传 None，
                // 于是首屏就绪前开出的新 tab 全被改成入口地址（用户反馈的「新标签页都是首页」）。
                let app_wait = app.clone();
                let label_wait = label.to_string();
                let start_wait = start;
                std::thread::spawn(move || {
                    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
                    loop {
                        let ready = app_wait
                            .state::<TabManager>()
                            .navigation
                            .lock()
                            .unwrap_or_else(|p| p.into_inner())
                            .is_some();
                        if ready {
                            let a = app_wait.clone();
                            let l = label_wait.clone();
                            let s = start_wait.clone();
                            let _ = app_wait.run_on_main_thread(move || {
                                navigate_tab(&a, &l, s);
                            });
                            return;
                        }
                        if std::time::Instant::now() >= deadline {
                            dlog!(
                                "[tabs] 等待首屏导航缓存超时（30s），回落完整 bootstrap：{label_wait}"
                            );
                            crate::nav::bootstrap_for_label(app_wait.clone(), label_wait);
                            return;
                        }
                        std::thread::sleep(std::time::Duration::from_millis(100));
                    }
                });
            }
        }
    }
}

/// 创建一个新 tab：建窗（去边框、吸附定位）+ 导航 + 挂 WebView2 钩子 + 激活。
///
/// 返回新 tab 的 label，供前端标签栏渲染。
pub(crate) fn spawn_tab(app: &tauri::AppHandle) -> Result<String, String> {
    spawn_tab_with_target(app, None, None)
}

/// 创建新 tab 并指定其初始导航地址 / 打开者。
///
/// `start = Some(url)` 时用该地址替换入口地址做一次导航（`target="_blank"` 弹窗的落点），
/// 见 [`navigate_tab`]；`None` 时导航到缓存的入口地址。
/// `opener = Some(label)` 表示这是某个 tab 经 `window.open` 打开的（下载后自动关页签时
/// 需要回到它，见 `close_tab_after_download`）；首个 tab 与 `+` 新建传 None。
pub(crate) fn spawn_tab_with_target(
    app: &tauri::AppHandle,
    start: Option<String>,
    opener: Option<String>,
) -> Result<String, String> {
    // 熔断：已达上限直接拒绝建窗（详见 MAX_TABS）。必须在 next_tab_label 之前返回，
    // 否则会白白消耗一个 label（label 只用于日志/前端展示，但保持单调更干净）。
    {
        let state = app.state::<TabManager>();
        let live = state.tabs.lock().unwrap_or_else(|p| p.into_inner()).len();
        if live >= MAX_TABS {
            dlog!(
                "[tabs] 已达 tab 上限 {MAX_TABS}，拒绝新建；若这是单次点击触发的，说明存在\
                 「异常建窗风暴」——请把日志里连续的「拦截到新窗口请求」记录发出来定位"
            );
            return Err(format!("tab 数量已达上限 {MAX_TABS}"));
        }
    }

    let label = next_tab_label(app);
    // 标题回传令牌：CSPRNG 失败时拒绝建窗（见 new_tab_token 的注释）。
    let Some(token) = new_tab_token() else {
        return Err("生成页签令牌失败（系统随机源不可用）".to_string());
    };

    // ⚠️ 先登记（占位）再建窗：`purge_orphan_tabs` 会销毁“label 不在册”的 tab 窗口，若先建窗，
    // 并发（用户连点“+”）时新窗口可能被另一个线程的清理误杀。建窗失败再回滚登记。
    {
        let state = app.state::<TabManager>();
        let mut tabs = state.tabs.lock().unwrap_or_else(|p| p.into_inner());
        tabs.push(TabInfo {
            label: label.clone(),
            title: TITLE.to_string(),
            token: token.clone(),
            // 真实文档提交前一律未提交（占位页不算；见 TabInfo::committed）。
            committed: false,
            opener,
        });
    }
    // tab 窗口：去边框 + 不占任务栏按钮，尺寸/位置按宿主客户区一次到位。
    // ⚠️ 建窗时先 `visible(false)`：否则会以框架默认尺寸（800×600）闪一帧再被 relayout 纠正。
    // 首次导航照样发起（页面在不可见状态下开始加载），最后由 activate_tab 显示。
    let mut window = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title(TITLE)
        .decorations(false)
        // ⚠️ 必须与宿主窗口用**完全相同**的 `shadow(false)`：两边都不内缩客户区，
        // 窗口矩形 == 客户区，[`place_tab`] 的坐标换算才成立。
        // 详见 [`create_host_window`] 里对 MARKER_UNDECORATED_SHADOW 的说明。
        .shadow(false)
        // ⚠️ 标签不占独立任务栏按钮：只有宿主窗口出现在任务栏，视觉上是一个整体窗口。
        // （若任由每个 tab 出任务栏按钮，会看到“多个相同图标”重复，用户侧反馈的“有两个窗口”。）
        .skip_taskbar(true)
        .resizable(false)
        // 页面缩放（Ctrl+滚轮 / 触控板捏合）：开启 WebView2 `IsZoomControlEnabled`
        // （对齐 Electron 侧 page-behavior.ts::attachZoomShortcut，且缩放按窗口隔离）。
        // ⚠️ 宿主窗口（create_host_window）**不**开：标签栏不应被缩放。
        // F5 刷新由 WebView2 默认浏览器加速键提供（wry 默认启用，绑定本 tab 页）。
        .zoom_hotkeys_enabled(true)
        .visible(false)
        .background_color(crate::nav::SPLASH_BG)
        // ⚠️ 模式标记必须排在 OVERLAY_SCRIPT【之前】（初始化脚本按注册顺序执行）：
        // tab 首文档是本地占位页（http://tauri.localhost/index.html），让 loading.js 以
        // splash 语义运行（不做内容就绪自动淡出：占位页永远等不到真实内容）；导航到远程
        // 地址后的新文档（127.0.0.1:<port> 或上游 https）则是 overlay 语义，渲染后淡出。
        // 不区分会导致占位页 ~240ms 就淡出露出占位文案、且后续 fail() 被 done 态吞掉。
        .initialization_script(
            "window.__web2appLoadingMode = (location.hostname === 'tauri.localhost' \
             || location.protocol === 'tauri:') ? 'splash' : 'overlay';",
        )
        // ⚠️ 必须走带诊断可见性标记的 `overlay_script()`（与主窗口同一条契约）。
        .initialization_script(crate::loading::overlay_script())
        .initialization_script(format!(
            "window.web2appExtra = {};",
            crate::config::extra_json()
        ))
        // 注入当前 tab 的 label 与一次性令牌，供标题回传脚本（tab_title.js）读取后随事件回传。
        // ⚠️ 令牌只能进初始化脚本（与窗口 1:1），不要写进页面可读的其它共享位置。
        // ⚠️⚠️ initialization_script（WebView2 AddScriptToExecuteOnDocumentCreated）会注入
        //【所有 frame】，包括页面内嵌的第三方跨域 iframe；不做框架判断等于把防伪令牌白送给
        // 任意广告 frame（虽只能伪造本 tab 标题，仍是不必要的暴露）。故 label/token 只挂到
        // 主框架 window，子框架拿不到；tab_title.js 自身也有同样的主框架早退守卫。
        .initialization_script(format!(
            "if (window.self === window.top) {{ window.__web2appTabLabel = {}; }}",
            crate::loading::js_str(&label)
        ))
        // 标题回传：监听 document.title 变化 → emit(TAB_TITLE_EVENT, {label,title,token})
        // → 标签栏显示真实标题。走核心事件而非应用命令的原因见 tab_title.js 头注释。
        .initialization_script(format!(
            "if (window.self === window.top) {{ window.__web2appTabToken = {}; }}",
            crate::loading::js_str(&token)
        ))
        .initialization_script(include_str!("../tab_title.js"))
        // Ctrl+W 关闭当前页签：键位 → 核心事件 web2app:close-tab（含 label/token）→
        // Rust `request_close_tab` 校验后走 close_tab_inner（首页那一签在那里被拒绝）。
        // 与 tab_title.js 同一套「远程页面只能用核心事件」的通路，理由见该文件头注释。
        .initialization_script(include_str!("../tab_keys.js"))
        // 文档就绪标记：真实网页文档创建时回传（本地占位页早退；下载响应不产生文档 ⇒
        // 什么都不发）。Rust 侧据此区分「页面」与「只为下载而开的空页签」，下载落盘 /
        // 取消后自动关掉后者（见 close_tab_after_download）。
        .initialization_script(include_str!("../tab_doc_ready.js"))
        // 页内查找条（Ctrl+F）：与主窗口 / 拖出窗同一份 `src/findbar.js`。
        .initialization_script(include_str!("../findbar.js"));

    // 建窗即给出与宿主内容区一致的初始**客户区**尺寸（逻辑像素；外框偏移由 tao 的
    // set_inner_size 自行补偿，位置由 relayout 负责），避免首帧尺寸错误。
    if let Some((_, _, width, height)) = host_content_rect(app) {
        if let Some(scale) = app
            .get_webview_window(HOST_LABEL)
            .and_then(|host| host.scale_factor().ok())
        {
            window = window.inner_size(width as f64 / scale, height as f64 / scale);
        }
    }

    // 禁用拖放 handler + 注入拖拽 polyfill（与主窗口一致）。本模块整体 cfg(windows)，
    // 无需再写属性；rebinding 用 mut 因为后面的代理参数块还要再改这个 builder。
    let mut window = window
        .disable_drag_drop_handler()
        .initialization_script(include_str!("../dnd_polyfill.js"));

    // 外部 HTTP 代理：与主窗口 / 宿主窗口同一组 --proxy-server（本模块整体 cfg(windows)，
    // additional_browser_args 在这里必然存在）。宿主窗口是同 user-data-folder 下第一个
    // 创建 WebView2 环境的窗口，这边属于双保险；两处都用 config::build_proxy_args() 同源。
    if let Some(proxy_args) = crate::config::build_proxy_args() {
        window = window.additional_browser_args(proxy_args.as_str());
    }

    // 数据目录：与主窗口共享同一 WebView2 数据目录（同账号、共享 cookie/localStorage）。
    // ⚠️ `config::data_dir` 在进程内只解析一次并缓存，所以这里拿到的一定与主窗口同一个目录 ——
    //    这正是「多个 tab 共享登录态」赖以成立的前提，不要改成各算各的。
    let window = match crate::config::data_dir(app) {
        Some(dir) => window.data_directory(dir),
        None => window,
    };

    // ⚠️⚠️ tab 窗口必须设成宿主窗口的 **owned window**（owner，不是 child / parent 定位）。
    //
    // 为什么（用户反馈「点标签栏空白处，页签下的网页会被隐藏，点标签才出来」的根因）：
    // 宿主（标签栏）与 tab（网页内容）是两个**互相独立**的顶层窗口。不设 owner 时二者在
    // z-order 上完全平等，于是**点宿主的任何位置**——包括标签栏里页签右侧那段空白拖动区
    // （`.tabs` 是 `-webkit-app-region: drag`）——都会让 Windows 激活宿主并把它抬到 tab
    // 之上。宿主的客户区在标签栏下方是一大片空底色，正好把 tab 的网页整个盖住 → 用户看到
    // 「页签下的网页被隐藏了」；再点一下页签时 `activate_tab` 里的 `set_focus()` 又把 tab
    // 抬起来 → 网页「又出来了」。所以这个现象看起来像随机闪烁，实际是确定的 z-order 关系。
    //
    // MSDN（owned windows）：owned window **永远在自己 owner 之上**，且 owner 最小化时由
    // 系统隐藏、owner 销毁时由系统销毁。因此设上 owner 后，这类遮挡从根上不可能发生，
    // 不需要在每次宿主获得焦点时手动 reorder 窗口（那种做法会打断拖动、还会抢焦点）。
    //
    // 实现细节：tao 的 `Parent::OwnedBy` 会给窗口加上 `POPUP`（不再有 WS_THICKFRAME /
    // 任务栏按钮）。对本应用正合适：tab 本来就是 `decorations(false) + resizable(false)
    // + shadow(false)`，客户区 == 窗口矩形，[`place_tab`] 的闭环校准照常收敛。
    //
    // ⚠️ 已知副作用（勿删此注释）：owner 最小化时**系统会自己隐藏** owned 窗口，而 tao 的
    // 窗口过程不处理 `WM_SHOWWINDOW`，它的 `VISIBLE` 标志可能与真实可见性短暂脱节；
    // 好在 `sync_tabs_with_host` 会在宿主每次 `Resized`（含最小化/还原）后重新
    // `set_tabs_visible`，两边的标志随即被纠正回来，闭环自洽。
    let window = match app.get_webview_window(HOST_LABEL) {
        Some(host) => match window.owner(&host) {
            Ok(w) => w,
            Err(e) => {
                unregister_tab(app, &label);
                return Err(format!("设置 tab 窗口的 owner（宿主窗口）失败：{e}"));
            }
        },
        None => window,
    };

    // 建窗后无需持有句柄——后续导航 / 布局通过 get_webview_window(label) 重新获取。
    // 建窗失败：回滚上面写入的占位登记，保持列表与真实窗口一致。
    let _window = match window.build() {
        Ok(w) => {
            // 新 tab 窗口按当前设置套用窗口主题（含 `prefers-color-scheme`）。
            crate::settings::apply_theme_to_window(&w, crate::settings::current_theme_mode(app));
            w
        }
        Err(e) => {
            unregister_tab(app, &label);
            return Err(format!("创建 tab 窗口失败：{e}"));
        }
    };

    // 导航（复用缓存 + 可选的弹窗落点）+ 挂 WebView2 钩子。
    navigate_tab(app, &label, start);

    // 激活新 tab（切到前台 + 重新布局）。
    activate_tab(app, &label);

    Ok(label)
}

/// 激活指定 tab：显示目标 tab、隐藏其余，并把标签栏状态同步给前端。
pub(super) fn activate_tab(app: &tauri::AppHandle, label: &str) {
    // ① 按 label 定位索引 + 快照 label 列表。**所有 MutexGuard 都在此块内释放**，
    //    后续窗口调用（show/hide/set_focus/relayout）不持任何锁 —— 避免锁跨 FFI/COM 调用。
    let (idx, labels) = {
        let state = app.state::<TabManager>();
        let tabs = state.tabs.lock().unwrap_or_else(|p| p.into_inner());
        let idx = tabs.iter().position(|t| t.label == label);
        let labels = tabs.iter().map(|t| t.label.clone()).collect::<Vec<_>>();
        (idx, labels)
    };

    // label 不在册（已被关闭 / 幽灵窗口）：保持现有界面不动，只做自愈清理。
    // （绝不能让 active 索引悬空——那会让“没有任何 tab 被显示”，界面看起来就是卡死白屏。）
    let Some(idx) = idx else {
        purge_orphan_tabs(app);
        push_tabs_to_shell(app);
        return;
    };

    {
        let state = app.state::<TabManager>();
        let mut active = state.active.lock().unwrap_or_else(|p| p.into_inner());
        *active = idx;
    }

    // ② 先布局再显隐：避免“尺寸尚未确定就被显示”的一帧错位。
    relayout(app);

    for (i, l) in labels.iter().enumerate() {
        if let Some(w) = app.get_webview_window(l) {
            if i == idx {
                let _ = w.show();
                let _ = w.set_focus();
            } else {
                let _ = w.hide();
            }
        }
    }

    // ②b 显示后再校准一次：窗口从隐藏变可见时，Win32 会按“可见”状态重算窗口矩形
    // （隐藏窗口读到的部分几何仍是创建时的占位值），这一次调用保证最终落点精确。
    relayout(app);

    // ③ 顺手清掉不在册的 tab 窗口（历史遗留幽灵窗口 / 关闭被拦截的残骸）。
    purge_orphan_tabs(app);

    // 通知前端标签栏刷新激活态。
    push_tabs_to_shell(app);
}

/// 按方向切换页签（`Ctrl+Tab` = `"next"`，`Ctrl+Shift+Tab` = `"prev"`，首尾循环）。
///
/// 纯规则见 [`cycle_tab_index`]；页签数 ≤ 1 时静默无事发生（不报错 —— 快捷键按下去
/// 没有可切换的目标不是故障）。调用方：shell.html 的 `cycle_tab` 命令与 tab_keys.js 的
/// `web2app:cycle-tab` 核心事件。
pub(super) fn cycle_tab_inner(app: &tauri::AppHandle, direction: &str) -> Result<(), String> {
    let Some(forward) = parse_cycle_direction(direction) else {
        return Err(format!(
            "无效的页签切换方向：{direction}（仅支持 next / prev）"
        ));
    };
    let (labels, active) = {
        let state = app.state::<TabManager>();
        let tabs = state.tabs.lock().unwrap_or_else(|p| p.into_inner());
        let active = *state.active.lock().unwrap_or_else(|p| p.into_inner());
        (
            tabs.iter().map(|t| t.label.clone()).collect::<Vec<_>>(),
            active,
        )
    };
    let Some(next) = cycle_tab_index(active, labels.len(), forward) else {
        return Ok(());
    };
    activate_tab(app, &labels[next]);
    Ok(())
}

/// 从 `detached` 登记表移除一个独立窗口（窗口销毁时调用，幂等）。
pub(super) fn unregister_detached(app: &tauri::AppHandle, label: &str) {
    let state = app.state::<TabManager>();
    state
        .detached
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .retain(|l| l != label);
}

/// 当前地址是否只是页签的**本地占位页 / 内部页**（拖出时应改用入口地址）。
///
/// tab 建窗首文档是 `http://tauri.localhost/index.html`（加载层占位），启动失败时可能
/// 停在 splash 或 about:blank；这些地址单独拖出去没有可显示的页面。与 Electron 侧
/// `nav-text.ts::isInternalUrl` 同一判据（多加 wry 改写后的 `tauri.localhost` 形态）。
pub(super) fn is_internal_tab_url(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return true;
    }
    if let Ok(parsed) = tauri::Url::parse(trimmed) {
        return match parsed.scheme() {
            "tauri" | "splash" | "about" => true,
            "http" | "https" => parsed.host_str().is_some_and(|h| {
                h.eq_ignore_ascii_case("tauri.localhost")
                    || h.eq_ignore_ascii_case("splash.localhost")
            }),
            _ => false,
        };
    }
    trimmed.to_ascii_lowercase().starts_with("about:")
}

/// 把窗口左上角 `(x, y)` 夹进显示器区域 `(ax, ay, aw, ah)` 内（纯函数，可单测）。
///
/// 窗口比显示器还大时只夹左上角（`max(0)`），不会出现 `min > max` 的非法 clamp 区间。
pub(super) fn clamp_window_pos(
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    area: (f64, f64, f64, f64),
) -> (f64, f64) {
    let (ax, ay, aw, ah) = area;
    let max_x = ax + (aw - w).max(0.0);
    let max_y = ay + (ah - h).max(0.0);
    (x.clamp(ax, max_x), y.clamp(ay, max_y))
}

/// 计算拖出独立窗口的落点：以松手处的屏幕坐标为中心偏左上（让光标落在新窗口标题栏附近），
/// 并夹进包含该落点的显示器区域，避免窗口跑到屏幕外。取不到显示器信息时原样返回。
fn detached_window_pos(
    app: &tauri::AppHandle,
    screen_x: f64,
    screen_y: f64,
    w: f64,
    h: f64,
) -> (f64, f64) {
    let x = screen_x - 120.0;
    let y = screen_y - 16.0;
    let (monitors, primary) = match app.get_webview_window(HOST_LABEL) {
        Some(host) => (
            host.available_monitors().unwrap_or_default(),
            host.primary_monitor().ok().flatten(),
        ),
        None => (Vec::new(), None),
    };
    let logical = |m: &tauri::Monitor| -> (f64, f64, f64, f64) {
        let s = m.scale_factor();
        (
            m.position().x as f64 / s,
            m.position().y as f64 / s,
            m.size().width as f64 / s,
            m.size().height as f64 / s,
        )
    };
    let mut chosen = monitors.iter().map(logical).find(|&(mx, my, mw, mh)| {
        screen_x >= mx && screen_x <= mx + mw && screen_y >= my && screen_y <= my + mh
    });
    if chosen.is_none() {
        chosen = primary.as_ref().map(logical);
    }
    match chosen {
        Some(area) => clamp_window_pos(x, y, w, h, area),
        None => (x, y),
    }
}

/// 把指定页签**拖出**为一个独立窗口（`win-N`），并从宿主标签栏移除该页签。
///
/// 首页（位次 0）拒绝拖出（[`is_detachable_index`]）；其余页签：
///   1. 取该 tab 窗口当前 URL（占位页 / 内部页时回落到缓存入口地址）；
///   2. 新建一个无边框独立窗口（单窗口形态：注入 titlebar.js / loading 层 / dnd polyfill，
///      共享同一 WebView2 数据目录与代理参数），直接导航到该 URL；
///   3. 原页签走 [`close_tab_inner`] 移除（首页不可拖 ⇒ 至少还剩首页，不会关空宿主）。
///
/// 失败时原页签保持不动（先建新窗口成功、再关旧页签）。独立窗口登记在
/// [`TabManager::detached`]，随宿主显隐 / 退出统一管理。
pub(super) fn detach_tab_inner(
    app: &tauri::AppHandle,
    label: &str,
    screen_x: Option<f64>,
    screen_y: Option<f64>,
) -> Result<String, String> {
    {
        let state = app.state::<TabManager>();
        let tabs = state.tabs.lock().unwrap_or_else(|p| p.into_inner());
        let Some(idx) = tabs.iter().position(|t| t.label == label) else {
            return Err(format!("拖出失败：页签 {label} 不存在"));
        };
        if !is_detachable_index(idx) {
            dlog!("[tabs] 拒绝拖出首页页签（固定第一位、不可拖）：{label}");
            return Err("首页页签不可拖出".to_string());
        }
    }

    let Some(window) = app.get_webview_window(label) else {
        return Err(format!("拖出失败：页签窗口 {label} 不存在"));
    };
    let current = window.url().map(|u| u.to_string()).unwrap_or_default();
    let target = if is_internal_tab_url(&current) {
        app.state::<TabManager>()
            .navigation
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .as_ref()
            .map(|n| n.url.clone())
    } else {
        Some(current)
    };
    let Some(target) = target else {
        return Err("拖出失败：尚未解析到可打开的地址".to_string());
    };
    let parsed: tauri::Url = target
        .parse()
        .map_err(|e| format!("拖出失败：地址不合法（{e}）"))?;

    let new_label = {
        let state = app.state::<TabManager>();
        let mut counter = state
            .detached_counter
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let n = *counter;
        *counter += 1;
        format!("{DETACHED_PREFIX}{n}")
    };

    let mut wb = WebviewWindowBuilder::new(app, &new_label, WebviewUrl::External(parsed))
        .title(TITLE)
        .resizable(true)
        .inner_size(1100.0, 650.0)
        .min_inner_size(400.0, 300.0)
        .background_color(crate::nav::SPLASH_BG)
        // 与单窗口主窗同一组初始化脚本（加载层 / extra / 拖拽 polyfill / 自绘标题栏）。
        .initialization_script(
            "window.__web2appLoadingMode = (location.hostname === 'splash.localhost' \
             || location.protocol === 'splash:') ? 'splash' : 'overlay';",
        )
        .initialization_script(crate::loading::overlay_script())
        .initialization_script(format!(
            "window.web2appExtra = {};",
            crate::config::extra_json()
        ))
        .disable_drag_drop_handler()
        .initialization_script(include_str!("../dnd_polyfill.js"))
        .decorations(false)
        .zoom_hotkeys_enabled(true)
        .initialization_script(include_str!("../titlebar.js"))
        .initialization_script(include_str!("../findbar.js"));
    if let (Some(x), Some(y)) = (screen_x, screen_y) {
        let (px, py) = detached_window_pos(app, x, y, 1100.0, 650.0);
        wb = wb.position(px, py);
    }
    if let Some(proxy_args) = crate::config::build_proxy_args() {
        wb = wb.additional_browser_args(proxy_args.as_str());
    }
    if let Some(dir) = crate::config::data_dir(app) {
        wb = wb.data_directory(dir);
    }

    let detached = wb.build().map_err(|e| format!("创建独立窗口失败：{e}"))?;
    crate::settings::apply_theme_to_window(&detached, crate::settings::current_theme_mode(app));
    {
        let state = app.state::<TabManager>();
        state
            .detached
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .push(new_label.clone());
    }
    let app_evt = app.clone();
    let label_evt = new_label.clone();
    detached.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            unregister_detached(&app_evt, &label_evt);
        }
    });
    let _ = detached.show();
    let _ = detached.set_focus();

    // 先建新窗口成功、再关旧页签（首页不可拖 ⇒ 不会触发关闭宿主分支）。
    close_tab_inner(app, label);
    dlog!("[tabs] 页签 {label} 已拖出为独立窗口 {new_label}（{target}）");
    Ok(new_label)
}

/// 关闭指定 tab：销毁窗口、移除记录，若关闭的是激活 tab 则激活相邻 tab。
///
/// 关闭【最后一个】tab 等价于关闭宿主窗口（复用既有托盘/退出语义，见 [`close_host_window`]）。
/// ⚠️ 首页那一签（[`is_home_index`]）**不参与**这条链路：它在第 ① 步就被拒绝，
/// 「关到最后一个」在正常运行期永远不可达（首页关不掉 ⇒ 列表不可能被关空）。
///
/// ⚠️ 四次踩坑都要靠本函数的顺序与 `destroy()` 兜住：
///   1) 窗口必须用 `destroy()`（强制销毁、不派发 `CloseRequested`）。历史实现用 `close()`，
///      而 lib.rs 的 `CloseRequested` 处理会 `prevent_close()` 后再回调本函数 —— 于是
///      “close → CloseRequested → close_tab_inner → close …” 无限循环，主线程 100% 占用、
///      界面完全无响应（用户反馈的“关掉一个标签后整个软件卡死”）。
///   2) 必须先判断 label 是否在册：不在册说明是上一条链路的重复进入，直接返回，
///      不能再走一遍销毁/激活逻辑。
///   3) 窗口销毁要在**更新列表之前**发起，保证“界面看到的 tab 数”与“实际窗口”一致。
///   4) **首页判定必须排在最前**：拒绝的语义是「什么都没发生」，任何「先摘登记/先销毁窗口、
///      再判断是不是首页」的写法都会留下半个状态（登记没了、窗口还在），
///      而标签栏那一侧根本不会给出关闭按钮 —— 用户看到的就是一具打不开也关不掉的残骸。
pub(crate) fn close_tab_inner(app: &tauri::AppHandle, label: &str) {
    // ① 定位 label 的位次（含「不在册」＝ None），并拦下首页。
    let idx = {
        let state = app.state::<TabManager>();
        let tabs = state.tabs.lock().unwrap_or_else(|p| p.into_inner());
        tabs.iter().position(|t| t.label == label)
    };
    if idx.is_some_and(is_home_index) {
        dlog!("[tabs] 拒绝关闭首页页签（固定在第一位、不可关）：{label}");
        push_tabs_to_shell(app);
        return;
    }

    // ② 摘掉登记（若存在），并快照剩余 label。
    let (removed_idx, remaining) = {
        let state = app.state::<TabManager>();
        let mut tabs = state.tabs.lock().unwrap_or_else(|p| p.into_inner());
        let idx = tabs.iter().position(|t| t.label == label);
        if let Some(i) = idx {
            tabs.remove(i);
        }
        let remaining = tabs.iter().map(|t| t.label.clone()).collect::<Vec<_>>();
        (idx, remaining)
    };

    // ③ 强制销毁窗口（async 投递，不会在事件回调栈里同步销毁）。不在册也照销毁，
    //    确保任何“幽灵窗口”都被清掉。
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.destroy();
    }
    unregister_tab(app, label);

    // ④ 重复进入（label 早已不在册）：到此为止，绝不能再走后面的激活流程。
    let Some(removed_idx) = removed_idx else {
        purge_orphan_tabs(app);
        push_tabs_to_shell(app);
        return;
    };

    // ⑤ 关闭的是最后一个 tab：交给宿主窗口的关闭语义（托盘最小化 / 退出）。
    if remaining.is_empty() {
        close_host_window(app);
        return;
    }

    // ⑥ 更新激活索引并激活相邻 tab（纯规则见 plan_active_after_close，与 Electron
    //    tab-order.ts 同一条：优先右邻，末位取左邻；关的是后台 tab 只前移索引）。
    let active = {
        let state = app.state::<TabManager>();
        let guard = state.active.lock().unwrap_or_else(|p| p.into_inner());
        *guard
    };
    let (new_active, needs_activate) =
        plan_active_after_close(active, removed_idx, remaining.len());
    {
        let state = app.state::<TabManager>();
        let mut a = state.active.lock().unwrap_or_else(|p| p.into_inner());
        *a = new_active;
    }
    if needs_activate {
        let new_label = remaining[new_active].clone();
        activate_tab(app, &new_label);
    } else {
        purge_orphan_tabs(app);
        push_tabs_to_shell(app);
    }
}

/// 在 `NewWindowRequested` 里**同步**登记「即将交给新 tab 承接的 window.open 目标地址」。
///
/// ⚠️ 必须同步（不能塞进建窗的后台线程）：`SetHandled(true)` 后页面里的 `window.open()`
/// 立刻返回 null，站点常据此判定「弹窗被拦截」并对同一地址做 `location.href` 兜底；
/// 登记晚一拍就认不出那条重复下载（见 [`should_drop_popup_fallback`]）。
pub(crate) fn note_expected_popup_download(app: &tauri::AppHandle, opener_label: &str, url: &str) {
    let state = app.state::<TabManager>();
    let mut map = state
        .expected_popup_downloads
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    map.insert(url.to_string(), (opener_label.to_string(), Instant::now()));
}

/// 判重：这次下载是不是站点「弹窗被拦截」的兜底重复下载（命中则调用方 `SetCancel(true)`）。
///
/// 判据三条同时成立才丢：地址与刚才登记的 `window.open` 目标**逐字相同**、发起下载的就是
/// 登记时的**打开者 tab**、且在 [`POPUP_FALLBACK_WINDOW_MS`] 内。命中即消费记录。
/// 与 Electron 侧 `tabs.ts::shouldDropPopupFallback` 同一口径（双壳行为一致）。
pub(crate) fn should_drop_popup_fallback(app: &tauri::AppHandle, label: &str, url: &str) -> bool {
    let state = app.state::<TabManager>();
    let mut map = state
        .expected_popup_downloads
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    let Some((opener, at)) = map.get(url).map(|(o, t)| (o.clone(), *t)) else {
        return false;
    };
    let age_ms = at.elapsed().as_millis() as u64;
    if age_ms >= POPUP_FALLBACK_WINDOW_MS {
        map.remove(url);
        return false;
    }
    if !popup_fallback_is_duplicate(Some(opener.as_str()), label, age_ms) {
        return false;
    }
    map.remove(url);
    true
}

/// 下载落盘 / 取消后调用：若发起下载的 tab **从未提交过真实文档**（只为这次下载而开），
/// 自动关掉它并把激活态拉回打开它的 tab —— 对齐浏览器对 `target="_blank"` 指向附件的处理
/// （Electron 侧同一策略见 `tabs.ts::closeTabAfterDownload`，判据同为「是否提交过文档」）。
///
/// **调用时机**：`webview_hooks` 的 `DownloadStarting` 处理器在「另存为」有结果之后调用，
/// 此时下载已 `SetResultFilePath`/被取消，关掉发起页签不会打断下载本身。
///
/// ⚠️ 本函数正运行在该 tab 自己的 COM 回调栈里，**绝不能就地 `destroy()`**（在自己的回调里
/// 销毁自己）：统一先切后台线程，再 `run_on_main_thread` 排队到下一轮事件循环。排队后前置
/// 条件要**重新校验**一次 —— 期间用户可能已手动关掉它、或它已提交文档。
pub(crate) fn close_tab_after_download(app: &tauri::AppHandle, label: &str) {
    let (idx, committed, opener) = {
        let state = app.state::<TabManager>();
        let tabs = state.tabs.lock().unwrap_or_else(|p| p.into_inner());
        let Some(idx) = tabs.iter().position(|t| t.label == label) else {
            return;
        };
        (idx, tabs[idx].committed, tabs[idx].opener.clone())
    };
    // 不在册 / 首页 / 已提交过文档 → 保留（首页永久保留，这里短路是为了不误激活 opener）。
    if is_home_index(idx) || !should_close_tab_after_download(committed) {
        dlog!("[tabs] 下载结束，保留页签 {label}（首页或已提交过文档）");
        return;
    }
    dlog!("[tabs] 下载结束，自动关闭「只为下载而开」的页签：{label}");
    let app_bg = app.clone();
    let label_bg = label.to_string();
    let _ = std::thread::spawn(move || {
        let app_main = app_bg.clone();
        let _ = app_bg.run_on_main_thread(move || {
            let still_download_only = {
                let state = app_main.state::<TabManager>();
                let tabs = state.tabs.lock().unwrap_or_else(|p| p.into_inner());
                tabs.iter()
                    .find(|t| t.label == label_bg)
                    .is_some_and(|t| !should_close_tab_after_download(t.committed))
            };
            if !still_download_only {
                return;
            }
            close_tab_inner(&app_main, &label_bg);
            // close_tab_inner 选的是**相邻**页签；浏览器语义是回到「点击时的页面」（打开者），
            // 页签栈里打开者未必紧挨着，补一次激活。
            if let Some(op) = opener {
                if app_main.get_webview_window(&op).is_some() {
                    activate_tab(&app_main, &op);
                }
            }
        });
    });
}

/// 关闭一个 tab 后的激活态计划（**纯顺序规则**，不依赖任何 Tauri 对象，可直接单测）。
///
/// 与 `electron-app/src/main/tab-order.ts::nextActiveLabelAfterClose` 同一条规则，
/// 区别仅在 Rust 还要维护「激活索引」本身：
/// - 关的就是激活 tab → 激活落到右邻（删除后右邻移到该下标），删的是末位则取左邻，
///   返回 `needs_activate = true`（调用方要显式 activate_tab 显示新窗口）；
/// - 关的是激活 tab **之前**的后台 tab → 激活索引前移一位（夹到合法范围）；
/// - 关的是之后的 tab → 激活索引不变。
///
/// `remaining_len` 为删除后的幸存数，调用方必须保证 ≥1（最后一个走关闭宿主分支）。
pub(super) fn plan_active_after_close(
    active_before: usize,
    removed_idx: usize,
    remaining_len: usize,
) -> (usize, bool) {
    let last = remaining_len - 1;
    if removed_idx == active_before {
        (removed_idx.min(last), true)
    } else if removed_idx < active_before {
        ((active_before - 1).min(last), false)
    } else {
        (active_before.min(last), false)
    }
}

/// 请求关闭宿主窗口：走 `CloseRequested` → [`crate::handle_main_close`] 的统一语义
/// （启用托盘 + 关闭最小化 → 隐藏到托盘；否则退出应用）。
pub(super) fn close_host_window(app: &tauri::AppHandle) {
    if let Some(host) = app.get_webview_window(HOST_LABEL) {
        let _ = host.close();
    }
}

/// 强制销毁所有 tab 窗口（宿主窗口确定关闭、且**不**隐藏到托盘时调用）。
///
/// 为什么必须显式销毁：tab 是独立顶层窗口，不是宿主的子窗口，宿主销毁不会带走它们。
/// 不清理就会出现「点了关闭 → 标签栏窗口没了 → 内容窗口还留在桌面上，且应用不退出」
/// （Tauri 要等**所有**窗口关闭才派发 `ExitRequested`）。
pub(crate) fn destroy_all_tabs(app: &tauri::AppHandle) {
    for label in tab_labels(app) {
        if let Some(w) = app.get_webview_window(&label) {
            // 用 destroy 而非 close：destroy 强制销毁且不派发 CloseRequested，
            // 避免再次进入 lib.rs 的关闭分派（历史卡死 bug 就是这条重入链）。
            let _ = w.destroy();
        }
    }
    // 拖出页签形成的独立窗口同样是独立顶层窗口，宿主真正退出时必须一并销毁。
    let detached = {
        let state = app.state::<TabManager>();
        let mut guard = state.detached.lock().unwrap_or_else(|p| p.into_inner());
        std::mem::take(&mut *guard)
    };
    for label in detached {
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.destroy();
        }
    }
}

/// 批量显隐所有 tab 窗口（宿主窗口隐藏到托盘 / 恢复时调用，避免“窗口没了但内容还留在桌面上”）。
///
/// `visible = true` 时只显示当前激活 tab，其余保持隐藏；若此时**一个 tab 都没有**
/// （例如“关闭最后一个 tab → 隐藏到托盘”之后又被唤醒），自动补建一个空 tab，
/// 否则恢复出来的会是一个没有任何页签的空壳窗口。
pub(crate) fn set_tabs_visible(app: &tauri::AppHandle, visible: bool) {
    // 这里是所有 tab 显隐的唯一出口 → 顺带维护「已收起」标志，供 sync_tabs_with_host 判断
    // 是否需要真正动窗口（避免宿主每次 Resized 都重复 show/hide）。
    TABS_SUSPENDED.store(!visible, Ordering::SeqCst);

    let (idx, labels, detached) = {
        let state = app.state::<TabManager>();
        let tabs = state.tabs.lock().unwrap_or_else(|p| p.into_inner());
        let idx = *state.active.lock().unwrap_or_else(|p| p.into_inner());
        let labels = tabs.iter().map(|t| t.label.clone()).collect::<Vec<_>>();
        let detached = state
            .detached
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone();
        (idx, labels, detached)
    };

    // 拖出页签形成的独立窗口与宿主同显隐（隐藏到托盘时不能留在桌面上）。
    for label in &detached {
        if let Some(w) = app.get_webview_window(label) {
            if visible {
                let _ = w.show();
            } else {
                let _ = w.hide();
            }
        }
    }

    if visible && labels.is_empty() {
        let _ = spawn_tab(app);
        return;
    }

    for (i, label) in labels.iter().enumerate() {
        if let Some(w) = app.get_webview_window(label) {
            if visible && i == idx {
                let _ = w.show();
            } else {
                let _ = w.hide();
            }
        }
    }

    if !visible {
        // 隐藏宿主时把幽灵窗口一并收掉（自愈）。
        purge_orphan_tabs(app);
    }
}

/// 按宿主窗口的「最小化 / 隐藏」状态同步 tab 窗口可见性（幂等，可高频调用）。
///
/// 覆盖**所有**最小化入口（标签栏按钮 / 任务栏右键 / Win+↓ 快捷键）：它们最终都走
/// Windows 的 `WM_SIZE`，tao 会转成 `WindowEvent::Resized` 回调，这里再读一次真实状态即可，
/// 不依赖是哪个入口触发的。
pub(super) fn sync_tabs_with_host(app: &tauri::AppHandle) {
    let Some(host) = app.get_webview_window(HOST_LABEL) else {
        return;
    };
    let suspended = host.is_minimized().unwrap_or(false) || !host.is_visible().unwrap_or(true);
    // 只有状态真正翻转时才动窗口（Resized 会在拖拽缩放时高频触发）。
    if suspended != TABS_SUSPENDED.load(Ordering::SeqCst) {
        set_tabs_visible(app, !suspended);
    }
}

/// 重新计算所有 tab 窗口的位置与尺寸，使其**精确**贴合宿主窗口内容区（标签栏下方）。
///
/// 在宿主窗口 Moved / Resized / DPI 变化事件、tab 增删时调用；每个 tab 的落点由
/// [`place_tab`] 闭环校准到像素级（历史实现用 `outer - inner` 一次性换算，只要 tao 的
/// 边框假设与实际不符就会整体偏移，正是「两个窗体不一致」的直接原因）。
pub(super) fn relayout(app: &tauri::AppHandle) {
    let Some((x, y, width, height)) = host_content_rect(app) else {
        return;
    };

    for label in tab_labels(app) {
        if let Some(w) = app.get_webview_window(&label) {
            place_tab(&w, x, y, width, height);
        }
    }
}

/// 把当前 tab 列表 + 激活态推送给前端标签栏（宿主窗口 eval）。
pub(super) fn push_tabs_to_shell(app: &tauri::AppHandle) {
    let Some(host) = app.get_webview_window(HOST_LABEL) else {
        return;
    };

    // 组装成 JS 数组 [{label, title, active, home}]。快照在 `tab_rows` 内部取，
    // `host.eval` 在任何锁之外调用（锁不跨 FFI）。
    let mut items = String::from("[");
    for (i, (label, title, active, home)) in tab_rows(app).into_iter().enumerate() {
        if i > 0 {
            items.push(',');
        }
        let label_js = crate::loading::js_str(&label);
        let title_js = crate::loading::js_str(&title);
        let active_js = if active { "true" } else { "false" };
        // `home` 决定 shell.html 画不画房子图标、画不画「×」（见 shell.html::render）。
        let home_js = if home { "true" } else { "false" };
        items.push_str(&format!(
            "{{label:{label_js},title:{title_js},active:{active_js},home:{home_js}}}"
        ));
    }
    items.push(']');

    let js =
        format!("try{{window.__web2appTabs&&window.__web2appTabs.render({items});}}catch(e){{}}");
    let _ = host.eval(&js);
}

/// 创建宿主窗口（标签栏所在），仅 Windows 多页签模式使用。
///
/// 宿主窗口本身不承载网页，只渲染 `shell://` 标签栏；首个 tab 随后由调用方创建。
pub(crate) fn create_host_window(app: &tauri::AppHandle) -> Result<WebviewWindow, String> {
    let mut builder = WebviewWindowBuilder::new(app, HOST_LABEL, shell_url())
        .title(TITLE)
        .decorations(false)
        // ⚠️ `.shadow(false)` 是宿主与 tab 对齐的关键，别删。
        //
        // 无边框窗口在 tao 里默认带 `MARKER_UNDECORATED_SHADOW`（来自 `decoration_shadow`
        // 的默认值 true）。该标志会让 `WM_NCCALCSIZE` 把客户区**向内缩一圈**：
        // `tao::platform_impl::windows::util::calculate_window_insets` →
        // `calculate_insets_for_dpi(dpi)`，每边 = SM_CXSIZEFRAME + SM_CXPADDEDBORDER
        // （150% 缩放下约 11 物理像素，两边合计 22）—— 这就是用户截图里 tab 与宿主
        // 「差 22 像素」的来源。
        //
        // ⚠️ 该内缩**只和 DPI 有关，和窗口的 `resizable` 无关**（源码里只有 dpi 参与计算），
        // 所以曾经试图「统一 resizable 让两边一致」是无效改动。真正有效的开关是 `shadow`：
        // 关掉后 MARKER_UNDECORATED_SHADOW 为 false，NCCALCSIZE 不再内缩，
        // 窗口矩形 == 客户区（outer == inner），宿主与 tab 的几何天然一致。
        //
        // 代价：窗口不再有系统投影。对「多窗口叠放伪装成标签页」来说反而是好事——
        // tab 窗口若各自带阴影，会互相盖到对方的标签栏/内容上。
        // 另：`resizable(false)` 后不能用鼠标拖边框改变大小；调整尺寸由应用层通过 Rust
        // 命令触发（启动时从 window_state 恢复）即可。
        .shadow(false)
        .resizable(false)
        .inner_size(1100.0, 650.0)
        .min_inner_size(400.0, 300.0)
        .background_color(crate::nav::SPLASH_BG);

    // ⚠️⚠️ 外部 HTTP 代理开关必须挂在【宿主窗口】上，不能只挂 tab 窗口：WebView2 同一
    // user-data-folder 复用同一个 browser 进程，`--proxy-server` 仅在 browser 进程首次
    // 启动（第一个创建的环境）时生效；多页签里宿主窗口最先创建，它若以空参数把 browser
    // 进程拉起来，之后每个 tab 再带参数也会被忽略 → 全部页签绕过外部代理。tab builder
    // 那边（spawn_tab_with_target）也挂同一份参数做双保险，两处必须同源。
    if let Some(proxy_args) = crate::config::build_proxy_args() {
        builder = builder.additional_browser_args(proxy_args.as_str());
    }

    // 数据目录：与主窗口（lib.rs）/ tab 窗口（本文件 spawn_tab_with_target）**同一个** WebView2
    // 数据目录。
    //
    // ⚠️⚠️ 宿主窗原来漏设了这一句，而它恰是多页签模式下**最先创建 WebView2 环境**的窗口 ——
    //   后果有两条，都是静默的：
    //   ① 宿主的 WebView2 数据落到**系统默认目录**（`%LOCALAPPDATA%\<identifier>\EBWebView`），
    //      绿色版「不写程序目录之外」的承诺被破坏（tab / 主窗都写在 exe 同级 `data/`）；
    //   ② 上面那条注释的前提（「宿主是同 user-data-folder 下第一个创建环境的窗口，所以
    //      proxy 参数必须挂在它身上」）**不再成立**：宿主在默认 UDF、tab 在共享 UDF，
    //      二者分裂成两个环境，`--proxy-server` 的「同一 UDF 首个环境生效」推理失去落点。
    let builder = match crate::config::data_dir(app) {
        Some(dir) => builder.data_directory(dir),
        None => builder,
    };

    let host = builder
        .build()
        .map_err(|e| format!("创建宿主窗口失败：{e}"))?;
    crate::settings::apply_theme_to_window(&host, crate::settings::current_theme_mode(app));

    // 宿主窗口拖动 / 缩放 / 换显示器（DPI 变化）/ 最小化 / 恢复时，tab 窗口跟随。
    // 注意：`on_window_event` 返回 `()`，不能写 `let _ = ...`（会触发 clippy::let_unit_value）。
    let app_handle = app.clone();
    host.on_window_event(move |event| {
        use tauri::WindowEvent;
        match event {
            // 最小化 / 恢复都会走 WM_SIZE → Resized：先同步显隐，再重排（最小化时
            // host_content_rect 会返回 None，relayout 自动空转）。
            WindowEvent::Resized(_) => {
                sync_tabs_with_host(&app_handle);
                relayout(&app_handle);
                // 最大化 / 还原（含 Win+↑、双击标题栏等外部入口）都会走 Resized：
                // 同步标签栏按钮的「最大化 ↔ 还原」图标。
                push_max_state_to_shell(&app_handle);
            }
            WindowEvent::Moved(_) | WindowEvent::ScaleFactorChanged { .. } => {
                relayout(&app_handle);
            }
            _ => {}
        }
    });

    Ok(host)
}

// ---------- IPC 命令 ----------

/// 前端：最小化宿主窗口（标签栏右侧的最小化按钮）。
///
/// 只调 `host.minimize()` 是不够的：tab 窗口是独立顶层窗口，不会跟着最小化，会留在桌面上。
/// 先收起 tab 窗口再最小化宿主，避免最小化动画期间出现「标签栏下去了、内容还在」的错位；
/// 宿主恢复时由 [`sync_tabs_with_host`] 自动还原（覆盖 Win+↓ / 任务栏右键等所有入口）。
#[tauri::command]
pub(crate) fn minimize_host(app: tauri::AppHandle) {
    set_tabs_visible(&app, false);
    if let Some(host) = app.get_webview_window(HOST_LABEL) {
        let _ = host.minimize();
    }
}

/// 前端：关闭宿主窗口（标签栏右侧的关闭按钮），等价于点宿主窗口的关闭按钮。
///
/// 走 `CloseRequested` → [`crate::handle_main_close`] 的统一语义：启用「关闭时最小化到托盘」
/// 则隐藏到托盘，否则退出应用（tab 窗口随进程一并销毁）。
#[tauri::command]
pub(crate) fn close_host(app: tauri::AppHandle) {
    close_host_window(&app);
}

/// 把宿主窗口当前最大化状态推给标签栏（切换最大化 / 还原图标与提示）。
///
/// 推送覆盖按钮点击以外的入口（Win+↑、双击标题栏空白处等）：它们在宿主窗口上表现为
/// `WindowEvent::Resized`，由 [`create_host_window`] 的事件回调调用本函数。
/// 壳页面首帧则自己 `invoke("is_host_maximized")` 取初值（此刻页面可能还没加载完，eval 会落空）。
pub(super) fn push_max_state_to_shell(app: &tauri::AppHandle) {
    let Some(host) = app.get_webview_window(HOST_LABEL) else {
        return;
    };
    let max = host.is_maximized().unwrap_or(false);
    let js = format!(
        "try{{window.__web2appTabs&&window.__web2appTabs.setMaximized({max});}}catch(e){{}}"
    );
    let _ = host.eval(&js);
}

/// 前端：切换宿主窗口最大化 / 还原，返回切换后的状态（`true` = 已最大化）。
///
/// 宿主是 `resizable(false)` 的窗口（见 [`create_host_window`]），但 Windows 的
/// `SW_MAXIMIZE` 不受 `WS_MAXIMIZEBOX` 限制（tao 的 `maximize()` 直接 `ShowWindow`），
/// 最大化后由宿主 `Resized` 回调里的 [`relayout`] 把 tab 窗口重新贴齐内容区。
#[tauri::command]
pub(crate) fn toggle_maximize_host(app: tauri::AppHandle) -> bool {
    let Some(host) = app.get_webview_window(HOST_LABEL) else {
        return false;
    };
    if host.is_maximized().unwrap_or(false) {
        let _ = host.unmaximize();
    } else {
        let _ = host.maximize();
    }
    let max = host.is_maximized().unwrap_or(false);
    // Resized 回调也会推，这里立刻推一次保证按钮图标与返回值一致、不等事件轮转。
    push_max_state_to_shell(&app);
    max
}

/// 前端：查询宿主窗口当前是否最大化（壳页面初始化时同步按钮图标）。
#[tauri::command]
pub(crate) fn is_host_maximized(app: tauri::AppHandle) -> bool {
    app.get_webview_window(HOST_LABEL)
        .map(|host| host.is_maximized().unwrap_or(false))
        .unwrap_or(false)
}
