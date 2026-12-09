import { useLayoutEffect, useRef } from 'react'
import { Routes, Route, useLocation, Link } from 'react-router-dom'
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
          <feGaussianBlur in="SourceGraphic" stdDeviation="6" result="blur" />
          {/* alpha_out = 19*a - 9，阈值约 0.47。高于阈值保持不透明，低于则消失 */}
          <feColorMatrix in="blur" mode="matrix"
            values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 19 -9"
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
    gsap.set(visible, { scaleX: 1, opacity: 1, transformOrigin: '50% 50%' })
    gsap.set(hidden, { scaleX: 1, opacity: 0, transformOrigin: '50% 50%' })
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
    gsap.set([oldEl, newEl], { scaleX: 1, opacity: 1, transformOrigin: '50% 50%' })
    gsap.set(newEl, { scaleX: 0.55, opacity: 0 })

    // bridge 的几何走 left/top/width（静态），只把 scaleX 交给 GSAP，避免 transform 互相覆盖
    const bh = Math.round(from.h * 0.6)
    bridge.style.left = `${Math.min(x1, x2)}px`
    bridge.style.top = `${cy - bh / 2}px`
    bridge.style.width = `${Math.abs(x2 - x1)}px`
    bridge.style.height = `${bh}px`
    gsap.set(bridge, {
      scaleX: 0,
      opacity: 1,
      transformOrigin: dir > 0 ? '0% 50%' : '100% 50%',
    })

    const tl = gsap.timeline({
      onComplete: () => {
        gsap.set(oldEl, { scaleX: 1, opacity: 0 })
        gsap.set(newEl, { scaleX: 1, opacity: 1 })
        gsap.set(bridge, { scaleX: 0 })
      },
    })
    tl.to(oldEl, { scaleX: 0.74, duration: 0.2, ease: 'power2.in' }, 0)
      .to(bridge, { scaleX: 1, duration: 0.32, ease: 'power1.inOut' }, 0.03)
      .to(newEl, { scaleX: 1, opacity: 1, duration: 0.3, ease: 'power2.out' }, 0.16)
      .to(oldEl, { scaleX: 0, opacity: 0, duration: 0.22, ease: 'power2.in' }, 0.34)
      // scaleX=1 时 transformOrigin 切换不产生位移，此处换端让桥向新位置收回
      .set(bridge, { transformOrigin: dir > 0 ? '100% 50%' : '0% 50%' }, 0.4)
      .to(bridge, { scaleX: 0, duration: 0.2, ease: 'power2.in' }, 0.4)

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

      {/* 底部导航栏 */}
      <BottomNav />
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
