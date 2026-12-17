// 赛季日历的日期计算：把赛季起止日落到月历格上。纯函数模块，不依赖 React / DOM。
//
// 三条口径：
//   1. 已结束：占 started_at → ended_at 的整段日期（缺 ended_at 时只占起始日）。
//   2. 进行中：从起始日铺到今天，右端不收口（仍在延续）。
//   3. 已暂存：后端不记录暂存时刻，ended_at 为空，只在起始日画一个锚点。
//      不臆造「暂存区间」—— 暂存不是一段已知时间。
//
// 月历按周一开头（中文习惯）。跨周的赛季在每一周里切成独立段，段与段之间
// 用平口相接，只有真正的起止日才收圆角。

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

// 'YYYY-MM-DD' → 本地时区 Date。不用 new Date(str)：那按 UTC 解析，跨时区会错一天。
function parseKey(key) {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d)
}

// 周一=0 … 周日=6
function weekdayMon(key) {
  return (parseKey(key).getDay() + 6) % 7
}

export function monthKeyOf(key) {
  return key ? key.slice(0, 7) : null
}

function monthKeysBetween(startKey, endKey) {
  const start = parseKey(startKey)
  const end = parseKey(endKey)
  const out = []
  let y = start.getFullYear()
  let m = start.getMonth()
  while (y < end.getFullYear() || (y === end.getFullYear() && m <= end.getMonth())) {
    out.push(`${y}-${pad2(m + 1)}`)
    m += 1
    if (m === 12) { m = 0; y += 1 }
  }
  return out
}

export function seasonRange(season, today) {
  const start = dateKeyOf(season.started_at)
  if (!start) return null
  const status = seasonStatus(season)
  if (status === 'ended') {
    const ended = dateKeyOf(season.ended_at)
    return { start, end: ended && ended >= start ? ended : start, ongoing: false }
  }
  if (status === 'active') {
    return { start, end: today >= start ? today : start, ongoing: true }
  }
  return { start, end: start, ongoing: false }
}

/**
 * 把赛季列表整理成月历模型。
 * months 按月升序（09 → 12）；每月的 ids 排序：进行中 → 已暂存 → 已结束，同态取更晚的。
 */
export function buildCalendar(seasons, today) {
  const rangeById = new Map()
  const seasonById = new Map()
  const touched = new Map()

  for (const s of seasons) {
    seasonById.set(s.id, s)
    const range = seasonRange(s, today)
    if (!range) continue
    rangeById.set(s.id, range)
    for (const mk of monthKeysBetween(range.start, range.end)) {
      if (!touched.has(mk)) touched.set(mk, new Set())
      touched.get(mk).add(s.id)
    }
  }

  const RANK = { active: 0, paused: 1, ended: 2 }
  const months = [...touched.keys()].sort().map((key) => {
    const [year, month] = key.split('-').map(Number)
    const ids = [...touched.get(key)].sort((a, b) => {
      const sa = seasonById.get(a)
      const sb = seasonById.get(b)
      const ra = rangeById.get(a)
      const rb = rangeById.get(b)
      const rankDiff = (RANK[seasonStatus(sa)] ?? 3) - (RANK[seasonStatus(sb)] ?? 3)
      if (rankDiff) return rankDiff
      if (ra.end !== rb.end) return ra.end < rb.end ? 1 : -1
      if (ra.start !== rb.start) return ra.start < rb.start ? 1 : -1
      return b - a
    })
    return { key, year, month, ids }
  })

  return {
    seasons,
    months,
    monthById: new Map(months.map((m) => [m.key, m])),
    seasonById,
    rangeById,
  }
}

// 默认视图：进行中的赛季落在「今天」所在的月份（= range.end 所在月），
// 第一眼看到当前进度；没有进行中的就取最近一个月里排第一的赛季。
export function defaultView(model) {
  if (!model.months.length) return { monthKey: null, id: null }
  for (const s of model.seasons) {
    if (seasonStatus(s) !== 'active') continue
    const range = model.rangeById.get(s.id)
    if (!range) continue
    const mk = monthKeyOf(range.end)
    if (model.monthById.has(mk)) return { monthKey: mk, id: s.id }
  }
  const last = model.months[model.months.length - 1]
  return { monthKey: last.key, id: last.ids[0] }
}

