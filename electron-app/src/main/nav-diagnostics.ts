/**
 * 导航 / 外部协议诊断挂载（**仅 DEBUG**，2026-12-25）。
 *
 * 背景：ERP 打印插件 WebClientPrint 6 的 `getPrinters()` 并不走 XHR / WebSocket，而是
 * 动态造一个 `<a href="webclientprintvi:-getPrinters:https://…/WebClientPrintAPI.ashx?sid=…">`
 * 再 `initEvent('click')` 合成点击，由 Chromium 把自定义协议交给 Windows 拉起 `wcpp.exe`。
 * 这条导航：
 *   · 不经过 `window.open` ⇒ 壳的 `setWindowOpenHandler` 日志（「拦截到新窗口请求」）里不会有；
 *   · 壳没有 `will-navigate` 钩子 ⇒ `startup.log` 里一个字都不会有；
 *   · Chromium 对外部协议的拒绝（如 "Failed to launch 'webclientprintvi:…' because a user
 *     gesture is required"）只打在渲染进程控制台 ⇒ 主进程同样看不到。
 * 结果就是「浏览器能打印、壳里列表为空」时，debug 日志也拿不出任何现场证据。
 *
 * 本模块只**记录**、不改变任何导航行为（是否改成显式 `shell.openExternal` 另行决策）：
 *   · `will-frame-navigate` 且目标是非本壳 scheme ⇒ 记一行「外部协议请求」；
 *   · `console-message` 的 warning / error（以及任何提到外部协议 / 打印插件的消息）⇒ 记一行
 *     「页面控制台」，用来抓 Chromium 的拒绝原因；
 *   · 页面 / 子框架提交、标题、以及 PDF / DynamaticExport 文档响应（`attachResponseDiagnostics`，
 *     会话级）⇒ 用来判断打印预览页签**到底有没有拿到 PDF、拿到多少字节、标题是否变成文件名**
 *     （2026-12-25 第二轮：修掉 PDF 查看器 `crypto.randomUUID` 崩溃后故障机日志不再报错，
 *     但用户看到仍空白，需区分「响应空 / 查看器没渲染 / 根本没拿到文档」）。
 *
 * 只在 `DEBUG` 时由调用方挂载（单窗口 / 拖出窗口走 `index.ts::wireCommonWindow`，
 * 页签内容视图走 `tab-spawn.ts`）—— 默认 `debug=false` 时一个监听器都不加。
 */
import type { Session, WebContents } from 'electron'

import { externalSchemeOf } from './nav-text'

/** 页面控制台里值得无条件记录的关键字（哪怕 level 只是 info / debug）。 */
const HINT_RE = /webclientprint|external protocol|Failed to launch|Not allowed to launch/i

/**
 * 压缩 URL 以便落日志：去掉长 token（DynamaticExport 的 FilePath 有 600+ 字符），
 * 只保留 origin + pathname + 关键查询参数（MappingName / 文件名）。
 */
export function briefUrl(raw: string): string {
  const cut = (s: string, n: number): string => (s.length > n ? s.slice(0, n) + '…' : s)
  try {
    const u = new URL(raw)
    // 非 http(s)（chrome-extension:// 的 origin 是 "null"、data: 等）没有可压缩的查询 token，原样保留
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return cut(raw, 160)
    const keep = ['MappingName', 'PrintKey', 'sid', 'printName']
    const parts: string[] = []
    for (const k of keep) {
      const v = u.searchParams.get(k)
      if (v) parts.push(`${k}=${cut(v, 60)}`)
    }
    const q = parts.length ? `?${parts.join('&')}` : ''
    return cut(`${u.origin}${u.pathname}${q}`, 220)
  } catch {
    return cut(raw, 160)
  }
}

function headerOf(headers: Record<string, string[]> | undefined, name: string): string {
  if (!headers) return ''
  const want = name.toLowerCase()
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === want) {
      const v = headers[k]
      return Array.isArray(v) && v.length > 0 ? String(v[0]) : ''
    }
  }
  return ''
}

export function attachNavDiagnostics(wc: WebContents, tag: string): void {
  // 外部协议请求：主框架（锚点合成点击）与子框架（iframe src）都会触发本事件
  wc.on('will-frame-navigate', (details) => {
    const scheme = externalSchemeOf(details.url)
    if (!scheme) return
    console.warn(
      `[web2app] 外部协议请求（${tag}${details.isMainFrame ? '主框架' : '子框架'}）：${scheme} ${details.url}`
    )
  })

  // 主框架提交：httpResponseCode 直接说明服务端有没有正常回文档（0 = 非 http 或复用进程）
  wc.on('did-navigate', (_e, url, httpResponseCode) => {
    console.warn(`[web2app] 页面提交（${tag}）：status=${httpResponseCode} ${briefUrl(url)}`)
  })

  // 子框架提交：PDF 查看器会在子框架里加载 chrome-extension://mhjfb…/index.html 与 PDF 本体
  wc.on('did-frame-navigate', (_e, url, httpResponseCode, _text, isMainFrame) => {
    if (isMainFrame) return
    let scheme = ''
    try {
      scheme = new URL(url).protocol
    } catch {
      /* 非法 URL：按普通处理 */
    }
    // 只记非 http(s)（PDF 查看器扩展帧）与 PDF 本体帧，避免站点 iframe 刷屏
    const isPdfViewer = scheme === 'chrome-extension:'
    if (!isPdfViewer && !/\.pdf($|\?)/i.test(url) && !/DynamaticExport/i.test(url)) return
    console.warn(`[web2app] 子框架提交（${tag}）：status=${httpResponseCode} ${briefUrl(url)}`)
  })

  // 标题：PDF 查看器加载成功通常会把标题设为文件名（如 SO002-261225-002.pdf）
  wc.on('page-title-updated', (_e, title) => {
    console.warn(`[web2app] 页面标题（${tag}）：${title}`)
  })

  // 渲染进程控制台：Electron 45 起首参即带 level / message / sourceId / lineNumber 的事件对象
  wc.on('console-message', (details) => {
    const noteworthy =
      details.level === 'warning' || details.level === 'error' || HINT_RE.test(details.message)
    if (!noteworthy) return
    console.warn(
      `[web2app] 页面控制台[${details.level}]（${tag}）：${details.message}（${details.sourceId}:${details.lineNumber}）`
    )
  })
}

/**
 * 会话级响应诊断（仅 DEBUG，主进程 ready 后挂一次）：只记 PDF / 动态导出文档的响应头。
 * 页签 wc 与隐藏弹窗 wc 的请求都会经过这里，`webContentsId` 可区分是谁发的；
 * `len` 为服务端声明的 Content-Length（没有则 `?`），空响应通常表现为 len=0 或 404/500。
 */
export function attachResponseDiagnostics(ses: Session): void {
  ses.webRequest.onHeadersReceived((details, callback) => {
    try {
      const ct = headerOf(details.responseHeaders, 'content-type')
      const isDoc = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame'
      const isPdfish =
        /pdf/i.test(ct) || /DynamaticExport/i.test(details.url) || /MappingName=[^&]*\.pdf/i.test(details.url)
      if (isDoc && isPdfish) {
        const len = headerOf(details.responseHeaders, 'content-length') || '?'
        const disp = headerOf(details.responseHeaders, 'content-disposition')
        console.warn(
          `[web2app] 文档响应：wc=${details.webContentsId} status=${details.statusCode} ct=${ct || '?'} len=${len}${
            disp ? ` disp=${disp}` : ''
          } ${briefUrl(details.url)}`
        )
      }
    } catch {
      /* 诊断不得影响请求 */
    }
    callback({})
  })
}
