/**
 * 主进程 IPC / 鉴权事件注册（2026-10-01 从 index.ts 抽出）。
 *
 * 这里集中五组注册：
 *   1. win:*     标题栏窗口按钮（单窗口 / 页签壳共用，特权命令带 sender 校验）
 *   2. tabs:*    壳页面页签操作（命令名与 Tauri 侧逐字一致）
 *   3. web2app:bootstrap  同步给 preload 下发注入脚本源码
 *   4. app 'login'        Basic 凭据回填（仅入口主机 / 代理）
 *   5. w2a:pwd-*          网页登录账号密码的查询 / 暂存 / 确认落盘 / 删除（Electron 自研，见 credentials.ts）
 *
 * 边界：本模块**不持有跨模块状态**。主窗口、页签管理器、入口目标在 index.ts 里都是「先声明、
 * ready 后才有值」的可变状态，这里一律以 getter 注入；注册动作发生在 whenReady 之后。
 * 唯一的内部状态是账号密码的「待落盘暂存」（webContentsId → 凭据，进程内存、60s TTL），
 * 它随 `registerCredentialIpc` 的闭包存在，并由 `registerAppIpc` 的返回值把「清空」交出去
 * （设置页「清除全部浏览数据」必须一起清，见 index.ts）。
 */
import { app, BrowserWindow, ipcMain } from 'electron'

import type { AppConfig } from './config'
import type { CredentialStore, SaveResult } from './credentials'
import type { ResolvedTarget } from './navigate'
import type { Settings } from './settings'
import type { TabManager } from './tabs'
import { assertTrustedSender, isTrustedSender } from './ipc-guard'
import { canHistoryGoBack, canHistoryGoForward } from './page-behavior'

export interface AppIpcDeps {
  /** 主窗口（ready 后唯一实例）；注册时窗口可能尚未创建，故为 getter */
  getMainWindow: () => BrowserWindow | null
  /** 标题栏 / 标签栏「设置」入口（与托盘菜单、Shift+F1 共用同一个函数） */
  openSettings: () => void
  /** 多页签管理器（仅 tabsMode 下非 null） */
  getTabManager: () => TabManager | null
  /** 壳页面失败遮罩「重试」按钮：复用启动期首签 spawn 路径（fire-and-forget） */
  spawnFirstTab: () => void
  /** web2app:bootstrap 同步下发给 preload 的注入内容（仅顶层框架） */
  bootstrap: {
    /** 标题栏高度（= 页面 38px 让位的同一个数字） */
    chromeH: number
    /** config.json 的 extra（原样挂到 window.web2appExtra） */
    extra: AppConfig['extra']
    /** 注入资源读取（单一真源 webview-app/src，由 index.ts 负责定位 + 缓存） */
    readInject: (name: string) => string | null
  }
  /** 入口目标（Basic 凭据只回填给入口主机）；ready 后解析完成 */
  getTarget: () => ResolvedTarget | null
  /**
   * 是否为「从页签拖出的独立窗口」的 webContents：这类窗口复用单窗口 preload
   * （自绘标题栏 / 加载层），需要与主窗同等信任 bootstrap 与窗口按钮命令。
   * 缺省不传 = 没有独立窗口。
   */
  isDetachedHost?: (webContentsId: number) => boolean
  /** 外部代理地址（代理返回 401 时从中取 userinfo 凭据），缺省为 '' */
  proxyHttp: string
  proxyHttps: string
  /**
   * 内容页 sender 判据：单窗口模式 = 主窗 webContents；页签模式 = 任一页签内容视图。
   * ⚠️ 不要用 `BrowserWindow.fromWebContents()` 代替：页签视图也会解析到宿主窗口。
   */
  isContentSender: (webContentsId: number) => boolean
  /** 账号密码存储（Electron 自研，见 credentials.ts） */
  credentials: CredentialStore
  /**
   * 当前运行期设置（内存态）：账号密码 IPC 据此执行「保存网页登录账号密码」开关
   * （`password_save_enabled=false` 时拒绝暂存/落盘；查询仍放行，已保存密码继续自动填充）。
   */
  getSettings: () => Settings
}

