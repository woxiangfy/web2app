/**
 * settings.ts 单测（node:test，零 Electron 依赖，直接跑 TS 源码）。
 *
 * 钉的是 `settings.json` 三段共居一个文件后最容易静默丢数据的一类回归：
 * 三个写入方（设置 / 主窗口几何 / 悬浮球几何）互相覆盖对方那一段。
 * 读-改-写的统一入口是 [`updateDocument`]，三个薄封装（`saveSettings` /
 * `window-state.ts::saveWindowState` / `float-window.ts::persistGeometry`）
 * 都收敛到它 —— 后两者依赖 Electron，无法在 node 单测里导入，故这里直接钉
 * `updateDocument` 各段替换的语义（三个薄封装只有一行调用）。
 *
 * ⚠️ 「node --test 直接跑 TS」的跨文件导入补丁（resolve 钩子把 src 内部无扩展名的
 * 相对导入补成 `.ts`）已收敛到 `test/ts-resolver.mjs`，由 `pnpm run unit` 经 `--import`
 * 预载到每个测试进程（钩子必须先于被测模块的导入图解析，故不能写在测试文件里）。
 * 下面的被测模块仍走**动态 import**：tsc 按 CJS 语义检查（package.json 无
 * `"type": "module"`）不许顶层 await，故只存 Promise，由各测试 await 取模块。
 *
 * 运行：`pnpm run unit`（Node ≥ 22.6 内置类型擦除；本机 Node 24 直接执行 .ts）。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import type { StoreLocation } from '../src/main/settings.ts'

const ready: Promise<typeof import('../src/main/settings.ts')> = import('../src/main/settings.ts')

const tmpDirs: string[] = []
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true })
})

/** 临时目录 + 单候选 StoreLocation（读=写=主位置）。 */
function makeLoc(): { loc: StoreLocation; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'web2app-settings-'))
  tmpDirs.push(dir)
  const main = join(dir, 'settings.json')
  return { loc: { read: [main], write: main }, dir }
}

/** 种子文档：三段都有值，且各段取值可互相区分。 */
const SEED = {
  wake_hotkey: { ctrl: false, alt: true, shift: false, key: 'Digit4' },
  tray_enabled: true,
  minimize_on_close: true,
  float_enabled: true,
  theme: 'dark',
  password_save_enabled: true,
  window: { x: 1, y: 2, width: 800, height: 600, maximized: true },
  float_window: { x: 3, y: 4, width: 84, height: 84, edge: 'left' },
}

function seed(loc: StoreLocation): void {
  writeFileSync(loc.write, JSON.stringify(SEED), 'utf8')
}

function readRaw(loc: StoreLocation): Record<string, unknown> {
  return JSON.parse(readFileSync(loc.write, 'utf8')) as Record<string, unknown>
}

// ---------- ① 写 settings：window / float_window 原样保留 ----------

test('saveSettings：只替换设置段，两段几何原样保留', async () => {
  const { saveSettings } = await ready
  const { loc } = makeLoc()
  seed(loc)
  saveSettings(loc, {
    wake_hotkey: { ctrl: true, alt: false, shift: false, key: 'F1' },
    tray_enabled: false,
    minimize_on_close: false,
    float_enabled: false,
    theme: 'dark' as const,
    password_save_enabled: true,
  })
  const out = readRaw(loc)
  assert.deepEqual(out.window, SEED.window, 'window 段被设置保存抹掉了')
  assert.deepEqual(out.float_window, SEED.float_window, 'float_window 段被设置保存抹掉了')
  assert.equal(out.tray_enabled, false)
  assert.equal(out.theme, 'dark')
  assert.deepEqual(out.wake_hotkey, { ctrl: true, alt: false, shift: false, key: 'F1' })
})

// ---------- ② 写 window：settings / float_window 原样保留 ----------

