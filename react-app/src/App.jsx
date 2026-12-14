import { useEffect, useLayoutEffect, useRef } from 'react'
import { Routes, Route, useLocation, useNavigate, Link } from 'react-router-dom'
import { AuthProvider } from './lib/auth'
import gsap from 'gsap'

import Backdrop from './components/Backdrop'
import PageTransition from './components/PageTransition'
import ClickSpark from './bits/ClickSpark/ClickSpark'

import StandingsPage from './pages/StandingsPage'
import MatchPage from './pages/MatchPage'
import SeasonPage from './pages/SeasonPage'
import PrizePage from './pages/PrizePage'
import RosterPage from './pages/RosterPage'

// ============ Icons ============
const IconStandings = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M8 21h8M12 17v4M5 4h14v5a7 7 0 0 1-14 0V4z" />
    <path d="M5 6H2v2a3 3 0 0 0 3 3M19 6h3v2a3 3 0 0 1-3 3" />
  </svg>
)

const IconMatch = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
    <path d="M12 5v14M5 12h14" />
  </svg>
)

const IconSeason = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="4" width="18" height="18" rx="2" />
    <path d="M16 2v4M8 2v4M3 10h18" />
  </svg>
)

const IconPrize = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v10M9 10h4.5a1.5 1.5 0 0 1 0 3H9" />
    <path d="M9 14h5" />
  </svg>
)

const IconRoster = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="9" cy="7" r="4" />
    <path d="M3 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2" />
    <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    <path d="M21 21v-2a4 4 0 0 0-3-3.87" />
  </svg>
)

// ============ Navigation Items ============
const NAV_ITEMS = [
  { path: '/', label: '积分榜', icon: IconStandings },
  { path: '/match', label: '录入', icon: IconMatch },
  { path: '/season', label: '赛季', icon: IconSeason },
  { path: '/prize', label: '奖池', icon: IconPrize },
  { path: '/roster', label: '花名册', icon: IconRoster },
]

// ============ Gooey Navigation ============
// 粘连融合用 SVG filter：高斯模糊 → alpha 阈值化 → 原图叠回。
// 阈值化把相邻形状的模糊边缘合成一条连续的 alpha 轮廓，于是「两个块 + 一条细桥」
// 看起来像同一团液体。GSAP 只改 transform/opacity，不改布局属性。
const GOO_FILTER_ID = 'nav-goo-filter'

function GooFilterDefs() {
  return (
    <svg className="nav-goo-defs" aria-hidden="true" focusable="false">
      <defs>
        {/* filter 区域放大，避免 stdDeviation=6 的模糊被默认 bbox 裁掉 */}
        <filter id={GOO_FILTER_ID} x="-30%" y="-80%" width="160%" height="260%"
          colorInterpolationFilters="sRGB">
          <feGaussianBlur in="SourceGraphic" stdDeviation="7" result="blur" />
          {/* alpha_out = 12*a - 4，阈值约 0.33。比原来更宽、更靠外的过渡带，
              让两个 blob 与桥的轮廓融得更圆，而不是硬边拼接 */}
          <feColorMatrix in="blur" mode="matrix"
            values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 12 -4"
            result="goo" />
          {/* 原图叠回，保证块内部（流光/文字底）不被模糊吃掉 */}
          <feComposite in="SourceGraphic" in2="goo" operator="atop" />
        </filter>
      </defs>
    </svg>
  )
}

const setBox = (el, box) => {
  el.style.left = `${box.x}px`
  el.style.top = `${box.y}px`
  el.style.width = `${box.w}px`
  el.style.height = `${box.h}px`
}

