// 赛季日历的日期计算。纯函数模块，不依赖 React / DOM。
//
// 口径：日历只标「已结束赛季的结束日」——
//   · 已结束：ended_at 的日期（旧数据缺 ended_at 时回退 started_at，保证还有入口）；
//   · 进行中 / 已暂存：没有结束日，不落在日历上（在页面下方「未结束赛季」区操作）。
// 月历按周一开头，固定 6 行（42 格），翻月时卡片高度不跳。

const pad2 = (n) => String(n).padStart(2, '0')

// 赛季三态：active 进行中 / paused 已暂存 / ended 已结束。
// 后端 seasons.status 是唯一真相；旧响应（只有 is_active）兜一次底。
// 实际被 lib/api.js re-export，全站仍从那里取。
export function seasonStatus(season) {
  if (!season) return null
  return season.status || (season.is_active ? 'active' : 'ended')
}

export function ymd(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

export function todayKey() {
  return ymd(new Date())
}

// 'YYYY-MM-DD...' → 'YYYY-MM-DD'；缺失或不合法返回 null。
export function dateKeyOf(value) {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(value || ''))
  return m ? m[1] : null
}

export function monthKeyOf(key) {
  return key ? key.slice(0, 7) : null
}

// 月份键 ±1：'2026-12' + 1 → '2027-01'
export function shiftMonth(monthKey, delta) {
  const [y, m] = monthKey.split('-').map(Number)
  const d = new Date(y, m - 1 + delta, 1)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`
}

// 最近有结束记录的月份（'YYYY-MM'）：所有结束日里最晚一天所在月；没有记录返回 null。
// 首页默认停在这个月（没有结束记录时才回退到本月），翻月由页面自己持有状态。
export function latestEndedMonth(endedByDate) {
  let max = null
  for (const key of endedByDate.keys()) {
    if (max === null || key > max) max = key
  }
  return max ? monthKeyOf(max) : null
}

// 已结束赛季按结束日归档：Map<'YYYY-MM-DD', season[]>；同日按结束时间晚的在前。
export function groupEndedByDate(seasons) {
  const map = new Map()
  for (const s of seasons) {
    if (seasonStatus(s) !== 'ended') continue
    // ended_at 缺失的旧数据回退到起始日，否则这条赛季在页面上没有任何入口
    const key = dateKeyOf(s.ended_at) || dateKeyOf(s.started_at)
    if (!key) continue
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(s)
  }
  for (const list of map.values()) {
    list.sort((a, b) => String(b.ended_at || '').localeCompare(String(a.ended_at || '')) || b.id - a.id)
  }
  return map
}

/**
 * 某个月的月历网格：固定 6 周 × 7 天（周一起头），首尾补相邻月份的日期并置灰。
 * 返回 { key, year, month, weeks[6][7], days[42] }；
 * day = { key, day, inMonth, isToday }。
 */
export function buildMonthGrid(monthKey, today) {
  const [year, month] = monthKey.split('-').map(Number)
  const first = new Date(year, month - 1, 1)
  const lead = (first.getDay() + 6) % 7 // 周一=0：1 号前补几个上月尾日
  const days = []
  for (let i = 0; i < 42; i += 1) {
    const date = new Date(year, month - 1, 1 - lead + i)
    const key = ymd(date)
    days.push({
      key,
      day: date.getDate(),
      inMonth: date.getFullYear() === year && date.getMonth() === month - 1,
      isToday: key === today,
    })
  }
  const weeks = []
  for (let w = 0; w < 6; w += 1) weeks.push(days.slice(w * 7, w * 7 + 7))
  return { key: monthKey, year, month, weeks, days }
}
