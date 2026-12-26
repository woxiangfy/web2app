/**
 * 多页签模式断言组（探针四拆分之四）：`runTabsProbe`，
 * 对应 docs/electron-tabs-design.md §8 的 P1/P2/P4/P6/P7/P7b/P8/P9/P10/P10b/P11/P12
 *（P7b = 3 页签邻接选择，2 页签验不出；P10b = 新建页签加载完成前即激活；
 *  P1h/P7h = 首页页签「固定第一位 + 带主页图标 + 不可关」的成对判据）。
 *
 * 与 `runProbe` 分开的原因：单窗口断言组（节 0–17）假设「主窗口自身是远程页面」，
 * 而页签模式下主窗口自身是壳页面（shell.html），没有 titlebar.js 注入的按钮/留白，
 * 那些断言不适用；这里只验页签本体语义。
 *
 * ⚠️ 判据成对（项目铁律）：对「侵入类」缺陷，位置 + 存在性都要断言。
 *   P4 的「仅激活页签可见」若只写「激活可见」会被「全都可见靠 z-order 盖」蒙混；
 *   若只写「只有一个可见」会被「干脆全删」满足 —— 所以两者都写。
 */
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, Menu, WebContentsView } from 'electron'

import { MAX_TABS, TAB_BAR_HEIGHT, type TabManager } from './tabs'
import { CREDENTIALS_FILE, normalizeOrigin } from './credentials-logic'
import { Probe, sleep, waitUntil } from './probe-infra'
import type { Settings } from './settings'

export interface TabsProbeContext {
  win: BrowserWindow
  base: string
  /** index.ts 已挂到主窗口上的页签管理器（复用真实 onSpawn 链路，不另建实例）。 */
  tabs: TabManager
  /** 设置窗查询 / 关闭（标签栏「设置」按钮的断言要用真实窗口，不是桩）。 */
  getSettingsWindow: () => BrowserWindow | null
  closeSettingsWindow: () => void
  /** 读取 / 保存设置（P13 验证「保存网页登录账号密码」开关在页签模式同样生效）。 */
  getSettings: () => Settings
  saveSettings: (next: Settings) => void
}

/**
 * 跑多页签断言组。与 `runProbe` 分开：单窗口断言组（节 0–17）假设「主窗口自身是远程页面」，
 * 而页签模式下主窗口自身是壳页面（shell.html），没有 titlebar.js 注入的按钮/留白，
 * 那些断言不适用。这里只验页签本体语义。
 *
 * ⚠️ 判据成对（项目铁律）：对「侵入类」缺陷，位置 + 存在性都要断言。
 *   P4 的「仅激活页签可见」若只写「激活可见」会被「全都可见靠 z-order 盖」蒙混；
 *   若只写「只有一个可见」会被「干脆全删」满足 —— 所以两者都写。
 */