export function registerAppIpc(deps: AppIpcDeps): () => void {
  registerWindowIpc(deps)
  registerTabsIpc(deps)
  registerBootstrapIpc(deps)
  registerTabExtraIpc(deps)
  registerFindbarIpc(deps)
  const clearStaged = registerCredentialIpc(deps)
  registerAuthHandler(deps)
  // 返回「清掉待落盘暂存」的钩子：设置页「清除全部浏览数据」必须一起用 —— 否则一份仍在
  // 60s TTL 内的暂存会在下一次页面事件把刚删掉的 credentials.json 又写回来（见 index.ts）。
  return clearStaged
}

/** 可信宿主（主窗）的 webContents.id；窗口未就绪 / 已销毁时为 null（闸门一律拒绝）。 */
function expectedSenderId(deps: AppIpcDeps): number | null {
  const w = deps.getMainWindow()
  return w && !w.isDestroyed() ? w.webContents.id : null
}

/**
 * sender 是否属于可信宿主：主窗**或**拖出的独立窗口。
 * 独立窗口用单窗口 preload（自绘标题栏按钮 / 加载层），必须能取 bootstrap 与 win:* 命令；
 * 页签命令（tabs:*）仍只认主窗壳页面（见 registerTabsIpc 的 assertShell）。
 */
function isHostSender(id: number, deps: AppIpcDeps): boolean {
  return isTrustedSender(id, expectedSenderId(deps), (sid) => deps.isDetachedHost?.(sid) ?? false)
}

function registerWindowIpc(deps: AppIpcDeps): void {
  const winOf = (e: Electron.IpcMainInvokeEvent) => BrowserWindow.fromWebContents(e.sender)

  // ⚠️⚠️ sender 闸门在**两种模式**下都校验（2026-11-07 架构审查 H-3）：
  //   多页签模式下，内容视图（子 WebContentsView）的 webContents 经
  //   `BrowserWindow.fromWebContents()` **也会解析到宿主窗口**（两者 getType() 都是 'window'，
  //   实测见设计文档 §3.5-2），所以仅靠 fromWebContents 无法区分「壳发的」还是「内容页发的」。
  //   单窗口模式此前认为「只有一个窗口」而跳过校验 —— 但安全边界应按「sender 是否可信」定义，
  //   而不是按「是否多页签」定义：一旦误把带 invoke 的 preload 挂到内容视图 / 子框架，
  //   远程页面即可关窗、开设置，且无日志。现在两种模式统一要求
  //   `sender.id === 主窗 webContents.id`，不匹配**记日志并拒绝**（绝不允许静默失效）。
  const assertPrivileged = (e: Electron.IpcMainInvokeEvent): void => {
    // 拖出的独立窗口复用单窗口 preload（标题栏三个按钮 + 设置入口），与主窗同等可信；
    // 其余 sender 一律走统一闸门（先记日志再抛错）。
    assertTrustedSender(e.sender.id, expectedSenderId(deps), {
      label: '窗口命令',
      alsoAllow: (sid) => deps.isDetachedHost?.(sid) ?? false,
    })
  }

  // ⚠️ 三个都用 handle（而不是 on）：调用失败要能变成 Promise rejection 传到页面，注入脚本
  // 会把它打到控制台。用 on 的话「按钮点了没反应」在页面侧完全无声（Tauri 版栽过这个坑）。
  ipcMain.handle('win:minimize', (e) => {
    assertPrivileged(e)
    const w = winOf(e)
    if (!w) throw new Error('找不到窗口')
    w.minimize()
  })
  ipcMain.handle('win:toggle-maximize', async (e) => {
    assertPrivileged(e)
    const w = winOf(e)
    if (!w) throw new Error('找不到窗口')
    if (w.isMaximized()) w.unmaximize()
    else w.maximize()
    // 最大化 / 还原是异步落到窗口上的：先让出一轮再读，否则可能拿到切换前的旧值
    //（2026-11-07 架构审查 L-3）。
    await new Promise<void>((resolve) => setImmediate(resolve))
    return w.isMaximized()
  })
  ipcMain.handle('win:close', (e) => {
    assertPrivileged(e)
    const w = winOf(e)
    if (!w) throw new Error('找不到窗口')
    w.close()
  })
  // 标题栏「设置」按钮（最小化左侧）—— 与托盘菜单 / Shift+F1 共用 openSettings()。
  ipcMain.handle('win:open-settings', (e) => {
    assertPrivileged(e)
    deps.openSettings()
  })
}

