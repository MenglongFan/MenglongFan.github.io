import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, seasonStatus } from '../lib/api'
import { useAuth } from '../lib/auth'
import { useAuthGate } from '../lib/authGate'
import Avatar from '../components/Avatar'
import PageHead from '../components/PageHead'

// 录入入口：一面鎏金战鼓。
//
// 「录入」页只有一个动作 —— 开录，之后才输房主密码、进录入弹窗。
// 旧版是卡片 + 图标 + 标题 + 两行说明 + 通栏金按钮：说的比做的多。
// 这版把整块压成一枚可击的鼓：
//   · 鼓面即按钮，面内只有「战 / 开始录入」，其余说明全删；
//   · 外圈一刻度环 + 一段游走弧光，常驻但很轻（只转 transform，留在合成层）；
//   · 按下 = 击鼓：鼓面下压、24 颗鼓钉顺时针依次闪一遍、金波向外荡开；
//   · 击完照旧走 ensureAuth（房主密码 → 录入弹窗），流程与提交体一字未改。
//
// 鼓径/鼓钉半径全部从 --drum-d 推导（CSS），换尺寸只改这一个变量。
const DRUM_STUDS = Array.from({ length: 24 }, (_, i) => i)

function EntryDrum({ seasonName, onStrike }) {
  // 每次按下递增 key：金波节点重新挂载、动画从头播放；1.1s 后摘除。
  const [beat, setBeat] = useState(0)
  const timerRef = useRef(null)
  useEffect(() => () => clearTimeout(timerRef.current), [])

  const strike = () => {
    setBeat((n) => n + 1)
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => setBeat(0), 1100)
    onStrike()
  }

  return (
    <div className="entry-wrap">
      <span className="drum-halo" aria-hidden="true" />
      <button
        type="button"
        className={`entry-drum ${beat > 0 ? 'is-beat' : ''}`}
        onClick={strike}
        aria-label={`开始录入：为「${seasonName}」记录一局对局`}
      >
        <span className="drum-orbit" aria-hidden="true" />
        <span className="drum-rim" aria-hidden="true">
          {DRUM_STUDS.map((i) => <i key={i} style={{ '--i': i }} />)}
        </span>
        <span className="drum-core">
          <span className="drum-word">战</span>
          <span className="drum-rule" aria-hidden="true" />
          <span className="drum-cta">开始录入</span>
        </span>
        {beat > 0 && <span className="drum-wave" key={beat} aria-hidden="true" />}
      </button>
    </div>
  )
}