// 校验「月份 + 选中赛季」是否仍然成立。不成立时只能改月份，不擅自换掉用户
// 选中的赛季 —— 状态变化（如进行中→暂存）会把它的日期收口到起始日那一天。
export function normalizeView(view, model) {
  if (!model.months.length) return { monthKey: null, id: null }
  const id = view ? view.id : null
  const range = model.rangeById.get(id)
  if (!range) return defaultView(model)
  const mk = view.monthKey
  const month = model.monthById.get(mk)
  if (month && month.ids.includes(id)) return { monthKey: mk, id }
  const endMonth = monthKeyOf(range.end)
  const target = model.monthById.get(endMonth)
  if (target && target.ids.includes(id)) return { monthKey: endMonth, id }
  return { monthKey: monthKeyOf(range.start), id }
}

/**
 * 生成某个月的月历网格。
 * 每个 week = { key, days[7], segs[], lanes }；
 * seg = { season, range, startCol, len, cutL, cutR, lane }。
 * cutL / cutR 表示该段在左/右端是「续接」而非真实起止，应画平口。
 */
export function buildMonthGrid(model, monthKey, today) {
  const [year, month] = monthKey.split('-').map(Number)
  const first = new Date(year, month - 1, 1)
  const last = new Date(year, month, 0)
  const firstKey = ymd(first)
  const lastKey = ymd(last)

  const lead = (first.getDay() + 6) % 7 // 1 号前补几个上月尾日，凑满周一开头
  const cells = Math.ceil((lead + last.getDate()) / 7) * 7

  // 先把本月出现的赛季裁到 [1 号, 月末]，再按周切段
  const monthIds = model.monthById.get(monthKey)?.ids || []
  const clipped = []
  for (const id of monthIds) {
    const season = model.seasonById.get(id)
    const range = model.rangeById.get(id)
    if (!season || !range) continue
    const start = range.start > firstKey ? range.start : firstKey
    const end = range.end < lastKey ? range.end : lastKey
    if (start > end) continue
    clipped.push({ season, range, start, end })
  }

  const weeks = []
  for (let w = 0; w < cells / 7; w += 1) {
    const weekStart = new Date(year, month - 1, 1 - lead + w * 7)
    const weekStartKey = ymd(weekStart)
    const weekEnd = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + 6)
    const weekEndKey = ymd(weekEnd)

    const days = []
    for (let d = 0; d < 7; d += 1) {
      const date = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + d)
      const key = ymd(date)
      days.push({
        key,
        day: date.getDate(),
        inMonth: date.getFullYear() === year && date.getMonth() === month - 1,
        isToday: key === today,
      })
    }

    const segs = []
    for (const c of clipped) {
      if (c.end < weekStartKey || c.start > weekEndKey) continue
      const sKey = c.start > weekStartKey ? c.start : weekStartKey
      const eKey = c.end < weekEndKey ? c.end : weekEndKey
      const startCol = weekdayMon(sKey)
      const endCol = weekdayMon(eKey)
      segs.push({
        season: c.season,
        range: c.range,
        startCol,
        len: endCol - startCol + 1,
        cutL: sKey !== c.range.start,
        cutR: eKey !== c.range.end || c.range.ongoing,
      })
    }

    // 同一周内按起始列贪心分道：先开始的先占道。同一天交接的两个赛季
    // （前一个最后一天 = 后一个第一天）会自然落到相邻两道，不会互相盖住。
    segs.sort((a, b) => a.startCol - b.startCol || b.len - a.len)
    const laneEnds = []
    for (const sg of segs) {
      let lane = laneEnds.findIndex((end) => end < sg.startCol)
      if (lane === -1) {
        lane = laneEnds.length
        laneEnds.push(-1)
      }
      laneEnds[lane] = sg.startCol + sg.len - 1
      sg.lane = lane
    }
    segs.sort((a, b) => a.lane - b.lane || a.startCol - b.startCol)

    weeks.push({ key: weekStartKey, days, segs, lanes: laneEnds.length })
  }

  return { key: monthKey, year, month, weeks, count: monthIds.length }
}
