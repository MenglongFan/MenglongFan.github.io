import { useLayoutEffect } from 'react'

// 高度护栏：给「行数会随数据增长的区域」一个**按视口算出来的**上限，
// 超出的部分在区内滚，页面本身永远不出现滚动条。
//
// 用户要求「永远不要出现滚动条」（ADR 0009）。但榜单/花名册这类列表的行数是随
// 人数增长的，固定高度迟早被顶破。三处用同一套实现：奖池页两块榜、积分榜、花名册。
//
// 上限必须**从视口往下减**，不能读 el.clientHeight —— 那是自指的：
// 上限改小 → 区变矮 → 下次算出来更小，一路棘轮到下限，而且这个错值自洽、不会自己回来
// （赛季详情踩过）。这里减的两段都不含区域自身的高度：
//   before = 区域顶边到文档顶
//   after  = 区域底边到页脚底
//
// 但 after 里含 footer 的 margin-top:auto 空余：区域被裁矮多少，这块空余就涨多少。
// 若用「被裁后的 el.offsetHeight」去算，after ≈ innerHeight - before - el.offsetHeight，
// avail 就退化成 el.offsetHeight 自己 —— 区域一旦被裁就再也长不回去（自锁）。
// 症状：展开逐局明细后，下方明明有一大片空白，明细却只能在旧高度里滚。
// 解法是每次 fit 前先解除自身的 --guard-max，让 el.offsetHeight 反映完整内容高度。
// 这样 avail = 视口 − 上方 − 后方固定内容，与区域当前高度无关，不随裁剪漂移。
//
// 用 offsetTop/offsetHeight 而不是 getBoundingClientRect()：页面入场动画
// （PageTransition 的 GSAP）会给祖先加 transform，rect 量到的是被变换过的值。
//
// 配套 CSS 在 .height-guard（global.css）：max-height + 不画滚动条 + 底部渐隐。
// 不溢出时上限够不着、也不挂 mask，外观与没有这层完全一致。
const MIN_CAP = 180   // ≈ 列表标题 + 3 行；低于这个数内滚也没法用了

export function useHeightGuard(ref, deps = []) {
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return

    const setAttr = (k, v) => { if (el.dataset[k] !== v) el.dataset[k] = v }
    const syncFade = () => {
      const over = el.scrollHeight - el.clientHeight
      setAttr('overflow', over > 2 ? '1' : '0')
      setAttr('atEnd', over > 2 && el.scrollTop < over - 2 ? '0' : '1')
      // 渐隐长度**跟着溢出量走**，不能固定 46px。实测：移动端奖池区只溢出 8px，
      // 而 46px 的渐隐把「录入捐赠/捐赠记录」两个按钮整个罩进去、底部调到全透明，
      // 看起来像渲染坏了。渐隐是「下面还有内容」的提示，藏了多少就只渐隐多少。
      if (over > 2) el.style.setProperty('--fade-h', Math.min(46, over) + 'px')
    }

    // 沿 offsetParent 链累加，得到相对文档的纵向偏移（同一参照系，且不受 transform 影响）
    const offTop = (n) => { let y = 0, x = n; while (x) { y += x.offsetTop; x = x.offsetParent } return y }

    const fit = () => {
      const footer = document.querySelector('.footer')
      if (!footer) return                       // 量不到就不设上限，退回「不裁剪」的旧行为
      // 关键：量 before/after 之前先撤掉自己上一轮设的上限。
      // el.offsetHeight 必须是「完整内容高度」，不能是被 --guard-max 裁过的高度，
      // 否则 footer 的 margin-top:auto 会把裁掉的差值全吃进 after，
      // avail 退化成 el.offsetHeight，形成「裁过就再也长不回」的自锁。
      // 同步发生在同一帧的 useLayoutEffect 里，不会闪一下高再收回。
      el.style.removeProperty('--guard-max')
      const before = offTop(el)
      const after = offTop(footer) + footer.offsetHeight - (offTop(el) + el.offsetHeight)
      const avail = window.innerHeight - before - after
      // 视口矮到「区域之外的内容」自己就快占满时（笔记本 1366×768、或窗口压得很矮），
      // avail 会趋近甚至变成负数。这时**绝不能**照算：把上限设成 0 会让整个区域
      // 高度归零、直接看不见 —— 比页面滚动糟得多。护栏的职责是别让页面滚，
      // 不是把用户要看的东西藏起来，所以这种情况退回「不裁剪」，让页面正常滚。
      if (avail >= MIN_CAP) el.style.setProperty('--guard-max', avail + 'px')
      syncFade()
    }

    fit()
    el.addEventListener('scroll', syncFade, { passive: true })
    window.addEventListener('resize', fit)

    // 内容自己长高（多一行、字体加载完、或展开明细的 0.4s 动画逐帧长高）不会触发
    // resize，被上限截住后 el 自己的尺寸也不变。所以要盯**子节点**：
    // · 展开动画期间每帧长高 → ro 回调 → 重跑 fit，上限跟着新的完整高度走；
    // · 只调 syncFade 不够：上限会停在动画第一帧（≈折叠高度）算出的值上。
    // fit 改的是 el 的 max-height，不改子节点尺寸，不会自触发成环。
    const onKidsResize = () => { fit() }
    const ro = new ResizeObserver(onKidsResize)
    const observeKids = () => { ro.disconnect(); for (const k of el.children) ro.observe(k) }
    const mo = new MutationObserver(() => { observeKids(); fit() })
    observeKids()
    mo.observe(el, { childList: true })

    return () => {
      el.removeEventListener('scroll', syncFade)
      window.removeEventListener('resize', fit)
      ro.disconnect()
      mo.disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
}