// 行内击杀数滚动控件（2026-12-16 录入 UI 改造）。
// 只换录入形态：数值仍写回 order[].kill_count，仍由 addKill/removeKill 收口，
// 全场合计 <= D 的额度与提交体都不变（ADR 0013）。滚轮 / 上下滑 / 方向键均可改数，
// 轻点上半区 +1、下半区 -1。
function KillStepper({ value, remain, name, onAdd, onRemove }) {
  const rootRef = useRef(null)
  const stepRef = useRef(null)
  const wheelAt = useRef(0)
  const gesture = useRef(null)
  // 改数时同步记下「从哪个数、到哪个数、什么方向」。父组件 state 更新后 value 变新值，
  // anim.to === value 时渲染新旧两枚数字做滚动过渡；不依赖 useEffect，避免首帧闪一下。
  const animRef = useRef(null)

  const step = (dir) => {
    if (dir > 0) {
      if (remain > 0) { animRef.current = { from: value, to: value + 1, dir: 'up' }; onAdd() }
    } else if (value > 0) {
      animRef.current = { from: value, to: value - 1, dir: 'down' }; onRemove()
    }
  }
  stepRef.current = step

  // React 的 onWheel 走 passive 监听，preventDefault 拦不住页面滚动；
  // 挂原生非 passive 监听，把滚轮手势吃在控件里。
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const onWheel = (e) => {
      e.preventDefault()
      const now = performance.now()
      if (now - wheelAt.current < 90) return   // 一次滚动手势不要连跳数格
      wheelAt.current = now
      stepRef.current(e.deltaY < 0 ? 1 : -1)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const onDown = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.stopPropagation()   // 不让父行的 startDrag 把这一下当整行拖拽
    const rect = e.currentTarget.getBoundingClientRect()
    gesture.current = {
      y: e.clientY, acc: 0, moved: false,
      upper: e.clientY < rect.top + rect.height / 2,
    }
    if (e.currentTarget.setPointerCapture) e.currentTarget.setPointerCapture(e.pointerId)
    // 点一下就让控件拿到键盘焦点，之后上下键直接可滚，无需先 Tab 过来。
    e.currentTarget.focus()
  }
  const onMove = (e) => {
    const g = gesture.current
    if (!g) return
    e.stopPropagation()
    const dy = g.y - e.clientY        // 上滑 = +，下滑 = -
    if (Math.abs(dy) > 6) g.moved = true   // 容忍鼠标点击时的轻微抖动
    g.acc += dy
    g.y = e.clientY
    const UNIT = 18
    while (Math.abs(g.acc) >= UNIT) {
      const dir = g.acc > 0 ? 1 : -1
      stepRef.current(dir)
      g.acc -= dir * UNIT
    }
  }
  const onUp = (e) => {
    const g = gesture.current
    if (!g) return
    e.stopPropagation()
    if (!g.moved) stepRef.current(g.upper ? 1 : -1)   // 轻点 = 单次 ±1
    gesture.current = null
  }
  const onKey = (e) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault()
      step(e.key === 'ArrowUp' ? 1 : -1)
    }
  }

  const locked = remain === 0 && value === 0
  const anim = animRef.current
  const rolling = anim && anim.to === value && anim.from !== value
  return (
    <div
      ref={rootRef}
      className={`kill-stepper ${value > 0 ? 'has-value' : ''} ${locked ? 'locked' : ''}`}
      role="spinbutton"
      tabIndex={0}
      aria-label={`${name} 击杀数`}
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={value + remain}
      title={`${name} 本局击杀 ${value} 次；滚轮 / 上下滑 / 上下键改数，全场剩余 ${remain} 次`}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={() => { gesture.current = null }}
      onKeyDown={onKey}
    >
      <span className="kill-stepper-arrow up" aria-hidden="true" />
      <span className="kill-stepper-window">
        <span className="kill-stepper-val" key={value}>
          {rolling && (
            <span className={`roll-out ${anim.dir}`} aria-hidden="true">{anim.from}</span>
          )}
          <span className={`roll-in ${rolling ? anim.dir : 'idle'}`}>{value}</span>
        </span>
      </span>
      <span className="kill-stepper-arrow down" aria-hidden="true" />
    </div>
  )
}

