import { useState, useEffect, useRef, useMemo, useLayoutEffect, useCallback } from 'react'
import { api, getDefaultSeasonName, seasonStatus, SEASON_STATUS_TEXT } from '../lib/api'
import { buildCalendar, buildMonthGrid, normalizeView, todayKey } from '../lib/seasonCalendar'
import { useAuth } from '../lib/auth'
import { useAuthGate } from '../lib/authGate'
import Avatar from '../components/Avatar'
import PageHead from '../components/PageHead'
import GoldButton from '../components/GoldButton'
import RankRow from '../components/RankRow'

// 新建赛季：勾选 5-10 名参赛选手
function SeasonCreate({ players, submitRef }) {
  const [name, setName] = useState(getDefaultSeasonName())
  const [selected, setSelected] = useState(() => new Set(players.map((p) => p.id)))

  const toggle = (id) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else {
        if (next.size >= 10) return prev
        next.add(id)
      }
      return next
    })
  }

  const selectAll = () => setSelected(new Set(players.slice(0, 10).map((p) => p.id)))
  const clearAll = () => setSelected(new Set())

  const count = selected.size
  const countClass = (count < 5 || count > 10) ? 'warn' : 'ok'

  submitRef.current = () => ({ name: name.trim(), ids: Array.from(selected) })

  return (
    <>
      <div className="sort-hint">勾选本赛季的参赛选手（<b>5-10 人</b>），整个赛季期间选手不变。</div>
      <div className="pick-actions">
        <button onClick={selectAll}>全选</button>
        <button onClick={clearAll}>清空</button>
      </div>
      <div className="player-pick-list">
        {players.map((p) => {
          const isSel = selected.has(p.id)
          return (
            <div key={p.id} className={`player-pick ${isSel ? 'selected' : ''}`} onClick={() => toggle(p.id)}>
              <Avatar url={p.avatar_url} name={p.name} className="pick-avatar" />
              <div className="check">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round"><path d="M20 6L9 17l-5-5" /></svg>
              </div>
              <label onClick={(e) => { e.preventDefault(); toggle(p.id) }}>{p.name}</label>
            </div>
          )
        })}
      </div>
      <div className={`player-count ${countClass}`}>已选 {count} 人</div>
      <div className="form-group" style={{ marginTop: 16 }}>
        <label className="form-label">赛季名称</label>
        <input className="form-input" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
    </>
  )
}

// 空数组常量：standings 为空时保证 effect 依赖引用稳定，避免反复重跑
const EMPTY = []

/**
 * 逐局战绩：滚轮翻局，一次手势正好一局。
 *
 * 原先的做法是「先露 3 局 + 展开全部」——展开后一屏能看到两局半，落点全看滚了多少像素，
 * 想对比第 4 局和第 5 局得自己找位置。这里换成翻页式：
 * 容器高度做成**正好一局**，靠 scroll-snap 把落点对齐到块边界，滚轮一格就是一局。
 *
 * 两个坑：
 * 1. **容器高度不能写死** —— 一局的高度随参赛人数变。用 JS 量出第一块的高度写进
 *    CSS 变量 `--one-match`，再用 ResizeObserver 跟着块高走（人数或窗口宽度变了要重量）。
 * 2. **wheel 必须用原生非被动监听**。React 17+ 把 wheel 注册成 passive，
 *    `onWheel` 里 `preventDefault()` 不生效（控制台还会警告），所以只能
 *    `addEventListener('wheel', h, { passive: false })`。
 *
 * 第三个坑（踩过）：**量高度只能用 offsetHeight / offsetTop，不能用
 * getBoundingClientRect()**。弹窗打开时带 `scrollOpen` 动画（scale(0.96) → 1），
 * 而 ResizeObserver 的首次回调是异步的、可能落在动画中途 —— 那时 rect 拿到的是
 * **被 transform 缩过的值**（实测 386 被量成 382.37），写进 `--one-match` 后容器就比
 * 一局矮 4px，每局底部被裁掉一条。而且 RO 报的是 border-box，transform 变化不触发回调，
 * 这个错值会一直挂着不自愈。offsetHeight / offsetTop 是布局值，不受 transform 影响。
 */
