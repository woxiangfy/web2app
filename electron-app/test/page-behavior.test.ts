/**
 * `page-behavior.ts`（M4）纯函数单测 —— 零 Electron 依赖，直接跑 TS 源码。
 *
 * 为什么这些规则要脱离 GUI 覆盖：右键菜单「该出哪些项、哪些置灰」、F12「什么时候可用」
 * 都是典型的**错了也不报错**——菜单少一项没人会提 bug，F12 在打包版打不开只会让人以为是
 * 自己按错了。靠探针能验「事件挂上了」，但验不了「规则对不对」，所以放这里钉住。
 *
 * 运行：`pnpm run unit`
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  attachCloseTabShortcut,
  canHistoryGoBack,
  canHistoryGoForward,
  contextMenuTemplate,
  cycleTabDirection,
  devtoolsEnabled,
  isBuiltinUrl,
  isCloseTabKey,
  isDevtoolsKey,
  isDuplicateZoom,
  isFindKey,
  isReloadKey,
  nextZoomLevel,
  ZOOM_DEDUPE_MS,
  ZOOM_STEP_LEVEL,
  saveDialogOptions,
  type MenuItemSpec,
} from '../src/main/page-behavior.ts'

/** 构造一份「什么都没有」的右键参数（普通页面空白处）。 */
function blankParams() {
  return {
    isEditable: false,
    selectionText: '',
    linkURL: '',
    editFlags: { canCopy: false, canCut: false, canPaste: false },
  }
}

const NO_NAV = { canGoBack: false, canGoForward: false }
const FULL_NAV = { canGoBack: true, canGoForward: true }

function labels(items: MenuItemSpec[]): (string | null)[] {
  return items.map((i) => i.label)
}

// ---------- devtoolsEnabled：对齐 Tauri 的「release 不开」 ----------

test('devtoolsEnabled：未打包恒开（等价 cargo debug）；打包版只看 debug 配置', () => {
  assert.equal(devtoolsEnabled(false, false), true, '未打包 = debug 构建，不看配置')
  assert.equal(devtoolsEnabled(false, true), true)
  assert.equal(devtoolsEnabled(true, false), false, '打包版默认关（对齐 Tauri release）')
  assert.equal(devtoolsEnabled(true, true), true, '打包版 debug=true 才开')
})

// ---------- isDevtoolsKey：只认 F12 的 keyDown ----------

test('isDevtoolsKey：只认 F12 的 keyDown（keyUp 不算，否则一次按键切两遍）', () => {
  assert.equal(isDevtoolsKey({ type: 'keyDown', key: 'F12' }), true)
  assert.equal(isDevtoolsKey({ type: 'keyUp', key: 'F12' }), false)
  assert.equal(isDevtoolsKey({ type: 'keyDown', key: 'F11' }), false)
  assert.equal(isDevtoolsKey({ type: 'keyDown' }), false)
  assert.equal(isDevtoolsKey(null), false)
  assert.equal(isDevtoolsKey(undefined), false)
})

// ---------- isFindKey：Ctrl/Cmd+F（主进程补注入子框架的触发键） ----------

test('isFindKey：只认 Ctrl/Cmd+F 的 keyDown（与 findbar.js 的 isFindShortcut 同判据）', () => {
  assert.equal(isFindKey({ type: 'keyDown', key: 'f', control: true }), true)
  assert.equal(isFindKey({ type: 'keyDown', key: 'F', control: true }), true)
  assert.equal(isFindKey({ type: 'keyDown', key: 'f', meta: true }), true)
  assert.equal(isFindKey({ type: 'keyUp', key: 'f', control: true }), false)
  assert.equal(isFindKey({ type: 'keyDown', key: 'f' }), false)
  assert.equal(isFindKey({ type: 'keyDown', key: 'f', control: true, shift: true }), false)
  assert.equal(isFindKey({ type: 'keyDown', key: 'f', control: true, alt: true }), false)
  assert.equal(isFindKey({ type: 'keyDown', key: 'g', control: true }), false)
  assert.equal(isFindKey(null), false)
  assert.equal(isFindKey(undefined), false)
})

