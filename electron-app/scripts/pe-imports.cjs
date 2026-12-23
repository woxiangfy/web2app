/**
 * PE 导入表解析（零依赖）—— 给打包/编译期依赖守卫用。
 *
 * 背景（2026-12-23）：Electron 版 sidecar（w2a-proxy.exe）默认用 MSVC 动态 CRT 链接，
 * 导入表里带 `VCRUNTIME140.dll`。干净 Windows 不带这个 DLL（要装 VC++ 2015-2022 运行库），
 * 结果某台电脑上壳能启动、sidecar 一到加载期就以 0xC0000135（STATUS_DLL_NOT_FOUND）退出，
 * 页面报「本地代理组件启动失败：sidecar 在握手前退出（code=3221225781）」。
 *
 * 现在 `scripts/build-sidecar.mjs` 用 `-C target-feature=+crt-static` 编译，构建完立刻用本模块
 * 复核导入表：出现 VCRUNTIME / MSVCP / UCRT（api-ms-win-crt-* / ucrtbase）直接判构建失败 ——
 * 防止以后谁改回动态链接而打包机（装过运行库）毫无察觉。
 *
 * 只支持 PE32 / PE32+；不是合法 PE 抛错（不要静默返回空列表让守卫假绿）。
 */

'use strict'

const fs = require('node:fs')

/** 运行库导入（非 Windows 内置）匹配规则：命中任意一条即视为「缺运行库会炸」的依赖。 */
const RUNTIME_IMPORT_RE = /^(?:vcruntime|msvcp|msvcr|vccorlib|concrt|ucrtbase|api-ms-win-crt)/i

/** 读取 PE 头里某个数据目录项的 [rva, size]。 */
function dataDirectory(buf, ddOff, index) {
  const o = ddOff + index * 8
  if (o + 8 > buf.length) throw new Error('PE: 数据目录越界')
  return [buf.readUInt32LE(o), buf.readUInt32LE(o + 4)]
}

/**
 * 解析 PE 文件的导入 DLL 名（按导入表顺序，去重保序）。
 * @param {Buffer} buf 整个 exe 文件内容
 * @returns {string[]}
 */
function parsePeImports(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 64) throw new Error('PE: 文件过小')
  if (buf[0] !== 0x4d || buf[1] !== 0x5a) throw new Error('PE: 缺少 MZ 头')
  const peOff = buf.readUInt32LE(0x3c)
  if (peOff + 24 > buf.length || buf.readUInt32LE(peOff) !== 0x00004550) throw new Error('PE: 缺少 PE 签名')
  const coff = peOff + 4
  const nSections = buf.readUInt16LE(coff + 2)
  const optSize = buf.readUInt16LE(coff + 16)
  const opt = coff + 20
  const magic = buf.readUInt16LE(opt)
  let ddOff
  if (magic === 0x20b) ddOff = opt + 112 // PE32+
  else if (magic === 0x10b) ddOff = opt + 96 // PE32
  else throw new Error(`PE: 未知 optional header magic ${magic}`)

  const secOff = opt + optSize
  const sections = []
  for (let i = 0; i < nSections; i++) {
    const o = secOff + i * 40
    if (o + 40 > buf.length) throw new Error('PE: 节表越界')
    const vsize = buf.readUInt32LE(o + 8)
    const vaddr = buf.readUInt32LE(o + 12)
    const rsize = buf.readUInt32LE(o + 16)
    const rptr = buf.readUInt32LE(o + 20)
    sections.push({ vaddr, vsize, rsize, rptr })
  }
  const rva2off = (rva) => {
    for (const s of sections) {
      if (rva >= s.vaddr && rva < s.vaddr + Math.max(s.vsize, s.rsize)) return s.rptr + (rva - s.vaddr)
    }
    return -1
  }
  const readCString = (off) => {
    if (off < 0 || off >= buf.length) throw new Error('PE: 字符串偏移越界')
    const end = buf.indexOf(0, off)
    if (end < 0) throw new Error('PE: 字符串未终止')
    return buf.toString('latin1', off, end)
  }

  const [impRva] = dataDirectory(buf, ddOff, 1) // index 1 = Import Table
  if (impRva === 0) return []
  let off = rva2off(impRva)
  if (off < 0) throw new Error('PE: 导入表 RVA 不在任何节内')

  const dlls = []
  const seen = new Set()
  while (true) {
    if (off + 20 > buf.length) throw new Error('PE: 导入描述符越界')
    const nameRva = buf.readUInt32LE(off + 12)
    if (nameRva === 0) break
    const name = readCString(rva2off(nameRva))
    const key = name.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      dlls.push(name)
    }
    off += 20
  }
  return dlls
}

/** 从导入 DLL 列表里挑出「非 Windows 内置运行库」的项（命中即构建失败）。 */
function forbiddenRuntimeImports(dlls) {
  return dlls.filter((d) => RUNTIME_IMPORT_RE.test(d))
}

/** 便捷入口：直接读 exe 文件。 */
function parsePeImportsFromFile(file) {
  return parsePeImports(fs.readFileSync(file))
}

module.exports = { parsePeImports, parsePeImportsFromFile, forbiddenRuntimeImports, RUNTIME_IMPORT_RE }
