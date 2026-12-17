import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { api, seasonStatus, SEASON_STATUS_TEXT } from '../lib/api'
import { useHeightGuard } from '../lib/useHeightGuard'
import Avatar from '../components/Avatar'
import PageHead from '../components/PageHead'
import RankRow from '../components/RankRow'
import BorderGlow from '../bits/BorderGlow/BorderGlow'
import SpotlightCard from '../bits/SpotlightCard/SpotlightCard'
import CountUp from '../components/CountUp'

const Crown = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M3 18h18l-1.6-9-4.4 3.4L12 6l-3 6.4L4.6 9z" />
  </svg>
)

// 逐局明细列表。榜首卡和榜单行共用同一份标记 —— 原先只有榜单行有，
// 榜首卡（standings[0]）被单独渲染成 hero，没有展开入口，
// 于是「点任意一行看逐局明细」这句话对第一名不成立。
//
// 内容常驻 DOM（不再用 open && 卸载）：展开动画换成 grid-template-rows 0fr→1fr，
// 折叠态必须有内容可供浏览器度量，否则第一帧从 0 插值会跳变。
// 明细自身不滚动（无 max-height / overflow-y），完整铺开后由外层榜单区
// .standings.height-guard 唯一承载滚动 —— 双层滚动 + 隐藏滚动条正是「滚不全」的根因。
function PlayerDetail({ playerId, open, details }) {
  const rows = details[playerId]
  return (
    <div className={`rank-detail ${open ? 'show' : ''}`}>
      <div className="rank-detail-inner">
        {open && rows === undefined ? (
          <div className="detail-note">加载中...</div>
        ) : rows && rows.length > 0 ? (
          rows.map((d) => (
            <div className="detail-row" key={d.id}>
              <span className="d-left">
                {/* 印章用 .d-top 打包：360px 下 .d-left 会竖排，
                    不打包的话「存/亡」「亮」「杀N」「日期」会各占一行，把明细行撑高。 */}
                <span className="d-top">
                  <span className={`stamp ${d.is_survivor ? 'alive' : 'dead'}`}>
                    {d.is_survivor ? '存' : '亡'}
                  </span>
                  {/* 亮/杀两枚可选印章恒渲染，无值时 ghost 隐藏但保留槽宽 ——
                      条件渲染会让后面的「第 N 局」随印章数量左右漂移，右侧名次被 space-between 带着动。
                      占位内容用「杀0」而非空串，与「杀1」同宽；不写死像素宽度，窄屏沿用既有自适应规则。 */}
                  <span
                    className={`stamp reveal${d.is_first_reveal ? '' : ' ghost'}`}
                    title={d.is_first_reveal ? '本局最先亮将（+1 分）' : undefined}
                  >亮</span>
                  <span
                    className={`stamp kill${d.kill_count > 0 ? '' : ' ghost'}`}
                    title={d.kill_count > 0 ? `本局击杀 ${d.kill_count} 次（+${d.kill_count} 分）` : undefined}
                  >杀{d.kill_count > 0 ? d.kill_count : 0}</span>
                  {/* 局号与赛季页明细同口径：日期只到分钟，同分钟两局靠它区分。
                      旧 Worker 不返回 match_no，判空后不渲染，保持原样。 */}
                  {d.match_no != null ? (
                    <span className="d-no">第 {d.match_no} 局</span>
                  ) : null}
                </span>
                <span className="d-date">
                  {d.played_at ? d.played_at.slice(5, 16).replace('T', ' ') : '—'}
                </span>
              </span>
              <span className="d-rank">第 {d.rank} 名</span>
              <span className="score-val">{d.score}分</span>
            </div>
          ))
        ) : rows && rows.length === 0 && open ? (
          <div className="detail-note">暂无对局记录</div>
        ) : null}
      </div>
    </div>
  )
}

