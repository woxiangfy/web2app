/**
 * `nav-diagnostics.ts` 单测（2026-12-25）：DEBUG 诊断挂钩只记录、不拦截。
 *
 * 用 EventEmitter 假 webContents 驱动（不依赖 Electron 运行时），验证：
 *   · 外部协议导航（主框架 / 子框架）各记一行，内部 http(s) 导航不记；
 *   · 控制台只记 warning/error 与关键字命中（外部协议拒绝文案即便 level=info 也记）。
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'

import { attachNavDiagnostics, attachResponseDiagnostics, briefUrl } from '../src/main/nav-diagnostics.ts'

function harness(): { wc: EventEmitter; lines: string[]; restore: () => void } {
  const wc = new EventEmitter()
  const lines: string[] = []
  const orig = console.warn
  console.warn = (...args: unknown[]): void => {
    lines.push(args.map(String).join(' '))
  }
  attachNavDiagnostics(wc as never, '页签')
  return {
    wc,
    lines,
    restore: () => {
      console.warn = orig
    },
  }
}

test('外部协议导航才记录，内部 http(s) / 壳页面导航不记', () => {
  const h = harness()
  try {
    h.wc.emit('will-frame-navigate', { url: 'https://erp.example.com/app', isMainFrame: true })
    h.wc.emit('will-frame-navigate', { url: 'webclientprintvi:-getPrinters:https://erp.example.com/x?sid=1', isMainFrame: true })
    h.wc.emit('will-frame-navigate', { url: 'webclientprintvi:-getPrinters:https://erp.example.com/x?sid=2', isMainFrame: false })
    assert.equal(h.lines.length, 2)
    assert.match(h.lines[0] ?? '', /外部协议请求（页签主框架）：webclientprintvi: webclientprintvi:-getPrinters:/)
    assert.match(h.lines[1] ?? '', /外部协议请求（页签子框架）：webclientprintvi: /)
  } finally {
    h.restore()
  }
})

test('控制台只记 warning/error 及关键字命中（Chromium 拒绝外部协议的原因）', () => {
  const h = harness()
  try {
    h.wc.emit('console-message', { level: 'info', message: '普通日志', sourceId: 'a.js', lineNumber: 1 })
    h.wc.emit('console-message', {
      level: 'error',
      message: "Failed to launch 'webclientprintvi:-getPrinters:https://x' because a user gesture is required.",
      sourceId: 'erp.js',
      lineNumber: 42,
    })
    h.wc.emit('console-message', {
      level: 'info',
      message: 'webclientprintvi triggered',
      sourceId: 'erp.js',
      lineNumber: 7,
    })
    h.wc.emit('console-message', { level: 'warning', message: 'w', sourceId: 'a.js', lineNumber: 2 })
    assert.equal(h.lines.length, 3)
    assert.match(h.lines[0] ?? '', /页面控制台\[error\]（页签）：Failed to launch 'webclientprintvi/)
    assert.match(h.lines[1] ?? '', /页面控制台\[info\]（页签）：webclientprintvi triggered/)
    assert.match(h.lines[2] ?? '', /页面控制台\[warning\]（页签）：w/)
  } finally {
    h.restore()
  }
})

test('页面提交 / 子框架提交 / 页面标题都记录，长 token 被压缩', () => {
  const h = harness()
  try {
    h.wc.emit(
      'did-navigate',
      {},
      'http://u9-app.jclm.net:42782/U9C/MVC/File/DynamaticExport?FilePath=' + 'A'.repeat(600) + '&MappingName=SO002-261225-002.pdf',
      200
    )
    h.wc.emit('did-frame-navigate', {}, 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html', 200, 'OK', false)
    h.wc.emit('did-frame-navigate', {}, 'https://erp.example.com/insignificant-iframe', 200, 'OK', false)
    h.wc.emit('page-title-updated', {}, 'SO002-261225-002.pdf')
    assert.equal(h.lines.length, 3)
    assert.equal(
      h.lines[0],
      '[web2app] 页面提交（页签）：status=200 http://u9-app.jclm.net:42782/U9C/MVC/File/DynamaticExport?MappingName=SO002-261225-002.pdf'
    )
    assert.ok((h.lines[0] ?? '').length < 260, '长 FilePath token 必须被压缩')
    assert.ok(
      (h.lines[1] ?? '').startsWith('[web2app] 子框架提交（页签）：status=200 chrome-extension://mhjfb'),
      'PDF 查看器扩展帧必须记录'
    )
    assert.ok((h.lines[2] ?? '').includes('页面标题（页签）：SO002-261225-002.pdf'))
  } finally {
    h.restore()
  }
})

test('briefUrl：保留关键参数、截断超长值、非法 URL 安全降级', () => {
  const u = briefUrl(
    'http://u9-app.jclm.net:42782/U9C/MVC/File/DynamaticExport?FilePath=' + 'X'.repeat(600) + '&MappingName=a.pdf&IsDeleteOrgFile=True'
  )
  assert.equal(u, 'http://u9-app.jclm.net:42782/U9C/MVC/File/DynamaticExport?MappingName=a.pdf')
  const longName = briefUrl('http://h/p?MappingName=' + 'n'.repeat(100) + '.pdf')
  assert.ok(longName.includes('…'), '超长参数值必须截断')
  assert.equal(briefUrl('not a url'), 'not a url')
})

test('响应诊断：只记主/子框架的 PDF 或动态导出文档，其它请求一律放过且不改响应', () => {
  const lines: string[] = []
  const orig = console.warn
  console.warn = (...args: unknown[]): void => {
    lines.push(args.map(String).join(' '))
  }
  try {
    let handler: ((details: unknown, cb: (r: object) => void) => void) | null = null
    const ses = {
      webRequest: {
        onHeadersReceived: (fn: (details: unknown, cb: (r: object) => void) => void): void => {
          handler = fn
        },
      },
    }
    attachResponseDiagnostics(ses as never)
    assert.ok(handler, '必须注册 onHeadersReceived')
    const fires: Array<{ details: object; result: object }> = []
    const fire = (details: object): void => {
      let got: object = {}
      ;(handler as (d: unknown, cb: (r: object) => void) => void)(details, (r) => {
        got = r
      })
      fires.push({ details, result: got })
    }
    fire({
      url: 'http://u9-app.jclm.net:42782/U9C/MVC/File/DynamaticExport?FilePath=ZZZ&MappingName=a.pdf',
      resourceType: 'mainFrame',
      webContentsId: 5,
      statusCode: 200,
      responseHeaders: { 'Content-Type': ['application/pdf'], 'Content-Length': ['12345'] },
    })
    fire({
      url: 'https://erp.example.com/index.html',
      resourceType: 'mainFrame',
      webContentsId: 5,
      statusCode: 200,
      responseHeaders: { 'content-type': ['text/html'] },
    })
    assert.equal(lines.length, 1)
    assert.match(lines[0] ?? '', /文档响应：wc=5 status=200 ct=application\/pdf len=12345 .*MappingName=a\.pdf/)
    assert.deepEqual(fires[0]?.result, {}, '诊断不得改动响应')
  } finally {
    console.warn = orig
  }
})