function BottomNav() {
  const location = useLocation()
  const listRef = useRef(null)
  const aRef = useRef(null)
  const bRef = useRef(null)
  const bridgeRef = useRef(null)
  const tlRef = useRef(null)
  const visibleRef = useRef(0)     // 当前可见的是 a(0) 还是 b(1)
  const prevRef = useRef(null)     // 上一次落位的 index
  const activeRef = useRef(0)

  const activeIndex = Math.max(0, NAV_ITEMS.findIndex((it) => it.path === location.pathname))
  activeRef.current = activeIndex

  // 用 rect 相对测量，消除 list 的 1px 边框 + 7px 内边距带来的坐标偏差
  const measure = () => {
    const list = listRef.current
    if (!list) return null
    const lr = list.getBoundingClientRect()
    return [...list.querySelectorAll('.bottom-nav-item')].map((el) => {
      const r = el.getBoundingClientRect()
      return { x: r.left - lr.left, y: r.top - lr.top, w: r.width, h: r.height }
    })
  }

  // 无动画落位。快速连点打断时用它把语义状态直接写死，不依赖动画结束事件。
  const snap = (index) => {
    const boxes = measure()
    const a = aRef.current, b = bRef.current, bridge = bridgeRef.current
    if (!boxes?.[index] || !a || !b || !bridge) return
    tlRef.current?.kill()
    const visible = visibleRef.current === 0 ? a : b
    const hidden = visible === a ? b : a
    setBox(visible, boxes[index])
    setBox(hidden, boxes[index])
    gsap.set(visible, { scaleX: 1, scaleY: 1, opacity: 1, transformOrigin: '50% 50%' })
    gsap.set(hidden, { scaleX: 1, scaleY: 1, opacity: 0, transformOrigin: '50% 50%' })
    gsap.set(bridge, { scaleX: 0, transformOrigin: '50% 50%' })
  }

  useLayoutEffect(() => {
    const boxes = measure()
    const a = aRef.current, b = bRef.current, bridge = bridgeRef.current
    if (!boxes?.[activeIndex] || !a || !b || !bridge) return

    const prev = prevRef.current
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    tlRef.current?.kill()

    // 首次挂载 / 减弱动效 / 无变化：直接落位
    if (reduce || prev === null || prev === activeIndex) {
      snap(activeIndex)
      prevRef.current = activeIndex
      return
    }

    const oldEl = visibleRef.current === 0 ? a : b
    const newEl = oldEl === a ? b : a
    const from = boxes[prev]
    const to = boxes[activeIndex]
    const x1 = from.x + from.w / 2
    const x2 = to.x + to.w / 2
    const cy = from.y + from.h / 2
    const dir = x2 >= x1 ? 1 : -1

    setBox(oldEl, from)
    setBox(newEl, to)
    gsap.set([oldEl, newEl], { scaleX: 1, scaleY: 1, opacity: 1, transformOrigin: '50% 50%' })
    gsap.set(newEl, { scaleX: 0.62, scaleY: 1.06, opacity: 0 })

    // bridge 的几何走 left/top/width（静态），只把 scaleX 与 backgroundPosition 交给 GSAP
    const bh = Math.round(from.h * 0.58)
    bridge.style.left = `${Math.min(x1, x2)}px`
    bridge.style.top = `${cy - bh / 2}px`
    bridge.style.width = `${Math.abs(x2 - x1)}px`
    bridge.style.height = `${bh}px`
    gsap.set(bridge, {
      scaleX: 0,
      opacity: 1,
      transformOrigin: dir > 0 ? '0% 50%' : '100% 50%',
      backgroundPosition: dir > 0 ? '0% 50%' : '100% 50%',
    })

    const tl = gsap.timeline({
      onComplete: () => {
        gsap.set(oldEl, { scaleX: 1, scaleY: 1, opacity: 0 })
        gsap.set(newEl, { scaleX: 1, scaleY: 1, opacity: 1 })
        gsap.set(bridge, { scaleX: 0 })
      },
    })

    // 两段衔接点速度连续：power2.in 末端最快 → power2.out 起点最快，
    // 读起来是一团液体被抽过去，而不是几个零件依次动作。
    // scaleY 与 scaleX 反向变化 = 体积守恒的 squash & stretch，无回弹、无过冲。
    tl.to(oldEl, { scaleX: 0, scaleY: 1.06, opacity: 0, duration: 0.34, ease: 'power2.in' }, 0)
      .to(bridge, { scaleX: 1, duration: 0.34, ease: 'power2.in' }, 0)
      // 高光沿桥线性扫过 —— 「流动的黄金」的来源
      .to(bridge, {
        backgroundPosition: dir > 0 ? '100% 50%' : '0% 50%',
        duration: 0.56, ease: 'none',
      }, 0)
      // scaleX=1 时换锚点不产生位移，桥随即向新端减速收回
      .set(bridge, { transformOrigin: dir > 0 ? '100% 50%' : '0% 50%' }, 0.34)
      .to(bridge, { scaleX: 0, duration: 0.22, ease: 'power2.out' }, 0.34)
      .to(newEl, { scaleX: 1, scaleY: 1, opacity: 1, duration: 0.22, ease: 'power2.out' }, 0.34)

    tlRef.current = tl
    visibleRef.current = newEl === a ? 0 : 1
    prevRef.current = activeIndex
  }, [activeIndex])

  // 视口/字体尺寸变化后重新量，直接落位、不补播动画
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => snap(activeRef.current))
    ro.observe(list)
    return () => ro.disconnect()
  }, [])

  return (
    <>
      <GooFilterDefs />
      <nav className="bottom-nav">
        <div className="bottom-nav-list" ref={listRef}>
          <div className="nav-goo" aria-hidden="true">
            <div className="nav-goo-blob" ref={aRef} />
            <div className="nav-goo-blob" ref={bRef} />
            <div className="nav-goo-bridge" ref={bridgeRef} />
          </div>
          {NAV_ITEMS.map((item) => {
            const isActive = location.pathname === item.path
            return (
              <Link
                key={item.path}
                to={item.path}
                className={`bottom-nav-item ${isActive ? 'active' : ''}`}
              >
                <item.icon />
                <span className="nav-label">{item.label}</span>
              </Link>
            )
          })}
        </div>
      </nav>
    </>
  )
}