export default function StandingsPage() {
  const [season, setSeason] = useState(null)
  const [standings, setStandings] = useState([])
  const [loading, setLoading] = useState(true)
  const [expandedId, setExpandedId] = useState(null)
  const [details, setDetails] = useState({}) // playerId -> details[]

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const data = await api('/api/standings')
      setSeason(data.season)
      setStandings(data.standings || [])
    } catch (e) {
      setSeason(null)
      setStandings([])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  // 完整榜单的高度护栏：行数随赛季人数增长，而这一页同样受「不出现滚动条」约束。
  // 实测 1440×900：4 行时余量 113px，**第 6 行起滚**（915px，行高 63px）——
  // 而花名册是 7 人，所以一个正常赛季就会把整页顶出滚动条（超约 79px）。
  // 展开某一行也会变高，所以把 expandedId / details 一并作为重算依赖。
  const listRef = useRef(null)
  useHeightGuard(listRef, [standings, expandedId, details])

  const toggleDetail = async (playerId) => {
    if (expandedId === playerId) {
      setExpandedId(null)
      return
    }
    setExpandedId(playerId)
    if (details[playerId] || !season) return
    try {
      const data = await api(`/api/player/${playerId}/details?season_id=${season.id}`)
      setDetails((prev) => ({ ...prev, [playerId]: data.details || [] }))
    } catch {
      setDetails((prev) => ({ ...prev, [playerId]: [] }))
    }
  }

  // 相对积分条的基准。兜底 1 是为了避免除零（全 0 分时条宽 0%，视觉上正确）
  const maxScore = useMemo(
    () => standings.reduce((m, p) => Math.max(m, p.total_score || 0), 1),
    [standings]
  )

  // ---------- 加载中 ----------
  // 骨架屏与真实视图 1:1 对齐：顶部榜首卡占位 + 下方合并榜单面板，避免加载完成时布局跳变
  if (loading) {
    return (
      <>
        <PageHead eyebrow="积分榜" meta="读取中" title="国战积分" sub="正在同步本赛季战绩" />
        <div className="skeleton-hero">
          <div className="skeleton-bar skeleton-badge" />
          <div className="skeleton-hero-body">
            <div className="skeleton-bar skeleton-hero-avatar" />
            <div className="skeleton-hero-info">
              <div className="skeleton-bar skeleton-hero-name" />
              <div className="skeleton-bar skeleton-hero-meta" />
            </div>
            <div className="skeleton-bar skeleton-hero-score" />
          </div>
        </div>
        <div className="standings skeleton-board">
          {Array(4).fill(0).map((_, i) => (
            <div className="skeleton-row" key={i}>
              <div className="skeleton-bar skeleton-rank" />
              <div className="skeleton-bar skeleton-avatar" />
              <div className="skeleton-bar skeleton-name" />
              <div className="skeleton-bar skeleton-score" />
            </div>
          ))}
        </div>
      </>
    )
  }

  // ---------- 没有赛季 ----------
  if (!season) {
    return (
      <>
        <PageHead eyebrow="积分榜" meta="暂无赛季" title="国战积分" sub="还没有进行中的赛季" muted />
        <div className="standings">
          <div className="standings-empty">
            <div className="seal">令</div>
            <div className="big">尚无赛季</div>
            <div>到「赛季」页新建一个赛季开始</div>
          </div>
        </div>
      </>
    )
  }

  // ---------- 赛季已建、尚无对局 ----------
  //
  // 空态文案要跟着赛季状态走：以前只有「进行中 / 已结束」两种，一律写「赛季尚未开始」。
  // 现在 /api/standings 在没有进行中赛季时会回退到最近那个（可能是已结束或已暂存的），
  // 再写「尚未开始」就自相矛盾了。
  if (standings.length === 0) {
    const st = seasonStatus(season)
    const empty = st === 'ended'
      ? { seal: '空', big: '赛季已结束', hint: '本赛季没有留下对局记录' }
      : st === 'paused'
        ? { seal: '搁', big: '赛季已暂存', hint: '到「赛季」页恢复后才能继续录入' }
        : { seal: '空', big: '赛季尚未开始', hint: '等待第一局录入' }
    return (
      <>
        <PageHead
          eyebrow={season.name}
          meta={SEASON_STATUS_TEXT[st] || ''}
          title="国战积分"
          sub="本赛季还没有对局记录"
        />
        <div className="standings">
          <div className="standings-empty">
            <div className="seal">{empty.seal}</div>
            <div className="big">{empty.big}</div>
            <div>{empty.hint}</div>
          </div>
        </div>
      </>
    )
  }

  // 后端 /api/standings 已按 total_score DESC, survival_count DESC 排序，并给出并列名次，
  // 所以下标 0 就是榜首，榜单从下标 1 开始。
  //
  // 名次一律取后端的 p.rank，不再用 i + 2：下标给不出并列 —— 积分和存活次数
  // 完全相同的两个人（真实数据里 8 分 / 2 局 / 存活 1 次就有两个）会被排成
  // 第 1 名和第 2 名，和「并列」的事实相矛盾。兜底 i + 2 只为兼容还没部署
  // 新 Worker 时返回的旧响应。
  const champion = standings[0]
  const rest = standings.slice(1)

  // 榜首卡只渲染一个人。若第一名并列，卡上标「并列榜首」，其余并列者带着
  // 同一个「1」出现在下方榜单里，榜面和名次不会互相打架。
  const topTied = standings.filter((p) => (p.rank ?? 1) === 1).length > 1

  return (
    <>
      <PageHead
        eyebrow={`${season.name} · ${SEASON_STATUS_TEXT[seasonStatus(season)] || ''}`}
        meta={`${standings.length} 人参战`}
        title="国战积分"
        sub="按积分排序 · 点任意一行看逐局明细"
      />

      {/* ---------- 榜首卡 ----------
          BorderGlow 的光只在 hover 时出现，移动端永远看不到。
          所以常驻 sweep-active + 钉住 --edge-proximity，让边框光缓慢环绕。 */}
      <section className="hero">
        <BorderGlow
          className="sweep-active"
          backgroundColor="#15100E"
          borderRadius={26}
          glowColor="42 72 62"
          glowRadius={46}
          glowIntensity={1.15}
          coneSpread={26}
          edgeSensitivity={26}
          colors={['#E9C87C', '#E24B36', '#C9A44C']}
        >
          {/* 点击处理挂在这一层，不挂 BorderGlow：它只接受自己声明的 props，
              不转发 onClick / role / tabIndex，传了也不会生效。 */}
          <div
            className={`hero-in hero-clickable${expandedId === champion.id ? ' is-open' : ''}`}
            role="button"
            tabIndex={0}
            aria-expanded={expandedId === champion.id}
            onClick={() => toggleDetail(champion.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                toggleDetail(champion.id)
              }
            }}
          >
            <div className="hero-head">
              <div className="hero-badge">
                <Crown />
                <span>{topTied ? '并列榜首' : '本季榜首'}</span>
              </div>
              <svg className="expand-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M6 9l6 6 6-6" />
              </svg>
            </div>
            <div className="hero-body">
              <Avatar url={champion.avatar_url} name={champion.name} className="hero-avatar" />
              <div className="hero-info">
                <div className="hero-name">{champion.name}</div>
                <div className="hero-meta">
                  <span>{champion.match_count} 局</span>
                  <i className="sep" />
                  <span className="gold">存活 {champion.survival_count} 次</span>
                </div>
              </div>
              <div className="hero-score">
                <CountUp
                  to={champion.total_score || 0}
                  from={0}
                  duration={1}
                  className="hero-num"
                />
                <span className="hero-unit">分</span>
              </div>
            </div>

            <PlayerDetail
              playerId={champion.id}
              open={expandedId === champion.id}
              details={details}
            />
          </div>
        </BorderGlow>
      </section>

      {/* ---------- 完整榜单 ---------- */}
      <section className="standings height-guard" ref={listRef}>
        {rest.length === 0 && (
          <div className="detail-note">本赛季只有 1 人有战绩</div>
        )}

        {rest.map((p, i) => {
          // p.rank 由后端给（并列占位、跳号）。rank-2 的银环可能整季不出现 ——
          // 有人并列第一时就该跳过第 2 名，颜色跟着名次走才对。
          const rank = p.rank ?? i + 2
          const open = expandedId === p.id
          return (
            <SpotlightCard
              key={p.id}
              className={`rank-item rank-${rank} ${open ? 'is-open' : ''}`}
              spotlightColor="rgba(233,200,124,0.16)"
              role="button"
              tabIndex={0}
              aria-expanded={open}
              onClick={() => toggleDetail(p.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  toggleDetail(p.id)
                }
              }}
            >
              <RankRow player={p} rank={rank} maxScore={maxScore} animateIndex={i} expandable />

              <PlayerDetail playerId={p.id} open={open} details={details} />
            </SpotlightCard>
          )
        })}
      </section>
    </>
  )
}
