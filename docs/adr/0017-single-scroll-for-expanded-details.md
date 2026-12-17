# ADR 0017: 展开明细只用榜单区一层滚动，护栏按完整内容高度计算

**状态**: 已接受
**日期**: 2026-12-16

## 背景

积分榜点击任一行展开逐局明细后，明细被截断、底部渐隐，而视口下方明明留着一大片空白。
用户反馈「展开后滚动不全，下面还有很多空间没有用到」。

排查出两个叠加原因，都在前端，接口与数据无关：

1. **明细自身是第二个滚动容器**：`.rank-detail.show` 写了 `max-height:360px` +
   `overflow-y:auto` + 隐藏滚动条（`scrollbar-width:none`）。六局以上明细超过 360px
   就要在明细内部滚，但滚动条被藏，用户看不出这里能滚，体验上就是「被截断了」。
   外层 `.standings.height-guard` 同时也能滚 —— 两层嵌套、都无可见滚动条。
2. **高度护栏自锁**：`useHeightGuard.fit()` 用 `el.offsetHeight` 计算 `after`，
   但 `el` 已经被上一轮的 `--guard-max` 裁过。页脚有 `margin-top:auto`，区域被裁矮
   多少，页脚上移留下的空余就补进 `after` 多少，于是
   `avail = innerHeight - before - after ≈ el.offsetHeight`。上限一旦设小就再也长不回去，
   与「下面还有空白」同时成立。另一个固定损耗是 `.footer` 的 88px 底部 padding ——
   它来自已停用的底部药丸导航（ADR 0016 第八版改成左侧圆点），仍计入 `after`。

## 决策

在三个滚动模型里选「榜单区单点滚动」：

| 方案 | 取舍 |
| --- | --- |
| **榜单区单点滚动（采用）** | 明细不自带滚动、完整铺开；超出部分由 `.standings.height-guard` 一层承载，吃满视口下方空白。改动集中在积分榜样式、PlayerDetail 结构与共享护栏算法。 |
| 明细区内滚 + 显示滚动条 | 改动最小，但仍是双层滚动，嵌套问题没解决，只是让它可见。 |
| 整页滚动 | 要放弃页面级「无滚动条」约束，牵动全部五页的高度守卫，影响面远超本需求。 |

落地细节：

1. `PlayerDetail` 的内容常驻 DOM（去掉 `open &&` 卸载），外层 `.rank-detail` 用
   `grid-template-rows: 0fr → 1fr` 做展开动画，内层 `.rank-detail-inner` 设
   `min-height:0; overflow:hidden`。展开高度由内容决定，没有写死的像素上限，
   6 局 / 10 局都不会被截。
2. `.rank-detail` 上不再有 `max-height` / `overflow-y` / 滚动条隐藏规则。
   滚动只发生在榜单区一层。
3. `useHeightGuard.fit()` 在测量 `before`/`after` 之前先
   `el.style.removeProperty('--guard-max')`，让 `el.offsetHeight` 反映完整内容高度，
   断开自锁。同一帧内设回新上限，无闪烁。
4. ResizeObserver / MutationObserver 的回调从只调 `syncFade` 改为也调 `fit`：
   展开动画 0.4s 逐帧长高，护栏上限必须跟着重算，否则停在动画第一帧的折叠高度上。
   `fit` 只改 `el` 的 `max-height`、不改子节点尺寸，不会自触发成环。
5. 删除 `--bottom-nav-h` 令牌，`.footer` 底部 padding 由 88px 改为 26px。

## 与 ADR 0009 的关系

**没有推翻 ADR 0009**。它的第 4 条边界约束的是页面入场动画「只动 transform/opacity，
以保证动画不改变 `document.scrollHeight`」。本次改动不在动画层，也不引入页面级滚动：
页面本身仍不滚，滚动仍发生在榜单区**内部**。ADR 0009 的四条边界全部继续有效。

## 影响面

- 模块：积分榜样式、PlayerDetail 结构、共享高度护栏 hook、页脚样式。
- 接口 / 数据结构 / 配置：无变更。
- 复用护栏的另两页（奖池两块榜、花名册）同样受益于自锁修复：
  `fit` 现在按完整内容高度计算，不会因曾被裁过而锁死。
- 验证止于 `npm run build`（含 postbuild 同步 `scoring/`），端到端表现由用户自测。

## 备选方案为何不选

- **调大 `max-height:360px` 到 9999px**：治标。展开动画用 max-height 插值，上限越大
  动画时长感知越失真；且没有解决护栏自锁与双层滚动。
- **只给明细区画一条可见滚动条**：把「滚不全」变成「能滚但不顺」，双层嵌套仍在。
- **展开时弹独立 modal**：偏离「点行就地看明细」的既有交互，要改可访问性与焦点管理。

## 本轮未产生新领域术语

「滚动层 / 护栏 / 展开态」是通用 UI 状态，不是三国杀积分系统的领域概念，不写入 `CONTEXT.md`。
