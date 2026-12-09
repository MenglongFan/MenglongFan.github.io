#!/usr/bin/env node
// 罚金明细头像透传测试：node worker/test/fines-avatar.test.mjs
// 两层：① 源码守卫确认结算查询 SELECT 了 p.avatar_url；
// ② 用 spliceFunction 切出真实 calculateBottomThreeFines，断言 fines 对象透传头像。
// 金额算法本身由 fines.test.mjs 覆盖，这里只管头像字段不丢。

import { readFileSync } from 'node:fs'
import { spliceFunction } from './splice.mjs'

const src = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8')
const settle = src.slice(
  src.indexOf('async function settleSeason'),
  src.indexOf('export default')
)

let failed = 0
function ok(label, cond) {
  if (cond) console.log(`PASS ${label}`)
  else { console.error(`FAIL ${label}`); failed++ }
}
function eq(label, got, want) {
  const a = JSON.stringify(got), b = JSON.stringify(want)
  if (a === b) console.log(`PASS ${label}`)
  else { console.error(`FAIL ${label}\n  得到 ${a}\n  期望 ${b}`); failed++ }
}

// ---- 源码守卫：查询与响应两处都不能被改回去 ----
ok('结算查询 SELECT p.avatar_url', /SELECT p\.id, p\.name, p\.avatar_url,/.test(settle))
// fines.push 在 calculateBottomThreeFines 内，位置早于 settleSeason 定义，故守卫用全源码
ok('fines 对象透传 avatar_url', /avatar_url:\s*asc\[k\]\.avatar_url/.test(src))

const calculateBottomThreeFines = spliceFunction({
  from: 'const TIER_AMOUNTS_CENTS',
  to: '// 获取当前奖池余额',
  fn: 'calculateBottomThreeFines',
  label: 'src/index.js',
})

// 5 人全不同分：末位三人各缴 15 / 10 / 5，按 total_score 降序给榜
const standings = [
  { id: 1, name: 'A', total_score: 20, avatar_url: '/avatars/a.png' },
  { id: 2, name: 'B', total_score: 12, avatar_url: '/avatars/b.png' },
  { id: 3, name: 'C', total_score: 8, avatar_url: null },
  { id: 4, name: 'D', total_score: 5, avatar_url: 'https://example.com/d.png' },
  { id: 5, name: 'E', total_score: 3, avatar_url: '/avatars/e.png' },
]
const fines = calculateBottomThreeFines(standings)

eq('末位三人头像按下游顺序透传', fines.map((f) => f.avatar_url), [
  '/avatars/e.png',
  'https://example.com/d.png',
  null,
])
eq('头像透传不改变头像对应的玩家', fines.map((f) => f.player_id), [5, 4, 3])

// 并列组：同分项组内每人头像各自保留，不串位
const tied = [
  { id: 1, name: 'A', total_score: 20, avatar_url: '/a.png' },
  { id: 2, name: 'B', total_score: 5, avatar_url: '/b.png' },
  { id: 3, name: 'C', total_score: 5, avatar_url: '/c.png' },
  { id: 4, name: 'D', total_score: 5, avatar_url: '/d.png' },
]
const tiedFines = calculateBottomThreeFines(tied)
eq('并列组内头像逐人对应', tiedFines.map((f) => [f.player_id, f.avatar_url]), [
  [2, '/b.png'],
  [3, '/c.png'],
  [4, '/d.png'],
])

// 旧数据没有 avatar_url 列时，构造出的字段为 null，前端 Avatar 走首字占位而不报错
const legacy = [{ id: 1, name: 'X', total_score: 1 }]
const legacyFines = calculateBottomThreeFines([...legacy, ...standings.slice(0, 4)])
eq('缺少头像字段时归一为 null', legacyFines.find((f) => f.player_id === 1).avatar_url, null)

if (failed) { console.error(`\n${failed} 项失败`); process.exit(1) }
console.log('\n全部通过')