// ============ Side Dots Navigation ============
// 底部药丸导航改为左侧竖排五个点：未选中为小圆点，选中拉伸为金色竖条。
// 旧的 BottomNav（含 goo 粘连动效）保留定义但不再渲染。
function SideDots() {
  const location = useLocation()
  const navigate = useNavigate()
  const activeIndex = Math.max(0, NAV_ITEMS.findIndex((it) => it.path === location.pathname))

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      const el = document.activeElement
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return
      let step = 0
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') step = 1
      else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') step = -1
      if (!step) return
      e.preventDefault()
      const next = (activeIndex + step + NAV_ITEMS.length) % NAV_ITEMS.length
      navigate(NAV_ITEMS[next].path)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeIndex, navigate])

  return (
    <nav className="side-dots" aria-label="页面切换">
      {NAV_ITEMS.map((item, i) => {
        const isActive = i === activeIndex
        return (
          <Link
            key={item.path}
            to={item.path}
            className={`side-dot ${isActive ? 'active' : ''}`}
            aria-label={item.label}
            aria-current={isActive ? 'page' : undefined}
          >
            <span className="side-dot-mark" />
            <span className="side-dot-label">{item.label}</span>
          </Link>
        )
      })}
    </nav>
  )
}

// ============ App Layout ============
function AppLayout() {
  return (
    <>
      {/* 背景三层：WebGL 流体 + 颗粒 + 渐晕 */}
      <Backdrop />

      {/* 点击溅射。canvas 是 pointer-events:none，不会挡住交互 */}
      <ClickSpark
        sparkColor="#E9C87C"
        sparkSize={11}
        sparkRadius={19}
        sparkCount={9}
        duration={520}
      >
        <div className="app">
          {/* 页头由各页自带 —— 五个 tab 的标题/副标题都不一样 */}
          <PageTransition>
            <Routes>
              <Route path="/" element={<StandingsPage />} />
              <Route path="/match" element={<MatchPage />} />
              <Route path="/season" element={<SeasonPage />} />
              <Route path="/prize" element={<PrizePage />} />
              <Route path="/roster" element={<RosterPage />} />
            </Routes>
          </PageTransition>

          <div className="footer">比赛第一 · 友谊长存</div>
        </div>
      </ClickSpark>

      {/* 左侧圆点导航（原底部药丸导航已停用） */}
      <SideDots />
    </>
  )
}

// ============ App Root ============
export default function App() {
  return (
    <AuthProvider>
      <AppLayout />
    </AuthProvider>
  )
}
