/**
 * sidecar 静态 CRT 构建守卫（2026-12-23）。
 *
 * 背景：w2a-proxy.exe 原本动态链接 MSVC CRT，导入表带 `VCRUNTIME140.dll`；干净 Windows
 * 不自带它（需装 VC++ 2015-2022 运行库），Electron 壳又只依赖系统 DLL ⇒ 某台用户机器上
 * 「壳能启动、sidecar 一加载就以 0xC0000135 退出（code=3221225781）」。
 *
 * 修法：`pnpm run sidecar` 改走 `scripts/build-sidecar.mjs`（RUSTFLAGS 加
 * `-C target-feature=+crt-static`），编完立刻解析导入表复核。本文件钉：
 *   1. PE 导入表解析器对合成 PE 的正确性（含 PE32+ 双描述符 / 无导入表 / 非法输入）；
 *   2. 运行库依赖判定规则（VCRUNTIME / MSVCP / UCRT 命中，系统 DLL 不误伤）；
 *   3. 构建接线未被绕过（package.json 的 sidecar 脚本 → build-sidecar.mjs → 含防回归断言）。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'

const requireCjs = createRequire(join(process.cwd(), 'test', 'pe-noop.js'))
const pe = requireCjs('../scripts/pe-imports.cjs') as {
  parsePeImports: (buf: Buffer) => string[]
  forbiddenRuntimeImports: (dlls: string[]) => string[]
}

/** 造一个最小合法 PE32+：1 个 .rdata 节（rva 0x1000 / file 0x400），给定 DLL 名的导入表。 */
function makePePlus(dllNames: string[], withImportDir = true): Buffer {
  const buf = Buffer.alloc(0x800)
  buf.write('MZ', 0, 'latin1')
  buf.writeUInt32LE(0x40, 0x3c)
  buf.write('PE\0\0', 0x40, 'latin1')
  const coff = 0x44
  buf.writeUInt16LE(0x8664, coff) // machine amd64
  buf.writeUInt16LE(1, coff + 2) // numberOfSections
  buf.writeUInt16LE(0xf0, coff + 16) // sizeOfOptionalHeader
  const opt = 0x58
  buf.writeUInt16LE(0x20b, opt) // PE32+
  if (withImportDir) {
    // DataDirectory index 1 (Import Table) = opt + 112 + 8
    buf.writeUInt32LE(0x1000, opt + 112 + 8)
    buf.writeUInt32LE(20 * (dllNames.length + 1), opt + 112 + 12)
  }
  const sec = opt + 0xf0
  buf.write('.rdata\0\0', sec, 'latin1')
  buf.writeUInt32LE(0x800, sec + 8) // virtualSize
  buf.writeUInt32LE(0x1000, sec + 12) // virtualAddress
  buf.writeUInt32LE(0x400, sec + 16) // sizeOfRawData
  buf.writeUInt32LE(0x400, sec + 20) // pointerToRawData

  // 导入描述符从 rva 0x1000（file 0x400）开始，名字从 rva 0x1100（file 0x500）开始
  let nameRva = 0x1100
  dllNames.forEach((n, i) => {
    const d = 0x400 + i * 20
    buf.writeUInt32LE(nameRva, d + 12)
    buf.write(n, 0x500 + (nameRva - 0x1100), 'latin1')
    nameRva += Buffer.byteLength(n) + 1
  })
  return buf
}

test('PE 导入表解析：按顺序取出 DLL 名（同文件出现两次只留一个）', () => {
  const dlls = pe.parsePeImports(makePePlus(['KERNEL32.dll', 'VCRUNTIME140.dll', 'kernel32.dll']))
  assert.deepEqual(dlls, ['KERNEL32.dll', 'VCRUNTIME140.dll'])
})

test('运行库依赖判定：VCRUNTIME / MSVCP / UCRT 命中，Windows 内置 DLL 不误伤', () => {
  const dlls = pe.parsePeImports(
    makePePlus([
      'KERNEL32.dll',
      'VCRUNTIME140.dll',
      'api-ms-win-crt-runtime-l1-1-0.dll',
      'MSVCP140.dll',
      'ucrtbase.dll',
      'bcrypt.dll',
      'api-ms-win-core-synch-l1-2-0.dll',
    ])
  )
  assert.deepEqual(pe.forbiddenRuntimeImports(dlls), [
    'VCRUNTIME140.dll',
    'api-ms-win-crt-runtime-l1-1-0.dll',
    'MSVCP140.dll',
    'ucrtbase.dll',
  ])
  // 只含系统 DLL（静态 CRT 后的形态）必须放行
  const ok = pe.parsePeImports(makePePlus(['KERNEL32.dll', 'ws2_32.dll', 'crypt32.dll', 'secur32.dll']))
  assert.deepEqual(pe.forbiddenRuntimeImports(ok), [])
})

test('无导入表（Import RVA = 0）返回空列表；非法输入必须抛错而不是静默返回空', () => {
  assert.deepEqual(pe.parsePeImports(makePePlus([], false)), [])
  assert.throws(() => pe.parsePeImports(Buffer.alloc(8)), /文件过小/)
  assert.throws(() => pe.parsePeImports(Buffer.alloc(128)), /MZ/)
  const bad = makePePlus(['KERNEL32.dll'])
  bad.write('XX\0\0', 0x40, 'latin1')
  assert.throws(() => pe.parsePeImports(bad), /PE 签名/)
})

test('构建接线：pnpm run sidecar 走 build-sidecar.mjs，且 crt-static 与导入表复核都在', () => {
  const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as {
    scripts: Record<string, string>
  }
  assert.equal(pkg.scripts.sidecar, 'node scripts/build-sidecar.mjs', 'sidecar 构建必须走统一脚本')
  const script = readFileSync(join(process.cwd(), 'scripts', 'build-sidecar.mjs'), 'utf8')
  assert.ok(script.includes('target-feature=+crt-static'), 'build-sidecar.mjs 必须静态链接 CRT')
  assert.ok(script.includes('forbiddenRuntimeImports'), 'build-sidecar.mjs 必须在构建后复核导入表')
  assert.ok(script.includes("'-p', 'w2a-proxy'"), 'build-sidecar.mjs 必须只编 w2a-proxy 这一个包')
  // 出包三入口一律经 pnpm run sidecar；不得在 workflow / bat 里裸调 cargo build -p w2a-proxy
  for (const rel of [
    '.github/workflows/electron-ci.yml',
    '.github/workflows/electron-build-custom.yml',
    'tests/build-electron-all.bat',
  ]) {
    const src = readFileSync(join(process.cwd(), '..', rel), 'utf8')
    assert.equal(/cargo\s+build[^\n]*-p\s+w2a-proxy/.test(src), false, `${rel} 不得绕过 build-sidecar.mjs 裸编 sidecar`)
  }
})
