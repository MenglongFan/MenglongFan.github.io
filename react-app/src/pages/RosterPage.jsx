import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../lib/api'
import gsap from 'gsap'
import Avatar from '../components/Avatar'
import PageHead from '../components/PageHead'
import Magnet from '../bits/Magnet/Magnet'
import { useAuth } from '../lib/auth'
import { useAuthGate } from '../lib/authGate'

// 花名册：一屏一张玩家卡（ADR 0022）。
// 正面 = 身份 + 总积分；点击翻面 = 历史战绩 / 赛季积分极值 / 历史罚金 / 改名。
// 统计全部由前端组合现有只读接口派生（不动 Worker），口径见 ADR 0022。

function deriveStats(players, seasons, standingsBySeason, contributions) {
  const map = {}
  for (const p of players) {
    let totalMatches = 0
    let totalScore = 0
    let survivalCount = 0
    let seasonsPlayed = 0
    let best = null
    let worst = null

    for (const s of seasons) {
      const rows = standingsBySeason[s.id] || []
      // 未参赛的赛季在 standings 里没有这一行 —— 跳过，不记 0（ADR 0022 口径）
      const row = rows.find((r) => r.id === p.id)
      if (!row) continue

      seasonsPlayed += 1
      totalMatches += row.match_count || 0
      totalScore += row.total_score || 0
      survivalCount += row.survival_count || 0

      const score = row.total_score || 0
      if (!best || score > best.score) best = { season: s.name, score }
      if (!worst || score < worst.score) worst = { season: s.name, score }
    }

    const fine = contributions.find((c) => c.id === p.id)?.total_amount || 0
    map[p.id] = {
      totalMatches,
      totalScore,
      seasonsPlayed,
      survivalRate: totalMatches ? Math.round((survivalCount / totalMatches) * 100) : 0,
      best,
      worst,
      fine,
    }
  }
  return map
}