test('updateDocument(window)：只替换 window 段，设置与悬浮球几何原样保留', async () => {
  const { parseSettings, updateDocument } = await ready
  const { loc } = makeLoc()
  seed(loc)
  const st = { x: 10, y: 20, width: 1024, height: 768, maximized: false }
  updateDocument(loc, { window: st })
  const out = readRaw(loc)
  assert.deepEqual(out.window, st)
  assert.deepEqual(out.float_window, SEED.float_window, 'float_window 段被记主窗口几何抹掉了')
  assert.deepEqual(parseSettings(out), parseSettings(SEED), '设置段被记主窗口几何抹掉了')
})

// ---------- ③ 写 float_window：settings / window 原样保留 ----------

test('updateDocument(float_window)：只替换 float_window 段，其余原样保留', async () => {
  const { parseSettings, updateDocument } = await ready
  const { loc } = makeLoc()
  seed(loc)
  const geom = { x: 5, y: 6, width: 84, height: 84, edge: 'right' }
  updateDocument(loc, { float_window: geom })
  const out = readRaw(loc)
  assert.deepEqual(out.float_window, geom)
  assert.deepEqual(out.window, SEED.window, 'window 段被悬浮球落盘抹掉了')
  assert.deepEqual(parseSettings(out), parseSettings(SEED), '设置段被悬浮球落盘抹掉了')
})

// ---------- ④ 键序固定 + 原子写无临时文件残留 ----------

test('writeDocument 经 updateDocument：键序「设置六键 → window → float_window」且无 tmp 残留', async () => {
  const { updateDocument } = await ready
  const { loc, dir } = makeLoc()
  seed(loc)
  updateDocument(loc, { window: { x: 0, y: 0, width: 640, height: 480, maximized: false } })
  const out = readRaw(loc)
  assert.deepEqual(
    Object.keys(out),
    ['wake_hotkey', 'tray_enabled', 'minimize_on_close', 'float_enabled', 'theme', 'password_save_enabled', 'window', 'float_window'],
    '键序与 Tauri 侧 store.rs::DocOut 字段序不一致'
  )
  // 原子写：临时文件必须已被 rename 收走（坏了会留下 .tmp-*）。
  assert.deepEqual(readdirSync(dir), ['settings.json'])
})

// ---------- ⑤ storeLocation 读候选顺序 + 旧位置升级兼容 ----------

test('storeLocation：读候选主位置优先、旧 %APPDATA% 位置兜底，写恒主位置', async () => {
  const { parseSettings, storeLocation, updateDocument } = await ready
  const dataDir = mkdtempSync(join(tmpdir(), 'web2app-data-'))
  const appDataDir = mkdtempSync(join(tmpdir(), 'web2app-appdata-'))
  tmpDirs.push(dataDir, appDataDir)
  const loc = storeLocation({ dataDir, appDataDir, appName: 'My App', file: 'settings.json' })
  const main = join(dataDir, 'settings.json')
  const legacy = join(appDataDir, 'My App', 'settings.json')
  assert.deepEqual(loc.read, [main, legacy], '读候选顺序必须是「主位置 → 旧位置」')
  assert.equal(loc.write, main, '写位置只能是数据目录下的主位置')

  // 升级兼容：新位置还没有文件、老设置还在旧位置 —— 第一次写盘不得把它们清零。
  mkdirSync(join(appDataDir, 'My App'), { recursive: true })
  writeFileSync(legacy, JSON.stringify(SEED), 'utf8')
  updateDocument(loc, {
    settings: { ...parseSettings(SEED), tray_enabled: false },
  })
  assert.ok(existsSync(main), '第一次写盘必须落到新位置')
  const out = readRaw(loc)
  assert.deepEqual(out.window, SEED.window, '旧位置里的 window 段在升级首写时被清零了')
  assert.deepEqual(out.float_window, SEED.float_window, '旧位置里的 float_window 段在升级首写时被清零了')
  assert.equal(out.tray_enabled, false)
})

// ---------- ⑥ 设置页入参：缺字段沿用当前值（H-2 兜底页不得清空唤醒快捷键） ----------