/**
 * 壳页面（shell.html）的 IPC 对接面 —— 命令名与 Tauri 侧一致（get_tabs / switch_tab /
 * close_tab / reload_tab / cycle_tab / detach_tab / minimize_host / toggle_maximize_host /
 * is_host_maximized / close_host / history_nav / open_settings / retry_first_tab），由
 * shell-preload 的 `__TAURI_INTERNALS__.invoke` 垫片以 `tabs:` 前缀转发到这里。
 *
 * ⚠️ 全部校验 sender === 壳 webContents（内容视图发同类消息必须被拒，留日志）。关闭宿主
 *   走的是与托盘/退出统一的语义（closeTab 里 close 掉最后一个页签会触发 host.close()，
 *   host 的 close 处理器负责「隐藏到托盘 or 真正退出」）。
 */
function registerTabsIpc(deps: AppIpcDeps): void {
  const assertShell = (e: Electron.IpcMainInvokeEvent): BrowserWindow => {
    assertTrustedSender(e.sender.id, expectedSenderId(deps), { label: '页签命令' })
    return deps.getMainWindow()!
  }
  const mgr = () => {
    const t = deps.getTabManager()
    if (!t) throw new Error('多页签未启用')
    return t
  }

  ipcMain.handle('tabs:get_tabs', (e) => {
    assertShell(e)
    // 返回元组数组 [label,title,active,home]，对齐 Tauri get_tabs 的
    // Vec<(String,String,bool,bool)>（四元组：漏掉 home 时首页会退化成普通页签，见 listForIpc）
    return mgr().listForIpc()
  })
  ipcMain.handle('tabs:switch_tab', (e, args: { label?: unknown } | undefined) => {
    assertShell(e)
    const label = typeof args?.label === 'string' ? args.label : ''
    if (!label) throw new Error('参数错误：缺少 label')
    mgr().activate(label)
    return null
  })
  ipcMain.handle('tabs:close_tab', (e, args: { label?: unknown } | undefined) => {
    assertShell(e)
    const label = typeof args?.label === 'string' ? args.label : ''
    if (!label) throw new Error('参数错误：缺少 label')
    mgr().closeTab(label)
    return null
  })
  ipcMain.handle('tabs:minimize_host', (e) => {
    assertShell(e).minimize()
    return null
  })
  // 标签栏「最大化 / 还原」按钮：返回切换后的状态（shell.html 据此换图标与提示）。
  // 窗口 maximize / unmaximize 事件另由 index.ts 推 `setMaximized`（覆盖 Win+↑ 等外部入口）。
  ipcMain.handle('tabs:toggle_maximize_host', async (e) => {
    const w = assertShell(e)
    if (w.isMaximized()) w.unmaximize()
    else w.maximize()
    await new Promise<void>((resolve) => setImmediate(resolve))
    return w.isMaximized()
  })
  // 壳页面初始化时取一次当前最大化状态（启动即最大化 / 还原后重载壳页面）。
  ipcMain.handle('tabs:is_host_maximized', (e) => {
    const w = assertShell(e)
    return w.isMaximized()
  })
  ipcMain.handle('tabs:close_host', (e) => {
    assertShell(e).close()
    return null
  })
  // 标签栏的「设置」按钮：与单窗口模式的最小化左侧那个按钮同一个入口，
  // 命令名 `open_settings` 与 shell.html / shell-preload 白名单 / 这里三处逐字一致。
  ipcMain.handle('tabs:open_settings', (e) => {
    assertShell(e)
    deps.openSettings()
    return null
  })
  // 壳页面 F5（以及合成 keydown 测试）经 invoke("reload_tab") 刷新当前激活页签；
  // 命令名与 Tauri 侧同名命令一致（shell.html 是双壳共用单一真源）。
  ipcMain.handle('tabs:reload_tab', (e) => {
    assertShell(e)
    mgr().reloadActive()
    return null
  })
  // Ctrl+Tab / Ctrl+Shift+Tab（壳页面合成 keydown 与真实快捷键共用）：direction 只认
  // 'next' / 'prev'（与 Tauri cycle_tab 同契约）。
  ipcMain.handle('tabs:cycle_tab', (e, args: { direction?: unknown } | undefined) => {
    assertShell(e)
    const dir = args?.direction
    if (dir !== 'next' && dir !== 'prev') throw new Error('参数错误：direction 只能是 next / prev')
    mgr().cycleActive(dir)
    return null
  })
  // 把页签拖出为独立窗口（Tauri detach_tab 同契约）。x / y 为松手处屏幕坐标（可选）；
  // 返回新窗口标识（成功）或 null（首页 / 失败，原页签保持不动）。
  ipcMain.handle(
    'tabs:detach_tab',
    (e, args: { label?: unknown; x?: unknown; y?: unknown } | undefined) => {
      assertShell(e)
      const label = typeof args?.label === 'string' ? args.label : ''
      if (!label) throw new Error('参数错误：缺少 label')
      const x = typeof args?.x === 'number' && Number.isFinite(args.x) ? args.x : undefined
      const y = typeof args?.y === 'number' && Number.isFinite(args.y) ? args.y : undefined
      return mgr().detachTab(label, x, y) ? 'detached' : null
    }
  )
  ipcMain.handle('tabs:history_nav', (e, args: { direction?: unknown } | undefined) => {
    assertShell(e)
    const dir = args?.direction
    const active = mgr().active
    if (!active) return null
    const nav = active.view.webContents.navigationHistory
    // webContents.goBack() 在 Electron 44 已 Deprecated，用 navigationHistory；
    // 且必须先判定落点：相邻条目是内置 splash 启动页时不触发（与 titlebar.js 同规则）。
    const entries = nav.getAllEntries()
    const index = nav.getActiveIndex()
    if (dir === 'back') {
      if (canHistoryGoBack(entries, index)) nav.goBack()
    } else if (dir === 'forward') {
      if (canHistoryGoForward(entries, index)) nav.goForward()
    }
    return null
  })
  // 壳页面失败遮罩上的「重试」按钮（仅主进程在首签失败时注入该遮罩，页面自身不调用）。
  // 复用启动期同一条 spawnFirstTab 路径：成功撤遮罩、失败重新挂遮罩。
  ipcMain.handle('tabs:retry_first_tab', (e) => {
    assertShell(e)
    deps.spawnFirstTab()
    return null
  })
}