// ---------- isCloseTabKey：只认 Ctrl+W（不带 Shift/Alt/Meta、不连按） ----------

test('isCloseTabKey：只认 Ctrl+W 的 keyDown', () => {
  assert.equal(isCloseTabKey({ type: 'keyDown', key: 'w', control: true }), true)
  // 大写锁定 / 非 US 布局可能给 'W'
  assert.equal(isCloseTabKey({ type: 'keyDown', key: 'W', control: true }), true)
  // 没有 Ctrl 就不是关闭页签（裸 w 是打字）
  assert.equal(isCloseTabKey({ type: 'keyDown', key: 'w' }), false)
  assert.equal(isCloseTabKey({ type: 'keyDown', key: 'w', control: false }), false)
  // keyUp 不算（否则一次按键关两个页签）
  assert.equal(isCloseTabKey({ type: 'keyUp', key: 'w', control: true }), false)
  assert.equal(isCloseTabKey({ type: 'keyDown', key: 'q', control: true }), false)
  assert.equal(isCloseTabKey(null), false)
  assert.equal(isCloseTabKey(undefined), false)
})

test('isCloseTabKey：Ctrl+Shift/Alt/Meta 一律不算（关闭窗口 / 系统组合键不混进来）', () => {
  assert.equal(isCloseTabKey({ type: 'keyDown', key: 'W', control: true, shift: true }), false)
  assert.equal(isCloseTabKey({ type: 'keyDown', key: 'w', control: true, alt: true }), false)
  assert.equal(isCloseTabKey({ type: 'keyDown', key: 'w', control: true, meta: true }), false)
})

test('isCloseTabKey：长按不连关（isAutoRepeat 直接否）', () => {
  assert.equal(
    isCloseTabKey({ type: 'keyDown', key: 'w', control: true, isAutoRepeat: true }),
    false
  )
})

test('attachCloseTabShortcut：长按 repeat 也 preventDefault（不漏给页面/菜单），但不重复关', () => {
  type InputHandler = (event: { preventDefault: () => void }, input: unknown) => void
  let handler: InputHandler | undefined
  const fake = {
    on(event: string, fn: InputHandler) {
      assert.equal(event, 'before-input-event')
      handler = fn
    },
  } as unknown as Parameters<typeof attachCloseTabShortcut>[0]
  let closes = 0
  attachCloseTabShortcut(fake, () => {
    closes += 1
  })
  assert.ok(handler)
  const fire = (input: unknown): number => {
    let prevented = 0
    handler!({ preventDefault: () => (prevented += 1) }, input)
    return prevented
  }

  // 首次按下：preventDefault + 关一次
  assert.equal(fire({ type: 'keyDown', key: 'w', control: true }), 1)
  assert.equal(closes, 1)
  // 长按 repeat：仍须 preventDefault（否则漏给默认菜单 Close / 页面自身），但不再关
  assert.equal(fire({ type: 'keyDown', key: 'w', control: true, isAutoRepeat: true }), 1)
  assert.equal(closes, 1)
  // 白名单外 / 非 keyDown：不拦也不关
  assert.equal(fire({ type: 'keyDown', key: 'w' }), 0)
  assert.equal(fire({ type: 'keyDown', key: 'w', control: true, shift: true }), 0)
  assert.equal(fire({ type: 'keyDown', key: 'q', control: true }), 0)
  assert.equal(fire({ type: 'keyUp', key: 'w', control: true }), 0)
  assert.equal(closes, 1)
})

