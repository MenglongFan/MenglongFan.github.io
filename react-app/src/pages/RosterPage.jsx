import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../lib/api'
import Avatar from '../components/Avatar'
import PageHead from '../components/PageHead'
import { useAuth } from '../lib/auth'

// 花名册：真·跑马灯 —— 所有玩家卡排成一排无缝滚动（ADR 0022）。
// 点任意卡 → 整排停下 + 该卡翻面；再点该卡 → 翻回 + 恢复滚动。
// 正反面内容与统计口径见 ADR 0022；统计由前端组合现有只读接口派生（不动 Worker）。

function deriveStats(players, seasons, standingsBySeason, contributions) {
  const map = {}
  for (const p of players) {
    let totalMatches = 0
    let totalScore = 0
    let survivalCount = 0
    let seasonsPlayed = 0
    let championships = 0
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

      // 极值与冠军次数只认已结束赛季：进行中/暂存的名次还没定稿。
      // 其余统计（总局数/总积分/存活率）仍算全赛季。
      if (s.status !== 'ended') continue
      // 最高/最低积分与冠军次数都只在「7 人赛季」之间统计：人数不同的赛季
      // 局数与积分结构不可比。判定依据赛季名的人数标记（如「7 人赛季六番战」），
      // 去空格后匹配。
      if (!s.name.replace(/\s+/g, '').includes('7人')) continue
      // 冠军口径与积分榜 hero 卡一致：排序后的 standings[0]（同分按存活次数、id 决胜）。
      // 不用 rank===1 —— 那样并列第一会被重复计次。
      if (rows[0] && rows[0].id === p.id) championships += 1
      const score = row.total_score || 0
      if (!best || score > best.score) best = { season: s.name, score }
      if (!worst || score < worst.score) worst = { season: s.name, score }
    }

    const fine = contributions.find((c) => c.id === p.id)?.total_amount || 0
    map[p.id] = {
      totalMatches,
      totalScore,
      seasonsPlayed,
      championships,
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

  const [players, setPlayers] = useState([])
  const [seasons, setSeasons] = useState([])
  const [standingsBySeason, setStandingsBySeason] = useState({})
  const [contributions, setContributions] = useState([])
  const [loaded, setLoaded] = useState(false)

  // 跑马灯状态：paused = 整排停；flippedId = 当前翻面的玩家（两份副本同翻，视觉一致）
  const [paused, setPaused] = useState(false)
  const [flippedId, setFlippedId] = useState(null)

  const load = useCallback(async () => {
    try {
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

  // 点卡：滚动中 → 停下并翻面；已停 → 再点同张翻回并恢复，点别张则换翻。
  const onCardClick = (id) => {
    if (!paused) {
      setPaused(true)
      setFlippedId(id)
    } else if (flippedId === id) {
      setFlippedId(null)
      setPaused(false)
    } else {
      setFlippedId(id)
    }
  }

  // 无缝循环：渲染两份相同列表，track 位移 -50% 正好是一组宽度。
  // 每张卡用 margin-right 造间距（不用 flex gap），这样两组之间是同一间距，循环无跳变。
  // 排序：按总分降序，与积分榜方向一致；同分保持 created_at 原序（sort 稳定）。
  const sortedPlayers = useMemo(
    () => [...players].sort((a, b) => (statsById[b.id]?.totalScore || 0) - (statsById[a.id]?.totalScore || 0)),
    [players, statsById]
  )
  const loop = sortedPlayers.length ? [...sortedPlayers, ...sortedPlayers] : []
  const marqueeDuration = Math.max(players.length, 1) * 2.4

  return (
    <>
      <PageHead
        eyebrow="花名册"
        meta={`${players.length} 人`}
        title="参战名单"
        sub="点卡片停下翻面 · 再点继续滚动"
        colors={['#F6E3B4', '#C9A44C', '#E9C87C', '#C9A44C', '#F6E3B4']}
      />

      <section className="standings roster-stage">
        {!loaded && <div className="prize-empty">读取中…</div>}

        {loaded && players.length === 0 && (
          <div className="prize-empty">花名册为空，请在后台添加玩家</div>
        )}

        {loaded && players.length > 0 && (
          <div className="marquee-window">
            <div
              className={`marquee-track${paused ? ' is-paused' : ''}`}
              style={{ '--marquee-duration': `${marqueeDuration}s` }}
            >
              {loop.map((p, i) => {
                const st = statsById[p.id]
                const flipped = flippedId === p.id
                return (
                  <div className="card-scene" key={`${p.id}-${i}`}>
                  <div
                    className={`roster-card${flipped ? ' is-flipped' : ''}`}
                    role="button"
                    tabIndex={0}
                    aria-label={`${p.name}${flipped ? ' 战绩，点击翻回并继续滚动' : '，点击停下并翻面看战绩'}`}
                    aria-pressed={flipped}
                    onClick={() => onCardClick(p.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        onCardClick(p.id)
                      }
                    }}
                  >
                    {/* 正面：身份 + 总积分 */}
                    <div className="card-face card-front" aria-hidden={flipped}>
                      <div className="front-avatar-ring">
                        <Avatar url={p.avatar_url} name={p.name} className="front-avatar" />
                      </div>
                      <div className="front-name">{p.name}</div>
                      <div className="front-id">参赛 {st.seasonsPlayed} 季</div>
                      <div className="front-score">
                        <span className="front-score-num">{st.totalScore}</span>
                        <span className="front-score-unit">总积分</span>
                      </div>
                      <div className="front-hint">点击停下看战绩</div>
                    </div>

                    {/* 背面：跨季汇总 + 极值 + 罚金 + 改名 */}
                    <div className="card-face card-back" aria-hidden={!flipped}>
                      <div className="back-hd">
                        <span className="back-title">历史战绩</span>
                        <span className="back-tip">再点继续</span>
                      </div>

                      <div className="stat-grid">
                        <div className="stat-cell">
                          <span className="stat-label">总局数</span>
                          <span className="stat-value">{st.totalMatches}</span>
                        </div>
                        <div className="stat-cell">
                          <span className="stat-label">存活率</span>
                          <span className="stat-value">{st.survivalRate}%</span>
                        </div>
                        <div className={`stat-cell extreme${st.best ? '' : ' empty'}`}>
                          <span className="stat-label">最高赛季</span>
                          <span className="stat-value gold">{st.best ? st.best.score : '—'}</span>
                          <span className="stat-sub">{st.best ? st.best.season : '暂无记录'}</span>
                        </div>
                        <div className={`stat-cell extreme${st.worst ? '' : ' empty'}`}>
                          <span className="stat-label">最低赛季</span>
                          <span className="stat-value">{st.worst ? st.worst.score : '—'}</span>
                          <span className="stat-sub">{st.worst ? st.worst.season : '暂无记录'}</span>
                        </div>
                      </div>

                      <div className="back-bottom">
                        <div className="back-champion">
                          <span className="back-label">赛季冠军</span>
                          <strong>{st.championships} 次</strong>
                        </div>
                        <div className="back-fine">
                          <span className="back-label">历史罚金</span>
                          <strong>{st.fine} 元</strong>
                        </div>
                      </div>
                    </div>
                  </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </section>
    </>
  )
}