/**
 * 同步送注入脚本源码给 preload（仅顶层框架；2026-09 实测 titlebar.js 60,236 字节 +
 * loading.js 22,653 字节 ≈ 81KB，每次启动一次同步 IPC，开销可忽略）。
 */
function registerBootstrapIpc(deps: AppIpcDeps): void {
  ipcMain.on('web2app:bootstrap', (e) => {
    // 与窗口命令同一条闸：只有主窗 / 拖出的独立窗口能取注入源码（约 80KB + extra），
    // 且必须是**顶层框架** —— preload 默认对子框架也执行（见 renderer/preload.ts 的
    // `window.self === window.top` 判断），这里补主进程侧的同一道闸（2026-11-07 H-3）。
    if (!isHostSender(e.sender.id, deps)) {
      // on 的处理器抛错会变成未捕获异常：这里必须吞掉并给 sendSync 一个明确返回。
      console.warn(`[web2app] 拒绝 bootstrap 命令（sender.id=${e.sender.id}）`)
      e.returnValue = null
      return
    }
    if (e.senderFrame !== e.sender.mainFrame) {
      console.warn('[web2app] 拒绝子框架读取 bootstrap 注入源码')
      e.returnValue = null
      return
    }
    e.returnValue = {
      chromeH: deps.bootstrap.chromeH,
      shell: 'electron' as const,
      extra: deps.bootstrap.extra,
      titlebarJs: deps.bootstrap.readInject('titlebar.js') ?? '',
      loadingJs: deps.bootstrap.readInject('loading.js') ?? '',
      findbarJs: deps.bootstrap.readInject('findbar.js') ?? '',
    }
  })
}

/**
 * 页签内容页取 `window.web2appExtra`（消费方 `renderer/tab-preload.ts`）。
 *
 * 为什么另起一条通道：页签模式下内容页是独立 `WebContentsView`，其 webContents **不是**
 * 主窗（`expectedSenderId`），不能复用 `web2app:bootstrap` 的 sender 闸；而它又只需要 extra
 * 这一份数据，不该为它同步拉约 81KB 的注入脚本。
 *
 * 闸门只到「顶层框架」：本通道返回的 `extra` 本来就是**要注入远程页面**的公开配置，不涉及
 * 任何窗口能力（关闭 / 设置 / 页签命令仍在 `assertTrustedSender` 之后），因此没有越权面。
 */