test('cycleTabDirection：只认 Ctrl+Tab（next）/ Ctrl+Shift+Tab（prev），长按放行', () => {
  assert.equal(cycleTabDirection({ type: 'keyDown', key: 'Tab', control: true }), 'next')
  assert.equal(
    cycleTabDirection({ type: 'keyDown', key: 'Tab', control: true, shift: true }),
    'prev',
  )
  // 长按放行（浏览器按住 Ctrl+Tab 连续切换；与 Ctrl+W 的长按不连关不同）
  assert.equal(
    cycleTabDirection({ type: 'keyDown', key: 'Tab', control: true, isAutoRepeat: true }),
    'next',
  )
  // 无 Ctrl / keyUp / 其它键 / Alt / Meta 一律不算
  assert.equal(cycleTabDirection({ type: 'keyDown', key: 'Tab' }), null)
  assert.equal(cycleTabDirection({ type: 'keyDown', key: 'Tab', control: false }), null)
  assert.equal(cycleTabDirection({ type: 'keyUp', key: 'Tab', control: true }), null)
  assert.equal(cycleTabDirection({ type: 'keyDown', key: 'Tab', control: true, alt: true }), null)
  assert.equal(cycleTabDirection({ type: 'keyDown', key: 'Tab', control: true, meta: true }), null)
  assert.equal(cycleTabDirection({ type: 'keyDown', key: 'w', control: true }), null)
  assert.equal(cycleTabDirection(null), null)
  assert.equal(cycleTabDirection(undefined), null)
})

// ---------- isReloadKey：只认裸 F5 的 keyDown ----------

test('isReloadKey：只认 F5 的 keyDown（keyUp / 其它键 / 修饰键 / 长按都不算）', () => {
  assert.equal(isReloadKey({ type: 'keyDown', key: 'F5' }), true)
  assert.equal(isReloadKey({ type: 'keyUp', key: 'F5' }), false)
  assert.equal(isReloadKey({ type: 'keyDown', key: 'F5', isAutoRepeat: true }), false)
  assert.equal(isReloadKey({ type: 'keyDown', key: 'F5', control: true }), false)
  assert.equal(isReloadKey({ type: 'keyDown', key: 'F5', shift: true }), false)
  assert.equal(isReloadKey({ type: 'keyDown', key: 'F5', alt: true }), false)
  assert.equal(isReloadKey({ type: 'keyDown', key: 'F5', meta: true }), false)
  assert.equal(isReloadKey({ type: 'keyDown', key: 'F4' }), false)
  assert.equal(isReloadKey({ type: 'keyDown', key: 'r', control: true }), false)
  assert.equal(isReloadKey({ type: 'keyDown' }), false)
  assert.equal(isReloadKey(null), false)
  assert.equal(isReloadKey(undefined), false)
})

// ---------- 缩放：步进 / 边界 / 去重 ----------

test('nextZoomLevel：in 增 out 减，步进 ±0.5 并钳在 25%–500%', () => {
  assert.equal(nextZoomLevel(0, 'in'), ZOOM_STEP_LEVEL)
  assert.equal(nextZoomLevel(0, 'out'), -ZOOM_STEP_LEVEL)
  // 边界：不越出 Chromium 可显示范围（0.25 / 5.0 对应的 level）
  const minLevel = Math.log(0.25) / Math.log(1.2)
  const maxLevel = Math.log(5) / Math.log(1.2)
  assert.equal(nextZoomLevel(minLevel, 'out'), minLevel, '已到最小缩放不再继续减小')
  assert.equal(nextZoomLevel(maxLevel, 'in'), maxLevel, '已到最大缩放不再继续增大')
  assert.ok(nextZoomLevel(maxLevel - 0.1, 'in') <= maxLevel)
  assert.ok(nextZoomLevel(minLevel + 0.1, 'out') >= minLevel)
})

test('isDuplicateZoom：同方向 30ms 内只取一次，换方向 / 超时放行', () => {
  assert.equal(isDuplicateZoom('in', 1000, 'in', 1000), true, '同一次滚轮的第二次事件')
  assert.equal(isDuplicateZoom('in', 1000, 'in', 1000 + ZOOM_DEDUPE_MS - 1), true)
  assert.equal(isDuplicateZoom('in', 1000, 'in', 1000 + ZOOM_DEDUPE_MS), false, '窗口外放行')
  assert.equal(isDuplicateZoom('in', 1000, 'out', 1001), false, '反方向必须放行')
  assert.equal(isDuplicateZoom(null, 0, 'in', 1), false, '第一次事件')
})