// 录入成绩弹窗：拖拽排序淘汰顺序 + 存活切换 + 首亮/击杀加分
function MatchEntry({ season, players, submitRef, onSubmitted }) {
  const { showToast } = useAuth()
  const [order, setOrder] = useState(
    players.map((p) => ({ player_id: p.id, name: p.name, avatar_url: p.avatar_url, is_survivor: 0, kill_count: 0 }))
  )
  // 本局最先亮将者（ADR 0012）：null = 不指定、不加分。一局至多一人。
  const [firstRevealId, setFirstRevealId] = useState(null)
  const [dragIndex, setDragIndex] = useState(null)

  // 录入幂等键：每次打开录入弹窗生成一次，连点 / 失败重试都复用同一个值。
  // 弹窗重开 = 组件重新挂载 = 新 token，所以「另打一局」不会被误判成重复提交。
  // 后端按 (season_id, client_token) 唯一约束收口，见 migration-006。
  const [clientToken] = useState(() => {
    const rand = globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
    return `m-${rand}`
  })
  const listRef = useRef(null)
  const dragRef = useRef(null)
  const detachRef = useRef(null)

  // 弹窗被关掉时把挂在 window 上的拖拽监听摘干净
  useEffect(() => () => { if (detachRef.current) detachRef.current() }, [])

  const total = order.length
  const dead = order.filter((r) => !r.is_survivor).length
  // 与后端 calculateScores 用同一份公式：存活者恒为 (死亡人数 + 1)。
  // 旧写法在全员淘汰时取 dead，虽因无人存活而显示不出差异，但两份实现确实分叉了。
  const topScore = dead + 1
  const deadList = order.filter((r) => !r.is_survivor)

  // 行内分数直接显示含首亮 +1 与击杀 +N 的最终分，与落库结果一致（ADR 0012 / 0013）。
  // 后端 calculateScores 是同一份公式的权威实现，改动必须两处同步。
  const scores = order.map((r) => {
    const base = r.is_survivor ? topScore : dead - deadList.indexOf(r)
    const withReveal = r.player_id === firstRevealId ? base + 1 : base
    return withReveal + r.kill_count
  })

  // 击杀额度是**全局**的（ADR 0013 修订）：一局只淘汰 dead 人，全场最多记 dead 次击杀。
  // 逐人发额度会让 7 人场（6 死）全场按出 42 次，和「每击杀一人加一分」正好相反。
  const killUsed = order.reduce((sum, r) => sum + r.kill_count, 0)
  const killLeft = Math.max(0, dead - killUsed)

  // 切换「存/亡」会改变全局额度 D。超额时从击杀数最多的人开始逐个回退，
  // 尽量保住其他人已按出的次数；同数取靠前行，结果确定、不随渲染抖动。
  const toggleSurvivor = (i) => {
    setOrder((prev) => {
      const next = prev.map((r, idx) => idx === i ? { ...r, is_survivor: r.is_survivor ? 0 : 1 } : r)
      const cap = next.filter((r) => !r.is_survivor).length
      let over = next.reduce((s, r) => s + r.kill_count, 0) - cap
      if (over <= 0) return next
      const trimmed = next.map((r) => ({ ...r }))
      while (over > 0) {
        let pick = -1
        for (let j = 0; j < trimmed.length; j++) {
          if (trimmed[j].kill_count > 0 &&
              (pick === -1 || trimmed[j].kill_count > trimmed[pick].kill_count)) pick = j
        }
        if (pick === -1) break
        trimmed[pick].kill_count -= 1
        over -= 1
      }
      return trimmed
    })
  }

  // 击杀按键（ADR 0013）：按一次 +1 分，消耗的是全场合计额度；「−」回退一次。
  // 提交后没有修改接口，误点必须能当场撤。用 prev 现算已用量，避免连点时闭包过期。
  const addKill = (playerId) => {
    setOrder((prev) => {
      const used = prev.reduce((s, r) => s + r.kill_count, 0)
      if (used >= dead) return prev
      return prev.map((r) => r.player_id === playerId
        ? { ...r, kill_count: r.kill_count + 1 }
        : r)
    })
  }

  const removeKill = (playerId) => {
    setOrder((prev) => prev.map((r) =>
      r.player_id === playerId && r.kill_count > 0
        ? { ...r, kill_count: r.kill_count - 1 }
        : r))
  }

  // 单选互斥：点别人自动换人，再点自己取消。
  const toggleFirstReveal = (playerId) => {
    setFirstRevealId((prev) => prev === playerId ? null : playerId)
  }

  // 拖拽排序。
  //
  // **不用 HTML5 原生拖拽**（`draggable` + onDragStart/onDragOver/onDrop）：
  // 那套在触屏上根本不触发 dragstart —— 手指滑动被浏览器当成滚动，
  // 所以手机上完全没法排序。改用 Pointer Events，鼠标 / 触摸 / 触控笔一条路径。
  //
  // 触屏只允许从左侧把手起拖（`.sort-handle` 上有 `touch-action:none`）：
  // 若整行都能起拖，手指在行上滑动就会被当成拖拽，列表再也滚不动了。
  // 鼠标保持原来的手感 —— 整行都能拖。
  const startDrag = (e, i) => {
    if (dragRef.current) return
    const isMouse = e.pointerType === 'mouse' || e.pointerType === ''
    if (isMouse) {
      if (e.button !== 0) return                     // 只认左键
      if (e.target.closest('.sort-toggle, .sort-reveal, .kill-stepper')) return   // 点在行内按钮/滚动控件上是操作，不是拖拽
    } else if (!e.target.closest('.sort-handle')) {
      return
    }

    const list = listRef.current
    if (!list) return

    // 10 人赛季时列表比弹窗高（390×844 实测可滚 448px），
    // 先找出「手指停在边缘时该滚谁」。
    let scroller = null
    for (let el = list.parentElement; el; el = el.parentElement) {
      if (/(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight) {
        scroller = el
        break
      }
    }

    dragRef.current = { index: i, y: e.clientY }
    setDragIndex(i)

    // 每次移动都重新量中线。容器被自动滚动过之后，上一帧量到的位置就作废了。
    // 最多 10 行，每帧一次 getBoundingClientRect，开销可以忽略。
    const measure = () =>
      [...list.querySelectorAll('.sort-item')].map((r) => {
        const b = r.getBoundingClientRect()
        return b.top + b.height / 2
      })

    // 落点 = 中线离手指最近的那一行
    const applyTarget = () => {
      const d = dragRef.current
      if (!d) return
      const mids = measure()
      let target = 0
      let best = Infinity
      for (let k = 0; k < mids.length; k++) {
        const dist = Math.abs(d.y - mids[k])
        if (dist < best) { best = dist; target = k }
      }
      if (target === d.index) return
      const from = d.index
      d.index = target
      setDragIndex(target)
      setOrder((prev) => {
        const next = [...prev]
        const [moved] = next.splice(from, 1)
        next.splice(target, 0, moved)
        return next
      })
    }

    // 手指停在容器上下边缘时自动滚动。没有这一步，10 人赛季里排在最后的
    // 几行一开始就在屏幕外，一个手势永远拖不到第一位 —— 只能反复
    // 「拖一下、松手、滚一屏」，那和不能拖也没差多少。
    const EDGE = 56
    let raf = 0
    const tick = () => {
      const d = dragRef.current
      if (!d || !scroller) return
      const b = scroller.getBoundingClientRect()
      let dy = 0
      if (d.y < b.top + EDGE) dy = -Math.ceil((b.top + EDGE - d.y) / 4)
      else if (d.y > b.bottom - EDGE) dy = Math.ceil((d.y - (b.bottom - EDGE)) / 4)
      if (dy) {
        const before = scroller.scrollTop
        scroller.scrollTop = before + dy
        // 真的滚动了才重算落点；已经滚到顶/底就什么都不做，避免抖动
        if (scroller.scrollTop !== before) applyTarget()
      }
      raf = requestAnimationFrame(tick)
    }

    const onMove = (ev) => {
      const d = dragRef.current
      if (!d) return
      d.y = ev.clientY
      applyTarget()
    }

    const onUp = () => { if (detachRef.current) detachRef.current() }

    detachRef.current = () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      detachRef.current = null
      dragRef.current = null
      setDragIndex(null)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    raf = requestAnimationFrame(tick)
  }

  // 提交锁：后端 /api/match 有 client_token 幂等键（migration-006），
  // 但前端这层也要堵住重复请求——请求慢的时候按钮没有任何反馈，房主以为没点上
  // 就会连点。必须用 ref 做同步锁：state 要等下一帧才更新，挡不住同一轮事件里的连续点击。
  //
  // 关键：成功提交后**不释放锁**。onSubmitted() 调 closeModal() + navigate('/')
  // 是异步渲染，弹窗 DOM 在这一帧还没真正卸载，如果在卸载前的微小窗口里释放了锁，
  // 再点一次「提交」就会发出第二个请求（虽然后端唯一索引会挡住，但不该让请求发出去）。
  // 只有失败才解锁，允许房主修正后重试。弹窗关闭即组件卸载，锁随组件一起销毁，不会泄漏。
  const submittingRef = useRef(false)

  // 页脚按钮的 JSX 是 setModalContent 传进去的、会被冻住（见 SeasonPage 同款说明），
  // 所以不能用 state 控 disabled，只能按 id 直接改 DOM。弹窗关闭后节点已卸载，
  // isConnected=false 时直接跳过，别去碰游离节点。
  const setBusy = (busy) => {
    const btn = document.getElementById('match-submit-btn')
    if (!btn || !btn.isConnected) return
    btn.disabled = busy
    btn.textContent = busy ? '提交中…' : '提交'
  }

  const handleSubmit = async () => {
    if (submittingRef.current) return
    submittingRef.current = true
    setBusy(true)
    try {
      const results = order.map((r, i) => ({
        player_id: r.player_id,
        rank: i + 1,
        is_survivor: r.is_survivor,
        kill_count: r.kill_count,
      }))
      await api('/api/match', {
        method: 'POST',
        auth: true,
        body: JSON.stringify({
          season_id: season.id,
          first_reveal_player_id: firstRevealId,
          client_token: clientToken,
          results,
        }),
      })
      // 成功：不释放锁，弹窗由 onSubmitted 关掉、组件卸载，锁随之销毁。
      onSubmitted()
    } catch (e) {
      submittingRef.current = false  // 失败才解锁，允许重试
      setBusy(false)
      showToast(e.message, 'error')
    }
    // 注意：没有 finally —— 成功路径不释放锁，避免弹窗卸载前的窗口期被重复触发。
  }

  // 让外部页脚「提交」按钮始终调用最新闭包
  submitRef.current = handleSubmit

  return (
    <>
      <div className="sort-hint">
        拖住左侧 <b>⠿</b> 排淘汰顺序（<b>上方 = 最后存活</b>）。「存/亡」标记存活者，「亮」指定本局最先亮将者（<b>+1 分</b>，至多一人，再点取消）。行尾击杀筹码上下滚动记数（<b>每格 +1 分</b>）：滚轮 / 上下滑 / 点上下半区 / 方向键均可，<b>全场合计上限 = 本局淘汰人数</b>，下滑回退。
      </div>
      <div className="sort-list" ref={listRef}>
        {order.map((r, i) => {
          const isFirst = firstRevealId === r.player_id
          return (
            <div
              key={r.player_id}
              className={`sort-item ${r.is_survivor ? 'survivor' : ''} ${isFirst ? 'first-reveal' : ''} ${dragIndex === i ? 'dragging' : ''}`}
              onPointerDown={(e) => startDrag(e, i)}
            >
              <span className="sort-handle">⠿</span>
              <span className="sort-rank">{i + 1}</span>
              <Avatar url={r.avatar_url} name={r.name} className="sort-avatar" />
              <span className="sort-name">{r.name}</span>
              <span className="sort-score">{scores[i]}</span>
              <div className="sort-actions">
                <button
                  className={`sort-reveal ${isFirst ? 'active' : ''}`}
                  onClick={() => toggleFirstReveal(r.player_id)}
                  title="本局最先亮将（+1 分，每局至多一人）"
                  aria-pressed={isFirst}
                >
                  亮
                </button>
                <button
                  className={`sort-toggle ${r.is_survivor ? 'active' : ''}`}
                  onClick={() => toggleSurvivor(i)}
                  title="存活/淘汰"
                >
                  {r.is_survivor ? '存' : '亡'}
                </button>
                <KillStepper
                  value={r.kill_count}
                  remain={killLeft}
                  name={r.name}
                  onAdd={() => addKill(r.player_id)}
                  onRemove={() => removeKill(r.player_id)}
                />
              </div>
            </div>
          )
        })}
      </div>
    </>
  )
}

export default function MatchPage() {
  const navigate = useNavigate()
  const { showToast, setModalContent, closeModal } = useAuth()
  const ensureAuth = useAuthGate()
  const [season, setSeason] = useState(null)
  const [loading, setLoading] = useState(true)
  const submitRef = useRef(null)

  const onSubmitted = () => {
    closeModal()
    showToast('成绩已录入', 'success')
    navigate('/')
  }

  useEffect(() => {
    api('/api/standings').then((data) => setSeason(data.season)).catch(() => setSeason(null)).finally(() => setLoading(false))
  }, [])

  const openEntry = async () => {
    // 只有「进行中」的赛季能录入。已暂存的不算 —— 暂存的意思是「先搁着」，
    // 它上面的对局应该冻住，要接着打必须先恢复。
    if (seasonStatus(season) !== 'active') {
      showToast('请先新建或恢复赛季', 'error')
      navigate('/season')
      return
    }
    try {
      const players = await api(`/api/season/${season.id}/players`)
      if (!players || players.length < 5) {
        setModalContent('录入成绩',
          <div className="detail-note" style={{ padding: 24, fontSize: 14 }}>本赛季参赛选手不足 5 人</div>,
          <button className="btn btn-ghost" onClick={closeModal}>关闭</button>)
        return
      }
      setModalContent('录入成绩 · 排序',
        <MatchEntry season={season} players={players} submitRef={submitRef} onSubmitted={onSubmitted} />,
        <>
          <button className="btn btn-ghost" onClick={closeModal}>取消</button>
          <button id="match-submit-btn" className="btn btn-primary" onClick={() => submitRef.current && submitRef.current()}>提交</button>
        </>)
    } catch (e) {
      showToast(e.message, 'error')
    }
  }

  if (loading) {
    return (
      <>
        <PageHead eyebrow="录入" meta="读取中" title="录入战绩" sub="正在同步赛季信息" />
        <div className="standings-empty"><div className="big">加载中...</div></div>
      </>
    )
  }

  if (seasonStatus(season) !== 'active') {
    return (
      <>
        <PageHead eyebrow="录入" meta="无进行中赛季" title="录入战绩" sub="新建或恢复赛季后即可录入对局" muted />
        <div className="standings">
          <div className="standings-empty">
            <div className="seal">战</div>
            <div className="big">尚无进行中的赛季</div>
            <div>到「赛季」页新建赛季，或恢复已暂存的赛季</div>
          </div>
        </div>
      </>
    )
  }

  return (
    <>
      <PageHead
        eyebrow={`${season.name} · 进行中`}
        meta="本局"
        title="录入战绩"
        sub="拖拽排序淘汰顺序 · 标记存活 · 指定首亮（+1）"
      />

      <section className="standings entry-stage">
        <EntryDrum seasonName={season.name} onStrike={() => ensureAuth('录入成绩', openEntry)} />
        <p className="entry-hint">
          为「<b>{season.name}</b>」记一局
          <i className="entry-dot" aria-hidden="true" />
          需房主密码
        </p>
      </section>
    </>
  )
}