function registerTabExtraIpc(deps: AppIpcDeps): void {
  ipcMain.on('w2a:tab-extra', (e) => {
    if (e.senderFrame !== e.sender.mainFrame) {
      console.warn('[web2app] 拒绝子框架读取 web2appExtra')
      e.returnValue = null
      return
    }
    e.returnValue = deps.bootstrap.extra
  })
}

/**
 * 内容页取页内查找条脚本（Ctrl+F，见 `webview-app/src/findbar.js`）。
 *
 * 消费方：`tab-preload.ts`（页签内容页顶层 + 子框架）、`preload.ts` 的子框架分支
 * （单窗口模式下 preload 也会进 iframe，见 `index.ts::windowBaseOptions` 的 `subFrames`）。
 *
 * 只下发一份公开的前端脚本（内容页本身就跑远程页面），不涉及任何窗口能力，因此
 * 不限顶层框架；但仍校验 sender 属于可信宿主 / 内容页，避免被设置窗等内部页面误取。
 */
function registerFindbarIpc(deps: AppIpcDeps): void {
  ipcMain.on('w2a:findbar-src', (e) => {
    if (!isHostSender(e.sender.id, deps) && !deps.isContentSender(e.sender.id)) {
      console.warn(`[web2app] 拒绝页内查找脚本请求（sender.id=${e.sender.id}）`)
      e.returnValue = ''
      return
    }
    e.returnValue = deps.bootstrap.readInject('findbar.js') ?? ''
  })
}

/**
 * 账号密码暂存：提交只进内存，确认登录成功后才写盘。
 *
 * 为什么要暂存：提交瞬间就写盘会把「输错的密码」覆盖掉已存的好密码（没有成功判定）。
 * 现在提交只把凭据放进**主进程内存**（60s 过期、绝不写盘），等页面确认登录成功
 * （新文档没有可见密码框 / 本页登录表单消失）再调用 `credentials.save` 落盘。
 */
interface StagedCredential {
  /** 登录页的 origin（成功后仍按它归属，页面跳去别的域名也不改） */
  origin: string
  username: string
  password: string
  /** 暂存时间（毫秒），用于过期清理 */
  at: number
}

const STAGE_TTL_MS = 60_000

/**
 * 网页登录账号密码：查询 / 暂存 / 确认落盘 / 删除（Electron 自研，preload 消费）。
 *
 * 为什么不用 `assertTrustedSender`（只认宿主 webContents）：页签模式下内容页是独立
 * `WebContentsView`，它本来就不是宿主；但本组命令只回传**该页面自己 origin** 的凭据，
 * 不接受渲染进程指定 origin，所以闸门改用「顶层框架 + 内容页 sender」。
 *
 * ⚠️ origin 一律由主进程从 `e.senderFrame.url` 推导，页面无法伪造；
 *    子框架（跨源 iframe）直接拒绝 —— preload 默认也不进子框架，这里是第二道闸。
 */