// ---------- 右键菜单：对齐 Tauri 的裁剪（不给打印 / 另存为 / 更多工具） ----------
test('右键菜单：不含打印 / 另存为 / 更多工具（与 Tauri 的裁剪口径一致）', () => {
  const ls = labels(contextMenuTemplate(blankParams(), FULL_NAV)).filter(Boolean) as string[]
  for (const banned of ['打印', '另存为', '保存', '更多工具']) {
    assert.ok(!ls.includes(banned), `不该出现「${banned}」`)
  }
})

test('右键菜单：基础项齐备，且「设置」在最后（与 Shift+F1 同一入口）', () => {
  const items = contextMenuTemplate(blankParams(), FULL_NAV)
  const ls = labels(items).filter(Boolean) as string[]
  for (const want of ['返回', '前进', '重新加载', '复制', '剪切', '粘贴', '全选', '设置']) {
    assert.ok(ls.includes(want), `缺少「${want}」`)
  }
  assert.equal(ls[ls.length - 1], '设置', '「设置」应压在最后一项')
})

test('右键菜单：无链接时不给「复制链接地址」', () => {
  const ls = labels(contextMenuTemplate(blankParams(), FULL_NAV))
  assert.ok(!ls.includes('复制链接地址'))
  const withLink = labels(contextMenuTemplate({ ...blankParams(), linkURL: 'https://a.test/x' }, FULL_NAV))
  assert.ok(withLink.includes('复制链接地址'))
})

test('右键菜单：首尾与连续处不留空分隔线', () => {
  for (const params of [blankParams(), { ...blankParams(), linkURL: 'https://a.test/x' }]) {
    const items = contextMenuTemplate(params, FULL_NAV)
    assert.notEqual(items[0].label, null, '首项不能是分隔线')
    assert.notEqual(items[items.length - 1].label, null, '末项不能是分隔线')
    for (let i = 1; i < items.length; i++) {
      assert.ok(
        !(items[i].label === null && items[i - 1].label === null),
        `第 ${i} 项出现连续分隔线`
      )
    }
  }
})

test('右键菜单：导航不可用时返回/前进置灰（而不是隐藏）', () => {
  const items = contextMenuTemplate(blankParams(), NO_NAV)
  const back = items.find((i) => i.label === '返回')
  const fwd = items.find((i) => i.label === '前进')
  assert.equal(back?.enabled, false)
  assert.equal(fwd?.enabled, false)
  // 置灰项仍然在位：突然少一项比灰着更难用
  assert.ok(back && fwd)
})

test('右键菜单：复制放行「有选中文本」（editFlags 不及时更新的兜底）', () => {
  const copy = contextMenuTemplate(
    { ...blankParams(), selectionText: '选中的字' },
    FULL_NAV,
  ).find((i) => i.label === '复制')
  assert.equal(copy?.enabled, true, '有选中文本时复制应可用')
})

test('右键菜单：粘贴只在可编辑处可用（canPaste 且 isEditable）', () => {
  const paste = (p: ReturnType<typeof blankParams>) =>
    contextMenuTemplate(p, FULL_NAV).find((i) => i.label === '粘贴')?.enabled
  assert.equal(
    paste({ ...blankParams(), isEditable: true, editFlags: { canCopy: false, canCut: false, canPaste: true } }),
    true,
  )
  assert.equal(
    paste({ ...blankParams(), isEditable: false, editFlags: { canCopy: false, canCut: false, canPaste: true } }),
    false,
    '不可编辑处粘贴应置灰',
  )
})

// ---------- saveDialogOptions：对齐 save_dialog.rs ----------

test('saveDialogOptions：默认落点 = 下载目录 + 站点给的文件名', () => {
  // ⚠️ 期望值必须用 join 构造：Windows 上 join 产出反斜杠，写死 'D:/dl/a.zip' 会假红
  assert.equal(saveDialogOptions('a.zip', 'D:/dl').defaultPath, join('D:/dl', 'a.zip'))
})

