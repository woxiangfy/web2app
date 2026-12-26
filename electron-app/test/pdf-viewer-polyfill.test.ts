/**
 * Electron PDF 查看器的 `crypto.randomUUID` 补齐契约（2026-12-25）。
 *
 * 背景：ERP 在非安全上下文（`http://内网主机:端口`，非 localhost）用 window.open 打开
 * `application/pdf` 时，Electron 内置 PDF 查看器（扩展 mhjfbmdgcfjbbpaeojofohoefgiehjai）
 * 的脚本因 `crypto.randomUUID` 不存在直接抛 TypeError，页签整页空白（真机日志 +
 * Electron 45.3.2 实测复现）。修复是 preload 在主世界补齐该 API（仅缺失时）。
 *
 * 两个 preload 里的实现段逐字复制（沙箱 preload 不能相对 require），本文件锁三件事：
 *   ① 两段逐字一致；② 两个 preload 都真的调用；③ 补齐逻辑本身行为正确（RFC 4122 v4、
 *   已有实现不覆盖、无 getRandomValues 时不乱补）。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import vm from 'node:vm'

const root = process.cwd()
const read = (p: string): string => readFileSync(join(root, p), 'utf8')
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

const mainPreload = read('src/renderer/preload.ts')
const tabPreload = read('src/renderer/tab-preload.ts')

/** 抽出 preload 里的补齐段（含首尾标记行；CRLF/LF 归一后必须逐字一致）。 */
function polyfillBlock(src: string, name: string): string {
  const begin = src.indexOf('// ---- randomuuid-polyfill:begin')
  const end = src.indexOf('// ---- randomuuid-polyfill:end')
  assert.ok(begin > 0, `${name} 缺少 randomuuid-polyfill:begin 标记`)
  assert.ok(end > begin, `${name} 缺少 randomuuid-polyfill:end 标记`)
  return src.slice(begin, end).replace(/\r\n/g, '\n')
}

/** 从补齐段里取出真正在主世界执行的 JS 源码。 */
function injectedJs(block: string): string {
  const m = block.match(/webFrame\.executeJavaScript\(\s*`([\s\S]*?)`\s*,\s*true/)
  assert.ok(m, '补齐段必须通过 webFrame.executeJavaScript 在主世界注入')
  return m[1]
}

function runInjected(cryptoStub: Record<string, unknown>): void {
  const ctx: Record<string, unknown> = { crypto: cryptoStub, Uint8Array, Array }
  vm.runInNewContext(injectedJs(polyfillBlock(mainPreload, 'preload.ts')), ctx)
}

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

test('两个 preload 的 randomUUID 补齐段逐字一致（改一侧必须同步另一侧）', () => {
  assert.equal(
    polyfillBlock(mainPreload, 'preload.ts'),
    polyfillBlock(tabPreload, 'tab-preload.ts'),
    'preload.ts 与 tab-preload.ts 的补齐段已漂移'
  )
})

test('两个 preload 都真正调用 installRandomUuidPolyfill()，且在框架分支之前', () => {
  for (const [name, src] of [
    ['preload.ts', mainPreload],
    ['tab-preload.ts', tabPreload],
  ] as const) {
    const code = stripComments(src)
    const callAt = code.indexOf('installRandomUuidPolyfill()')
    const branchAt = code.indexOf('if (window.self === window.top)')
    assert.ok(callAt > 0, `${name} 必须调用 installRandomUuidPolyfill()`)
    assert.ok(branchAt > 0 && callAt < branchAt, `${name} 必须在顶层/子框架分支之前调用（子框架同样要补）`)
  }
})

test('补齐只在缺失时生效：生成合法 RFC 4122 v4，不覆盖已有实现', () => {
  const cryptoStub: Record<string, unknown> = {
    getRandomValues: (a: Uint8Array) => {
      for (let i = 0; i < a.length; i++) a[i] = (i * 37 + 11) & 0xff
      return a
    },
  }
  runInjected(cryptoStub)
  assert.equal(typeof cryptoStub.randomUUID, 'function', '缺失时必须补齐 randomUUID')
  const id = (cryptoStub.randomUUID as () => string)()
  assert.match(id, V4, `补齐结果必须是合法 v4 UUID：${id}`)

  const existing = (): string => 'already-there'
  const cryptoWithImpl: Record<string, unknown> = {
    getRandomValues: cryptoStub.getRandomValues,
    randomUUID: existing,
  }
  runInjected(cryptoWithImpl)
  assert.equal(cryptoWithImpl.randomUUID, existing, '已有 randomUUID 不得被覆盖')
})

test('没有 getRandomValues 时不强行补齐（不乱造随机源）', () => {
  const cryptoStub: Record<string, unknown> = {}
  runInjected(cryptoStub)
  assert.equal(cryptoStub.randomUUID, undefined, '缺少 getRandomValues 时不应定义 randomUUID')
})
