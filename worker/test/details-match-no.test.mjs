#!/usr/bin/env node
// 逐局明细局号测试：node worker/test/details-match-no.test.mjs
// SQL 脱离 D1 跑不了，所以分两层：① 源码守卫确认 details 查询真的带上了 match_no；
// ② 用与 SQL 同式的 JS 实现对拍边界用例（同分钟、同秒、played_at 缺失）。
// 口径：赛季内按 played_at 升序，最早=1、最新=N；同秒用 id 次级键。

import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8')
const handler = src.slice(
  src.indexOf('// GET /api/player/:id/details'),
  src.indexOf('// POST /api/match')
)

let failed = 0
function eq(label, got, want) {
  const a = JSON.stringify(got), b = JSON.stringify(want)
  if (a === b) console.log(`PASS ${label}`)
  else { console.error(`FAIL ${label}\n  得到 ${a}\n  期望 ${b}`); failed++ }
}
function ok(label, cond) {
  if (cond) console.log(`PASS ${label}`)
  else { console.error(`FAIL ${label}`); failed++ }
}

// ---- 源码守卫：SQL 字段名和分支不能被改回去 ----
ok('details 查询带 AS match_no', handler.includes('AS match_no'))
ok('played_at 为 NULL 时给 null', /CASE WHEN m\.played_at IS NULL THEN NULL/.test(handler))
ok('局号按 played_at 升序', handler.includes('x.played_at < m.played_at'))
ok('同秒用 id 次级键', handler.includes('x.played_at = m.played_at AND x.id <= m.id'))

// ---- 与 SQL 同式的规格实现 ----
function matchNo(match, all) {
  if (match.played_at == null) return null
  return all.filter((x) =>
    x.played_at < match.played_at ||
    (x.played_at === match.played_at && x.id <= match.id)
  ).length
}

const all = [
  { id: 1, played_at: '2026-12-07 05:15:33' },
  { id: 2, played_at: '2026-12-07 05:15:57' }, // 同分钟、不同秒
  { id: 3, played_at: '2026-12-07 06:01:10' }, // 同秒同局的另一场（tie-break 用）
  { id: 4, played_at: '2026-12-07 06:01:10' },
  { id: 5, played_at: null },                  // 历史局
]

eq('同分钟不同秒 → 1 / 2', [1, 2].map((id) => matchNo(all[id - 1], all)), [1, 2])
eq('同秒按 id 分出先后 → 3 / 4', [3, 4].map((id) => matchNo(all[id - 1], all)), [3, 4])
eq('played_at 缺失 → null', matchNo(all[4], all), null)

// 与赛季页口径一致：赛季页按 played_at DESC 全序排序，局号 = 总数 - 下标。
// 注意赛季页当前 sort 未带 id 次级键；真实数据无同秒对局，所以不同秒处必然一致。
function seasonPageNo(match) {
  const sorted = all
    .filter((x) => x.played_at != null)
    .sort((a, b) => b.played_at.localeCompare(a.played_at))
  const i = sorted.findIndex((x) => x.id === match.id)
  return i < 0 ? null : sorted.length - i
}
eq('不同秒的局号与赛季页一致', [1, 2].map((id) => seasonPageNo(all[id - 1])), [1, 2])
eq('局号连续无跳号', [1, 2, 3, 4].map((id) => matchNo(all[id - 1], all)), [1, 2, 3, 4])

if (failed) { console.error(`\n${failed} 项失败`); process.exit(1) }
console.log('\n全部通过')