test('saveDialogOptions：空文件名兜底为 download（空输入框比 "download" 更难用）', () => {
  assert.equal(saveDialogOptions('', 'D:/dl').defaultPath, join('D:/dl', 'download'))
  assert.equal(saveDialogOptions('   ', 'D:/dl').defaultPath, join('D:/dl', 'download'))
})

test('saveDialogOptions：取不到下载目录时不拼路径（退化成只有文件名）', () => {
  assert.equal(saveDialogOptions('a.zip', '').defaultPath, 'a.zip')
})

test('saveDialogOptions：按后缀收敛过滤器；无后缀时不给过滤器', () => {
  const z = saveDialogOptions('setup.exe', 'D:/dl')
  assert.deepEqual(z.filters, [{ name: 'exe 文件 (*.exe)', extensions: ['exe'] }])
  assert.equal(saveDialogOptions('noext', 'D:/dl').filters, undefined)
})

test('saveDialogOptions：开覆盖确认（对齐 save_dialog.rs 的 FOS_OVERWRITE_PROMPT）', () => {
  const props = saveDialogOptions('a.zip', 'D:/dl').properties ?? []
  assert.ok(props.includes('showOverwriteConfirmation'), '同名文件必须弹覆盖确认')
})

// ---------- 后退/前进落点守卫：内置 splash 页不可成为落点 ----------

test('isBuiltinUrl：识别 splash 的两种 URL 形态（scheme 与 wry 改写后的 localhost）', () => {
  assert.equal(isBuiltinUrl('splash://localhost/'), true)
  assert.equal(isBuiltinUrl('http://splash.localhost/'), true)
  assert.equal(isBuiltinUrl('https://splash.localhost/retry'), true)
  assert.equal(isBuiltinUrl('http://splash.localhost'), true)
  assert.equal(isBuiltinUrl('https://example.com/'), false)
  assert.equal(isBuiltinUrl('http://splash.localhost.evil.com/'), false, '形似主机名不得误判')
  assert.equal(isBuiltinUrl(''), false)
})

test('canHistoryGoBack：无上一条历史 → false（不得触发后退）', () => {
  const entries = [{ url: 'https://a.test/' }]
  assert.equal(canHistoryGoBack(entries, 0), false)
  assert.equal(canHistoryGoBack([], 0), false)
})

test('canHistoryGoBack：上一条是内置 splash 页 → false（移动端/桌面端都不许退回内置页）', () => {
  const entries = [
    { url: 'http://splash.localhost/' },
    { url: 'https://target.test/page' },
  ]
  assert.equal(canHistoryGoBack(entries, 1), false)
})

test('canHistoryGoBack：上一条是真实网页 → true（真实历史后退照常）', () => {
  const entries = [
    { url: 'http://splash.localhost/' },
    { url: 'https://target.test/a' },
    { url: 'https://target.test/b' },
  ]
  assert.equal(canHistoryGoBack(entries, 2), true)
})

test('canHistoryGoForward：下一条缺失或是内置 splash 页 → false；真实页面 → true', () => {
  assert.equal(canHistoryGoForward([{ url: 'https://a.test/' }], 0), false, '无下一条')
  const toSplash = [{ url: 'https://a.test/' }, { url: 'http://splash.localhost/' }]
  assert.equal(canHistoryGoForward(toSplash, 0), false)
  const toReal = [{ url: 'https://a.test/' }, { url: 'https://b.test/' }]
  assert.equal(canHistoryGoForward(toReal, 0), true)
})

test('右键菜单：相邻落点是内置 splash 页时「返回」置灰（不是裸 canGoBack 语义）', () => {
  const afterSplash = contextMenuTemplate(blankParams(), { canGoBack: false, canGoForward: true })
  assert.equal(afterSplash.find((i) => i.label === '返回')?.enabled, false)
  const realBack = contextMenuTemplate(blankParams(), { canGoBack: true, canGoForward: false })
  assert.equal(realBack.find((i) => i.label === '返回')?.enabled, true)
})