export async function runTabsProbe(ctx: TabsProbeContext): Promise<boolean> {
  const { win, base, tabs } = ctx
  const p = new Probe()

  const children = (): WebContentsView[] => win.contentView.children as WebContentsView[]
  const contentBounds = () => {
    const cb = win.getContentBounds()
    return { x: 0, y: TAB_BAR_HEIGHT, width: cb.width, height: cb.height - TAB_BAR_HEIGHT }
  }
  // 读壳页面标签栏里每个 .tab .label 的文本（标题回传的最终呈现处）
  const shellLabels = async (): Promise<string[]> =>
    (await win.webContents.executeJavaScript(
      `Array.from(document.querySelectorAll('.tab .label')).map((e) => e.textContent)`,
      true
    )) as string[]

  /**
   * 读壳页面标签栏每个 .tab 的**首页标记三件套**：home 类名 / 房子图标 / 关闭按钮。
   *
   * ⚠️ 判据成对（项目铁律）：只断言「首页有图标」会被「给所有页签都加图标」满足；只断言
   * 「首页没有 ×」会被「谁都没有 ×」满足。所以图标与 × 必须在**同一批样本**上一起判。
   */
  const shellTabs = async (): Promise<
    { label: string; home: boolean; hasIcon: boolean; hasClose: boolean }[]
  > =>
    (await win.webContents.executeJavaScript(
      `Array.from(document.querySelectorAll('#tabs .tab')).map((el) => ({` +
        ` label: el.dataset.label,` +
        ` home: el.classList.contains('home'),` +
        ` hasIcon: !!el.querySelector('.home-ico'),` +
        ` hasClose: !!el.querySelector('.close') }))`,
      true
    )) as { label: string; home: boolean; hasIcon: boolean; hasClose: boolean }[]

  // ---------- 初始态 ----------
  p.check('页签初始为空（无视图）', tabs.count === 0 && children().length === 0,
    `count=${tabs.count} children=${children().length}`)

  // ---------- P2 + P1：建第一个页签（首屏，走 resolveInitialTarget 真实链路） ----------
  const label1 = await tabs.spawnTab()
  p.check('首个页签创建成功并激活', label1 !== null && tabs.active?.label === label1,
    `label1=${label1}`)
  const b = contentBounds()
  const v1 = tabs.active?.view
  const g1 = v1?.getBounds()
  p.check('P1 内容视图 bounds = {x:0, y:38, w:W, h:H-38}（getContentBounds 推算）',
    !!g1 && g1.x === b.x && g1.y === b.y && g1.width === b.width && g1.height === b.height,
    `实际 ${JSON.stringify(g1)}，期望 ${JSON.stringify(b)}`)
  p.check('P2 视图存在性（children 数 = 页签数）', children().length === tabs.count,
    `children=${children().length} count=${tabs.count}`)

  // ---------- P2b：内容页的最小 preload 就位（2026-11-16 补的回归断言） ----------
  // 背景：页签内容页是独立 WebContentsView，此前**没挂任何 preload** ⇒ `window.web2appExtra`
  // 在 tabs_enabled=true 的产物里恒为 undefined（单窗口模式正常），与配置契约不符。
  // 成对判据（项目铁律）：既要读得到 extra，又要确认**没有**顺手把整个窗口桥挂上来
  // —— 后者是安全基线的倒退，正是「直接在内容页挂 preload.js」会踩的坑。
  const probeGlobals = (): Promise<{ extra: Record<string, unknown> | null; bridge: string }> =>
    tabs.active!.view.webContents
      .executeJavaScript(
        `JSON.stringify({ extra: window.web2appExtra || null, bridge: typeof window.web2app })`,
        true
      )
      .then((s) => JSON.parse(s as string))
  const extraReady = await waitUntil(async () => {
    const g = await probeGlobals()
    return g.extra?.build === 'probe' && g.extra?.env === 'test'
  }, 4000)
  const pg = await probeGlobals()
  p.check('P2b 内容页读到 window.web2appExtra（页签模式不丢 extra）', extraReady,
    `实际 ${JSON.stringify(pg.extra)}`)
  p.check('P2b 内容页没有 web2app 窗口桥（挂着最小 preload，安全基线未放宽）',
    pg.bridge === 'undefined', `typeof window.web2app = ${pg.bridge}`)

  // ---------- P1h：首页页签（首签 = app_url 那一签，固定第一位、不可关） ----------
  // 三件套成对断言：主进程侧 home 标记 + 壳标签栏的「有房子图标」+「没有 ×」。
  const home = label1!
  const rowsOne = tabs.listForIpc()
  p.check('P1h get_tabs 首条 home=true（首页即列表第 0 位）',
    rowsOne.length === 1 && rowsOne[0][0] === home && rowsOne[0][3] === true,
    JSON.stringify(rowsOne))
  const homeDomOk = await waitUntil(async () => {
    const list = await shellTabs()
    return list.length === 1 && list[0].label === home && list[0].home &&
      list[0].hasIcon && !list[0].hasClose
  }, 4000)
  p.check('P1h 首页在标签栏带主页图标、且没有关闭按钮（固定第一位）',
    homeDomOk, JSON.stringify(await shellTabs()))

  // ---------- P4：建第二个页签，验证切换后「仅激活页签可见」 ----------
  const label2 = await tabs.spawnTab(`${base}/tabs-b.html`)
  p.check('第二个页签创建成功并激活', label2 !== null && tabs.active?.label === label2,
    `label2=${label2}`)
  // 成对判据的另一半：非首页必须有 ×、且没有房子图标（否则「所有页签都带图标」也能假绿）。
  const pairOk = await waitUntil(async () => {
    const list = await shellTabs()
    return list.length === 2 &&
      list[0].label === home && list[0].home && list[0].hasIcon && !list[0].hasClose &&
      list[1].label === label2 && !list[1].home && !list[1].hasIcon && list[1].hasClose
  }, 4000)
  p.check('P1h 非首页页签带关闭按钮、无主页图标（与首页成对）',
    pairOk, JSON.stringify(await shellTabs()))
  let views = children()
  let visible = views.filter((v) => v.getVisible())
  p.check('P4 新建后仅新页签可见（其余全隐藏）',
    visible.length === 1 && visible[0] === tabs.active?.view,
    `可见视图数=${visible.length}`)

  // 切回第一个，验证可见性翻转（位置 + 存在性成对）
  tabs.activate(label1!)
  await sleep(150)
  views = children()
  visible = views.filter((v) => v.getVisible())
  p.check('P4 切回后仅目标页签可见（不靠 z-order 蒙混）',
    visible.length === 1 && visible[0] === tabs.active?.view && tabs.active?.label === label1,
    `可见视图数=${visible.length} active=${tabs.active?.label}`)

  // ---------- P6：标题回传（page-title-updated → setTabTitle → 壳标签栏文本） ----------
  // label2 加载的是 /tabs-b.html（<title>页签B</title>）。等待事件链路把标题推进壳 DOM。
  const titleOk = await waitUntil(async () => {
    const labels = await shellLabels()
    return labels.includes('页签B')
  }, 5000)
  p.check('P6 页面标题回传到标签栏文本（页签B）', titleOk,
    `壳标签栏=${JSON.stringify(await shellLabels())}`)

  // ---------- 契约：get_tabs 返回元组数组（对齐 Tauri Vec<(String,String,bool,bool)>） ----------
  // shell.html 初始化用 list.map(([label,title,active,home]) => …) 解构（shell.html:345），
  // 若这里退回对象数组（或漏掉第 4 位 home），解构得到 undefined —— 标签栏渲染空白 / 首页失去标记。
  const tuples = tabs.listForIpc()
  p.check('get_tabs 契约：返回 [label,title,active,home] 四元组数组（非对象）',
    tuples.length === tabs.count &&
      tuples.every((t) =>
        Array.isArray(t) && t.length === 4 &&
        typeof t[0] === 'string' && typeof t[1] === 'string' &&
        typeof t[2] === 'boolean' && typeof t[3] === 'boolean'
      ),
    JSON.stringify(tuples))

  // ---------- P7h：首页不可关（关闭请求被拒 + 现场一点没动） ----------
  // 当前列表 [home(=label1), label2]。激活放在 label2，这样「激活不受影响」也被钉住。
  tabs.activate(label2!)
  const beforeHomeClose = tabs.count
  const homeCloseResult = tabs.closeTab(home)
  p.check('P7h 关闭首页被拒（closeTab 返回 false）', homeCloseResult === false,
    `返回=${homeCloseResult}`)
  p.check('P7h 首页被拒后现场不变（集合数 / 首位 / 激活 / children 全不动）',
    tabs.count === beforeHomeClose &&
      tabs.listForIpc()[0][0] === home && tabs.listForIpc()[0][3] === true &&
      tabs.active?.label === label2 && children().length === tabs.count,
    `count=${tabs.count} active=${tabs.active?.label} children=${children().length}`)
  // 首页在界面上根本没有 ×（用户无从触发关闭）—— 这是「前端没有入口 + 后端拒绝」的成对判据。
  // ⚠️ 用 some(首页存在 且 无 ×) 而不是 every(...)：every 在「DOM 还没渲染出来」时空真，
  //    会把「标签栏根本没画」也判成 PASS。
  const domAfterHomeRefuse = await shellTabs()
  p.check('P7h 首页在标签栏没有关闭按钮（用户点不到）',
    domAfterHomeRefuse.some((t) => t.label === home && t.home && !t.hasClose),
    JSON.stringify(domAfterHomeRefuse))

  // ---------- P7：关闭激活页签 → 激活态落到相邻（优先右侧），不悬空不全隐 ----------
  // 当前激活是 label2；列表 [home, label2] 里 label2 是末位 ⇒ 没有右邻，激活必须落到左邻
  // home。首页不可关这一点在这里反过来变成**兜底**：关掉最后一个普通页签也永远有页签可显示。
  tabs.activate(label2!)
  const before = tabs.count
  const closed = tabs.closeTab(label2!)
  p.check('P7 关闭激活页签成功', closed && tabs.count === before - 1,
    `count ${before} → ${tabs.count}`)
  p.check('P7 关闭后激活态落到相邻页签（不悬空）',
    tabs.active?.label === home && tabs.count === 1,
    `active=${tabs.active?.label} count=${tabs.count}`)
  views = children()
  visible = views.filter((v) => v.getVisible())
  p.check('P7 关闭后剩余页签仍可见（不全隐）',
    visible.length === 1 && visible[0] === tabs.active?.view,
    `可见视图数=${visible.length}`)
  p.check('P7 关闭后 children 数同步减少（位置 + 存在性）',
    children().length === tabs.count, `children=${children().length} count=${tabs.count}`)

  // ---------- P7b：多页签邻接选择（2 页签验不出的回归）+ 首位不可关 ----------
  // 旧实现在【删除之后】的列表里 findIndex(被删 label)，恒为 -1 → Math.min(0,len-1)=0
  // ⇒ 无论关中间还是关末尾都跳回第一个幸存页签；而上面的 P7 只有 2 个页签，左右邻恰好
  // 是同一个，探针因此假绿。规则本体由 test/tabs.test.ts（nextActiveLabelAfterClose）毫秒级
  // 钉住，这里补真实 TabManager 的端到端链路。当前 [home]，再开 3 个：[home,x1,x2,x3]。
  const x1 = await tabs.spawnTab('about:blank')
  const x2 = await tabs.spawnTab('about:blank')
  const x3 = await tabs.spawnTab('about:blank')
  p.check('P7b 三个附加页签创建成功（顺序 [home,x1,x2,x3]）',
    x1 !== null && x2 !== null && x3 !== null && tabs.count === 4,
    `x1=${x1} x2=${x2} x3=${x3} count=${tabs.count}`)
  // 关中间：激活 x2 后关闭 → 必须落到右邻 x3（旧实现错误落回首位）
  tabs.activate(x2!)
  tabs.closeTab(x2!)
  p.check('P7b 关中间页签 → 激活右邻', tabs.active?.label === x3,
    `active=${tabs.active?.label} 期望=${x3}`)
  // 关末尾：[home,x1,x3] 里 x3 是末位 → 必须落到左邻 x1
  tabs.closeTab(x3!)
  p.check('P7b 关末尾页签 → 激活左邻', tabs.active?.label === x1,
    `active=${tabs.active?.label} 期望=${x1}`)
  // 首位不可关：[home,x1] 里关闭首位（首页）必须被拒、且现场完全不动 —— 其余页签都关得掉、
  // 首页关不掉，这就是「首页固定第一位」的全部保证（没有第二条重排路径）。
  tabs.activate(x1!)
  const beforeHomeRefuse = tabs.count
  const refused = tabs.closeTab(home)
  p.check('P7b 关闭首位（首页）被拒 → 顺序与激活都不动',
    refused === false && tabs.count === beforeHomeRefuse &&
      tabs.listForIpc()[0][0] === home && tabs.active?.label === x1,
    `返回=${refused} count=${tabs.count} 首位=${tabs.listForIpc()[0][0]} active=${tabs.active?.label}`)
  // 关掉最后一个非首页：[home,x1] 关 x1 → 激活必须落回首页，且**不能**走「关最后一个 ⇒ 关宿主」。
  tabs.closeTab(x1!)
  const winAliveAfterLastClose = !win.isDestroyed()
  p.check('P7b 非首页全部关掉 → 激活落回首页（不悬空、不误关宿主）',
    tabs.count === 1 && tabs.active?.label === home && winAliveAfterLastClose,
    `count=${tabs.count} active=${tabs.active?.label} 窗口存活=${winAliveAfterLastClose}`)
  views = children()
  visible = views.filter((v) => v.getVisible())
  p.check('P7b 邻接切换后仅新激活页签可见（不靠 z-order 蒙混）',
    visible.length === 1 && visible[0] === tabs.active?.view,
    `可见视图数=${visible.length}`)

  // ---------- P7c：关闭【后台页签】壳标签栏必须即时刷新（幽灵页签回归） ----------
  // shell.html 点 × 后不做本地乐观更新，完全依赖宿主 pushToShell() 推送；旧实现在
  // closeTab 的非活动分支漏推 → 被关页签残留在壳 DOM 里直到下一次切换/标题推送。
  const shellTabCount = async (): Promise<number> =>
    (await win.webContents.executeJavaScript(
      `document.querySelectorAll('#tabs .tab').length`,
      true
    )) as number
  // ⚠️ 首页不可关 ⇒ 锚点必须是**另一个**页签（首页永远占着首位，不能拿它当被关对象）。
  // 当前 [home]，补锚点 y 与两个将被关掉的后台页签。
  const y = await tabs.spawnTab('about:blank')
  const y1 = await tabs.spawnTab('about:blank')
  const y2 = await tabs.spawnTab('about:blank')
  tabs.activate(y!) // 激活固定在 y：下面关的两个都是【后台页签】
  const shellSynced = await waitUntil(
    async () => (await shellTabCount()) === tabs.count,
    4000
  )
  p.check('P7c 前提：壳标签栏条目数与页签集合一致',
    shellSynced, `壳=${await shellTabCount()} 集合=${tabs.count}`)
  tabs.closeTab(y1!)
  const shellAfterClose = await waitUntil(
    async () => (await shellTabCount()) === tabs.count,
    4000
  )
  p.check('P7c 关闭后台页签后壳标签栏即时刷新（无幽灵页签）',
    shellAfterClose, `壳=${await shellTabCount()} 集合=${tabs.count}`)
  tabs.closeTab(y2!) // 还原到 [home, y] 双页签稳态
  await sleep(100)

  // 此后 [home, y]（激活 y）。y 建在 about:blank 上，而 P9 的 window.open('/opened.html')
  // 依赖真实 http 源来解析相对 URL（about:blank 没有 base，Chromium 无法解析相对地址），
  // 故先把 y 导航到夹具页，再作为 P9 的 opener（不再硬编码 label2）。
  await tabs.active!.view.webContents.loadURL(`${base}/tabs-b.html`)
  await sleep(200)
  const opener = y!

  // ---------- P9 / P10：window.open 只新增 1 页签 + target path 保留 ----------
  // 从当前激活页签发起 window.open('/opened.html')，走 index.ts 的 setWindowOpenHandler
  // → spawnTab(opened)，验证「一次点击只开 1 个」且「目标 path 未被降级成入口地址」。
  const countBeforeOpen = tabs.count
  await tabs.active!.view.webContents.executeJavaScript(
    `window.open('/opened.html', '_blank'); true`, true)
  // setWindowOpenHandler 用 setImmediate 异步 spawnTab。spawnTab 在【发起 loadURL 之前】
  // 就已 activate（标签栏即时切换），但新页签的 URL 此刻仍是空串，要等导航提交后才落到
  // /opened.html —— 所以判据仍是「active 换成新 label 且其 URL 已落到 /opened.html」，
  // 不能只看 count（即时激活回归见下面的 P10b）。
  const openedReady = await waitUntil(async () => {
    if (tabs.count !== countBeforeOpen + 1) return false
    const a = tabs.active
    if (!a || a.label === opener) return false
    try {
      return new URL(a.view.webContents.getURL()).pathname === '/opened.html'
    } catch {
      return false
    }
  }, 4000)
  const newUrl = tabs.active?.view.webContents.getURL() ?? ''
  const newPath = (() => { try { return new URL(newUrl).pathname } catch { return newUrl } })()
  p.check('P9 一次 window.open 只新增 1 个页签',
    openedReady && tabs.count === countBeforeOpen + 1,
    `count ${countBeforeOpen} → ${tabs.count}`)
  p.check('P10 target path 保留（未被降级成入口地址 /plain.html）',
    newPath === '/opened.html',
    `新页签 URL=${newUrl}（path=${newPath}）`)
  // 收掉 window.open 新开的页签，恢复单一页签稳态（opener），再进后续断言
  if (tabs.active && tabs.active.label !== opener) tabs.closeTab(tabs.active.label)
  tabs.activate(opener)

  // ---------- P10b：新建页签在页面【加载完成前】即激活（标签栏即时切换回归） ----------
  // 旧实现把 activate 放在 `await onSpawn`（≈ await loadURL 整页加载完成）之后：新页签的
  // 标签栏条目/激活态和内容切换全被拖到加载结束；加载中新视图默认可见且盖在子视图栈顶，
  // 用户此时切走，加载结束还会被迟到的 activate 拽回新页签。夹具 /slow.html?ms= 先发响应
  // 头（导航立即提交）、body 延迟下发，制造确定性的「加载中」窗口。
  const SLOW_MS = 2500
  /** 读壳标签栏当前 .active 页签的 label（pushToShell 渲染后的最终呈现）。 */
  const shellActiveLabel = async (): Promise<string | null> =>
    (await win.webContents.executeJavaScript(
      `(() => { const el = document.querySelector('#tabs .tab.active');` +
        ` return el ? el.dataset.label : null; })()`,
      true
    )) as string | null
  const countBeforeSlow = tabs.count
  const slowT0 = Date.now()
  // ⚠️ 刻意不 await：spawnTab 同步跑到 onSpawn 内的 loadURL 才让出事件循环，
  // 而激活应发生在那之前 —— 调用返回的瞬间激活就应当已完成。
  const slowP = tabs.spawnTab(`${base}/slow.html?ms=${SLOW_MS}`)
  // 期望值必须独立于 active 获取：新页签在 spawnTab 同步段就已登记进集合，
  // 而旧实现的病根恰恰是「此刻 active 还是旧页签」——直接拿 active 当期望值，
  // 旧实现会让下面的壳态断言与自己比较而假绿（实测踩过）。
  // ⚠️ 必须同时排除 **opener 与首页**：集合是 [home, opener, slow]，旧写法 `find(l => l !== opener)`
  //    取到的是**首页**（它永远在首位）—— 期望值当场错成首页，后面的断言全在自欺。
  const slowLabel = tabs.listForIpc()
    .map(([l]) => l)
    .filter((l) => l !== opener && l !== home)
    .pop()
  p.check('P10b spawnTab 返回时（页面远未加载完）新页签已在主进程侧激活',
    !!slowLabel && tabs.active?.label === slowLabel && tabs.count === countBeforeSlow + 1,
    `active=${tabs.active?.label} 新页签=${slowLabel} opener=${opener} count=${tabs.count}`)
  // 壳标签栏的 active 同步必须发生在慢页加载完成（SLOW_MS）之前；旧实现这里会轮询超时。
  const shellSwitched = await waitUntil(async () => (await shellActiveLabel()) === slowLabel, 1000)
  const switchElapsed = Date.now() - slowT0
  p.check('P10b 标签栏在页面加载完成前即切到新页签',
    shellSwitched && switchElapsed < SLOW_MS,
    `壳active=${await shellActiveLabel()} 用时=${switchElapsed}ms 加载窗口=${SLOW_MS}ms`)
  let visNow = children().filter((v) => v.getVisible())
  p.check('P10b 加载中仅新页签内容视图可见（旧页签已同步隐藏，不靠 z-order 盖）',
    visNow.length === 1 && visNow[0] === tabs.active?.view && tabs.active?.label === slowLabel,
    `可见视图数=${visNow.length}`)
  // 加载中手动切回旧页签：必须立即生效（旧实现这一步后视觉上是旧页签，但加载一结束
  // 又被 spawnTab 尾部迟到的 activate 拽回新页签 —— 用户感知的「切不过去」）。
  tabs.activate(opener)
  await sleep(100)
  visNow = children().filter((v) => v.getVisible())
  p.check('P10b 加载中切回旧页签立即生效（集合态 / 壳态 / 可见视图三者一致）',
    tabs.active?.label === opener && (await shellActiveLabel()) === opener &&
      visNow.length === 1 && visNow[0] === tabs.active?.view,
    `active=${tabs.active?.label} 壳active=${await shellActiveLabel()} 可见=${visNow.length}`)
  await slowP // 等慢页加载完成
  await sleep(150)
  p.check('P10b 慢页加载完成后激活态不被迟到的激活拽回',
    tabs.active?.label === opener && (await shellActiveLabel()) === opener,
    `active=${tabs.active?.label} 壳active=${await shellActiveLabel()}`)
  // 收尾：关掉后台慢页签（非激活分支），恢复 opener 单页签稳态再进后续断言
  p.check('P10b 收尾：后台慢页签关闭成功', slowLabel ? tabs.closeTab(slowLabel) : false,
    `label=${slowLabel}`)
  await sleep(100)

  // ---------- P13：Ctrl+W 关闭当前页签（内容视图 / 壳页面两条焦点路径） ----------
  // 双壳同一判据：Ctrl+W 只关**当前激活**页签；首页那一签拒绝关闭（isPinnedHome）；
  // 长按不连关（isAutoRepeat 由 test/page-behavior.test.ts 毫秒级钉住）。
  // 这里验的是两种**真实**输入：`sendInputEvent` → `before-input-event` → `TabManager.closeTab`
  // （① ② ③），以及合成 keydown 直达 shell.html 的 handler（④，共享页唯一的实跑点）。
  const closeBaseCount = tabs.count // [home, opener]
  const ctrlW = (wc: Electron.WebContents) =>
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'w', modifiers: ['control'] })
  const ctrlWRepeat = (wc: Electron.WebContents) =>
    wc.sendInputEvent({
      type: 'keyDown',
      keyCode: 'w',
      modifiers: ['control', 'isautorepeat'],
    })
  // 默认应用菜单的 Window>Close 带 Ctrl+W accelerator：任何一次漏拦都会关宿主窗口。
  p.check(
    'P13 默认应用菜单已移除（Ctrl+W 没有可落的 Close accelerator）',
    Menu.getApplicationMenu() === null,
    JSON.stringify(Menu.getApplicationMenu()?.items.map((i) => i.label) ?? null)
  )

  // ① 焦点在网页里（用户正在页面里操作）→ 内容视图那条通路
  const w1 = await tabs.spawnTab('about:blank')
  p.check('P13 前提：临时页签创建并激活（焦点将放在网页内）',
    !!w1 && tabs.active?.label === w1 && tabs.count === closeBaseCount + 1,
    `label=${w1} active=${tabs.active?.label} count=${tabs.count}`)
  tabs.active?.view.webContents.focus()
  ctrlW(tabs.active!.view.webContents)
  const closedByView = await waitUntil(async () => tabs.count === closeBaseCount, 2000)
  p.check('P13 Ctrl+W（焦点在网页内）关闭当前页签，激活落到左邻',
    closedByView && tabs.active?.label === opener,
    `count=${tabs.count} active=${tabs.active?.label}`)

  // ② 焦点在标签栏（壳页面）→ index.ts 挂在宿主 webContents 上那条通路
  const w2 = await tabs.spawnTab('about:blank')
  p.check('P13 前提：第二个临时页签创建并激活（焦点将放在标签栏）',
    !!w2 && tabs.active?.label === w2 && tabs.count === closeBaseCount + 1,
    `label=${w2} active=${tabs.active?.label} count=${tabs.count}`)
  win.webContents.focus()
  ctrlW(win.webContents)
  const closedByShell = await waitUntil(async () => tabs.count === closeBaseCount, 2000)
  p.check('P13 Ctrl+W（焦点在标签栏）同样关闭当前页签',
    closedByShell && tabs.active?.label === opener,
    `count=${tabs.count} active=${tabs.active?.label}`)

  // ③ 首页不可关：Ctrl+W 落在首页上必须「什么都没发生」（与「标签栏不画 ×」成对）
  tabs.activate(home)
  win.webContents.focus()
  ctrlW(win.webContents)
  await sleep(300)
  p.check('P13 首页页签拒绝 Ctrl+W 关闭（集合 / 激活 / 窗口都不动）',
    tabs.count === closeBaseCount && tabs.active?.label === home && !win.isDestroyed(),
    `count=${tabs.count} active=${tabs.active?.label} 窗口存活=${!win.isDestroyed()}`)

  // ④ **壳页面自己的 keydown**（双壳共用 shell.html 的那段代码）：合成事件不走
  //    before-input-event，所以这里唯一会响的就是 shell.html 的处理器 → invoke("close_tab")
  //    → 主进程 tabs:close_tab。⚠️ Tauri 侧本机没有可跑的探针，这份**共享页面**能被真正
  //    执行到的地方只有这里 —— 「双壳共用」的文件至少得有一侧真跑过一次。
  const w3 = await tabs.spawnTab('about:blank')
  await sleep(250) // 等 pushTabsToShell 把 active 标记刷到壳页面（异步 IPC）
  p.check('P13 前提：第三个临时页签创建并激活（走壳页面自己的 keydown）',
    !!w3 && tabs.active?.label === w3 && (await shellActiveLabel()) === w3 &&
      tabs.count === closeBaseCount + 1,
    `label=${w3} active=${tabs.active?.label} 壳active=${await shellActiveLabel()}`)
  await win.webContents.executeJavaScript(
    `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', ctrlKey: true, bubbles: true })); true`,
    true
  )
  const closedByShellHandler = await waitUntil(async () => tabs.count === closeBaseCount, 2000)
  p.check('P13 壳页面 keydown（Ctrl+W）经 invoke("close_tab") 关闭当前页签',
    closedByShellHandler && tabs.active?.label === opener,
    `count=${tabs.count} active=${tabs.active?.label}`)

  // ⑤ 长按 Ctrl+W：首次关掉当前页签；后续 repeat 事件不连关，更不能漏落到默认菜单
  //    或页面里。repeat 可能落在壳页面（刚关掉页签后焦点回收）或内容视图两条路都要验。
  const w4 = await tabs.spawnTab('about:blank')
  p.check('P13 前提：第四个临时页签创建并激活（长按路径）',
    !!w4 && tabs.active?.label === w4 && tabs.count === closeBaseCount + 1,
    `label=${w4} active=${tabs.active?.label} count=${tabs.count}`)
  tabs.active!.view.webContents.focus()
  ctrlW(tabs.active!.view.webContents)
  const closedOnLongPressFirst = await waitUntil(async () => tabs.count === closeBaseCount, 2000)
  await sleep(150)
  win.webContents.focus()
  ctrlWRepeat(win.webContents)
  await sleep(300)
  p.check('P13 长按 Ctrl+W（repeat 落壳页面）不连关页签、不关宿主窗口',
    closedOnLongPressFirst && tabs.count === closeBaseCount &&
      tabs.active?.label === opener && !win.isDestroyed(),
    `首按已关=${closedOnLongPressFirst} count=${tabs.count} active=${tabs.active?.label} 窗口存活=${!win.isDestroyed()}`)
  tabs.active!.view.webContents.focus()
  ctrlWRepeat(tabs.active!.view.webContents)
  await sleep(300)
  p.check('P13 长按 Ctrl+W（repeat 落页签内容）不连关页签、不关宿主窗口',
    tabs.count === closeBaseCount && tabs.active?.label === opener && !win.isDestroyed(),
    `count=${tabs.count} active=${tabs.active?.label} 窗口存活=${!win.isDestroyed()}`)
  tabs.activate(opener)
  await sleep(100)

  // ---------- P16：F5 刷新 + Ctrl+滚轮缩放（页签模式，双壳对齐） ----------
  // 验证三条真实路径：
  //   ① 内容视图 F5（焦点在网页内）→ 刷新该内容视图；
  //   ② 壳页面 F5（焦点在标签栏）→ 刷新**当前激活页签**，不是重载壳页面自己；
  //   ③ 壳页面自己的 keydown（合成事件，双壳共用 shell.html 的 invoke("reload_tab") 通路）。
  // 判据统一用「页面全局标记被重载清掉」，不能被 listenerCount 蒙混。
  const f5BaseCount = tabs.count
  const f5In = async () => {
    // 给激活页签打标记；之后「标记被重载清掉」即证明刷新真的发生
    await tabs.active!.view.webContents.executeJavaScript('window.__probeTabF5 = 1; true', true)
  }
  const markerGone = async (): Promise<boolean> => {
    try {
      return (
        (await tabs.active!.view.webContents.executeJavaScript(
          'typeof window.__probeTabF5',
          true
        )) === 'undefined'
      )
    } catch {
      return false
    }
  }
  const f5View = await tabs.spawnTab(base + '/plain.html')
  await sleep(250)
  await f5In()
  tabs.active!.view.webContents.focus()
  tabs.active!.view.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F5' })
  const reloadedByViewF5 = await waitUntil(markerGone, 3000)
  p.check(
    'P16 F5（焦点在网页内）刷新当前页签内容',
    !!f5View && reloadedByViewF5,
    `label=${f5View} count=${tabs.count}`
  )
  if (f5View) tabs.closeTab(f5View)
  await sleep(100)

  const f5Shell = await tabs.spawnTab(base + '/plain.html')
  await sleep(250)
  await f5In()
  win.webContents.focus()
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F5' })
  const reloadedByShellF5 = await waitUntil(markerGone, 3000)
  p.check(
    'P16 F5（焦点在标签栏）刷新当前激活页签（而不是壳页面）',
    !!f5Shell && reloadedByShellF5 && tabs.active?.label === f5Shell,
    `label=${f5Shell} active=${tabs.active?.label}`
  )

  // ③ 壳页面自己的 keydown（不走 before-input-event）→ 唯一会响的是 shell.html 的 F5 处理器
  //    → invoke("reload_tab") → tabs:reload_tab → reloadActive()（双壳共用文件在此真跑一次）。
  await f5In()
  await win.webContents.executeJavaScript(
    `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F5', bubbles: true })); true`,
    true
  )
  const reloadedByShellHandler = await waitUntil(markerGone, 3000)
  p.check(
    'P16 壳页面 keydown（F5）经 invoke("reload_tab") 刷新当前激活页签',
    reloadedByShellHandler,
    `active=${tabs.active?.label}`
  )

  // Ctrl+滚轮缩放（内容视图）：一次滚轮 → 一档（去重后），且只影响本页签（isolated）。
  const zoomTabA = tabs.active!
  const levelA0 = zoomTabA.view.webContents.getZoomLevel()
  const otherWc =
    children().find((v) => v.webContents.id !== zoomTabA.view.webContents.id)?.webContents ?? null
  const otherLevelBefore = otherWc ? otherWc.getZoomLevel() : null
  const shellLevelBefore = win.webContents.getZoomLevel()
  const wheelOn = (wc: Electron.WebContents, ticks: number) =>
    wc.sendInputEvent({
      type: 'mouseWheel',
      x: 100,
      y: 100,
      modifiers: ['control'],
      deltaY: ticks * 120,
      deltaX: 0,
      wheelTicksY: ticks,
      wheelTicksX: 0,
    })
  wheelOn(zoomTabA.view.webContents, 1)
  const zoomedIn = await waitUntil(
    async () => zoomTabA.view.webContents.getZoomLevel() > levelA0,
    2000
  )
  p.check(
    'P16 Ctrl+滚轮（焦点在网页内）页签内容放大一档',
    zoomedIn &&
      Math.abs(zoomTabA.view.webContents.getZoomLevel() - levelA0 - 0.5) < 0.001,
    `before=${levelA0} after=${zoomTabA.view.webContents.getZoomLevel()}`
  )
  const otherLevelAfter = otherWc ? otherWc.getZoomLevel() : null
  p.check(
    'P16 缩放按页签隔离：其它页签与壳页面（标签栏）的缩放不变',
    (otherLevelBefore === null ||
      (otherLevelAfter !== null && Math.abs(otherLevelAfter - otherLevelBefore) < 0.001)) &&
      Math.abs(win.webContents.getZoomLevel() - shellLevelBefore) < 0.001,
    `otherBefore=${otherLevelBefore} otherAfter=${otherLevelAfter} shell=${win.webContents.getZoomLevel()}`
  )
  await sleep(80) // 让过去重窗口（30ms）
  wheelOn(zoomTabA.view.webContents, -1)
  const zoomedBack = await waitUntil(
    async () => Math.abs(zoomTabA.view.webContents.getZoomLevel() - levelA0) < 0.001,
    2000
  )
  p.check(
    'P16 Ctrl+滚轮反方向缩小回到原档位',
    zoomedBack,
    `now=${zoomTabA.view.webContents.getZoomLevel()}`
  )
  zoomTabA.view.webContents.setZoomLevel(levelA0) // 复原，避免影响后续断言
  // 壳页面 Ctrl+滚轮不应缩放标签栏（壳不挂 attachZoomShortcut；Electron 也不会自动缩放）。
  wheelOn(win.webContents, 1)
  await sleep(200)
  p.check(
    'P16 Ctrl+滚轮在标签栏上不缩放壳页面（缩放只作用于网页内容）',
    Math.abs(win.webContents.getZoomLevel() - shellLevelBefore) < 0.001,
    `shell=${win.webContents.getZoomLevel()}`
  )
  if (f5Shell) tabs.closeTab(f5Shell)
  await sleep(100)
  tabs.activate(opener)
  await sleep(100)
  p.check(
    'P16 收尾：页签数回到基线并回到 opener',
    tabs.count === f5BaseCount && tabs.active?.label === opener,
    `count=${tabs.count} active=${tabs.active?.label}`
  )

  // ---------- P14：下载页签自动关闭（对齐浏览器 target="_blank" 下载行为） ----------
  // 用户场景：站点里点一下 → 自动开新页签去下载；浏览器在下载开始后把那个空页签关掉、
  // 回到点击时的页面。判据成对：
  //   ① 只为下载而开的页签（从未提交文档）→ 自动关闭，且激活回到**打开者**；
  //   ② 已经加载过页面的页签跳转到同一附件 → **不关**（浏览器同样保留该页签）。
  // 探针模式下 index.ts 注入了固定落盘路径（不弹模态「另存为」），见 attachDownload 的 hooks。
  // ⚠️ 路径必须与 index.ts 的 `w2a-probe-${name}` 公式一致；先删掉上一轮的残留文件，
  //    否则「下载其实没跑」也会被旧文件满足（假绿）。
  const dlPath = join(app.getPath('temp'), 'w2a-probe-probe-dl.txt')
  try {
    rmSync(dlPath, { force: true })
  } catch {
    /* 删不掉就按「旧文件存在」处理：下面的内容断言仍以本次写入为准 */
  }
  const countBeforeDl = tabs.count
  await tabs.active!.view.webContents.executeJavaScript(
    `window.open('/dl.txt', '_blank'); true`,
    true
  )
  const dlTabClosed = await waitUntil(async () => tabs.count === countBeforeDl, 8000)
  p.check('P14 ① 只为下载而开的新页签下载后自动关闭，激活回到打开者',
    dlTabClosed && tabs.active?.label === opener,
    `count=${tabs.count}（期望 ${countBeforeDl}）active=${tabs.active?.label}（期望 ${opener}）`)
  const dlFileOk = await waitUntil(async () => {
    try {
      return readFileSync(dlPath, 'utf8').includes('probe-download')
    } catch {
      return false
    }
  }, 8000)
  p.check('P14 ① 关闭发起页签不影响下载本身（附件已完整落盘）', dlFileOk, `路径=${dlPath}`)

  // ② 反面对照：已提交过文档的页签跳转到附件，必须保留（不能把用户正在看的页签关掉）。
  const keep = await tabs.spawnTab(`${base}/tabs-a.html`)
  await sleep(400) // 等 did-navigate 把 committed 标记置上
  const countBeforeNav = tabs.count
  await tabs.active!.view.webContents.loadURL(`${base}/dl.txt`).catch(() => {
    /* 附件导航会被 Chromium 转成下载，loadURL 以 ERR_ABORTED 收尾，属预期 */
  })
  await sleep(1500)
  p.check('P14 ② 已加载页面的页签跳转到附件 → 不自动关闭',
    tabs.count === countBeforeNav &&
      !!keep &&
      tabs.listForIpc().some(([l]) => l === keep),
    `count=${tabs.count}（期望 ${countBeforeNav}）keep=${keep}`)
  if (keep) tabs.closeTab(keep)
  tabs.activate(opener)
  await sleep(100)

  // ---------- P15：window.open() 必须返回非 null，且隐藏窗口要活到下载结束 ----------
  // 站点常见写法：`var w = window.open(url); if (!w || w.closed) location.href = url`。
  //   · `deny` ⇒ `w` 为 null ⇒ 兜底；
  //   · 「建了就立刻销毁」⇒ `w.closed` 变 true ⇒ 同样兜底。
  // 两条都会造成同一次点击两次下载、两个「另存为」（用户报障）。故这里成对断言：
  //   ① 返回值非 null，且页面自己记录的兜底**未执行**；
  //   ② 下载进行中（探针 pickSavePath 刻意停 600ms）页面里 `w.closed === false`；
  //   ③ 下载仍只落盘一次、页签数回落（没有多出来的页签）。
  // ⚠️ 判据不依赖下载次数 / 取消计数这类间接信号 —— 那正是第一版「按 URL 判重」失败的原因。
  const fbPath = join(app.getPath('temp'), 'w2a-probe-probe-dl.txt')
  try {
    rmSync(fbPath, { force: true })
  } catch {
    /* 同 P14：删不掉就靠内容断言 */
  }
  const countBeforeFb = tabs.count
  const openRet2 = await tabs.active!.view.webContents.executeJavaScript(
    `(function () {
       window.__w2aProbeFallback = false;
       window.__w2aProbeClosed = 'pending';
       var w = window.open('/dl.txt', '_blank');
       if (!w) { window.__w2aProbeFallback = true; location.href = '/dl.txt'; }
       // 立刻取一次样本（此时 w.closed 必须是 false），再在 300ms 复采一次。
       // ⚠️ 不能只靠定时器：一旦下载结算后页签被关，定时器回调所在的上下文就没了，
       //    标志会永远停在 'pending' ⇒ 断言假红（本探针曾因此偶发 59/60）。
       window.__w2aProbeClosed = (w && w.closed === false) ? 'open' : 'closed';
       setTimeout(function () {
         window.__w2aProbeClosed = (w && w.closed === false) ? 'open' : 'closed';
       }, 300);
       return String(w);
     })()`,
    true
  )
  // 在「隐藏弹窗还活着」的时刻抓快照：它绑在新页签上，下载结算后页签一关它就被销毁，
  // 事后再查只能得到空数组（空集会让 every 假绿）。
  let popupSnap: { url: string; visible: boolean }[] = []
  const fbSettled = await waitUntil(async () => {
    const s = BrowserWindow.getAllWindows()
      .filter((w) => w !== win)
      .map((w) => ({ url: w.webContents.getURL(), visible: w.isVisible() }))
    if (s.length > 0) popupSnap = s
    if (tabs.count !== countBeforeFb) return false
    return (
      (await tabs.active!.view.webContents.executeJavaScript(
        'String(window.__w2aProbeClosed)',
        true
      )) === 'open'
    )
  }, 8000)
  const fallbackRan = await tabs.active!.view.webContents.executeJavaScript(
    'String(window.__w2aProbeFallback)',
    true
  )
  p.check('P15 window.open() 返回非 null，且下载进行中 w.closed 仍为 false（站点不走兜底 ⇒ 只弹一次另存为）',
    openRet2 !== 'null' && fbSettled && fallbackRan === 'false',
    `window.open=${openRet2}（期望非 null）兜底执行=${fallbackRan}（期望 false）` +
      `count=${tabs.count}（期望 ${countBeforeFb}）`)
  // 直接判根因（2026-11-15 真机「第二个另存为」）：那个隐藏弹窗**只当句柄**，不许导航、不许显示。
  // 一旦它真的打开了下载地址，就会自己发起一条下载，并在 Windows 上冒出一个以下载地址为标题的
  // 窗口、弹自己的「另存为」—— 那正是用户看到的第二个框。快照取自上面「它还活着」的时刻。
  p.check('P15 隐藏弹窗只当句柄：不导航（about:blank）、不显示（没有第二个窗口冒头）',
    popupSnap.length >= 1 && popupSnap.every((s) => s.url === 'about:blank' && !s.visible),
    JSON.stringify(popupSnap))
  const fbFileOk = await waitUntil(async () => {
    try {
      return readFileSync(fbPath, 'utf8').includes('probe-download')
    } catch {
      return false
    }
  }, 8000)
  p.check('P15 兜底未执行时下载仍完整落盘（一次点击 = 一次下载）', fbFileOk, `路径=${fbPath}`)
  tabs.activate(opener)
  await sleep(100)

  // ---------- 标签栏「设置」按钮（最小化左侧）→ 打开设置窗 ----------
  // 位置 + 链路成对断言。链路上「三处逐字一致」最容易断：shell.html 的
  // invoke("open_settings") ↔ shell-preload 的 ALLOWED 白名单 ↔ 主进程
  // ipcMain.handle('tabs:open_settings')；任一漏改，表象都是「按钮点了没反应」。
  const gearJson = (await win.webContents.executeJavaScript(
    `(() => {
       const mn = document.getElementById('min'), st = document.getElementById('settings');
       if (!mn || !st) return JSON.stringify({ found: false });
       const a = mn.getBoundingClientRect(), b = st.getBoundingClientRect();
       // ⚠️ 顺序判据必须用「几何次序」而不是 DOM 次序：先比横坐标谁在左。
       return JSON.stringify({ found: true, gearRight: +b.right.toFixed(1), minLeft: +a.left.toFixed(1) });
     })()`,
    true
  )) as string
  const gear = JSON.parse(gearJson) as { found: boolean; gearRight?: number; minLeft?: number }
  p.check(
    '标签栏有「设置」按钮，且在最小化左侧',
    gear.found && (gear.gearRight ?? 0) <= (gear.minLeft ?? 0) + 1,
    gearJson
  )
  await win.webContents.executeJavaScript(`document.getElementById('settings').click(); true`, true)
  // 判据同单窗口组：等到设置页**真的渲染出面板**，而不是「窗口对象存在」——后者在
  // URL 加载失败时也成立（假绿），且提前 close 会中止加载并留下 ERR_FAILED(-2) 噪声。
  const gearOpened = await waitUntil(async () => {
    const w = ctx.getSettingsWindow()
    if (!w) return false
    try {
      return (await w.webContents.executeJavaScript(
        '!!document.querySelector(".panel")',
        true
      )) as boolean
    } catch {
      return false
    }
  }, 6000)
  p.check(
    '点标签栏设置按钮 → 打开设置窗且页面已渲染（shell.html → 白名单垫片 → IPC → openSettingsWindow）',
    gearOpened,
    '6s 内未渲染（查白名单 / IPC 注册名 / 页面字面量三处是否一致）'
  )
  ctx.closeSettingsWindow()
  const gearClosed = await waitUntil(async () => !ctx.getSettingsWindow(), 4000)
  p.check('设置按钮链路收尾：设置窗可关闭', gearClosed, '4s 内未关闭')

  // ---------- 标签栏「最大化 / 还原」按钮（最小化与关闭之间） ----------
  // 成对判据：位置（夹在最小化与关闭之间）+ 行为（真的驱动原生窗口最大化 / 还原）
  // + 状态同步（壳页面图标/提示 + 内容视图随宿主客户区重排）。
  const maxGeomJson = (await win.webContents.executeJavaScript(
    `(() => {
       const mn = document.getElementById('min'), mx = document.getElementById('max'), cl = document.getElementById('closeHost');
       if (!mn || !mx || !cl) return JSON.stringify({ found: false });
       const a = mn.getBoundingClientRect(), b = mx.getBoundingClientRect(), c = cl.getBoundingClientRect();
       return JSON.stringify({
         found: true,
         minRight: +a.right.toFixed(1), maxLeft: +b.left.toFixed(1),
         maxRight: +b.right.toFixed(1), closeLeft: +c.left.toFixed(1),
         hasMaxIcon: !!mx.querySelector('.ico-max'), hasRestoreIcon: !!mx.querySelector('.ico-restore'),
       });
     })()`,
    true
  )) as string
  const maxGeom = JSON.parse(maxGeomJson) as {
    found: boolean
    minRight?: number
    maxLeft?: number
    maxRight?: number
    closeLeft?: number
    hasMaxIcon?: boolean
    hasRestoreIcon?: boolean
  }
  p.check(
    '标签栏有「最大化」按钮，位于最小化与关闭之间（且带两枚状态图标）',
    maxGeom.found &&
      (maxGeom.minRight ?? 0) <= (maxGeom.maxLeft ?? 0) + 1 &&
      (maxGeom.maxRight ?? 0) <= (maxGeom.closeLeft ?? 0) + 1 &&
      maxGeom.hasMaxIcon === true &&
      maxGeom.hasRestoreIcon === true,
    maxGeomJson
  )
  const maxBtnState = (): Promise<{ cls: boolean; tip: string }> =>
    win.webContents
      .executeJavaScript(
        `(() => { const b = document.getElementById('max'); return JSON.stringify({ cls: b.classList.contains('is-max'), tip: b.dataset.tip }); })()`,
        true
      )
      .then((s) => JSON.parse(s as string))
  const viewMatchesContent = (): boolean => {
    const b = contentBounds()
    const g = tabs.active?.view.getBounds()
    return !!g && g.x === b.x && g.y === b.y && g.width === b.width && g.height === b.height
  }
  await win.webContents.executeJavaScript(`document.getElementById('max').click(); true`, true)
  const maxOn = await waitUntil(async () => {
    if (!win.isMaximized()) return false
    const s = await maxBtnState()
    return s.cls === true && s.tip === '还原'
  }, 3000)
  p.check(
    '点最大化按钮 → 宿主窗口最大化，按钮切到「还原」态（图标/提示同步）',
    maxOn && win.isMaximized(),
    `isMaximized=${win.isMaximized()} 按钮=${JSON.stringify(await maxBtnState())}`
  )
  // 最大化态 Electron 的 getContentBounds() 与子视图可占高度在 Windows 上可能差 1px
  // （DIP 取整 / 子视图按父盒夹取），所以这里只判「确实按新内容区重排」：宽度精确、高度 ±1。
  const viewMaximizedFollowsContent = (): boolean => {
    const b = contentBounds()
    const g = tabs.active?.view.getBounds()
    return (
      !!g &&
      g.x === b.x &&
      g.y === b.y &&
      g.width === b.width &&
      Math.abs(g.height - b.height) <= 1
    )
  }
  const maxLayoutOk = await waitUntil(async () => viewMaximizedFollowsContent(), 2000)
  p.check('最大化后内容视图随宿主内容区重排（bounds 对齐）', maxLayoutOk,
    `view=${JSON.stringify(tabs.active?.view.getBounds())} 期望=${JSON.stringify(contentBounds())}`)
  await win.webContents.executeJavaScript(`document.getElementById('max').click(); true`, true)
  const maxOff = await waitUntil(async () => {
    if (win.isMaximized()) return false
    const s = await maxBtnState()
    return s.cls === false && s.tip === '最大化'
  }, 3000)
  p.check(
    '再点最大化按钮 → 宿主窗口还原，按钮切回「最大化」态',
    maxOff && !win.isMaximized(),
    `isMaximized=${win.isMaximized()} 按钮=${JSON.stringify(await maxBtnState())}`
  )
  const backLayoutOk = await waitUntil(async () => viewMatchesContent(), 2000)
  p.check('还原后内容视图与新内容区对齐', backLayoutOk,
    `view=${JSON.stringify(tabs.active?.view.getBounds())} 期望=${JSON.stringify(contentBounds())}`)

  // ---------- P11：特权命令 sender 校验（内容视图发 close_host 必须被拒） ----------
  // 生产内容视图（spawnTab）刻意不挂 preload，远程页面连 ipcRenderer 都碰不到；这里用
  // 探针专用 preload 把 IPC 通道硬塞给一个独立内容视图，模拟「未来误给内容视图加 preload」
  // 的最坏情形，验证 assertShell 的 sender.id 校验仍会拒绝它（且窗口不被误关）。
  const probePreload = join(__dirname, '..', 'renderer', 'tabs-probe-preload.js')
  const rogueView = new WebContentsView({
    webPreferences: {
      preload: probePreload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  })
  win.contentView.addChildView(rogueView)
  rogueView.setBounds(contentBounds())
  await rogueView.webContents.loadURL(`${base}/plain.html`).catch(() => {})
  await sleep(400) // 等 preload 注入 + 页面就绪
  const shellId = win.webContents.id
  const rogueId = rogueView.webContents.id
  p.check('P11 前提：内容视图 sender.id ≠ 壳 webContents.id（可区分）',
    rogueId !== shellId, `壳=${shellId} 内容=${rogueId}`)
  const rogueResult = (await rogueView.webContents.executeJavaScript(
    `window.__web2appProbeInvoke.invoke('tabs:close_host')` +
      `.then(() => 'OK').catch((e) => 'REJECTED:' + String(e && e.message))`,
    true
  )) as string
  const winStillAlive = !win.isDestroyed()
  p.check('P11 内容视图发特权命令 close_host 被拒（且窗口未误关）',
    rogueResult.startsWith('REJECTED') && winStillAlive,
    `结果=${rogueResult}；窗口存活=${winStillAlive}`)
  // 回收探针内容视图
  try { win.contentView.removeChildView(rogueView); rogueView.webContents.close() } catch { /* noop */ }

  // ---------- P12：层级语义（重复 addChildView 不增条目、抬到末尾） ----------
  const activeView = tabs.active?.view
  if (activeView) {
    const nBefore = children().length
    win.contentView.addChildView(activeView) // 重复 add 已存在视图
    const after = children()
    p.check('P12 重复 addChildView 不增条目', after.length === nBefore,
      `${nBefore} → ${after.length}`)
    p.check('P12 重复 add 后视图被抬到数组末尾（z-order 顶层）',
      after[after.length - 1] === activeView, '视图不在末尾')
  }

  // ---------- P8：熔断（连开至上限，第 N+1 次拒绝且 children 不增长） ----------
  // 用 about:blank 快速填充（不解析 target、不渲染），避免 32 个真实页拖慢探针。
  // 此时幸存页签 = [home, opener]；上限名额含首页（见 tabs.rs MAX_TABS 的注释）。
  const labels: string[] = [opener]
  while (tabs.count < MAX_TABS) {
    const l = await tabs.spawnTab('about:blank')
    if (l === null) break
    labels.push(l)
  }
  p.check('P8 连开至上限（32）', tabs.count === MAX_TABS, `count=${tabs.count}`)
  const countAtLimit = tabs.count
  const over = await tabs.spawnTab('about:blank')
  p.check('P8 第 N+1 次新建被拒绝（返回 null）', over === null, `over=${over}`)
  p.check('P8 超限后 children 不再增长', children().length === countAtLimit,
    `children=${children().length} count=${countAtLimit}`)

  // ---------- 清理：关掉所有【非首页】页签，首页是唯一幸存者 ----------
  // ⚠️ 首页关不掉 ⇒ 「关到最后一个 ⇒ 关宿主」在正常路径下不可达，本组不需要再刻意避开它。
  const rest = labels.slice(1) // 去掉第一个（opener），剩下的都是 P8 填充的
  for (const l of rest) tabs.closeTab(l)
  tabs.closeTab(opener)
  p.check('清理：非首页页签全部关闭后只剩首页（仍固定在首位、关闭仍被拒）',
    tabs.count === 1 && tabs.active?.label === home &&
      tabs.listForIpc()[0][0] === home && tabs.listForIpc()[0][3] === true &&
      tabs.closeTab(home) === false && !win.isDestroyed(),
    `count=${tabs.count} active=${tabs.active?.label} 窗口存活=${!win.isDestroyed()}`)
  p.check('清理：关闭到只剩一个页签（首页）', tabs.count === 1, `count=${tabs.count}`)

  // ---------- P13：账号密码保存 / 自动填充（页签模式，内容页走 tab-preload） ----------
  // 与单窗口第 18 节同一套真机手法（真实键入 + 真实点击）；这里只补「页签内容视图的
  // sender 闸门与 tab-preload 装配真的生效」这条模式差异 —— 单窗口全绿不代表页签全绿
  //（2026-11-16 的 extra 回归就是同一类漏挂）。
  const pwdFile = join(app.getPath('temp'), 'w2a-probe-store', CREDENTIALS_FILE)
  rmSync(pwdFile, { force: true })
  const readPwd = (): { origin: string; username: string }[] => {
    try {
      const doc = JSON.parse(readFileSync(pwdFile, 'utf8')) as {
        entries?: { origin: string; username: string }[]
      }
      return Array.isArray(doc.entries) ? doc.entries : []
    } catch {
      return []
    }
  }
  const pwc = tabs.active!.view.webContents
  await pwc.loadURL(`${base}/login-success.html`)
  await sleep(450)
  // ⚠️ 不在这里用 sendInputEvent 模拟键鼠：探针窗口是隐藏的，子 `WebContentsView` 收不到
  //    面向 DOM 的键盘 / 鼠标输入（Ctrl+W 能过是因为它在主进程 before-input-event 处理）。
  //    单窗口第 18 节已用「真实键入 + 真实点击」覆盖输入管线；这里要验的是**页签侧装配**
  //    （tab-preload 是否装上、sender 闸门是否认页签视图），用
  //    `executeJavaScript(code, userGesture=true)` + `requestSubmit()` 拿到的 submit
  //    同样满足 `isTrusted` + 用户激活（首节反向用例已实测这一行为）。
  await pwc.executeJavaScript(
    `(() => { const u = document.getElementById('u'), pw = document.getElementById('p');
       u.value = 'probeuser'; pw.value = 'probepass123';
       document.getElementById('form').requestSubmit(); return true; })()`,
    true
  )
  const tabNavigated = await waitUntil(async () => {
    const href = (await pwc.executeJavaScript('location.href', true)) as string
    return href.includes('/login-ok.html')
  }, 4000)
  p.check('P13 前提：页签内提交后跳到成功页', tabNavigated, '4s 内未跳转')
  // 暂存 → 成功页确认（complete + 1.2s 检测）后才落盘。
  const pwdSaved = await waitUntil(
    async () => readPwd().length === 1 && readPwd()[0].username === 'probeuser',
    6000
  )
  p.check('P13 页签模式：确认登录成功后才保存 1 条凭据', pwdSaved, JSON.stringify(readPwd()))
  p.check(
    'P13 页签模式：凭据 origin = 夹具站点',
    readPwd()[0]?.origin === normalizeOrigin(base),
    `origin=${readPwd()[0]?.origin ?? '(无)'}`
  )
  await pwc.loadURL(`${base}/login.html`)
  const pwdFilled = await waitUntil(async () => {
    const v = (await pwc.executeJavaScript(
      `(() => { const u = document.getElementById('u'), pw = document.getElementById('p');
         return JSON.stringify({ u: u.value, p: pw.value }); })()`,
      true
    )) as string
    return v.includes('"u":"probeuser"') && v.includes('"p":"probepass123"')
  }, 4000)
  p.check('P13 页签模式：重新打开页面自动填充', pwdFilled, '4s 内未填充')
  const pwdBubble = await waitUntil(async () => {
    const t = (await pwc.executeJavaScript(
      `(() => { const el = document.getElementById('__web2app_pwd_bubble__');
         return el ? el.textContent : ''; })()`,
      true
    )) as string
    return t.includes('密码已自动填充')
  }, 3000)
  p.check('P13 页签模式：自动填充后提示「密码已自动填充」', pwdBubble, '3s 内未见提示气泡')
  // URL 变化即时填充（pushState 不派发事件）：清空后换路由，3s 内应自动重填。
  await pwc.executeJavaScript(
    `(() => { const u = document.getElementById('u'), pw = document.getElementById('p');
       u.value = ''; pw.value = '';
       history.pushState({}, '', '/login.html?after-logout=1'); return true; })()`,
    false
  )
  const pwdRefilled = await waitUntil(async () => {
    const v = (await pwc.executeJavaScript(
      `(() => { const u = document.getElementById('u'), pw = document.getElementById('p');
         return JSON.stringify({ u: u.value, p: pw.value }); })()`,
      true
    )) as string
    return v.includes('"u":"probeuser"') && v.includes('"p":"probepass123"')
  }, 3000)
  p.check('P13 页签模式：URL 变化后直接自动填充', pwdRefilled, '3s 内未重填')
  // 表单后插入（不点击、URL 不变）—— 锁住 tab-preload 的 DOM 观察器同样有效。
  await pwc.loadURL(`${base}/login-late.html`)
  const pwdLate = await waitUntil(async () => {
    const v = (await pwc.executeJavaScript(
      `(() => { const u = document.getElementById('u'), pw = document.getElementById('p');
         return (u && pw) ? JSON.stringify({ u: u.value, p: pw.value }) : ''; })()`,
      true
    )) as string
    return v.includes('"u":"probeuser"') && v.includes('"p":"probepass123"')
  }, 4000)
  p.check('P13 页签模式：表单后插入不点击也自动填充', pwdLate, '4s 内未填充')
  // P13 开关：关闭「保存网页登录账号密码」→ 页签模式登录成功也不落盘
  ctx.saveSettings({ ...ctx.getSettings(), password_save_enabled: false })
  rmSync(pwdFile, { force: true })
  await pwc.loadURL(`${base}/login-success.html`)
  await sleep(450)
  await pwc.executeJavaScript(
    `(() => { const u = document.getElementById('u'), pw = document.getElementById('p');
       u.value = 'probeuser'; pw.value = 'probepass123';
       document.getElementById('form').requestSubmit(); return true; })()`,
    true
  )
  await waitUntil(async () => {
    const href = (await pwc.executeJavaScript('location.href', true)) as string
    return href.includes('/login-ok.html')
  }, 4000)
  await sleep(2500)
  p.check(
    'P13 关闭密码保存后：页签模式登录成功也不落盘',
    readPwd().length === 0,
    `entries=${JSON.stringify(readPwd())}`
  )
  ctx.saveSettings({ ...ctx.getSettings(), password_save_enabled: true })
  rmSync(pwdFile, { force: true })

  // ---------- P13b：页签内容页也注入了页内查找条（Ctrl+F） ----------
  // 页签内容页不挂 preload.ts，走独立的 `w2a:tab-findbar` 通道 + tab-preload 执行；
  // 这条断言钉住「页签模式下 Ctrl+F 并非静默失效」。
  const tabFind = JSON.parse(
    (await pwc.executeJavaScript(
      `(() => {
        const marker = document.createElement('span');
        marker.id = '__w2a_find_probe__';
        marker.textContent = 'w2aFindProbeToken';
        document.body.appendChild(marker);
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true }));
        const host = document.getElementById('__web2app_findbar__');
        const countEl = host && host.shadowRoot && host.shadowRoot.querySelector('.w2f-count');
        window.__web2appFind.search('w2aFindProbeToken');
        const countText = countEl ? countEl.textContent : null;
        const highlighted = !!(window.CSS && CSS.highlights && CSS.highlights.get('web2app-find-current'));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        const closed = !document.getElementById('__web2app_findbar__');
        marker.remove();
        return JSON.stringify({
          installed: window.__web2appFindInstalled === true,
          host: !!host, count: countText, highlighted, closed,
        });
      })()`,
      true
    )) as string
  ) as { installed: boolean; host: boolean; count: string | null; highlighted: boolean; closed: boolean }
  p.check(
    'P13b 页签内容页查找条：Ctrl+F 打开、搜索 1/1、高亮生效、Esc 关闭',
    tabFind.installed && tabFind.host && tabFind.count === '1/1' &&
      tabFind.highlighted && tabFind.closed,
    JSON.stringify(tabFind)
  )

  // ---------- P13c：页签内容页的 iframe 内文本也要能搜到 ----------
  // tab-preload 经 WebContentsView 的 nodeIntegrationInSubFrames 进入子框架，只注入
  // findbar worker，顶层控制器 postMessage 协调；断言计数 1/1 且高亮落在 iframe document。
  await pwc.executeJavaScript(
    `(() => {
       const f = document.createElement('iframe');
       f.id = '__w2a_tab_find_frame__';
       f.srcdoc = '<!doctype html><html><body><p>w2aTabFrameToken</p></body></html>';
       document.body.appendChild(f);
       return true;
     })()`,
    true
  )
  const tabFrameReady = await waitUntil(async () => {
    try {
      return Boolean(await pwc.executeJavaScript(
        `(() => { const f = document.getElementById('__w2a_tab_find_frame__');
           return !!(f && f.contentWindow && f.contentWindow.__web2appFindFrameInstalled === true &&
                     f.contentDocument && f.contentDocument.body); })()`,
        true
      ))
    } catch {
      return false
    }
  }, 4000)
  p.check('P13c 前提：页签内容页的 iframe 子框架已拿到查找条 worker', tabFrameReady, '4s 内未就绪')
  await pwc.executeJavaScript("window.__web2appFind.search('w2aTabFrameToken'); true", true)
  let tabFrameFound = { count: null as string | null, inChild: false }
  await waitUntil(async () => {
    try {
      const raw = (await pwc.executeJavaScript(
        `(() => {
           const f = document.getElementById('__w2a_tab_find_frame__');
           const host = document.getElementById('__web2app_findbar__');
           const countEl = host && host.shadowRoot && host.shadowRoot.querySelector('.w2f-count');
           const hl = f && f.contentWindow && f.contentWindow.CSS && f.contentWindow.CSS.highlights
             ? f.contentWindow.CSS.highlights.get('web2app-find-current') : null;
           return JSON.stringify({ count: countEl ? countEl.textContent : null, inChild: !!(hl && hl.size > 0) });
         })()`,
        true
      )) as string
      tabFrameFound = JSON.parse(raw) as { count: string | null; inChild: boolean }
      return tabFrameFound.count === '1/1' && tabFrameFound.inChild
    } catch {
      return false
    }
  }, 3000)
  p.check(
    'P13c 页签内容页：iframe 内文本可被搜到（计数 1/1，高亮在子框架）',
    tabFrameFound.count === '1/1' && tabFrameFound.inChild,
    JSON.stringify(tabFrameFound)
  )
  await pwc.executeJavaScript(
    `(() => {
       window.__web2appFind.close();
       const f = document.getElementById('__w2a_tab_find_frame__');
       if (f) f.remove();
       return true;
     })()`,
    true
  )

  // ---------- P13d：真实站点常见的 iframe 形态（shadow DOM / about:blank / 晚加载） ----------
  // 共用 findbar.js 的三种增强：开放 shadow root 内的 iframe 可被发现、shadow root 里的
  // 文本可被搜到、worker 就绪时发 hello 让顶层补发当前查询；about:blank 帧靠主进程补注入。
  const findCount = async (): Promise<string | null> => {
    const raw = (await pwc.executeJavaScript(
      `(() => { const h = document.getElementById('__web2app_findbar__');
         const c = h && h.shadowRoot && h.shadowRoot.querySelector('.w2f-count');
         return c ? c.textContent : null; })()`,
      true
    )) as string | null
    return raw
  }

  // ① iframe 在顶层页面的**开放 shadow root** 里（Web Components 常见；querySelectorAll 看不见）
  await pwc.executeJavaScript(
    `(() => {
       const host = document.createElement('div');
       host.id = '__w2a_find_shadow_host__';
       document.body.appendChild(host);
       const sr = host.attachShadow({ mode: 'open' });
       const f = document.createElement('iframe');
       f.id = '__w2a_find_shadow_frame__';
       f.srcdoc = '<!doctype html><html><body><p>w2aShadowFrameToken</p></body></html>';
       sr.appendChild(f);
       window.__w2aShadowFrame = f;
       return true;
     })()`,
    true
  )
  const shadowFrameReady = await waitUntil(async () => {
    try {
      return Boolean(await pwc.executeJavaScript(
        `(() => { const f = window.__w2aShadowFrame;
           return !!(f && f.contentWindow && f.contentWindow.__web2appFindFrameInstalled === true &&
                     f.contentDocument && f.contentDocument.body &&
                     f.contentDocument.body.textContent.indexOf('w2aShadowFrameToken') >= 0); })()`,
        true
      ))
    } catch {
      return false
    }
  }, 4000)
  p.check('P13d 前提：shadow DOM 内的 iframe 已拿到查找条 worker', shadowFrameReady, '4s 内未就绪')
  await pwc.executeJavaScript("window.__web2appFind.search('w2aShadowFrameToken'); true", true)
  let shadowFrameFound = { count: null as string | null, inChild: false }
  await waitUntil(async () => {
    try {
      const raw = (await pwc.executeJavaScript(
        `(() => {
           const f = window.__w2aShadowFrame;
           const hl = f && f.contentWindow && f.contentWindow.CSS && f.contentWindow.CSS.highlights
             ? f.contentWindow.CSS.highlights.get('web2app-find-current') : null;
           return JSON.stringify({ count: (() => { const h = document.getElementById('__web2app_findbar__');
             const c = h && h.shadowRoot && h.shadowRoot.querySelector('.w2f-count');
             return c ? c.textContent : null; })(), inChild: !!(hl && hl.size > 0) });
         })()`,
        true
      )) as string
      shadowFrameFound = JSON.parse(raw) as { count: string | null; inChild: boolean }
      return shadowFrameFound.count === '1/1' && shadowFrameFound.inChild
    } catch {
      return false
    }
  }, 3000)
  p.check(
    'P13d shadow DOM 内的 iframe：文本可被搜到（计数 1/1，高亮在子框架）',
    shadowFrameFound.count === '1/1' && shadowFrameFound.inChild,
    JSON.stringify(shadowFrameFound)
  )

  // ② 文字在 iframe 自己的开放 shadow root 里（Lit 等组件把正文渲染进 shadow DOM）
  await pwc.executeJavaScript(
    `(() => {
       const f = document.createElement('iframe');
       f.id = '__w2a_find_shadowtext_frame__';
       f.srcdoc = '<!doctype html><html><body><div id="h"></div><script>' +
         'document.getElementById("h").attachShadow({mode:"open"}).innerHTML="<p>w2aShadowTextToken</p>"' +
         '</script></body></html>';
       document.body.appendChild(f);
       return true;
     })()`,
    true
  )
  const shadowTextReady = await waitUntil(async () => {
    try {
      return Boolean(await pwc.executeJavaScript(
        `(() => { const f = document.getElementById('__w2a_find_shadowtext_frame__');
           const h = f && f.contentDocument && f.contentDocument.getElementById('h');
           return !!(f && f.contentWindow && f.contentWindow.__web2appFindFrameInstalled === true &&
                     h && h.shadowRoot && h.shadowRoot.textContent.indexOf('w2aShadowTextToken') >= 0); })()`,
        true
      ))
    } catch {
      return false
    }
  }, 4000)
  p.check('P13d 前提：iframe 内 shadow root 已渲染文本', shadowTextReady, '4s 内未就绪')
  await pwc.executeJavaScript("window.__web2appFind.search('w2aShadowTextToken'); true", true)
  const shadowTextCount = await waitUntil(async () => {
    try {
      return (await findCount()) === '1/1'
    } catch {
      return false
    }
  }, 3000)
  p.check(
    'P13d iframe 内 shadow root 的文本可被搜到（计数 1/1）',
    shadowTextCount,
    `count=${await findCount()}`
  )

  // ③ about:blank + document.write 的 iframe：Electron preload 不进这种帧；主进程在
  //    子框架加载完成 / 真实 Ctrl+F（before-input-event）时补注入，worker 按 document 判重。
  await pwc.executeJavaScript(
    `(() => {
       const f = document.createElement('iframe');
       f.id = '__w2a_find_blank_frame__';
       document.body.appendChild(f);
       setTimeout(() => {
         f.contentDocument.open();
         f.contentDocument.write('<!doctype html><html><body><p>w2aBlankFrameToken</p></body></html>');
         f.contentDocument.close();
       }, 80);
       return true;
     })()`,
    true
  )
  await sleep(350)
  pwc.sendInputEvent({ type: 'keyDown', keyCode: 'f', modifiers: ['control'] })
  pwc.sendInputEvent({ type: 'keyUp', keyCode: 'f', modifiers: ['control'] })
  await sleep(200)
  await pwc.executeJavaScript("window.__web2appFind.search('w2aBlankFrameToken'); true", true)
  let blankFrameFound = { count: null as string | null, inChild: false }
  await waitUntil(async () => {
    try {
      const raw = (await pwc.executeJavaScript(
        `(() => {
           const f = document.getElementById('__w2a_find_blank_frame__');
           const hl = f && f.contentWindow && f.contentWindow.CSS && f.contentWindow.CSS.highlights
             ? f.contentWindow.CSS.highlights.get('web2app-find-current') : null;
           return JSON.stringify({ count: (() => { const h = document.getElementById('__web2app_findbar__');
             const c = h && h.shadowRoot && h.shadowRoot.querySelector('.w2f-count');
             return c ? c.textContent : null; })(), inChild: !!(hl && hl.size > 0) });
         })()`,
        true
      )) as string
      blankFrameFound = JSON.parse(raw) as { count: string | null; inChild: boolean }
      return blankFrameFound.count === '1/1' && blankFrameFound.inChild
    } catch {
      return false
    }
  }, 3000)
  p.check(
    'P13d about:blank iframe（document.write）：主进程补注入后文本可被搜到（计数 1/1）',
    blankFrameFound.count === '1/1' && blankFrameFound.inChild,
    JSON.stringify(blankFrameFound)
  )

  // ④ 先搜索、后加载的 iframe：worker 就绪发 hello，顶层把当前查询补发过去（无需重输）
  await pwc.executeJavaScript("window.__web2appFind.search('w2aLateFrameToken'); true", true)
  await sleep(300) // 让「无结果」落定，模拟用户已搜过一次
  await pwc.executeJavaScript(
    `(() => {
       const f = document.createElement('iframe');
       f.id = '__w2a_find_late_frame__';
       f.srcdoc = '<!doctype html><html><body><p>w2aLateFrameToken</p></body></html>';
       document.body.appendChild(f);
       return true;
     })()`,
    true
  )
  const lateFrameCount = await waitUntil(async () => {
    try {
      return (await findCount()) === '1/1'
    } catch {
      return false
    }
  }, 4000)
  p.check(
    'P13d 晚加载的 iframe：worker 就绪后自动补发当前查询（计数从无结果变为 1/1）',
    lateFrameCount,
    `count=${await findCount()}`
  )
  await pwc.executeJavaScript(
    `(() => {
       window.__web2appFind.close();
       for (const id of ['__w2a_find_shadow_host__', '__w2a_find_shadowtext_frame__',
                         '__w2a_find_blank_frame__', '__w2a_find_late_frame__']) {
         const el = document.getElementById(id);
         if (el) el.remove();
       }
       window.__w2aShadowFrame = null;
       return true;
     })()`,
    true
  )

  // ---------- P17：Ctrl+Tab 切换页签 + 拖出页签成独立窗口（首页不可拖） ----------
  // 双壳同名契约：shell.html 的 invoke("cycle_tab" / "detach_tab")；Electron 真实按键
  // 走 before-input-event（内容视图 + 壳页面两条焦点路径），合成 keydown 直达 shell.html。
  const p17Base = tabs.count
  const p17a = await tabs.spawnTab(`${base}/plain.html`)
  const p17b = await tabs.spawnTab(`${base}/tabs-b.html`)
  p.check(
    'P17 前提：两个临时页签创建成功（a 在前、b 在后且激活 b）',
    !!p17a && !!p17b && tabs.count === p17Base + 2 && tabs.active?.label === p17b,
    `a=${p17a} b=${p17b} count=${tabs.count} active=${tabs.active?.label}`
  )
  const ctrlTab = (wc: Electron.WebContents, shift = false) =>
    wc.sendInputEvent({
      type: 'keyDown',
      keyCode: 'Tab',
      modifiers: shift ? ['control', 'shift'] : ['control'],
    })
  // ① 焦点在网页里（内容视图 before-input-event 通路）
  tabs.activate(p17a!)
  tabs.active!.view.webContents.focus()
  ctrlTab(tabs.active!.view.webContents)
  const cycleNext = await waitUntil(async () => tabs.active?.label === p17b, 2000)
  p.check(
    'P17 Ctrl+Tab（焦点在网页内）切到下一个页签',
    cycleNext && tabs.active?.label === p17b,
    `active=${tabs.active?.label}`
  )
  ctrlTab(tabs.active!.view.webContents, true)
  const cyclePrev = await waitUntil(async () => tabs.active?.label === p17a, 2000)
  p.check(
    'P17 Ctrl+Shift+Tab（焦点在网页内）切回上一个页签',
    cyclePrev && tabs.active?.label === p17a,
    `active=${tabs.active?.label}`
  )
  // ② 焦点在标签栏（壳页面 before-input-event 通路）
  win.webContents.focus()
  ctrlTab(win.webContents)
  const cycleShell = await waitUntil(async () => tabs.active?.label === p17b, 2000)
  p.check(
    'P17 Ctrl+Tab（焦点在标签栏）同样切到下一个页签',
    cycleShell && tabs.active?.label === p17b,
    `active=${tabs.active?.label}`
  )
  // ③ 壳页面自己的 keydown（双壳共用 shell.html 的 invoke("cycle_tab") 通路）：
  //    从 b 按 next 应回绕到列表首位（首页），再按 prev 回到 b。
  await sleep(250)
  await win.webContents.executeJavaScript(
    `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true, bubbles: true })); true`,
    true
  )
  const wrapped = await waitUntil(async () => tabs.active?.label === home, 2000)
  p.check(
    'P17 壳页面 keydown（Ctrl+Tab）经 invoke("cycle_tab") 切换且首尾循环（末位→首位）',
    wrapped && tabs.active?.label === home,
    `active=${tabs.active?.label} 期望=${home}`
  )
  await sleep(100)
  await win.webContents.executeJavaScript(
    `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true, shiftKey: true, bubbles: true })); true`,
    true
  )
  const wrappedBack = await waitUntil(async () => tabs.active?.label === p17b, 2000)
  p.check(
    'P17 壳页面 keydown（Ctrl+Shift+Tab）反向切换（首位→末位）',
    wrappedBack && tabs.active?.label === p17b,
    `active=${tabs.active?.label} 期望=${p17b}`
  )
  // ④ 首页不允许拖出：后端 detachTab 拒绝，集合与激活态都不动。
  const homeDetach = tabs.detachTab(home)
  p.check(
    'P17 首页页签拒绝拖出（detachTab 返回 false，集合 / 激活不变）',
    homeDetach === false && tabs.count === p17Base + 2 && tabs.active?.label === p17b,
    `ret=${homeDetach} count=${tabs.count} active=${tabs.active?.label}`
  )
  // ④b 共享前端真实拖拽手势（壳页面内合成 PointerEvent，走 shell-preload 的 invoke("detach_tab")）：
  //     验证幽灵跟随（.tab-ghost）→ 移出标签栏进入 .detach / 提示 → 松手后幽灵收起、新窗出现、页签移除。
  //     setPointerCapture 对合成指针会抛 NotFoundError（代码已 catch）—— 断言的是 DOM 状态与 IPC 结果。
  const p17g = await tabs.spawnTab(`${base}/plain.html`)
  await sleep(150)
  const winIdsBeforeGesture = new Set(BrowserWindow.getAllWindows().map((w) => w.id))
  const dragRes = await win.webContents.executeJavaScript(
    `(() => {
      const tab = document.querySelector('.tab[data-label=' + JSON.stringify(${JSON.stringify(p17g)}) + ']');
      if (!tab) return { err: 'no-tab' };
      const r = tab.getBoundingClientRect();
      const x0 = r.left + r.width / 2;
      const y0 = r.bottom - 6;
      const mk = (type, x, y) => new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 77, pointerType: 'mouse',
        isPrimary: true, button: type === 'pointermove' ? -1 : 0,
        buttons: type === 'pointerup' ? 0 : 1,
        clientX: x, clientY: y, screenX: x + 200, screenY: y + 120,
      });
      tab.dispatchEvent(mk('pointerdown', x0, y0));
      window.dispatchEvent(mk('pointermove', x0 + 12, y0));
      const ghost = document.querySelector('.tab-ghost');
      const dragging = tab.classList.contains('dragging');
      window.dispatchEvent(mk('pointermove', x0 + 12, r.bottom + 40));
      const ghostDetach = !!(ghost && ghost.classList.contains('detach'));
      const hint = document.querySelector('.detach-hint.on');
      const hintText = hint ? hint.textContent : '';
      window.dispatchEvent(mk('pointerup', x0 + 12, r.bottom + 40));
      return {
        ghost: !!ghost, dragging, ghostDetach, hintText,
        ghostAfter: !!document.querySelector('.tab-ghost'),
      };
    })()`,
    true
  )
  p.check(
    'P17 前端拖拽：幽灵跟随（.tab-ghost）+ 离开标签栏进入拖出态并提示 + 松手后幽灵收起',
    !!dragRes &&
      dragRes.ghost === true &&
      dragRes.dragging === true &&
      dragRes.ghostDetach === true &&
      dragRes.hintText === '松手创建独立窗口' &&
      dragRes.ghostAfter === false,
    JSON.stringify(dragRes)
  )
  const gestureHolder: { win: Electron.BrowserWindow | null } = { win: null }
  const gestureDone = await waitUntil(async () => {
    const fresh = BrowserWindow.getAllWindows().find((w) => !winIdsBeforeGesture.has(w.id))
    if (fresh) gestureHolder.win = fresh
    return !!fresh && tabs.count === p17Base + 2 && tabs.active?.label !== p17g
  }, 5000)
  p.check(
    'P17 前端拖拽松手：新独立窗口出现、页签从列表移除、激活不留在已拖出的页签上',
    gestureDone && !!gestureHolder.win && tabs.active?.label !== p17g,
    `done=${gestureDone} win=${!!gestureHolder.win} count=${tabs.count} active=${tabs.active?.label}`
  )
  try {
    gestureHolder.win?.destroy()
  } catch {
    /* ignore */
  }
  await sleep(150)

  // ⑤ 非首页页签拖出 → 新独立窗口出现、页签从列表移除、激活落到相邻页签。
  tabs.activate(p17a!)
  await sleep(100)
  const winIdsBefore = new Set(BrowserWindow.getAllWindows().map((w) => w.id))
  const detachOk = tabs.detachTab(p17a!, 200, 160)
  const dw = BrowserWindow.getAllWindows().find((w) => !winIdsBefore.has(w.id)) ?? null
  p.check(
    'P17 拖出非首页页签：detachTab 返回 true、旧页签移除、激活落到相邻页签',
    detachOk && tabs.count === p17Base + 1 && tabs.active?.label === p17b && !!dw,
    `ret=${detachOk} count=${tabs.count} active=${tabs.active?.label} 新窗=${!!dw}`
  )
  // 新窗口必须真的加载了该页签的 URL，且单窗口 preload 的桥（window.web2app）可用
  // —— 证明独立窗口被 bootstrap 信任（isDetachedHost），自绘标题栏按钮不会全哑。
  const detachedLoaded = dw
    ? await waitUntil(async () => {
        try {
          const url = dw.webContents.getURL()
          if (!url.startsWith(base)) return false
          const bridge = await dw.webContents.executeJavaScript('typeof window.web2app', true)
          return bridge === 'object'
        } catch {
          return false
        }
      }, 5000)
    : false
  p.check(
    'P17 独立窗口加载被拖出的页面且注入桥可用（window.web2app 就绪）',
    detachedLoaded,
    dw ? `url=${dw.webContents.getURL()}` : '未找到新窗口'
  )
  // 收尾：关掉独立窗口与剩余临时页签，页签数回到基线。
  try {
    dw?.destroy()
  } catch {
    /* ignore */
  }
  await sleep(200)
  if (p17b) tabs.closeTab(p17b)
  await sleep(100)
  p.check(
    'P17 收尾：独立窗口关闭、临时页签清理、页签数回到基线',
    tabs.count === p17Base,
    `count=${tabs.count} 基线=${p17Base}`
  )

  // ---------- 汇总 ----------
  const failed = p.results.filter((r) => !r.ok)
  console.log('\n[probe] ===== 多页签断言组 =====')
  for (const r of p.results) {
    console.log(`[probe] ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : '  ← ' + r.detail}`)
  }
  console.log(`[probe] ===== ${p.results.length - failed.length}/${p.results.length} 通过 =====\n`)
  return failed.length === 0
}
