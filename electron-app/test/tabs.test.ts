/**
 * `tabs.ts` 页签集合的**纯规则**单测 —— 不启动 Electron、不建任何窗口。
 *
 * 为什么单独测：「关页签后激活谁」是典型的「错了也不报错」—— 只是焦点跳错页签，
 * 探针若只用 2 个页签（关唯一的激活项，左邻右邻恰好是同一个）还会假绿。
 * 规则必须与 Tauri 侧 `tabs.rs::close_tab_inner`（优先右邻，末位取左邻）逐字对齐。
 *
 * 运行：`pnpm run unit`（node --test 直接跑 .ts，零 Electron 依赖）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  canDetachTab,
  isPinnedHome,
  nextActiveLabelAfterClose,
  nextActiveLabelAfterCycle,
  shouldCloseTabAfterDownload,
} from '../src/main/tab-order.ts'

test('首页 = 列表第一项：只有首位是首页', () => {
  // 首页固定第一位（tab-order.ts::isPinnedHome）—— 与 Tauri tabs.rs::is_home_index 同口径。
  const labels = ['tab-1', 'tab-2', 'tab-3']
  assert.equal(isPinnedHome(labels, 'tab-1'), true)
  assert.equal(isPinnedHome(labels, 'tab-2'), false)
  assert.equal(isPinnedHome(labels, 'tab-3'), false)
})

test('首页判定：列表里不存在的 label / 空列表都不是首页（绝不误判成「关不掉」）', () => {
  assert.equal(isPinnedHome(['a'], 'zz'), false)
  assert.equal(isPinnedHome([], 'a'), false)
})

test('首页关不掉 ⇒ 关别家之后它仍固定在首位（不变式）', () => {
  const labels = ['home', 'b', 'c']
  assert.equal(isPinnedHome(labels, 'home'), true, '首页必须被拦下（closeTab 直接返回 false）')
  const afterCloseB = labels.filter((l) => l !== 'b')
  assert.equal(isPinnedHome(afterCloseB, 'home'), true, '关掉别的页签不会把首页顶走')
  // 关掉最后一个非首页后，首页仍是唯一且仍是首页（不会被「关到空 ⇒ 关宿主」带走）。
  assert.equal(isPinnedHome(labels.filter((l) => l !== 'b' && l !== 'c'), 'home'), true)
})

test('关闭中间页签 → 激活右邻', () => {
  // [a,b,c] 关 b(1) → c；旧实现删除后 findIndex 恒 -1，会错误激活 a
  assert.equal(nextActiveLabelAfterClose(['a', 'b', 'c'], 1), 'c')
})

test('关闭末位页签 → 激活左邻', () => {
  // [a,b,c] 关 c(2) → b（没有右邻）
  assert.equal(nextActiveLabelAfterClose(['a', 'b', 'c'], 2), 'b')
})

test('关闭首位页签 → 激活右邻', () => {
  // [a,b,c] 关 a(0) → b
  assert.equal(nextActiveLabelAfterClose(['a', 'b', 'c'], 0), 'b')
})

test('仅剩两个页签时两个方向都落到对方', () => {
  assert.equal(nextActiveLabelAfterClose(['a', 'b'], 0), 'b')
  assert.equal(nextActiveLabelAfterClose(['a', 'b'], 1), 'a')
})

test('关闭唯一页签 → null（交给调用方走关闭宿主语义）', () => {
  assert.equal(nextActiveLabelAfterClose(['only'], 0), null)
})

test('空列表 / 非法下标 → null，绝不抛错', () => {
  assert.equal(nextActiveLabelAfterClose([], 0), null)
  assert.equal(nextActiveLabelAfterClose([], -1), null)
  assert.equal(nextActiveLabelAfterClose(['a', 'b'], -1), null)
  assert.equal(nextActiveLabelAfterClose(['a', 'b'], 9), null)
})

test('下载后自动关页签：只有「从未提交文档」的页签才关（浏览器 target=_blank 下载语义）', () => {
  // 只为下载而开的新页签：下载响应不提交文档 ⇒ 关（浏览器下载完也关掉这个空页签）。
  assert.equal(shouldCloseTabAfterDownload(false), true)
  // 已加载页面的页签：页面里点下载时浏览器保留该页签 —— 关掉会把用户正在看的页面弄丢。
  assert.equal(shouldCloseTabAfterDownload(true), false)
})

test('Ctrl+Tab / Ctrl+Shift+Tab：首尾循环，与 Tauri cycle_tab_index 同一条', () => {
  const labels = ['home', 'b', 'c']
  // Ctrl+Tab（next）
  assert.equal(nextActiveLabelAfterCycle(labels, 'home', 'next'), 'b')
  assert.equal(nextActiveLabelAfterCycle(labels, 'b', 'next'), 'c')
  assert.equal(nextActiveLabelAfterCycle(labels, 'c', 'next'), 'home', '末位 next 回绕到首位')
  // Ctrl+Shift+Tab（prev）
  assert.equal(nextActiveLabelAfterCycle(labels, 'home', 'prev'), 'c', '首位 prev 回绕到末位')
  assert.equal(nextActiveLabelAfterCycle(labels, 'c', 'prev'), 'b')
  assert.equal(nextActiveLabelAfterCycle(labels, 'b', 'prev'), 'home')
})

test('Ctrl+Tab：页签数 ≤ 1 无可切换目标；激活 label 不在列表时回落到第一项', () => {
  assert.equal(nextActiveLabelAfterCycle([], 'a', 'next'), null)
  assert.equal(nextActiveLabelAfterCycle(['only'], 'only', 'next'), null)
  assert.equal(nextActiveLabelAfterCycle(['only'], 'only', 'prev'), null)
  assert.equal(nextActiveLabelAfterCycle(['a', 'b'], null, 'next'), 'a')
  assert.equal(nextActiveLabelAfterCycle(['a', 'b'], 'ghost', 'prev'), 'a')
})

test('拖出页签：首页不允许拖，其余页签允许，不存在的 label 拒绝', () => {
  const labels = ['home', 'b', 'c']
  assert.equal(canDetachTab(labels, 'home'), false, '首页固定第一位、不可拖出')
  assert.equal(canDetachTab(labels, 'b'), true)
  assert.equal(canDetachTab(labels, 'c'), true)
  assert.equal(canDetachTab(labels, 'ghost'), false)
  assert.equal(canDetachTab([], 'home'), false)
})