test('mergeIncomingSettings：只提交三个开关时，wake_hotkey 原样保留', async () => {
  const { mergeIncomingSettings } = await ready
  const cur = {
    wake_hotkey: { ctrl: false, alt: true, shift: false, key: 'Digit4' },
    tray_enabled: true,
    minimize_on_close: true,
    float_enabled: true,
    theme: 'system' as const,
    password_save_enabled: true,
  }
  // 兜底设置页（FALLBACK_HTML）的提交形态：没有 wake_hotkey 这个键。
  const next = mergeIncomingSettings(
    { tray_enabled: false, minimize_on_close: false, float_enabled: false },
    cur
  )
  assert.deepEqual(next.wake_hotkey, cur.wake_hotkey, '缺省的 wake_hotkey 必须沿用当前值，不能被清空')
  assert.equal(next.tray_enabled, false)
  assert.equal(next.minimize_on_close, false)
  assert.equal(next.float_enabled, false)
})

test('mergeIncomingSettings：整份提交按页面值生效；hotkey 缺修饰键时逐字段沿用', async () => {
  const { mergeIncomingSettings } = await ready
  const cur = {
    wake_hotkey: { ctrl: true, alt: true, shift: false, key: 'KeyA' },
    tray_enabled: false,
    minimize_on_close: false,
    float_enabled: false,
    theme: 'system' as const,
    password_save_enabled: true,
  }
  const full = mergeIncomingSettings(
    {
      wake_hotkey: { ctrl: false, alt: false, shift: true, key: ' F9 ' },
      tray_enabled: true,
      minimize_on_close: true,
      float_enabled: true,
    },
    cur
  )
  assert.deepEqual(full.wake_hotkey, { ctrl: false, alt: false, shift: true, key: 'F9' })
  assert.equal(full.tray_enabled, true)

  // 只给了 key：三个修饰键沿用当前值，key 取页面值（trim）。
  const partial = mergeIncomingSettings({ wake_hotkey: { key: 'F10' } }, cur)
  assert.deepEqual(partial.wake_hotkey, { ctrl: true, alt: true, shift: false, key: 'F10' })
})

test('mergeIncomingSettings：非对象入参 / 结构坏掉的 hotkey 一律沿用当前值', async () => {
  const { mergeIncomingSettings } = await ready
  const cur = {
    wake_hotkey: { ctrl: false, alt: true, shift: false, key: 'Digit4' },
    tray_enabled: true,
    minimize_on_close: false,
    float_enabled: true,
    theme: 'dark' as const,
    password_save_enabled: true,
  }
  assert.deepEqual(mergeIncomingSettings(null, cur), cur)
  assert.deepEqual(mergeIncomingSettings(undefined, cur), cur)
  assert.deepEqual(mergeIncomingSettings('oops', cur), cur)
  const badHotkey = mergeIncomingSettings({ wake_hotkey: 'F9' }, cur)
  assert.deepEqual(badHotkey.wake_hotkey, cur.wake_hotkey, 'hotkey 结构坏掉时沿用当前值')
  assert.equal(badHotkey.tray_enabled, true, '同批提交的其它字段仍应生效')
})

test('mergeIncomingSettings：显式提交但类型不对的布尔按严格语义收敛（只认 true）', async () => {
  const { mergeIncomingSettings } = await ready
  const cur = {
    wake_hotkey: { ctrl: false, alt: false, shift: false, key: '' },
    tray_enabled: true,
    minimize_on_close: true,
    float_enabled: true,
    theme: 'light' as const,
    password_save_enabled: true,
  }
  const next = mergeIncomingSettings({ tray_enabled: 'true', minimize_on_close: 1 }, cur)
  assert.equal(next.tray_enabled, false, '字符串 "true" 不得当成 true（与旧 normalizeIncoming 一致）')
  assert.equal(next.minimize_on_close, false)
  assert.equal(next.float_enabled, true, '未提交的字段沿用当前值')
})

// ---------- ⑥b 主题偏好：默认 system、只认三个合法值、缺省字段沿用当前 ----------

