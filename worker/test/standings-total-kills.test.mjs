#!/usr/bin/env node
// 花名册击杀数测试：node worker/test/standings-total-kills.test.mjs
// 击杀数（ADR 0013）原本只在逐局明细 match_results，standings 汇总没有。
// 花名册背面要显示「击杀数」且不增加请求，故在 standings SQL 加 total_kills 聚合列。
// 本测试守住两端：SQL 输出该列 + 前端确实消费它（防止只改一半）。

import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8')
const jsx = readFileSync(new URL('../../react-app/src/pages/RosterPage.jsx', import.meta.url), 'utf8')

let failed = 0
function ok(label, cond) {
  if (cond) console.log(`PASS ${label}`)
  else { console.error(`FAIL ${label}`); failed++ }
}

// ---- 后端：standings SQL 聚合击杀数 ----
// 文件里有 4 段同构 SQL（赛季结算 / standings / 奖池两处），必须锚定 /api/standings
const standingsRoute = src.indexOf("path === '/api/standings'")
const standingsStmt = src.slice(
  src.indexOf('SELECT p.id, p.name, p.avatar_url,', standingsRoute),
  src.indexOf('GROUP BY p.id', standingsRoute)
)
ok('/api/standings 聚合 total_kills', /COALESCE\(SUM\(mr\.kill_count\),\s*0\) as total_kills/.test(standingsStmt))
ok('total_kills 与 total_score 同一次聚合（零新增请求）',
  standingsStmt.includes('SUM(mr.score)') && standingsStmt.includes('total_kills'))
ok('沿用 match_results 别名 mr，JOIN 未变', /FROM match_results mr/.test(standingsStmt))
ok('存活率分母 match_count 仍在', /COUNT\(mr\.id\) as match_count/.test(standingsStmt))

// ---- 前端：消费新列并渲染「击杀数」 ----
ok('前端读 row.total_kills 累加', /killCount\s*\+=\s*row\.total_kills\s*\|\|\s*0/.test(jsx))
ok('statsById 派生 killCount', /killCount,/.test(jsx))
ok('背面格子标签改为「击杀数」', /stat-label">击杀数/.test(jsx))
ok('背面格子值取 st.killCount', /stat-value">\{st\.killCount\}/.test(jsx))
ok('旧「总局数」格子已移除', !/stat-label">总局数/.test(jsx))
ok('存活率分母仍用 totalMatches（保留）', /survivalCount \/ totalMatches/.test(jsx))

if (failed) { console.error(`\n${failed} 项失败`); process.exit(1) }
console.log('\n全部通过')
