#!/usr/bin/env node
/**
 * 编译 sidecar（w2a-proxy）—— `pnpm run sidecar` 的唯一实现，所有出包入口都走它。
 *
 * 为什么不用一行 `cargo build`（2026-12-23）：
 *   默认 MSVC 目标动态链接 CRT，产出的 w2a-proxy.exe 导入表带 `VCRUNTIME140.dll`。
 *   干净 Windows 不自带它（需装 VC++ 2015-2022 运行库），而 Electron 壳本身只依赖系统 DLL ——
 *   于是某些用户机器上「壳能启动，sidecar 一加载就以 0xC0000135 退出」，页面报
 *   「本地代理组件启动失败：sidecar 在握手前退出（code=3221225781）」。
 *
 *   修法：只给这一个包的编译加 `-C target-feature=+crt-static`（静态链接 CRT），
 *   产物只剩 kernel32 / ws2_32 / crypt32 等 Windows 内置 DLL，任何干净系统都能直接跑。
 *   ⚠️ 不要写成全局 `.cargo/config.toml` 的 rustflags —— 那会一并作用于 workspace 里
 *   `webview-app` 的 `cdylib` 目标，风险大；本脚本用 RUSTFLAGS 只覆盖这一次 `-p w2a-proxy` 调用。
 *
 *   构建完立刻复核导入表（scripts/pe-imports.cjs）：再出现 VCRUNTIME / MSVCP / UCRT 依赖 ⇒
 *   退出码非 0，把问题拦在打包机上（装了运行库的开发机/CI 否则完全无感）。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { parsePeImports, forbiddenRuntimeImports } = require('./pe-imports.cjs')

const here = dirname(fileURLToPath(import.meta.url))
const electronDir = resolve(here, '..')
const repoRoot = resolve(electronDir, '..')
const manifest = join(repoRoot, 'webview-app', 'Cargo.toml')
const exePath = join(
  repoRoot,
  'webview-app',
  'target',
  'release',
  process.platform === 'win32' ? 'w2a-proxy.exe' : 'w2a-proxy'
)

const env = { ...process.env }
// 宿主 IDE / agent 沙箱注入的变量不往 cargo 子进程透传（见 scripts/launch.cjs 的说明）。
delete env.ELECTRON_RUN_AS_NODE

if (process.platform === 'win32') {
  const cur = env.RUSTFLAGS ?? ''
  if (!/\bcrt-static\b/.test(cur)) {
    env.RUSTFLAGS = `${cur} -C target-feature=+crt-static`.trim()
  }
}

const r = spawnSync(
  'cargo',
  ['build', '--release', '--manifest-path', manifest, '-p', 'w2a-proxy'],
  { stdio: 'inherit', env }
)
if (r.error) {
  console.error(`[sidecar] 启动 cargo 失败：${r.error.message}`)
  process.exit(1)
}
if (r.status !== 0) process.exit(r.status ?? 1)

if (process.platform !== 'win32') process.exit(0)

if (!existsSync(exePath)) {
  console.error(`[sidecar] 编译成功但未找到产物：${exePath}`)
  process.exit(1)
}

let imports
try {
  imports = parsePeImports(readFileSync(exePath))
} catch (e) {
  console.error(`[sidecar] 导入表解析失败（产物异常？）：${e.message}`)
  process.exit(1)
}
const bad = forbiddenRuntimeImports(imports)
if (bad.length > 0) {
  console.error(
    `[sidecar] ❌ 产物仍依赖外部运行库：${bad.join(', ')}\n` +
      '  这类 DLL 在干净 Windows 上不存在 ⇒ 用户机器会报 0xC0000135（sidecar 无法启动）。\n' +
      '  请确认本脚本的 crt-static 逻辑未被绕过（RUSTFLAGS 被覆盖？）；不要改用裸 cargo build。'
  )
  process.exit(1)
}
console.log(
  `[sidecar] ✅ ${relative(repoRoot, exePath)} 已静态链接 CRT（${imports.length} 个导入 DLL，无 VCRUNTIME / MSVCP / UCRT 依赖）`
)