test('parseTheme：缺省 / 非法值回落 system，合法值原样保留', async () => {
  const { parseTheme, parseSettings } = await ready
  assert.equal(parseTheme(undefined), 'system')
  assert.equal(parseTheme(''), 'system')
  assert.equal(parseTheme('blue'), 'system')
  assert.equal(parseTheme('Dark'), 'dark')
  assert.equal(parseTheme('light'), 'light')
  assert.equal(parseSettings({}).theme, 'system')
  assert.equal(parseSettings({ theme: 'dark' }).theme, 'dark')
})

test('mergeIncomingSettings：缺省 theme 沿用当前值（兜底页不得把深色重置成跟随系统）', async () => {
  const { mergeIncomingSettings } = await ready
  const cur = {
    wake_hotkey: { ctrl: false, alt: false, shift: false, key: '' },
    tray_enabled: false,
    minimize_on_close: false,
    float_enabled: false,
    theme: 'dark' as const,
    password_save_enabled: true,
  }
  assert.equal(mergeIncomingSettings({ tray_enabled: true }, cur).theme, 'dark')
  assert.equal(mergeIncomingSettings({ theme: 'light' }, cur).theme, 'light')
  assert.equal(mergeIncomingSettings({ theme: 'bogus' }, cur).theme, 'dark')
})

// ---------- ⑥c 密码保存开关：默认开启、旧文件缺字段按 true 解析、缺省提交沿用当前 ----------

test('password_save_enabled：缺省 / 旧 settings.json 无字段 → 默认开启（不影响已有安装）', async () => {
  const { parseSettings, DEFAULT_SETTINGS } = await ready
  assert.equal(DEFAULT_SETTINGS.password_save_enabled, true, '默认必须开启密码保存')
  assert.equal(parseSettings({}).password_save_enabled, true, '空对象必须按开启解析')
  assert.equal(
    parseSettings({
      wake_hotkey: { ctrl: false, alt: true, shift: false, key: 'Digit4' },
      tray_enabled: true,
      minimize_on_close: false,
      float_enabled: false,
      theme: 'dark',
    }).password_save_enabled,
    true,
    '旧版 settings.json（无该字段）升级后必须继续保存密码'
  )
  assert.equal(parseSettings({ password_save_enabled: false }).password_save_enabled, false)
  assert.equal(parseSettings({ password_save_enabled: 'false' }).password_save_enabled, false)
})

test('mergeIncomingSettings：password_save_enabled 缺省沿用当前值，可显式关闭', async () => {
  const { mergeIncomingSettings } = await ready
  const cur = {
    wake_hotkey: { ctrl: false, alt: false, shift: false, key: '' },
    tray_enabled: false,
    minimize_on_close: false,
    float_enabled: false,
    theme: 'system' as const,
    password_save_enabled: true,
  }
  // 兜底设置页只提交三个开关：不得把密码保存悄悄重置成默认值
  assert.equal(
    mergeIncomingSettings({ tray_enabled: true }, cur).password_save_enabled,
    true,
    '缺省字段必须沿用当前值'
  )
  assert.equal(
    mergeIncomingSettings({ password_save_enabled: false }, cur).password_save_enabled,
    false,
    '显式关闭必须生效'
  )
  const closed = { ...cur, password_save_enabled: false }
  assert.equal(
    mergeIncomingSettings({ tray_enabled: true }, closed).password_save_enabled,
    false,
    '当前为关闭时，缺省字段必须保持关闭'
  )
})

// ---------- ⑦ 兜底设置页提交形态回归守卫（H-2） ----------

test('FALLBACK_HTML 不得再硬编码 wake_hotkey 提交（否则会清空用户的唤醒快捷键）', () => {
  const src = readFileSync(join(process.cwd(), 'src', 'main', 'settings-window.ts'), 'utf8')
  assert.ok(
    !/wake_hotkey:\s*\{\s*ctrl:\s*false/.test(src),
    '设置窗兜底页保存时不得提交空 wake_hotkey（主进程按缺省字段沿用当前值）'
  )
})
