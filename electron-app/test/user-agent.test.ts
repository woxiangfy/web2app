/**
 * `user-agent.ts` 单测：钉住 UA 的**形状**（自身标识在末尾、名字固定 `web2app`）、
 * 「默认 `<name>/<version>` 前缀与 Safari 尾缀都不复现」，以及**平台段原样保留**
 * （Windows / macOS / Linux 与 arm64 都只由 Electron 默认 UA 决定，本模块不做映射）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildUserAgent } from '../src/main/user-agent.ts'

const CHROME = '156.0.8078.100'
const ELECTRON = '45.3.2'

test('buildUserAgent：Windows 默认 UA → 目标形态（逐字）', () => {
  const def =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
    `web2app-electron/0.0.1 Chrome/${CHROME} Electron/${ELECTRON} Safari/537.36`
  assert.equal(
    buildUserAgent(def, '0.0.1'),
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
      `Chrome/${CHROME} Electron/${ELECTRON} web2app/0.0.1`
  )
})

test('buildUserAgent：macOS / Linux / arm64 的平台段原样保留（不写死 Windows）', () => {
  const cases = [
    'Macintosh; Intel Mac OS X 10_15_7',
    'Macintosh; Apple Silicon Mac OS X 14_0_0',
    'X11; Linux x86_64',
    'X11; Linux aarch64',
  ]
  for (const platform of cases) {
    const def =
      `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) ` +
      `web2app-electron/0.0.1 Chrome/${CHROME} Electron/${ELECTRON} Safari/537.36`
    assert.equal(
      buildUserAgent(def, '1.2.3'),
      `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) ` +
        `Chrome/${CHROME} Electron/${ELECTRON} web2app/1.2.3`,
      `平台段必须原样保留：${platform}`
    )
  }
})

test('buildUserAgent：不带 `<name>/<version>` 的默认 UA 也能正常改写', () => {
  assert.equal(
    buildUserAgent(
      `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ` +
        `Chrome/${CHROME} Electron/${ELECTRON} Safari/537.36`,
      '0.0.1'
    ),
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
      `Chrome/${CHROME} Electron/${ELECTRON} web2app/0.0.1`
  )
})

test('buildUserAgent：形态不认识时原样返回（不产出残缺 UA）', () => {
  const weird = 'SomeFutureAgent/1.0 (x)'
  assert.equal(buildUserAgent(weird, '0.0.1'), weird)
})

test('buildUserAgent：名称固定 web2app，版本在末尾，且不复现 Safari 尾缀', () => {
  const ua = buildUserAgent(
    `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ` +
      `web2app-electron/0.0.1 Chrome/${CHROME} Electron/${ELECTRON} Safari/537.36`,
    '0.0.1'
  )
  assert.ok(!ua.includes('web2app-electron'), '不得带 package.json 的 name')
  assert.ok(ua.endsWith(' web2app/0.0.1'), '自身标识必须在 UA 末尾')
  assert.ok(!ua.includes(' Safari/'), '不带 Electron 默认的 Safari 尾缀')
})