function MatchPager({ matches }) {
  const vpRef = useRef(null)
  const [active, setActive] = useState(0) // 数组下标（0 = 最新一局）；局号 = count - active
  const lockRef = useRef(0)               // 手势锁：同一次滚轮手势里只翻一局
  const strideRef = useRef(0)             // 相邻两块的顶边差 = 块高 + 10px 块间距

  const count = matches ? matches.length : 0

  // 量出一局的高度（= 容器高度）与步进。只在真的变了才写变量，避免 ResizeObserver 自激。
  useLayoutEffect(() => {
    const vp = vpRef.current
    if (!vp || count === 0) return
    const first = vp.querySelector('.match-block')
    if (!first) return
    const measure = () => {
      const blocks = vp.querySelectorAll('.match-block')
      if (!blocks.length) return
      const h = blocks[0].offsetHeight
      if (!h) return
      const cur = parseFloat(vp.style.getPropertyValue('--one-match')) || 0
      if (Math.abs(cur - h) > 0.5) vp.style.setProperty('--one-match', `${h}px`)
      // 相邻两块的顶边差含 margin，不能只拿块高当步进，否则每翻一局会累积 10px 漂移
      strideRef.current = blocks[1] ? blocks[1].offsetTop - blocks[0].offsetTop : h
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(first)
    return () => ro.disconnect()
  }, [count, matches])

  const indexAt = useCallback(() => {
    const vp = vpRef.current
    if (!vp) return 0
    const stride = strideRef.current || vp.clientHeight
    return Math.round(vp.scrollTop / stride)
  }, [])

  const goTo = useCallback((i) => {
    const vp = vpRef.current
    if (!vp) return
    const blocks = vp.querySelectorAll('.match-block')
    if (!blocks.length) return
    const target = blocks[Math.max(0, Math.min(blocks.length - 1, i))]
    // .match-scroller 是 position:relative，所以块的 offsetTop 就是它在内容里的位置，
    // 也就是要滚到的 scrollTop（容器上下无内边距无边框，不用再补偿）
    vp.scrollTo({ top: target.offsetTop, behavior: 'smooth' })
  }, [])

  // 滚轮：一格手势 = 一局。到两端就不拦了，让外层弹窗接着滚。
  useEffect(() => {
    const vp = vpRef.current
    if (!vp || count < 2) return
    const onWheel = (e) => {
      if (e.ctrlKey || e.deltaY === 0) return // 缩放 / 横向滚，交回默认
      const dir = e.deltaY > 0 ? 1 : -1
      const atTop = vp.scrollTop <= 1
      const atBottom = vp.scrollTop >= vp.scrollHeight - vp.clientHeight - 1
      if ((dir < 0 && atTop) || (dir > 0 && atBottom)) return
      e.preventDefault()
      const now = performance.now()
      if (now - lockRef.current < 350) return // 同一次手势里剩下的 wheel 事件直接丢掉
      lockRef.current = now
      goTo(indexAt() + dir)
    }
    vp.addEventListener('wheel', onWheel, { passive: false })
    return () => vp.removeEventListener('wheel', onWheel)
  }, [count, goTo, indexAt])

  const onScroll = () => {
    const i = indexAt()
    setActive((prev) => (prev === i ? prev : Math.max(0, Math.min(count - 1, i))))
  }

  // 键盘：监听挂在 document 上，**不能挂在滚动器上**。
  // 滚动器虽然 tabIndex={0}，但打开弹窗时焦点在 <body>（按钮点完焦点不进来），
  // 用户按 ↑↓ 时事件根本到不了它 —— 提示写着「滚轮 / ↑↓ 翻局」却按不动，就是这个原因。
  // 挂 document 就得自己判断「现在该不该接管」，四条放行规则：
  //   1) 带修饰键（⌘/Ctrl/Alt）—— 那是浏览器/系统快捷键；
  //   2) 焦点在输入框/可编辑区里 —— 别抢它的上下键；
  //   3) 自己不在视口里（弹窗关了、在别的路由上）—— 别越界；
  //   4) 不是这几个键 —— 一概不动。
  // 只处理一次：原来那个元素上的 onKeyDown 必须去掉，否则焦点在滚动器上时
  // 元素处理器和这里会各翻一局（一次按键翻两局）。
  useEffect(() => {
    const vp = vpRef.current
    if (!vp || count < 2) return
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const t = e.target
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
      const r = vp.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) return
      if (r.bottom <= 0 || r.top >= window.innerHeight) return
      if (e.key === 'Home') { e.preventDefault(); goTo(0); return }
      if (e.key === 'End') { e.preventDefault(); goTo(count - 1); return }
      const step = { ArrowDown: 1, ArrowRight: 1, PageDown: 1, ArrowUp: -1, ArrowLeft: -1, PageUp: -1 }[e.key]
      if (!step) return
      // 不 preventDefault 的话，弹窗背后的页面会跟着滚
      e.preventDefault()
      goTo(indexAt() + step)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [count, goTo, indexAt])

  return (
    <div className="match-section">
      <div className="match-hd">
        <h3>逐局战绩</h3>
        {/* 窄屏下 .match-hd 是 flex + space-between，右侧 flex-shrink:0，
            所以标签要短：「第 5 局 · 共 5 局」在 320px 会把标题挤出去 */}
        <span>{matches ? (count > 0 ? `第 ${count - active} / ${count} 局` : '0 局') : '读取中'}</span>
      </div>

      {matches && count === 0 && <div className="prize-empty">暂无对局记录</div>}

      {count > 0 && (
        <>
          {/* 提示放在滚动器**上方**：放下面会被弹窗自身的滚动切掉，等于没有 */}
          {count > 1 && <div className="match-hint">滚轮 / ↑↓ 翻局 · 一次一局</div>}
          <div
            className="match-scroller"
            ref={vpRef}
            tabIndex={0}
            role="group"
            aria-label={`逐局战绩，共 ${count} 局，滚轮或上下方向键翻局`}
            onScroll={onScroll}
          >
            {matches.map((m, mi) => (
              <div className="match-block" key={m.id}>
                <div className="match-block-hd">
                  <span className="match-no">第 {count - mi} 局</span>
                  <span className="match-date">
                    {m.played_at ? m.played_at.slice(5, 16).replace('T', ' ') : '—'}
                  </span>
                </div>
                {m.rows.map((r) => (
                  <div className="match-row" key={r.player_id}>
                    <span className="m-rank">{r.rank}</span>
                    <span className="m-name">{r.name}</span>
                    <span className={`stamp ${r.is_survivor ? 'alive' : 'dead'}`}>
                      {r.is_survivor ? '存' : '亡'}
                    </span>
                    {r.is_first_reveal ? (
                      <span className="stamp reveal" title="本局最先亮将（+1 分）">亮</span>
                    ) : null}
                    {r.kill_count > 0 ? (
                      <span className="stamp kill" title={`本局击杀 ${r.kill_count} 次（+${r.kill_count} 分）`}>
                        杀{r.kill_count}
                      </span>
                    ) : null}
                    <span className="m-score">{r.score}分</span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

/**
 * 「赛季 → 查看」的内容，两块：
 *  1) 个人总榜 —— 点行展开该选手的逐局战绩（复用积分榜那套 .rank-detail）
 *  2) 整赛季逐局战绩 —— 一局一块，列出该局所有人的名次 / 得分 / 存亡
 *
 * 后端没有「整赛季所有对局」的接口，这里拉每个选手的 /details 后按 match_id 归并，
 * 目的是不改 Worker、不重新部署后端。选手数就是 5-10，并行发一轮请求即可；
 * 而且归并结果与「点行展开」共用同一份数据 —— 展开时不再发请求，点了就开。
 *
 * 布局要求（用户提的）：**永远不要出现滚动条**，总榜和逐局战绩都要看得见。
 * 参赛最多 10 人，所以：宽屏排成左右两栏（总榜在左、逐局战绩在右），两块不再
 * 互相抢高度；窄屏退回上下两段，总榜这块按「拿到多少高度 / 几个人」自己算行高
 * （--row-h），人少就原样铺开、人多就整行等比压一点，尽量压到不用滚。
 */
function SeasonDetail({ season, standings }) {
  const [openId, setOpenId] = useState(null)
  // null = 读取中；否则是 playerId -> 逐局数组
  const [byPlayer, setByPlayer] = useState(null)
  const ranksRef = useRef(null)

  const list = standings || EMPTY

  const maxScore = useMemo(
    () => list.reduce((m, p) => Math.max(m, p.total_score || 0), 1),
    [list]
  )

  useEffect(() => {
    if (!season || list.length === 0) { setByPlayer({}); return }
    let alive = true
    Promise.all(
      list.map((p) =>
        api(`/api/player/${p.id}/details?season_id=${season.id}`)
          .then((d) => [p.id, d.details || []])
          .catch(() => [p.id, []])
      )
    ).then((pairs) => { if (alive) setByPlayer(Object.fromEntries(pairs)) })
    return () => { alive = false }
  }, [season, list])

  // 按 match_id 归并成「每一局」：时间倒序，局内按名次升序
  const matches = useMemo(() => {
    if (!byPlayer) return null
    const map = new Map()
    for (const p of list) {
      for (const r of byPlayer[p.id] || []) {
        if (!map.has(r.id)) map.set(r.id, { id: r.id, played_at: r.played_at, rows: [] })
        // 注意 r.id 是 match_id（同一局里每个人都相同），必须另带 player_id 才能当 key
        map.get(r.id).rows.push({ ...r, player_id: p.id, name: p.name })
      }
    }
    const arr = [...map.values()]
      .sort((a, b) => String(b.played_at).localeCompare(String(a.played_at)))
    for (const m of arr) m.rows.sort((a, b) => a.rank - b.rank)
    return arr
  }, [byPlayer, list])

  // match_id -> 局号。后端 matches 表没有 match_no 列，局号只能按时间倒序推：
  // 最新的那局是最后一局。个人明细和下方「逐局战绩」共用这一份推导，
  // 两处标的局号必然一致（played_at 精确到秒，排序是严格全序，不会串号）。
  //
  // 为什么非标局号不可：界面上的日期只到分钟，同一分钟内开的两局会显示成
  // 完全一样的两行（真实数据里就有 05:15:57 和 05:15:33），不标局号根本分不清。
  const matchNoById = useMemo(() => {
    const m = new Map()
    if (matches) matches.forEach((x, i) => m.set(x.id, matches.length - i))
    return m
  }, [matches])

  // 行高自适应。总榜这块能拿到多少高度，**必须从视口往下减**，不能读 el.clientHeight：
  // 弹窗高度是 auto（内容多高就多高，只受 max-height 封顶），而 .season-ranks 又随内容伸缩，
  // 拿 clientHeight 去算就是自己咬自己 —— 行高改小 → 内容变矮 → 弹窗变矮 → 下次算出来更小，
  // 一路棘轮到下限，而且这个错值还是个自洽的固定点，再也不会自己回来
  // （踩过：800px 宽下 61px 掉成 48px，10 人榜被压出内滚）。
  //
  //   65px = 自然高度（不压缩），48px = 压到底（再小头像和两行字就要打架）。
  // 压完还是不够就交给内滚兜底 —— 只会在「10 人 + 窄屏」同时出现，这时
  // 用 data-overflow / data-at-end 在列表底部点一层渐隐，提示「下面还有人」。
  // 没有滚动条就只剩这个提示了，不给的话 7-10 名看起来像不存在。
  useLayoutEffect(() => {
    const el = ranksRef.current
    if (!el) return
    const GAP = 9
    const ROW_MIN = 48
    const ROW_MAX = 65

    const setAttr = (k, v) => { if (el.dataset[k] !== v) el.dataset[k] = v }
    const syncFade = () => {
      const over = el.scrollHeight - el.clientHeight
      setAttr('overflow', over > 2 ? '1' : '0')
      setAttr('atEnd', over > 2 && el.scrollTop < over - 2 ? '0' : '1')
    }

    // 视口高度 − 弹窗外内边距与边框 − 页头页脚 − 主体上下内边距
    //   − 列标题（含其下边距，用 el.offsetTop 取，见下）−（上下两段时）逐局战绩那一块
    // 全是布局值（offsetHeight / offsetTop / computed padding），不受弹窗打开动画的
    // transform 影响；弹窗自身的高度**故意不参与**，因为它是 auto、会跟着行高变。
    const avail = () => {
      const modal = el.closest('.modal')
      if (!modal) return el.clientHeight
      const body = el.closest('.modal-body')
      const overlay = modal.parentElement
      const header = modal.querySelector('.modal-header')
      const footer = modal.querySelector('.modal-footer')
      const det = el.closest('.season-detail')
      const stacked = det && getComputedStyle(det).flexDirection === 'column'
      const match = stacked ? modal.querySelector('.match-section') : null
      const px = (v) => parseFloat(v) || 0
      const ov = getComputedStyle(overlay)
      const bd = getComputedStyle(body)
      const md = getComputedStyle(modal)
      return window.innerHeight
        - px(ov.paddingTop) - px(ov.paddingBottom)
        - px(md.borderTopWidth) - px(md.borderBottomWidth)
        - (header ? header.offsetHeight : 0)
        - (footer ? footer.offsetHeight : 0)
        - px(bd.paddingTop) - px(bd.paddingBottom)
        // .season-col 是 position:relative，所以 el.offsetTop 正好等于
        // 「列标题高度 + 它的下边距」——比手写 colHd.offsetHeight + marginBottom 稳
        - el.offsetTop
        - (match ? match.offsetHeight : 0)
    }

    const apply = () => {
      const n = el.children.length
      if (!n) return
      const fit = (avail() - GAP * (n - 1)) / n
      const h = Math.max(ROW_MIN, Math.min(ROW_MAX, Math.floor(fit)))
      const cur = parseFloat(el.style.getPropertyValue('--row-h')) || 0
      // 只在真的变了才写，避免 ResizeObserver 自激
      if (Math.abs(cur - h) > 0.5) el.style.setProperty('--row-h', `${h}px`)
      // 写完再读一次溢出量（新行高下的）
      syncFade()
    }
    apply()
    // 观察 el 是为了跟着「窗口变了 / 逐局战绩那一块变高了」重量；
    // 行高本身由 avail() 决定，不会反过来把 avail() 改小，所以不会自激。
    const ro = new ResizeObserver(apply)
    ro.observe(el)
    el.addEventListener('scroll', syncFade, { passive: true })
    return () => { ro.disconnect(); el.removeEventListener('scroll', syncFade) }
  }, [list.length])

  const toggle = (p, e) => {
    const next = openId === p.id ? null : p.id
    setOpenId(next)
    // 展开后明细可能落在可视区外，滚进来看。这块是内滚容器，所以用 nearest 而不是 start，
    // 免得已经看得见的行被顶到顶上。
    // 注意 currentTarget 必须在事件回调里**同步**取出来：React 处理完就把合成事件的
    // currentTarget 置空了，等到 rAF 里再读就是 null（踩过：静默抛 TypeError）。
    const el = e && e.currentTarget
    if (next && el) {
      requestAnimationFrame(() => {
        if (el.isConnected) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      })
    }
  }

  if (list.length === 0) {
    return <div className="prize-empty">该赛季暂无对局记录</div>
  }

  const loading = byPlayer === null

  return (
    // .season-detail 不只是个包裹：它把弹窗主体改成「总榜可伸缩 + 逐局战绩固定在下」，
    // 宽屏下再横过来排成两栏。见 global.css 的 .modal:has(.season-detail)。
    <div className="season-detail">
      {/* 个人总榜：这块自己伸缩，不跟逐局战绩抢高度 */}
      <div className="season-col">
        <div className="season-col-hd">
          <h3>个人总榜</h3>
          <span>{list.length} 人</span>
        </div>
        <div className="season-ranks" ref={ranksRef}>
          {list.map((p, i) => {
            const open = openId === p.id
            const rows = byPlayer ? (byPlayer[p.id] || []) : null
            return (
              <div
                key={p.id}
                className={`rank-item-static expandable${open ? ' is-open' : ''}`}
                role="button"
                tabIndex={0}
                aria-expanded={open}
                onClick={(e) => toggle(p, e)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    toggle(p, e)
                  }
                }}
              >
                {/* 名次取后端的并列名次，不用下标 —— 同积分同存活必须并列（见积分榜同款说明） */}
                <RankRow player={p} rank={p.rank ?? i + 1} maxScore={maxScore} animateIndex={i} />
                <div className={`rank-detail ${open ? 'show' : ''}`}>
                  {open && (loading ? (
                    <div className="detail-note">加载中...</div>
                  ) : rows.length === 0 ? (
                    <div className="detail-note">暂无对局记录</div>
                  ) : (
                    rows.map((d) => (
                      <div className="detail-row" key={d.id}>
                        <span className="d-left">
                          <span className="d-top">
                            <span className={`stamp ${d.is_survivor ? 'alive' : 'dead'}`}>
                              {d.is_survivor ? '存' : '亡'}
                            </span>
                            {/* 与积分榜 PlayerDetail 同口径：亮/杀恒渲染，无值时 ghost 占位保槽宽，
                                避免局号与名次随印章数量漂移。 */}
                            <span
                              className={`stamp reveal${d.is_first_reveal ? '' : ' ghost'}`}
                              title={d.is_first_reveal ? '本局最先亮将（+1 分）' : undefined}
                            >亮</span>
                            <span
                              className={`stamp kill${d.kill_count > 0 ? '' : ' ghost'}`}
                              title={d.kill_count > 0 ? `本局击杀 ${d.kill_count} 次（+${d.kill_count} 分）` : undefined}
                            >杀{d.kill_count > 0 ? d.kill_count : 0}</span>
                            {matchNoById.has(d.id) && (
                              <span className="d-no">第 {matchNoById.get(d.id)} 局</span>
                            )}
                          </span>
                          <span className="d-date">
                            {d.played_at ? d.played_at.slice(5, 16).replace('T', ' ') : '—'}
                          </span>
                        </span>
                        <span className="d-rank">第 {d.rank} 名</span>
                        <span className="score-val">{d.score}分</span>
                      </div>
                    ))
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {/* 逐局战绩：滚轮翻局，一次一局。标题、局号与空态都由 MatchPager 自己渲染。
          这一段不参与伸缩（flex:0 0 auto），永远整块可见。 */}
      <MatchPager matches={matches} />
    </div>
  )
}

// ============ 赛季日历（月历布局） ============
//
// 原先是一叠行：每行只有日期字符串，赛季跨了几天、前后是否衔接、哪个月空闲
// 都看不出来。改成月历格后：格子里是「日」，赛季是横铺在日期上的条，跨周/
// 跨月自动接续，同一天交接的两个赛季自然分到相邻两道。
//
// 交互：月历负责「看和选」，选中的赛季在下方操作卡里给暂存/恢复/结束/查看。
// 这样按钮不用塞进 20px 高的格子里，手机上也不会点错。

const WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日']

// 月历里的一条赛季段 = 某赛季落在某一周里的部分（跨周拆成多段）。
function SeasonBar({ seg, selected, onSelect }) {
  const s = seg.season
  const st = seasonStatus(s)
  const r = seg.range
  const when = r.start === r.end ? r.start : `${r.start} → ${r.end}`
  const label = `${s.name}，${when}，${s.match_count}局，${SEASON_STATUS_TEXT[st]}`
  const cls = [
    'cal-bar', `st-${st}`,
    selected ? 'is-sel' : '',
    seg.cutL ? 'cut-l' : '',
    seg.cutR ? 'cut-r' : '',
    // 不到 3 列宽放不下「名字 + 局数」：只留居中的局数，名字交给 title / 下方操作卡
    seg.len < 3 ? 'is-num' : '',
  ].filter(Boolean).join(' ')
  return (
    <button
      type="button"
      className={cls}
      style={{ gridColumn: `${seg.startCol + 1} / span ${seg.len}`, gridRow: seg.lane + 1 }}
      aria-pressed={selected}
      aria-label={label}
      title={label}
      onClick={() => onSelect(s.id)}
    >
      {/* 「N局」恒在；短条（.is-num）藏掉名字只留局数，避免挤出「7 …」这种碎屑 */}
      <span className="cal-bar-name">{s.name}</span>
      <span className="cal-bar-n">{s.match_count}局</span>
    </button>
  )
}

function SeasonCalendar({ calendar, grid, cur, onMonth, onSelect }) {
  const tabsRef = useRef(null)
  const years = calendar.months.map((m) => m.year)
  const multiYear = Math.min(...years) !== Math.max(...years)

  // 月份多到横向溢出时，把当前月标签滚进标签条自己的可视区。
  // 不调 scrollIntoView：那会连页面一起滚。
  useEffect(() => {
    const bar = tabsRef.current
    if (!bar) return
    const el = bar.querySelector('.cal-tab.is-on')
    if (!el) return
    const left = el.offsetLeft
    const right = left + el.offsetWidth
    if (left < bar.scrollLeft) bar.scrollTo({ left, behavior: 'smooth' })
    else if (right > bar.scrollLeft + bar.clientWidth) {
      bar.scrollTo({ left: right - bar.clientWidth, behavior: 'smooth' })
    }
  }, [cur.monthKey])

  return (
    <div className="season-cal">
      <div className="cal-tabs" ref={tabsRef} role="group" aria-label="选择月份">
        {calendar.months.map((m) => {
          const on = m.key === cur.monthKey
          return (
            <button
              key={m.key}
              type="button"
              aria-pressed={on}
              className={`cal-tab${on ? ' is-on' : ''}`}
              onClick={() => onMonth(m.key)}
            >
              <span className="ct-m">
                {multiYear ? `${String(m.year).slice(2)}年${m.month}月` : `${m.month}月`}
              </span>
              <span className="ct-c">{m.ids.length}</span>
            </button>
          )
        })}
      </div>

      <div className="cal-card">
        <div className="cal-hd">
          <div className="cal-title">{grid.year} 年 {grid.month} 月</div>
          <div className="cal-sum">{grid.count} 个赛季</div>
        </div>
        <div className="cal-wd" aria-hidden="true">
          {WEEKDAY_LABELS.map((w, i) => (
            <span key={w} className={i >= 5 ? 'wk' : undefined}>{w}</span>
          ))}
        </div>
        {/* key 跟随月份：换月时整块重放入场淡入，不重播选中态 */}
        <div className="cal-weeks" key={grid.key}>
          {grid.weeks.map((week) => (
            <div className="cal-week" key={week.key}>
              <div className="cal-days">
                {week.days.map((d) => (
                  <div
                    key={d.key}
                    className={`cal-day${d.inMonth ? '' : ' out'}${d.isToday ? ' today' : ''}`}
                  >
                    <span className="cal-day-n">{d.day}</span>
                  </div>
                ))}
              </div>
              {week.lanes > 0 && (
                <div
                  className="cal-lanes"
                  style={{ gridTemplateRows: `repeat(${week.lanes}, var(--cal-bar-h))` }}
                >
                  {week.segs.map((sg) => (
                    <SeasonBar
                      key={sg.season.id}
                      seg={sg}
                      selected={sg.season.id === cur.id}
                      onSelect={onSelect}
                    />
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
        <div className="cal-legend">
          <span><i className="cal-dot active" />进行中</span>
          <span><i className="cal-dot paused" />已暂存</span>
          <span><i className="cal-dot ended" />已结束</span>
        </div>
      </div>
    </div>
  )
}

// 选中赛季的操作卡：日历里点哪条，这里就显示哪条，按钮与原先列表行完全同义。
function SeasonFocus({ season, range, onPause, onResume, onEnd, onView }) {
  const st = seasonStatus(season)
  let meta = ''
  if (range) {
    if (st === 'ended') {
      meta = range.start === range.end ? range.start : `${range.start} → ${range.end}`
    } else if (st === 'active') {
      meta = range.start === range.end ? `${range.start} 起` : `${range.start} 起 · 仍在进行`
    } else {
      // 暂存没有结束日期：后端只存了 started_at，不替它编一个结束日
      meta = `${range.start} 起 · 无结束日期`
    }
  }
  return (
    <div className={`season-focus ${st}`}>
      <div className="sf-hd">
        <span className={`sf-status ${st}`}><i />{SEASON_STATUS_TEXT[st]}</span>
        <span className="sf-matches"><b>{season.match_count}</b>局</span>
      </div>
      <div className="sf-name">{season.name}</div>
      <div className="sf-range">{meta}</div>
      <div className="sf-actions">
        {st === 'active' && (
          <button type="button" className="sf-btn quiet" onClick={() => onPause(season.id)}>暂存</button>
        )}
        {st === 'paused' && (
          <button type="button" className="sf-btn gold" onClick={() => onResume(season.id)}>恢复</button>
        )}
        {st === 'ended' ? (
          <button type="button" className="sf-btn gold" onClick={() => onView(season.id)}>查看</button>
        ) : (
          <button type="button" className="sf-btn" onClick={() => onEnd(season.id)}>结束</button>
        )}
      </div>
    </div>
  )
}

// 当前有进行中的赛季时，必须让房主明说怎么处理它 —— 这个组件就是替掉
// 后端原来「静默把旧赛季标成已结束、却不算罚金」的行为。
// 不做成单选框是因为两个选项的后果差得远（一个可逆、一个不可逆），
// 各自带一行说明比两个光秃秃的圆点清楚。
function ActiveSeasonChoice({ active, intent, onPick }) {
  return (
    <>
      <div className="resolve-hint">
        「<b>{active.name}</b>」正在进行中。
        {intent === 'resume' ? '要恢复另一个赛季，' : '要开新赛季，'}得先安排它：
      </div>
      <button className="resolve-opt" onClick={() => onPick('pause')}>
        <span className="ro-name">暂存它<i className="ro-tag">可恢复</i></span>
        <span className="ro-desc">战绩全部保留，以后随时恢复继续打；不结算罚金</span>
      </button>
      <button className="resolve-opt" onClick={() => onPick('end')}>
        <span className="ro-name">结束它<i className="ro-tag danger">不可逆</i></span>
        <span className="ro-desc">按现有战绩结算末位罚金并入账奖池，之后不能再改</span>
      </button>
    </>
  )
}

// 罚金明细。赛季结束时必须给这张单子（而不是只弹个 toast）——
// 那是真金白银进了奖池，房主要能核对是谁交的、交了多少。
// 参与人数不足 3 人时凑不出末位三名，明确写出来，别让人以为漏算了。
function FineResult({ seasonName, fines, newBalance, onViewPrize }) {
  // 平摊可能出现 4.29 这类除不尽的金额，直接累加会显示成 30.000000000000004 元。
  // 合计收口到分。
  const total = Math.round(fines.reduce((sum, f) => sum + f.amount, 0) * 100) / 100
  return (
    <>
      <div className="fine-result">
        <div className="fine-result-title">
          {seasonName ? `${seasonName} · ` : ''}罚金明细
        </div>
        {fines.length === 0 && (
          <div className="fine-empty">本赛季参与人数不足 3 人，无末位罚金</div>
        )}
        {fines.map((f) => (
          <div className="fine-item" key={f.player_id}>
            <Avatar url={f.avatar_url} name={f.player_name} className="fine-avatar" />
            <span className="fine-name">{f.player_name}</span>
            <span className="fine-amount">{f.amount}元</span>
          </div>
        ))}
        <div className="fine-result-total">
          奖池入账 <b>{total}元</b> · 新余额 {newBalance}元
        </div>
      </div>
      <div className="cta" style={{ marginTop: 16 }}>
        <GoldButton onClick={onViewPrize}>查看奖池</GoldButton>
      </div>
    </>
  )
}

export default function SeasonPage() {
  const { showToast, confirmAction, setModalContent, closeModal } = useAuth()
  const ensureAuth = useAuthGate()
  const [seasons, setSeasons] = useState([])
  const createSubmitRef = useRef(null)
  // 建新赛季时对「当前进行中的赛季」的处理方式：'pause' | 'end' | null
  const resolveRef = useRef(null)

  // 日历视图：选中的月份 + 选中的赛季。null 表示还没选过，渲染时由
  // normalizeView 落默认值（进行中赛季所在的月；没有就最近一个月）。
  const [view, setView] = useState({ monthKey: null, id: null })
  // 「今天」在挂载时取一次：用于「今日」圈与进行中赛季的右端
  const [today] = useState(() => todayKey())

  // seasonsRef 存同一份数据的最新值，给处理函数读。
  // 处理函数（resumeSeason / endSeason / openCreate）**不能读 state 里的 seasons**：
  // 它们会被塞进 setModalContent 的 JSX 里，而那份 JSX 连同它捕获的变量会被冻住，
  // 弹窗里的按钮可能来自更早一次渲染。实测过：建完乙赛季后点甲的「恢复」，
  // 闭包里的 seasons 还是「只有甲」那一份，于是找不到「另一个进行中的赛季」，
  // 跳过选择弹窗直接发请求，被后端 409 拦下 —— 后端兜住了，但体验是错的。
  const seasonsRef = useRef([])
  const load = async () => {
    try {
      const list = await api('/api/seasons')
      seasonsRef.current = list
      setSeasons(list)
      return list
    } catch (e) {
      showToast(e.message, 'error')
      return null
    }
  }
  useEffect(() => { load() }, [])

  // 派生日历模型：月份分组、每月赛季排序、默认选中。数据一变就跟着重算。
  const calendar = useMemo(() => buildCalendar(seasons, today), [seasons, today])
  const cur = useMemo(() => normalizeView(view, calendar), [view, calendar])
  const grid = useMemo(
    () => (cur.monthKey ? buildMonthGrid(calendar, cur.monthKey, today) : null),
    [calendar, cur.monthKey, today]
  )
  const focus = cur.id != null ? calendar.seasonById.get(cur.id) : null
  const focusRange = cur.id != null ? calendar.rangeById.get(cur.id) : null

  // 切月：选中的赛季跨这个月就保持不动，否则选这个月里排第一的（进行中优先、其次更晚）
  const pickMonth = (key) => {
    setView((v) => {
      const now = normalizeView(v, calendar)
      const m = calendar.monthById.get(key)
      if (!m) return now
      return m.ids.includes(now.id) ? { monthKey: key, id: now.id } : { monthKey: key, id: m.ids[0] }
    })
  }

  // 点月历里的赛季条：只换选中项，不换月
  const selectSeason = (id) => {
    setView((v) => {
      const now = normalizeView(v, calendar)
      return { monthKey: now.monthKey, id }
    })
  }

  // 结束罚金弹窗里的「查看奖池」需要路由跳转
  const navigatePrize = () => { window.location.hash = '#/prize' }

  // 罚金明细弹窗。两条路都用它：直接结束赛季，以及建新赛季时顺带结束旧赛季。
  const showFines = (seasonName, fines, newBalance) => {
    setModalContent('赛季已结束',
      <FineResult seasonName={seasonName} fines={fines} newBalance={newBalance}
        onViewPrize={() => { closeModal(); navigatePrize() }} />,
      <button className="btn btn-ghost" onClick={closeModal}>返回</button>)
  }

  const createForm = async () => {
    let players = []
    try {
      players = await api('/api/players')
    } catch (e) {
      showToast(e.message, 'error')
      return
    }
    setModalContent('新建赛季',
      <SeasonCreate players={players} submitRef={createSubmitRef} />,
      <>
        <button className="btn btn-ghost" onClick={closeModal}>取消</button>
        <button className="btn btn-primary" onClick={submitCreate}>创建赛季</button>
      </>)
  }

  const submitCreate = async () => {
    const { name, ids } = createSubmitRef.current ? createSubmitRef.current() : { name: '', ids: [] }
    if (!name) { showToast('请输入赛季名称', 'error'); return }
    if (ids.length < 5 || ids.length > 10) { showToast('参赛人数须为 5-10 人', 'error'); return }
    try {
      const body = { name, player_ids: ids }
      // 有进行中的赛季时，把房主选的处理方式一起带上。后端不接受含糊其辞
      // （缺这个字段且有活跃赛季会返回 409），所以这里必须显式传。
      if (resolveRef.current) body.resolve_active = resolveRef.current
      const result = await api('/api/season', { method: 'POST', auth: true, body: JSON.stringify(body) })
      await load()
      // 新建后把视图复位：normalizeView 会默认落在新的进行中赛季上
      setView({ monthKey: null, id: null })

      if (result.resolved_active && result.resolved_active.action === 'end') {
        // 旧赛季被结算了 —— 钱进奖池了，得给单子（并替换当前的新建弹窗）
        showFines(result.resolved_active.name, result.settled_fines || [], result.new_balance)
      } else if (result.resolved_active) {
        closeModal()
        showToast(`已暂存「${result.resolved_active.name}」，新赛季已创建`, 'success')
      } else {
        closeModal()
        showToast('赛季已创建', 'success')
      }
    } catch (e) { showToast(e.message, 'error') }
  }

  const openCreate = () => {
    ensureAuth('新建赛季', async () => {
      resolveRef.current = null
      const active = seasonsRef.current.find((s) => seasonStatus(s) === 'active')
      if (active) {
        // 有进行中的赛季：先让房主决定它怎么办，不替他猜。
        // 这里以前是后端直接静默把旧赛季标成已结束（不结算罚金，而且 is_active 归零后
        // 再也补不回来）。现在把这个决定交回给用户，选完才进填表那一步。
        setModalContent('当前赛季怎么办',
          <ActiveSeasonChoice active={active} intent="create"
            onPick={(action) => { resolveRef.current = action; createForm() }} />,
          <button className="btn btn-ghost" onClick={closeModal}>取消</button>)
        return
      }
      await createForm()
    })
  }

  const viewSeason = async (id) => {
    try {
      const data = await api(`/api/standings?season_id=${id}`)
      setModalContent(`赛季 · ${data.season ? data.season.name : ''}`,
        <SeasonDetail season={data.season} standings={data.standings} />,
        <button className="btn btn-ghost" onClick={closeModal}>返回</button>)
    } catch (e) {
      showToast(e.message, 'error')
    }
  }

  // 暂存：保留战绩、不结算罚金、可恢复。是这一组操作里唯一可逆的，
  // 所以文案里明说「以后可以恢复」，让人敢按。
  // 动作完成后只刷新列表、留在当前页 —— 以前这里会再弹一个「赛季管理」弹窗，
  // 那是赛季管理还只是弹窗时的遗留，现在它本身就是页面。
  const pauseSeason = (id) => {
    ensureAuth('赛季管理', () => {
      confirmAction('暂存这个赛季？战绩全部保留，以后可以恢复继续打，不会结算罚金。', async () => {
        try {
          await api(`/api/season/${id}/pause`, { method: 'POST', auth: true })
          await load()
          showToast('赛季已暂存', 'success')
        } catch (e) { showToast(e.message, 'error') }
      })
    })
  }

  const doResume = async (id, action) => {
    try {
      const result = await api(`/api/season/${id}/resume`, {
        method: 'POST', auth: true,
        body: JSON.stringify(action ? { resolve_active: action } : {}),
      })
      await load()
      // 恢复后这个赛季变成「起始日 → 今天」的进行中长条：把视图带回今天所在月
      // （normalizeView 遇到 monthKey=null 会取 range.end 的月份），
      // 否则停在原来那个月只能看到它的起始日那一段。
      setView({ monthKey: null, id })
      if (result.resolved_active && result.resolved_active.action === 'end') {
        showFines(result.resolved_active.name, result.settled_fines || [], result.new_balance)
      } else if (result.resolved_active) {
        closeModal()
        showToast(`已暂存「${result.resolved_active.name}」，赛季已恢复`, 'success')
      } else {
        closeModal()
        showToast('赛季已恢复', 'success')
      }
    } catch (e) { showToast(e.message, 'error') }
  }

  const resumeSeason = (id) => {
    ensureAuth('赛季管理', () => {
      // 同一时刻只能有一个进行中的赛季，所以恢复之前要先看有没有别的在跑。
      // 有的话同样交给用户决定（后端也会 409 拦一道）。
      const active = seasonsRef.current.find((s) => seasonStatus(s) === 'active' && s.id !== id)
      if (!active) { doResume(id, null); return }
      setModalContent('当前赛季怎么办',
        <ActiveSeasonChoice active={active} intent="resume"
          onPick={(action) => doResume(id, action)} />,
        <button className="btn btn-ghost" onClick={closeModal}>取消</button>)
    })
  }

  const endSeason = (id) => {
    ensureAuth('赛季管理', () => {
      const s = seasonsRef.current.find((x) => x.id === id)
      confirmAction('确定结束这个赛季？结束后将自动计算末位罚金并入账奖池，且不可再修改。', async () => {
        try {
          const result = await api(`/api/season/${id}/end`, { method: 'POST', auth: true })
          await load()
          showFines(s ? s.name : '', result.fines || [], result.new_balance)
        } catch (e) { showToast(e.message, 'error') }
      })
    })
  }

  const countOf = (st) => seasons.filter((s) => seasonStatus(s) === st).length
  const running = countOf('active')
  const shelved = countOf('paused')
  const headSub = [
    running ? `${running} 个赛季进行中` : null,
    shelved ? `${shelved} 个已暂存` : null,
  ].filter(Boolean).join(' · ') || '新建赛季 · 查看战绩 · 结算罚金'

  return (
    <>
      <PageHead
        eyebrow="赛季"
        meta={`${seasons.length} 个`}
        title="赛季管理"
        sub={headSub}
      />

      <section className="standings">
        {seasons.length === 0 ? (
          <div className="standings-empty" style={{ padding: '40px 20px' }}>
            <div className="seal">季</div>
            <div className="big">暂无赛季</div>
            <div>新建一个赛季开始记录</div>
          </div>
        ) : (
          <>
            {grid && (
              <SeasonCalendar
                calendar={calendar}
                grid={grid}
                cur={cur}
                onMonth={pickMonth}
                onSelect={selectSeason}
              />
            )}
            {focus && (
              <SeasonFocus
                season={focus}
                range={focusRange}
                onPause={pauseSeason}
                onResume={resumeSeason}
                onEnd={endSeason}
                onView={viewSeason}
              />
            )}
          </>
        )}

        <div className="cta" style={{ marginTop: seasons.length ? 16 : 0 }}>
          <GoldButton onClick={openCreate}>新建赛季</GoldButton>
        </div>
      </section>
    </>
  )
}