export default function RosterPage() {
  const { showToast } = useAuth()
  const ensureAuth = useAuthGate()

  const [players, setPlayers] = useState([])
  const [seasons, setSeasons] = useState([])
  const [standingsBySeason, setStandingsBySeason] = useState({})
  const [contributions, setContributions] = useState([])
  const [loaded, setLoaded] = useState(false)

  const [index, setIndex] = useState(0)
  const [flipped, setFlipped] = useState(false)
  const [slideDir, setSlideDir] = useState(0)

  const [editingId, setEditingId] = useState(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [newName, setNewName] = useState('')

  const stageRef = useRef(null)
  // Escape 取消改名时，input 卸载会触发 onBlur → commitRename。setEditingId 是异步的，
  // 那次 blur 的闭包仍拿着旧 id，会把「取消」误存成「保存」。用同步 ref 标记取消意图。
  const cancelRenameRef = useRef(false)

  const load = useCallback(async () => {
    try {
      // 三个基础请求并发；每个赛季的 standings 再并发，单个失败不拖垮整页
      const [playerRows, seasonRows, summary] = await Promise.all([
        api('/api/players'),
        api('/api/seasons'),
        api('/api/prize-pool/summary'),
      ])

      const standingsResults = await Promise.all(
        seasonRows.map((s) =>
          api(`/api/standings?season_id=${s.id}`)
            .then((d) => d.standings || [])
            .catch(() => [])
        )
      )
      const bySeason = {}
      seasonRows.forEach((s, i) => { bySeason[s.id] = standingsResults[i] })

      setPlayers(playerRows)
      setSeasons(seasonRows)
      setStandingsBySeason(bySeason)
      setContributions(summary.contributions || [])
      setLoaded(true)
    } catch (e) {
      showToast(e.message, 'error')
    }
  }, [showToast])

  useEffect(() => { load() }, [load])

  const statsById = useMemo(
    () => deriveStats(players, seasons, standingsBySeason, contributions),
    [players, seasons, standingsBySeason, contributions]
  )

  // 人数变化（新增）时把游标夹回合法范围，避免定格在已不存在的卡片上
  const safeIndex = players.length ? Math.min(index, players.length - 1) : 0
  const current = players[safeIndex]
  const stats = current ? statsById[current.id] : null

  const go = useCallback((dir) => {
    const n = players.length
    if (n < 2) return
    setIndex((i) => (i + dir + n) % n)
    setFlipped(false)
    setEditingId(null)
    setSlideDir(dir)
  }, [players.length])

  // ← → 换人；输入框聚焦时不拦截，让方向键正常移动光标
  useEffect(() => {
    const onKey = (e) => {
      const t = e.target
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return
      if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1) }
      else if (e.key === 'ArrowRight') { e.preventDefault(); go(1) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go])

  // 换卡只动 transform/opacity，与翻面的 3d 变换分层（外层 viewport，内层 card）
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduce) {
      gsap.set(el, { opacity: 1, x: 0 })
      return
    }
    gsap.fromTo(
      el,
      { opacity: 0, x: slideDir * 34 },
      { opacity: 1, x: 0, duration: 0.34, ease: 'power2.out', overwrite: true }
    )
  }, [safeIndex, slideDir])

  const startRename = (p) => {
    cancelRenameRef.current = false
    setEditingId(p.id)
    setRenameDraft(p.name)
  }

  const commitRename = () => {
    if (cancelRenameRef.current) {
      cancelRenameRef.current = false
      return
    }
    const id = editingId
    const name = renameDraft.trim()
    const orig = players.find((p) => p.id === id)
    setEditingId(null)
    if (!name || !orig || name === orig.name) return

    ensureAuth('花名册管理', async () => {
      try {
        await api(`/api/player/${id}`, {
          method: 'PUT',
          auth: true,
          body: JSON.stringify({ name }),
        })
        setPlayers((prev) => prev.map((p) => (p.id === id ? { ...p, name } : p)))
        showToast('已更新', 'success')
      } catch (e) {
        showToast(e.message, 'error')
      }
    })
  }

  const add = () => {
    const name = newName.trim()
    if (!name) return
    ensureAuth('花名册管理', async () => {
      try {
        await api('/api/player', {
          method: 'POST',
          auth: true,
          body: JSON.stringify({ name }),
        })
        setNewName('')
        // 新玩家排在末尾（created_at ASC），把游标直接指过去
        const rows = await api('/api/players')
        setPlayers(rows)
        setIndex(rows.length - 1)
        setFlipped(false)
        showToast('已添加', 'success')
      } catch (e) {
        showToast(e.message, 'error')
      }
    })
  }

  return (
    <>
      <PageHead
        eyebrow="花名册"
        meta={`${players.length} 人`}
        title="参战名单"
        sub="点卡片翻面看战绩 · ← → 换人"
        colors={['#F6E3B4', '#C9A44C', '#E9C87C', '#C9A44C', '#F6E3B4']}
      />

      <section className="standings roster-stage">
        {!loaded && <div className="prize-empty">读取中…</div>}

        {loaded && players.length === 0 && (
          <div className="prize-empty">花名册为空，添加玩家开始</div>
        )}

        {loaded && players.length > 0 && (
          <>
            <div className="roster-carousel">
              <button
                className="carousel-arrow"
                onClick={() => go(-1)}
                disabled={players.length < 2}
                aria-label="上一位玩家"
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M15 18l-6-6 6-6" />
                </svg>
              </button>

              <div className="card-viewport" ref={stageRef}>
                <div className={`roster-card${flipped ? ' is-flipped' : ''}`}>
                  {/* 正面：身份 + 总积分。整面是翻面入口 */}
                  <div
                    className="card-face card-front"
                    role="button"
                    tabIndex={flipped ? -1 : 0}
                    aria-hidden={flipped}
                    aria-label={`${current.name}，点按翻面查看历史战绩`}
                    onClick={() => setFlipped(true)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        setFlipped(true)
                      }
                    }}
                  >
                    <div className="front-avatar-ring">
                      <Avatar url={current.avatar_url} name={current.name} className="front-avatar" />
                    </div>
                    <div className="front-name">{current.name}</div>
                    <div className="front-id">#{current.id} · 参赛 {stats.seasonsPlayed} 季</div>
                    <div className="front-score">
                      <span className="front-score-num">{stats.totalScore}</span>
                      <span className="front-score-unit">总积分</span>
                    </div>
                    <div className="front-hint">点按翻面 · 查看历史战绩</div>
                  </div>

                  {/* 背面：跨季汇总 + 极值 + 罚金 + 改名 */}
                  <div className="card-face card-back" aria-hidden={!flipped}>
                    <div className="back-hd">
                      <span className="back-title">历史战绩</span>
                      <button
                        className="back-return"
                        onClick={() => setFlipped(false)}
                        tabIndex={flipped ? 0 : -1}
                        aria-label="翻回正面"
                      >
                        返回
                      </button>
                    </div>

                    <div className="stat-grid">
                      <div className="stat-cell">
                        <span className="stat-label">总局数</span>
                        <span className="stat-value">{stats.totalMatches}</span>
                      </div>
                      <div className="stat-cell">
                        <span className="stat-label">存活率</span>
                        <span className="stat-value">{stats.survivalRate}%</span>
                      </div>
                      <div className={`stat-cell extreme${stats.best ? '' : ' empty'}`}>
                        <span className="stat-label">最高赛季</span>
                        <span className="stat-value gold">
                          {stats.best ? stats.best.score : '—'}
                        </span>
                        <span className="stat-sub">{stats.best ? stats.best.season : '暂无记录'}</span>
                      </div>
                      <div className={`stat-cell extreme${stats.worst ? '' : ' empty'}`}>
                        <span className="stat-label">最低赛季</span>
                        <span className="stat-value">{stats.worst ? stats.worst.score : '—'}</span>
                        <span className="stat-sub">{stats.worst ? stats.worst.season : '暂无记录'}</span>
                      </div>
                    </div>

                    <div className="back-fine">
                      <span>历史罚金</span>
                      <strong>{stats.fine} 元</strong>
                    </div>

                    <div className="back-foot">
                      {editingId === current.id ? (
                        <input
                          className="back-rename-input"
                          autoFocus
                          value={renameDraft}
                          aria-label={`${current.name} 的新名字`}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onBlur={commitRename}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') e.target.blur()
                            else if (e.key === 'Escape') {
                              cancelRenameRef.current = true
                              e.target.blur()
                            }
                          }}
                        />
                      ) : (
                        <button
                          className="back-rename"
                          onClick={() => startRename(current)}
                          tabIndex={flipped ? 0 : -1}
                        >
                          改名字
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              <button
                className="carousel-arrow"
                onClick={() => go(1)}
                disabled={players.length < 2}
                aria-label="下一位玩家"
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M9 18l6-6-6-6" />
                </svg>
              </button>
            </div>

            <div className="carousel-count" aria-live="polite">
              {safeIndex + 1} / {players.length}
            </div>
          </>
        )}

        <div className="addbox">
          <label className="addbox-label">添加新玩家</label>
          <div className="addbox-row">
            <input
              className="addbox-input"
              value={newName}
              placeholder="输入名字"
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') add() }}
            />
            <Magnet
              padding={36}
              magnetStrength={5}
              style={{ position: 'relative', display: 'inline-block', flexShrink: 0 }}
            >
              <button className="btn btn-primary" onClick={add}>添加</button>
            </Magnet>
          </div>
        </div>
      </section>
    </>
  )
}
