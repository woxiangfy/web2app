/**
 * findbar.js 子框架 worker 排除 PDF 查看器帧（2026-12-25）。
 *
 * 背景：ERP 点打印时 `window.open` 打开一个 application/pdf（`DynamaticExport…pdf`），
 * Electron 内置 PDF 查看器加载后，`tab-preload` 的子框架分支会把 findbar.js 也注入到
 * 查看器扩展帧（chrome-extension://mhjfb…）和它内嵌的 PDF 文档帧里。worker 起来第一件事
 * 就是 `window.parent.postMessage({ns, t:'h'})` —— 在这类 MimeHandlerView 帧里这一下会被
 * 主进程判成 bad IPC 并终止整个渲染进程（Electron 45.3.2 实测：
 * `Terminating renderer for bad IPC message, reason 319`），表现为预览页签整页灰白、
 * 控制台无报错、页面标题也不变成文件名。
 *
 * 修复在共享源 `webview-app/src/findbar.js`：子框架分支先判 `isFindbarExcludedFrame()`
 * 再装 worker。本文件在 vm 里真实执行 findbar.js，锁三件事：
 *   ① 扩展协议帧 / application/pdf 文档 / 祖先源含扩展（内嵌 PDF 帧）都不发 hello、不装 worker；
 *   ② 普通 http(s) 子框架行为不变（照常装 worker 并发 hello）；
 *   ③ 判据取不到（异常）时按普通 iframe 处理，不误伤。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import vm from 'node:vm'

const src = readFileSync(join(process.cwd(), '..', 'webview-app', 'src', 'findbar.js'), 'utf8')

interface FrameOpts {
  protocol?: string
  contentType?: string
  ancestorOrigins?: string[]
  /** 让 location 访问抛异常，模拟取不到判据的环境 */
  breakLocation?: boolean
}

function runSubframe(opts: FrameOpts): {
  posted: unknown[]
  installed: boolean
  worker: boolean
} {
  const posted: unknown[] = []
  const win: Record<string, unknown> = {
    CSS: { highlights: { set(): void {}, delete(): void {} } },
    Highlight: function Highlight(): void {},
    addEventListener(): void {},
    removeEventListener(): void {},
    parent: { postMessage: (m: unknown): void => void posted.push(m) },
  }
  win.self = win
  win.top = {} // 与 self 不同 ⇒ 走子框架分支
  const location = opts.breakLocation
    ? {
        get protocol(): string {
          throw new Error('blocked')
        },
        get ancestorOrigins(): string[] {
          throw new Error('blocked')
        },
      }
    : { protocol: opts.protocol ?? 'http:', ancestorOrigins: opts.ancestorOrigins ?? [] }
  const document = {
    contentType: opts.contentType ?? 'text/html',
    documentElement: {},
    addEventListener(): void {},
    querySelectorAll(): unknown[] {
      return []
    },
  }
  const sandbox: Record<string, unknown> = {
    window: win,
    location,
    document,
    Map,
    Set,
    Array,
    String,
    RegExp,
    Object,
    JSON,
    console,
    setTimeout,
    clearTimeout,
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(src, sandbox)
  return {
    // vm 里创建的对象原型属于另一个 realm，deepEqual 会判不等 ⇒ 先 JSON 归一成普通对象
    posted: JSON.parse(JSON.stringify(posted)) as unknown[],
    installed: win.__web2appFindFrameInstalled === true,
    worker: win.__web2appFindFrameInst !== undefined,
  }
}

test('PDF 查看器扩展帧（chrome-extension:）不装 worker、不发 hello', () => {
  const r = runSubframe({
    protocol: 'chrome-extension:',
    ancestorOrigins: ['http://u9-app.jclm.net:42782'],
  })
  assert.equal(r.installed, false)
  assert.equal(r.worker, false)
  assert.deepEqual(r.posted, [])
})

test('PDF 文档帧（application/pdf）不装 worker、不发 hello', () => {
  const r = runSubframe({ protocol: 'http:', contentType: 'application/pdf' })
  assert.equal(r.installed, false)
  assert.deepEqual(r.posted, [])
})

test('PDF 查看器内嵌的 http 子框架：祖先源含扩展 ⇒ 排除（只靠 ancestorOrigins 看得到）', () => {
  const r = runSubframe({
    protocol: 'http:',
    contentType: 'text/html',
    ancestorOrigins: ['chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai', 'http://u9-app.jclm.net:42782'],
  })
  assert.equal(r.installed, false)
  assert.equal(r.worker, false)
  assert.deepEqual(r.posted, [])
})

test('普通 http 子框架行为不变：照常装 worker 并向父框架发 hello', () => {
  const r = runSubframe({
    protocol: 'http:',
    contentType: 'text/html',
    ancestorOrigins: ['http://u9-app.jclm.net:42782'],
  })
  assert.equal(r.installed, true)
  assert.equal(r.worker, true)
  assert.deepEqual(r.posted, [{ ns: '__web2app_find_v1__', t: 'h' }])
})

test('判据取不到（location 访问抛异常）时按普通 iframe 处理，不误伤', () => {
  const r = runSubframe({ breakLocation: true })
  assert.equal(r.installed, true)
  assert.equal(r.posted.length, 1)
})