function registerCredentialIpc(deps: AppIpcDeps): () => void {
  /** webContentsId → 暂存凭据（多页签互不影响；进程退出即消失） */
  const staged = new Map<number, StagedCredential>()
  const pruneStaged = (now: number): void => {
    for (const [id, s] of staged) {
      if (now - s.at > STAGE_TTL_MS) staged.delete(id)
    }
  }
  /** 清掉所有待落盘暂存（清除全部浏览数据时调用，返回给 registerAppIpc）。 */
  const clearStaged = (): void => staged.clear()

  const assertContentSender = (e: Electron.IpcMainInvokeEvent): string => {
    if (e.senderFrame !== e.sender.mainFrame) {
      console.warn('[web2app] 拒绝子框架的账号密码命令')
      throw new Error('拒绝：账号密码命令只能由顶层框架发起')
    }
    if (!deps.isContentSender(e.sender.id)) {
      console.warn(`[web2app] 拒绝账号密码命令（sender.id=${e.sender.id}）`)
      throw new Error('拒绝：账号密码命令只能由内容页发起')
    }
    return e.senderFrame.url
  }

  // 查询不做开关拦截：与 WebView2 一致 —— 关闭「保存网页登录账号密码」只停新密码保存，
  // 已保存的凭据仍回填自动填充（要清掉已有凭据走设置页「清除全部」或气泡「删除」）。
  ipcMain.handle('w2a:pwd-lookup', (e) => {
    const url = assertContentSender(e)
    return deps.credentials.lookup(url)
  })

  ipcMain.handle('w2a:pwd-stage', (e, args: unknown) => {
    const url = assertContentSender(e)
    // 设置页开关关闭：不临时暂存，preload 也不会提示「登录成功后自动保存」。
    if (!deps.getSettings().password_save_enabled) {
      return { ok: false, reason: 'disabled' } satisfies SaveResult
    }
    const o = (args ?? {}) as { username?: unknown; password?: unknown }
    const username = typeof o.username === 'string' ? o.username.slice(0, 256) : ''
    const password = typeof o.password === 'string' ? o.password : ''
    // 长度上限是防御性的（不是业务校验）：别让一个恶意页面把内存 / 文件写爆。
    if (password === '' || password.length > 1024) {
      return { ok: false, reason: 'invalid' } satisfies SaveResult
    }
    const now = Date.now()
    pruneStaged(now)
    staged.set(e.sender.id, { origin: url, username, password, at: now })
    return { ok: true }
  })

  ipcMain.handle('w2a:pwd-commit', async (e, args: unknown) => {
    assertContentSender(e)
    const hasPasswordField =
      (args as { hasPasswordField?: unknown } | null)?.hasPasswordField === true
    pruneStaged(Date.now())
    const s = staged.get(e.sender.id)
    if (!s) return { ok: false, reason: 'none' }
    staged.delete(e.sender.id)
    // 提交后、确认登录成功前用户关掉了「保存网页登录账号密码」：丢弃暂存，绝不在关闭后落盘。
    if (!deps.getSettings().password_save_enabled) return { ok: false, reason: 'disabled' }
    // 新页面仍有可见密码框（登录失败重载 / 多步登录）：丢弃暂存，绝不覆盖已存密码。
    if (hasPasswordField) return { ok: false, reason: 'still-login' }
    const r = await deps.credentials.save(s.origin, {
      username: s.username,
      password: s.password,
    })
    return { ...r, username: s.username }
  })

  ipcMain.handle('w2a:pwd-forget', async (e) => {
    const url = assertContentSender(e)
    await deps.credentials.forget(url)
    return null
  })

  return clearStaged
}

/**
 * Basic 鉴权：直连模式下导航地址里的 userinfo 已被剥掉，凭据在这里回填。
 *
 * Tauri 版是 WebView2 原生事件 + 本地代理注入 Authorization 两条路；Electron 侧
 * Chromium 对应的是 `login` 事件。⚠️ 地址栏上不出现密码这条约束两端一致。
 */
function registerAuthHandler(deps: AppIpcDeps): void {
  app.on('login', (event, _wc, _details, authInfo, callback) => {
    if (authInfo.isProxy) {
      // 外部代理自带凭据时（http://user:pass@proxy:8080）用它
      const from = deps.proxyHttp || deps.proxyHttps
      try {
        const u = new URL(from)
        if (u.username) {
          event.preventDefault()
          callback(decodeURIComponent(u.username), decodeURIComponent(u.password))
          return
        }
      } catch {
        /* 配的不是合法 URL，落到下面的日志分支 */
      }
      console.warn('[web2app] 代理要求鉴权，但配置里没有代理凭据，已取消')
      return
    }
    const target = deps.getTarget()
    if (target?.user) {
      // 只向【入口主机】回填凭据。页面里任何第三方子资源（或被注入内容诱导出的外域
      // 401）都可能触发 login 事件；不校验主机就等于把入口站点的账号密码盲发给任意域。
      // authInfo.host 含非默认端口（与 URL.host 同形态），直接比对即可。
      let entryHost: string | null = null
      try {
        entryHost = new URL(target.url).host
      } catch {
        entryHost = null
      }
      if (entryHost && authInfo.host === entryHost) {
        event.preventDefault()
        callback(target.user, target.pass)
        return
      }
      console.warn(
        `[web2app] 鉴权主机 ${authInfo.host} 与入口主机 ${entryHost ?? '(未知)'} 不一致，拒绝回填凭据`
      )
      return
    }
    // 不留 preventDefault：交给 Chromium 默认行为（取消），并留下可排查的日志
    console.warn(`[web2app] 站点要求鉴权，但配置里没有凭据：${authInfo.host}`)
  })
}
