// 三国杀国战积分系统 · Cloudflare Worker API
// 部署：wrangler deploy

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-House-Key',
  'Access-Control-Max-Age': '86400',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}

// 幂等命中：返回已存在的那一局，响应结构与首次提交完全一致。
// 用于两处：提交前查到重复 token、以及并发 INSERT 撞唯一索引后的回查。
// 放在校验之后调用，重复请求仍需通过同样的业务校验，避免旧 token 带脏 body 被放行。
async function existingMatchResponse(db, seasonId, token) {
  const existing = await db.prepare(
    `SELECT id FROM matches WHERE season_id = ? AND client_token = ?`
  ).bind(seasonId, token).first();
  if (!existing) return null;

  const rows = await db.prepare(
    `SELECT player_id, rank, is_survivor, score, kill_count
       FROM match_results WHERE match_id = ? ORDER BY rank`
  ).bind(existing.id).all();
  const results = rows.results || [];
  return json({
    id: existing.id,
    player_count: results.length,
    survivors: results.filter(r => r.is_survivor === 1).length,
    results,
    duplicate: true,
  });
}

function checkAuth(request, env) {
  const key = request.headers.get('X-House-Key');
  return key && key === env.HOUSE_KEY;
}

// 积分公式：存活者得 (死亡人数+1) 分，死者从死亡人数递减至 1；
// 首亮玩家在此基础上再加 1 分（ADR 0012），每人再按申报击杀数每人头 +1（ADR 0013）。
// 注意：react-app/src/pages/MatchPage.jsx 的「分数预览」是这份逻辑的第二份实现，
// 改动必须两处同步，单测里有源码守卫盯着。
function calculateScores(results, firstRevealPlayerId = null) {
  const total = results.length;
  const survivors = results.filter(r => r.is_survivor === 1);
  const dead = results.filter(r => r.is_survivor === 0);
  const D = dead.length;
  const topScore = D + 1;

  survivors.forEach(r => { r.score = topScore; });
  dead.sort((a, b) => a.rank - b.rank);
  dead.forEach((r, i) => { r.score = D - i; });

  // 首亮加分：null / 不在本局名单里 = 本局不指定，不加分。
  // 入参来自 JSON，可能是数字也可能是字符串，统一按字符串比，避免 '3' !== 3 静默漏加。
  if (firstRevealPlayerId != null) {
    const first = results.find(r => String(r.player_id) === String(firstRevealPlayerId));
    if (first) first.score += 1;
  }

  // 击杀加分（ADR 0013 修订）：额度是**全局**的 —— 一局淘汰 D 人，最多产生 D 次击杀。
  // 接口层已在超额时返回 400；这里按行顺序发放剩余额度，作为第二道防线，
  // 保证别处直接调用时 undefined / 字符串不会把 score 变成 NaN 或拼接，
  // 也不会发出超过物理上限的分数。合法请求（Σ <= D）下 min 恒等于原值。
  let killBudget = D;
  results.forEach(r => {
    const k = Number.isInteger(r.kill_count) && r.kill_count > 0
      ? Math.min(r.kill_count, killBudget) : 0;
    r.score += k;
    killBudget -= k;
  });

  return results;
}

// 积分榜总名次：只看总积分，同分即同名次（并列占位、跳号）。
//
// 存活次数不参与名次判定，只用于同分组内的展示顺序。以前这里用
// RANK() OVER (ORDER BY total_score DESC, survival_count DESC)，把存活次数
// 也算进了并列判定 —— 「29 分 / 存活 2 次」和「29 分 / 存活 1 次」被排成
// 第 2 名和第 4 名，与 ADR 0004 定的「同分即同排名」直接矛盾。
//
// 入参必须已按 total_score DESC 排好；名次 = 1 + 积分严格高于自己的人数。
// 返回新数组，不修改 SQL 结果，也不动其它字段。见 docs/adr/0005 末尾后补。
function assignStandingsRanks(rows) {
  let rank = 0;
  let prevScore;
  return rows.map((row, i) => {
    if (i === 0 || row.total_score !== prevScore) rank = i + 1;
    prevScore = row.total_score;
    return { ...row, rank };
  });
}

// 末尾三名罚金计算（含同分平摊）
// 输入：积分榜（按 total_score 降序，即第一名在前）
// 输出：[{ player_id, player_name, avatar_url, amount }]
// avatar_url 随罚金响应一起返回，供结算弹窗的 Avatar 渲染；旧数据为 null 时前端退化为首字占位。
//
// 规则只有一条：**同分即同排名 —— 一个并列组共享「它所占据的那些档位」的金额之和，
// 再整组平摊。**
//
// 档位（按名次从低到高）：倒数第一 15 元 / 倒数第二 10 元 / 倒数第三 5 元。
//
// 关键在「它所占据的那些档位」要按**并列组**算，不能只数位置上的三个。
// 以前是 `standings.slice(-3)` —— 硬取三个位置，于是并列组一旦跨过末三位这条线
// （后两名已定、倒数第三并列就是典型），线内那位缴满 5 元、线外那位永远缴 0。
// 更糟的是谁在线内由 SQL 的排序键（total_score DESC, survival_count DESC）决定：
// 两个同分的人只要存活次数不同，缴费人就会换一个 —— 同一份积分，换个赛季结果不同。
//
// 现在按并列组切分：把积分升序排列后扫一遍，每个同分组看它落在下标 0/1/2 里的
// 是哪几席，那几席的档位金额合并，由**整组**（含界外成员）平摊。
//
// 金额用「分」做整数运算：并列组人数不整除档位总额时（7 人并列分 30 元 = 每人 4.2857…），
// 除不尽的分发给组内排序靠前者，保证入账总额恒等于档位之和。
const TIER_AMOUNTS_CENTS = [1500, 1000, 500]; // 倒数第一 / 倒数第二 / 倒数第三

function calculateBottomThreeFines(standings) {
  if (standings.length < 3) return [];

  // 升序：asc[0] 是最后一名
  const asc = standings.slice().sort((a, b) => a.total_score - b.total_score);
  const fines = [];

  let i = 0;
  while (i < asc.length) {
    // [i, j) 是同分的一段（升序排列保证同分连续）
    let j = i;
    while (j < asc.length && asc[j].total_score === asc[i].total_score) j++;

    // 这一段占了末三位（下标 0/1/2）里的哪几席
    const firstInside = Math.min(i, 3);
    const lastInside = Math.min(j, 3);

    if (lastInside > firstInside) {
      let poolCents = 0;
      for (let k = firstInside; k < lastInside; k++) poolCents += TIER_AMOUNTS_CENTS[k];

      const n = j - i;
      const base = Math.floor(poolCents / n);
      const extra = poolCents - base * n; // 除不尽的分，发给组内靠前者

      for (let k = i; k < j; k++) {
        fines.push({
          player_id: asc[k].id,
          player_name: asc[k].name,
          // 结算弹窗要显示头像；这里不带出去，前端只能拿首字占位顶上。
          avatar_url: asc[k].avatar_url ?? null,
          amount: (base + (k - i < extra ? 1 : 0)) / 100,
        });
      }
    }

    i = j;
  }

  return fines;
}

// 获取当前奖池余额
//
// 读出来也收口到分：返回值会被拿去**比较**（`amount > currentBalance`）和相减，
// 而历史行可能是脏的 —— 29.999999999999996 会让「想取 30 元」被判成余额不足。
async function getCurrentBalance(db) {
  const row = await db.prepare(
    `SELECT balance FROM prize_pool_transactions ORDER BY id DESC LIMIT 1`
  ).first();
  return row ? roundMoney(row.balance) : 0;
}

// 金额收口到分。**所有写 balance 的地方都必须经过它。**
//
// 余额链上每一步都是「前值 ± 金额」，而 JS 的浮点加减不精确：
// 35.7 - 5.7 = 30.000000000000004。这个尾巴一旦写进 balance 列，会被**原样展示**
// 给玩家（奖池流水里写「余额 30.000000000000004 元」），也会让后续的比较和相减继续带脏。
//
// 为什么必须收成一个函数：同一个写法散在 N 处，就一定会漏掉第 N+1 处。
// 实测就是这样 —— 赛季罚金入账、慈善捐赠、删捐赠后重算三处都写了
// `Math.round(x * 100) / 100`，唯独**支取**漏了，于是生产库里真的出现了
// `balance = 30.000000000000004`（id 15）。收口之后，新增写余额的地方只认它。
//
// 用 100 而不是 1000：金额的合法精度就是两位小数（见 hasAtMostTwoDecimals）。
function roundMoney(x) {
  return Math.round(x * 100) / 100;
}

// ---------- 慈善捐赠 ----------
//
// 捐赠与罚金**进同一个池子**、不分别锁定（见 docs/adr/0010）：支取取的是池子总额，
// 不区分这笔钱原本来自罚金还是捐赠。两者只在账目上按 type 区分。
// 因此「单独记录捐献列表」是用 `WHERE type='donation'` 过滤出来的，不是另一张表。
//
// 称谓按**终身累计**捐赠额授予，且是**纯派生量** —— 不存字段。
// 存字段等于引入第二个真相来源，必然出现「列表显示累计 3 元、称谓却写着义薄云天」
// 这种对不上的状态。派生量天然自洽，包括删掉记录导致掉档时自动回退。
//
// 门槛从 5 元起（低于一次末位罚金 15 元），保证「捐了就有名分」。
// 只展示最高档一个：一行名字旁边挂四个称谓会挤爆 390px，而且称谓的语义是
// 「你现在是什么人」，不是「你拿过哪些奖」。
const DONATION_TITLES = [
  { min: 100, title: '义薄云天' },
  { min: 50, title: '乐善好施' },
  { min: 20, title: '仗义疏财' },
  { min: 5, title: '解囊相助' },
];

function donationTitle(total) {
  for (const tier of DONATION_TITLES) {
    if (total >= tier.min) return tier.title;
  }
  return '';
}

// 金额是不是「最多两位小数」。
//
// 判据必须带容差。写成 `Math.round(a * 100) !== a * 100` 看着天经地义，其实是在拿
// 浮点数做**精确相等**：0.29 * 100 === 28.999999999999996，于是 0.29 元被当成
// 「超过两位小数」拒掉。实测 0.01~100.00 这一万个合法两位小数里有 1146 个（11.5%）
// 会被误拒，19.99、1.10、2.20 全都在里面 —— 也就是说这个功能对一成的正常金额直接不可用。
//
// 容差取 1e-6：两位小数乘 100 之后的误差量级在 1e-13，三位小数的差至少是 0.1，
// 中间隔着十二个数量级，取哪个都行，不会把非法值放进来。
function hasAtMostTwoDecimals(amount) {
  return Math.abs(amount * 100 - Math.round(amount * 100)) < 1e-6;
}

// ---------- 赛季状态机 ----------
// active 进行中 / paused 已暂存 / ended 已结束
//
// status 是唯一真相；is_active 是它的冗余投影（恒等于 status === 'active'），
// 留着是因为读接口里有几处 `WHERE is_active = 1` 依赖它。
// 两列必须一起改，所以**只允许通过 setSeasonStatus 写**。
//
// 为什么不做成 SQLite 生成列：现有列不能 ALTER 成 GENERATED，重建表的收益
// 不值得这次的改动量；改成由 Worker 统一维护，代价是记住「别在别处单独写 is_active」。
const SEASON_STATUSES = ['active', 'paused', 'ended'];

async function setSeasonStatus(db, id, status) {
  if (!SEASON_STATUSES.includes(status)) {
    throw new Error(`未知赛季状态：${status}`);
  }
  await db.prepare(
    `UPDATE seasons SET status = ?, is_active = ? WHERE id = ?`
  ).bind(status, status === 'active' ? 1 : 0, id).run();
}

// 结束一个赛季并结算末位罚金，返回 { season, fines, new_balance, match_count }。
//
// 抽成函数是因为有两条路都要走**完整**结算：房主点「结束赛季」，以及
// 「建新赛季时选择结束旧赛季」。以前建新赛季那条路只改状态、不结算 ——
// 旧赛季被标成已结束却一分钱没入账，而且 is_active 归零后 /end 直接 400，
// 再也补不回来。这就是这个 bug 的根，所以两条路必须共用同一段结算。
async function settleSeason(db, seasonId) {
  const season = await db.prepare(
    `SELECT * FROM seasons WHERE id = ?`
  ).bind(seasonId).first();
  if (!season) return { error: '赛季不存在', status: 404 };
  if (season.status === 'ended') return { error: '赛季已结束', status: 400 };

  const { results: standings } = await db.prepare(
    `SELECT p.id, p.name, p.avatar_url,
       SUM(mr.score) as total_score,
       COUNT(mr.id) as match_count,
       SUM(mr.is_survivor) as survival_count
     FROM match_results mr
     JOIN players p ON mr.player_id = p.id
     JOIN matches m ON mr.match_id = m.id
     WHERE m.season_id = ?
     GROUP BY p.id
     ORDER BY total_score DESC, survival_count DESC`
  ).bind(seasonId).all();

  // 凑不出末位三名就不算罚金
  const fines = standings.length >= 3 ? calculateBottomThreeFines(standings) : [];

  let balance = await getCurrentBalance(db);
  const statements = [
    db.prepare(
      `UPDATE seasons SET status = 'ended', is_active = 0,
         ended_at = datetime('now'), prize_calculated = 1 WHERE id = ?`
    ).bind(seasonId),
  ];
  for (const fine of fines) {
    // 平摊会出现 4.29 这种二进制除不尽的金额，直接累加会飘：
    // 100 + 4.29×4 + 4.28×3 得到 130.00000000000003。余额是要展示给玩家看的，每步收口到分。
    balance = roundMoney(balance + fine.amount);
    statements.push(db.prepare(
      `INSERT INTO prize_pool_transactions (season_id, player_id, type, amount, description, balance)
       VALUES (?, ?, 'fine', ?, ?, ?)`
    ).bind(seasonId, fine.player_id, fine.amount, `${season.name}·末位罚金`, balance));
  }
  await db.batch(statements);

  return { season, fines, new_balance: balance, match_count: standings.length };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    if (method === 'OPTIONS') {
      return new Response(null, { headers: CORS_HEADERS });
    }

    try {
      // POST /api/auth — 验证房主密码
      if (path === '/api/auth' && method === 'POST') {
        const ok = checkAuth(request, env);
        return json(ok ? { ok: true } : { error: '密码错误' }, ok ? 200 : 401);
      }

      // GET /api/seasons — 赛季列表
      if (path === '/api/seasons' && method === 'GET') {
        const stmt = env.DB.prepare(
          `SELECT s.*,
             (SELECT COUNT(*) FROM matches m WHERE m.season_id = s.id) as match_count
           FROM seasons s
           ORDER BY CASE s.status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END,
                    s.started_at DESC, s.id DESC`
        );
        const { results } = await stmt.all();
        return json(results);
      }

      // GET /api/season/:id/players — 赛季参赛选手
      const seasonPlayersMatch = path.match(/^\/api\/season\/(\d+)\/players$/);
      if (seasonPlayersMatch && method === 'GET') {
        const seasonId = parseInt(seasonPlayersMatch[1]);
        const { results } = await env.DB.prepare(
          `SELECT p.* FROM season_players sp
           JOIN players p ON sp.player_id = p.id
           WHERE sp.season_id = ?
           ORDER BY p.id`
        ).bind(seasonId).all();
        return json(results);
      }

      // POST /api/season — 新建赛季（含参赛选手绑定）
      if (path === '/api/season' && method === 'POST') {
        if (!checkAuth(request, env)) return json({ error: '密码错误' }, 401);
        const body = await request.json();
        const playerIds = body.player_ids || [];
        if (playerIds.length < 5 || playerIds.length > 10) {
          return json({ error: '参赛人数须为 5-10 人' }, 400);
        }
        // 当前那个进行中的赛季怎么处理，必须由调用方明说。
        //
        // 以前这里是 `UPDATE seasons SET is_active = 0, ended_at = now() WHERE is_active = 1`，
        // 无条件静默把旧赛季标成已结束 —— 却不算罚金、不置 prize_calculated。
        // 更要命的是 is_active 归零后 /end 直接 400，那笔罚金永远补不回来。
        // 现在缺省不猜：有活跃赛季又没给 resolve_active，就 409 让前端去问人。
        const active = await env.DB.prepare(
          `SELECT id, name FROM seasons WHERE is_active = 1 LIMIT 1`
        ).first();

        const resolve = body.resolve_active;
        if (active && resolve !== 'pause' && resolve !== 'end') {
          return json({
            error: '当前还有进行中的赛季，请先选择「暂存」或「结束」',
            active_season: active,
          }, 409);
        }

        let settled = null;
        if (active && resolve === 'pause') {
          await setSeasonStatus(env.DB, active.id, 'paused');
        } else if (active && resolve === 'end') {
          settled = await settleSeason(env.DB, active.id);
          if (settled.error) return json({ error: settled.error }, settled.status);
        }

        // 创建新赛季
        const result = await env.DB.prepare(
          `INSERT INTO seasons (name, status) VALUES (?, 'active')`
        ).bind(body.name).run();
        const seasonId = result.meta.last_row_id;
        // 绑定参赛选手
        const inserts = playerIds.map(pid =>
          env.DB.prepare(
            `INSERT INTO season_players (season_id, player_id) VALUES (?, ?)`
          ).bind(seasonId, pid)
        );
        await env.DB.batch(inserts);

        return json({
          id: seasonId, name: body.name, status: 'active', is_active: 1,
          player_count: playerIds.length,
          resolved_active: active ? { id: active.id, name: active.name, action: resolve } : null,
          settled_fines: settled ? settled.fines : null,
          new_balance: settled ? settled.new_balance : null,
        });
      }

      // POST /api/season/:id/pause — 暂存赛季（保留在列表里、可恢复、不结算罚金）
      const pauseMatch = path.match(/^\/api\/season\/(\d+)\/pause$/);
      if (pauseMatch && method === 'POST') {
        if (!checkAuth(request, env)) return json({ error: '密码错误' }, 401);
        const seasonId = parseInt(pauseMatch[1]);

        const season = await env.DB.prepare(
          `SELECT * FROM seasons WHERE id = ?`
        ).bind(seasonId).first();
        if (!season) return json({ error: '赛季不存在' }, 404);
        if (season.status === 'ended') return json({ error: '赛季已结束，无法暂存' }, 400);
        if (season.status === 'paused') return json({ ok: true, status: 'paused', unchanged: true });

        await setSeasonStatus(env.DB, seasonId, 'paused');
        return json({ ok: true, status: 'paused' });
      }

      // POST /api/season/:id/resume — 恢复暂存的赛季
      const resumeMatch = path.match(/^\/api\/season\/(\d+)\/resume$/);
      if (resumeMatch && method === 'POST') {
        if (!checkAuth(request, env)) return json({ error: '密码错误' }, 401);
        const seasonId = parseInt(resumeMatch[1]);
        const body = await request.json().catch(() => ({}));

        const season = await env.DB.prepare(
          `SELECT * FROM seasons WHERE id = ?`
        ).bind(seasonId).first();
        if (!season) return json({ error: '赛季不存在' }, 404);
        if (season.status === 'ended') return json({ error: '赛季已结束，无法恢复' }, 400);

        // 同一时刻只能有一个进行中的赛季 —— 所有读接口都假设 `WHERE is_active = 1`
        // 只有一行（`.first()` 拿到谁是不确定的）。所以恢复一个暂存的赛季时，
        // 若已经有别的在跑，同样要求调用方明说怎么处理，不静默抢占。
        const active = await env.DB.prepare(
          `SELECT id, name FROM seasons WHERE is_active = 1 AND id != ? LIMIT 1`
        ).bind(seasonId).first();

        const resolve = body.resolve_active;
        if (active && resolve !== 'pause' && resolve !== 'end') {
          return json({
            error: `「${active.name}」正在进行中，请先选择「暂存」或「结束」它`,
            active_season: active,
          }, 409);
        }

        let settled = null;
        if (active && resolve === 'pause') {
          await setSeasonStatus(env.DB, active.id, 'paused');
        } else if (active && resolve === 'end') {
          settled = await settleSeason(env.DB, active.id);
          if (settled.error) return json({ error: settled.error }, settled.status);
        }

        await setSeasonStatus(env.DB, seasonId, 'active');
        return json({
          ok: true, id: seasonId, name: season.name, status: 'active', is_active: 1,
          resolved_active: active ? { id: active.id, name: active.name, action: resolve } : null,
          settled_fines: settled ? settled.fines : null,
          new_balance: settled ? settled.new_balance : null,
        });
      }

      // POST /api/season/:id/end — 结束赛季 + 计算罚金 + 奖池入账
      // 暂存中的赛季也允许结束（等于「这个赛季不打了，结账」），判据是 status 而不是 is_active。
      const endMatch = path.match(/^\/api\/season\/(\d+)\/end$/);
      if (endMatch && method === 'POST') {
        if (!checkAuth(request, env)) return json({ error: '密码错误' }, 401);
        const result = await settleSeason(env.DB, parseInt(endMatch[1]));
        if (result.error) return json({ error: result.error }, result.status);
        return json({
          ok: true, fines: result.fines,
          new_balance: result.new_balance, match_count: result.match_count,
        });
      }

      // GET /api/standings — 排名榜（默认当前活跃赛季）
      if (path === '/api/standings' && method === 'GET') {
        const seasonId = url.searchParams.get('season_id');
        let season;
        if (seasonId) {
          season = await env.DB.prepare(`SELECT * FROM seasons WHERE id = ?`).bind(seasonId).first();
        } else {
          // 优先进行中的赛季；没有的话**不要直接返回空** —— 赛季全都暂存或结束时，
          // 积分榜页会显示「尚无赛季」，可赛季明明还在，只是没在跑，那个空态是错的。
          // 退而取最近建的那个（不论状态），页头会把「已暂存 / 已结束」标出来。
          season = await env.DB.prepare(
            `SELECT * FROM seasons
              ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END,
                       started_at DESC, id DESC
              LIMIT 1`
          ).first();
        }
        if (!season) return json({ season: null, standings: [] });

        // SQL 只负责聚合并给出稳定顺序：同分组内按存活次数、再按 id，
        // 否则榜首卡（standings[0]）会在两次刷新之间换人。
        //
        // 名次由 assignStandingsRanks 派生，不再用 RANK() OVER —— 窗口函数的
        // ORDER BY 和展示排序共用一个列表，很容易把存活次数又带进并列判定。
        const stmt = env.DB.prepare(
          `SELECT p.id, p.name, p.avatar_url,
                  SUM(mr.score) as total_score,
                  COUNT(mr.id) as match_count,
                  SUM(mr.is_survivor) as survival_count,
                  COALESCE(SUM(mr.kill_count), 0) as total_kills
             FROM match_results mr
             JOIN players p ON mr.player_id = p.id
             JOIN matches m ON mr.match_id = m.id
             WHERE m.season_id = ?
             GROUP BY p.id
             ORDER BY total_score DESC, survival_count DESC, p.id ASC`
        );
        const { results } = await stmt.bind(season.id).all();
        return json({ season, standings: assignStandingsRanks(results) });
      }

      // GET /api/players — 花名册
      if (path === '/api/players' && method === 'GET') {
        const stmt = env.DB.prepare(
          `SELECT * FROM players ORDER BY created_at ASC`
        );
        const { results } = await stmt.all();
        return json(results);
      }

      // POST /api/player — 添加玩家
      if (path === '/api/player' && method === 'POST') {
        if (!checkAuth(request, env)) return json({ error: '密码错误' }, 401);
        const body = await request.json();
        const result = await env.DB.prepare(
          `INSERT INTO players (name, avatar_url) VALUES (?, ?)`
        ).bind(body.name, body.avatar_url || null).run();
        return json({ id: result.meta.last_row_id, name: body.name, avatar_url: body.avatar_url || null });
      }

      // PUT /api/player/:id — 改名
      const putMatch = path.match(/^\/api\/player\/(\d+)$/);
      if (putMatch && method === 'PUT') {
        if (!checkAuth(request, env)) return json({ error: '密码错误' }, 401);
        const body = await request.json();
        await env.DB.prepare(
          `UPDATE players SET name = ? WHERE id = ?`
        ).bind(body.name, putMatch[1]).run();
        return json({ ok: true });
      }

      // DELETE /api/player/:id — 玩家不可删除，见 ADR 0011
      if (putMatch && method === 'DELETE') {
        if (!checkAuth(request, env)) return json({ error: '密码错误' }, 401);
        const id = putMatch[1];
        // 「删掉玩家、保留历史」在数据上做不到：match_results / prize_pool_transactions /
        // season_players 三张表都外键引用 players，且没有 ON DELETE CASCADE。与其让 SQLite
        // 抛原始的外键错误、被全局 catch 变成 500（前端把 SQLite 原文直接弹给用户），
        // 不如在这里把三种引用一次数清、说人话。
        // 注意 season_players 也要算：刚报名还没打过的人同样删不掉。
        const refs = await env.DB.prepare(
          `SELECT
             (SELECT COUNT(*) FROM match_results           WHERE player_id = ?) +
             (SELECT COUNT(*) FROM prize_pool_transactions WHERE player_id = ?) +
             (SELECT COUNT(*) FROM season_players          WHERE player_id = ?) AS n`
        ).bind(id, id, id).first();
        if ((refs?.n || 0) > 0) {
          return json({ error: '该玩家已有赛季或对局记录，不能删除' }, 409);
        }
        const result = await env.DB.prepare(`DELETE FROM players WHERE id = ?`).bind(id).run();
        if (!result.meta.changes) return json({ error: '玩家不存在' }, 404);
        return json({ ok: true });
      }

      // GET /api/player/:id/details — 逐局明细
      const detailMatch = path.match(/^\/api\/player\/(\d+)\/details$/);
      if (detailMatch && method === 'GET') {
        const playerId = detailMatch[1];
        const seasonId = url.searchParams.get('season_id');
        let season;
        if (seasonId) {
          season = await env.DB.prepare(`SELECT * FROM seasons WHERE id = ?`).bind(seasonId).first();
        } else {
          season = await env.DB.prepare(`SELECT * FROM seasons WHERE is_active = 1`).first();
        }
        if (!season) return json({ season: null, details: [] });

        // 逐局明细的「名次」由「存活 + 得分」推导，不能直接用 match_results.rank。
        //
        // match_results.rank 存的是录入页的拖拽顺序（MatchPage 的 `rank: i + 1`），
        // 而「存活」是另一个独立开关 —— 两者可以不一致。真实数据里第 20 局就是
        // 两个已淘汰的人占了拖拽顺序的第 1、2 位，直接当名次显示就会出现
        // 「淘汰者显示第 1 名、存活者显示第 3 名」这种明显错误。
        //
        // 推导规则：名次 = 1 + 得分严格高于自己的人数（并列占位、跳号）。
        // calculateScores 保证存活者一律拿最高分 D+1（D = 淘汰人数），
        // 所以存活者必然全部并列第一，其余按得分降序 —— 正是业务定义。
        // 例：第 22 局得分 4,4,3,2,1 → 名次 1,1,3,4,5。
        //
        // rank 列本身不动：它仍是 calculateScores 决定淘汰者先后的输入。
        //
        // is_first_reveal 是派生布尔、不落库：拿局级 matches.first_reveal_player_id
        // 和当前行的 player_id 比一下即可。历史对局该列为 NULL，CASE 走 ELSE 0，不会误标。
// 三处明细（积分榜个人展开 / 赛季页整赛季逐局 / 赛季页个人展开）都吃这个接口，
// 所以只在这里加一列就能同时生效 —— 正是 ADR 0005 定的那套共享字段（ADR 0012 后补）。
// kill_count 同理：历史对局该列为 NULL，COALESCE 成 0；前端只在 > 0 时显示「杀N」标签，
// 老对局不会被误标，也不用回填（ADR 0013 后补）。
        const stmt = env.DB.prepare(
          `SELECT m.id, m.played_at,
             /* 赛季内局号：按 played_at 升序，最早=1、最新=N，与赛季页 matchNoById 同口径。
                played_at 在 schema 里是 DEFAULT 而非 NOT NULL，历史局可能为 NULL，此时不给号。
                同秒用 id 次级键，保证「最新一局编号最大」是严格全序。 */
             CASE WHEN m.played_at IS NULL THEN NULL ELSE
               (SELECT COUNT(*) FROM matches x
                WHERE x.season_id = m.season_id
                  AND (x.played_at < m.played_at
                    OR (x.played_at = m.played_at AND x.id <= m.id)))
             END AS match_no,
             (SELECT COUNT(*) FROM match_results x
               WHERE x.match_id = mr.match_id AND x.score > mr.score) + 1 AS rank,
             mr.is_survivor, mr.score,
             COALESCE(mr.kill_count, 0) AS kill_count,
             CASE WHEN m.first_reveal_player_id = mr.player_id THEN 1 ELSE 0 END AS is_first_reveal
           FROM match_results mr
           JOIN matches m ON mr.match_id = m.id
           WHERE mr.player_id = ? AND m.season_id = ?
           ORDER BY m.played_at DESC`
        );
        const { results } = await stmt.bind(playerId, season.id).all();
        return json({ season, details: results });
      }

      // POST /api/match — 录入成绩
      if (path === '/api/match' && method === 'POST') {
        if (!checkAuth(request, env)) return json({ error: '密码错误' }, 401);
        const body = await request.json();
        const { season_id, results, first_reveal_player_id } = body;

        // 录入幂等键（migration-006）：前端每次打开录入弹窗生成一个，连点 / 网络重试
        // 带着同一个值回来。限 64 字符，避免异常长串进索引；缺省 = 旧前端，行为不变。
        const clientToken = typeof body.client_token === 'string'
          ? body.client_token.trim().slice(0, 64) || null
          : null;

        // 验证 5-10 人
        if (results.length < 5 || results.length > 10) {
          return json({ error: '参与人数须为 5-10 人' }, 400);
        }

        // 检查赛季是否还能录入
        const season = await env.DB.prepare(
          `SELECT is_active, status FROM seasons WHERE id = ?`
        ).bind(season_id).first();
        if (!season) return json({ error: '赛季不存在' }, 404);
        if (season.status === 'ended') return json({ error: '赛季已结束，无法录入成绩' }, 400);
        if (!season.is_active) return json({ error: '赛季已暂存，恢复后才能录入成绩' }, 400);

        // 首亮玩家必须真的在「本局参赛名单」里（ADR 0012）。
        // 光比 results 不够：那是请求体自带的，房主密码只挡误操作、挡不住手改请求。
        // season_players 才是服务端认定的参赛名单，两处都要过 —— 否则伪造的 id
        // 会绕过这里，到 INSERT 才撞外键变成 500，而不是规格要求的 400。
        // null / 缺省 = 本局不指定、不加分，是合法状态。
        const firstRevealId = first_reveal_player_id == null ? null : first_reveal_player_id;
        if (firstRevealId !== null) {
          const inResults = results.some(r => String(r.player_id) === String(firstRevealId));
          const enrolled = await env.DB.prepare(
            `SELECT 1 FROM season_players WHERE season_id = ? AND player_id = ?`
          ).bind(season_id, firstRevealId).first();
          if (!inResults || !enrolled) {
            return json({ error: '首亮玩家不在本局参赛名单内' }, 400);
          }
        }

        // 击杀数校验（ADR 0013 修订）：约束的是**全场合计**，不是逐人上限。
        // 一局只淘汰 D 个人，最多产生 D 次击杀；给每人发一份 D 的额度会让
        // 7 人场（6 死）全场发出 42 次击杀，和「每击杀一人加一分」完全相反。
        // 额度可以给一个人，也可以分给多人，只卡总数。
        // 缺省 / null = 0，让尚未发版的旧前端仍能提交；有值就严格判整数，
        // 字符串 "3" 不转换 —— 首亮那段用字符串比是因为只做相等判断，
        // 这里要参与加法，宽松转换会把 '' / null 洗成合法的 0 或拼出 NaN。
        const D = results.filter(r => r.is_survivor === 0).length;
        let killTotal = 0;
        for (const r of results) {
          const k = r.kill_count == null ? 0 : r.kill_count;
          if (!Number.isInteger(k) || k < 0) {
            return json({ error: '击杀数须为非负整数' }, 400);
          }
          r.kill_count = k;
          killTotal += k;
        }
        if (killTotal > D) {
          return json({ error: `本局击杀合计 ${killTotal} 次，超过淘汰人数 ${D} 人` }, 400);
        }

        // 幂等命中：同一 token 已经录入过就直接返回那一局，不再插入第二遍。
        // 放在全部校验之后，重复请求仍要过同样的业务规则，旧 token 带脏 body 不会被放行。
        // 缺省 token（旧前端）时跳过，行为与改造前完全一致。
        if (clientToken) {
          const hit = await existingMatchResponse(env.DB, season_id, clientToken);
          if (hit) return hit;
        }

        // 计算积分（首亮 + 击杀加分并入 score，ADR 0012 / 0013）
        const scored = calculateScores(results, firstRevealId);
        const total = scored.length;
        const survivorCount = scored.filter(r => r.is_survivor === 1).length;

        // 插入 match。first_reveal_player_id 是局级真相，
        // /api/player/:id/details 由它派生 is_first_reveal 供三处明细使用（ADR 0012 后补）；
        // 历史对局该列为 NULL，不回填（ADR 0003）。
        let matchId;
        try {
          const matchResult = await env.DB.prepare(
            `INSERT INTO matches (season_id, player_count, first_reveal_player_id, client_token)
             VALUES (?, ?, ?, ?)`
          ).bind(season_id, total, firstRevealId, clientToken).run();
          matchId = matchResult.meta.last_row_id;
        } catch (err) {
          // 并发窗口：两个带同一 token 的请求同时通过了上面的 SELECT，唯一索引让
          // 后到的这次插入失败。回查那一局返回，语义等同提交成功。
          // 无 token 或非唯一索引错误则原样抛出，不吞异常。
          if (clientToken) {
            const hit = await existingMatchResponse(env.DB, season_id, clientToken);
            if (hit) return hit;
          }
          throw err;
        }

        // 批量插入 match_results。kill_count 只作审计留底，不进任何读取接口；
        // 历史对局该列为 NULL，不回填（ADR 0013 / ADR 0003）。
        const insertStatements = scored.map(r =>
          env.DB.prepare(
            `INSERT INTO match_results (match_id, player_id, rank, is_survivor, score, kill_count)
             VALUES (?, ?, ?, ?, ?, ?)`
          ).bind(matchId, r.player_id, r.rank, r.is_survivor, r.score, r.kill_count)
        );
        try {
          await env.DB.batch(insertStatements);
        } catch (err) {
          // 补偿：明细没写全就把刚插的对局行撤掉，避免留下 rows_n < player_count 的
          // 半截局 —— 否则同一 token 的重试会命中它，明细却永远补不回来。
          try {
            await env.DB.prepare(`DELETE FROM matches WHERE id = ?`).bind(matchId).run();
          } catch (_) { /* 原异常优先，不覆盖 */ }
          throw err;
        }

        return json({ id: matchId, player_count: total, survivors: survivorCount, results: scored });
      }

      // GET /api/prize-pool/summary — 奖池总览
      if (path === '/api/prize-pool/summary' && method === 'GET') {
        const currentBalance = await getCurrentBalance(env.DB);

        // 各玩家贡献榜
        // ROUND(..., 2) 是防御性收口，不是修 bug：平摊会产生 4.29 这种二进制除不尽的金额，
        // 但 SQLite 的 SUM 带补偿求和（实测 300 条随机分位金额累加不飘），所以目前本来也是准的。
        // 这里是要直接展示给玩家看的钱数，多收口一次不吃亏。
        const { results: contributions } = await env.DB.prepare(
          `SELECT p.id, p.name, p.avatar_url,
             ROUND(COALESCE(SUM(ppt.amount), 0), 2) as total_amount
           FROM prize_pool_transactions ppt
           JOIN players p ON ppt.player_id = p.id
           WHERE ppt.type = 'fine'
           GROUP BY p.id
           ORDER BY total_amount DESC`
        ).all();

        // 最近 20 条流水
        const { results: recentTransactions } = await env.DB.prepare(
          `SELECT ppt.*, p.name as player_name, s.name as season_name
           FROM prize_pool_transactions ppt
           LEFT JOIN players p ON ppt.player_id = p.id
           LEFT JOIN seasons s ON ppt.season_id = s.id
           ORDER BY ppt.created_at DESC, ppt.id DESC
           LIMIT 20`
        ).all();

        // 慈善捐赠：按玩家终身累计 + 派生称谓。
        // 与上面的贡献榜**分开**两张榜 —— 罚金是「输了交钱」、捐赠是「自愿掏钱」，
        // 语义相反，并列成同一个名次序列等于把「被罚最多」和「最慷慨」当成同一件事。
        // 这里只算「谁捐了多少」，逐笔的捐赠记录走 /api/prize-pool/donations。
        const { results: donorRows } = await env.DB.prepare(
          `SELECT p.id, p.name, p.avatar_url,
             ROUND(COALESCE(SUM(ppt.amount), 0), 2) as total_amount,
             COUNT(*) as donation_count
           FROM prize_pool_transactions ppt
           JOIN players p ON ppt.player_id = p.id
           WHERE ppt.type = 'donation'
           GROUP BY p.id
           ORDER BY total_amount DESC`
        ).all();
        const donors = donorRows.map((d) => ({ ...d, title: donationTitle(d.total_amount) }));

        // 累计捐赠额必须**从流水算**，不能拿上面那张榜求和。
        // 榜单是 JOIN players 出来的，而 `DELETE FROM players` 没有级联：玩家被删之后，
        // 他捐的钱仍然躺在奖池余额里，人却从榜上消失了。拿榜求和，于是「其中慈善捐赠 N 元」
        // 会比余额少算一笔，两个数对不上，而且不报错 —— 正是 story 53 要防的「静默丢账」。
        // 流水表才是这笔钱的真相来源，榜只是它的一个视图。
        const donationTotalRow = await env.DB.prepare(
          `SELECT COALESCE(SUM(amount), 0) as total
           FROM prize_pool_transactions WHERE type = 'donation'`
        ).first();
        // 收口到分：捐赠允许两位小数，直接相加会飘（罚金那边已经踩过一次）
        const donationTotal = roundMoney(donationTotalRow?.total || 0);

        return json({
          current_balance: currentBalance,
          contributions,
          recent_transactions: recentTransactions,
          donation_total: donationTotal,
          donors,
        });
      }

      // GET /api/prize-pool/donations — 慈善捐赠的逐笔列表（「单独记录捐献列表」）
      if (path === '/api/prize-pool/donations' && method === 'GET') {
        const limit = Math.min(parseInt(url.searchParams.get('limit')) || 100, 200);
        const offset = parseInt(url.searchParams.get('offset')) || 0;

        const { results } = await env.DB.prepare(
          `SELECT ppt.id, ppt.player_id, ppt.amount, ppt.description, ppt.balance, ppt.created_at,
                  p.name as player_name, p.avatar_url
           FROM prize_pool_transactions ppt
           LEFT JOIN players p ON ppt.player_id = p.id
           WHERE ppt.type = 'donation'
           ORDER BY ppt.created_at DESC, ppt.id DESC
           LIMIT ? OFFSET ?`
        ).bind(limit, offset).all();

        const countRow = await env.DB.prepare(
          `SELECT COUNT(*) as total FROM prize_pool_transactions WHERE type = 'donation'`
        ).first();

        return json({ donations: results, total: countRow.total });
      }

      // POST /api/prize-pool/donate — 录入一笔慈善捐赠
      if (path === '/api/prize-pool/donate' && method === 'POST') {
        if (!checkAuth(request, env)) return json({ error: '密码错误' }, 401);
        const body = await request.json();
        const playerId = parseInt(body.player_id);
        const amount = parseFloat(body.amount);
        const description = (body.description || '').trim();

        if (!playerId) return json({ error: '请选择捐赠人' }, 400);
        if (!amount || amount <= 0) return json({ error: '捐赠金额必须大于 0' }, 400);
        // 只收两位小数：金额会被累加进余额链，三位以上小数会让链上的每个数字都变脏。
        // 判据为什么不能直接比较浮点，见 hasAtMostTwoDecimals 上面的注释。
        if (!hasAtMostTwoDecimals(amount)) {
          return json({ error: '捐赠金额最多两位小数' }, 400);
        }

        const player = await env.DB.prepare(`SELECT id FROM players WHERE id = ?`)
          .bind(playerId).first();
        if (!player) return json({ error: '捐赠人不存在' }, 400);

        // season_id 留空：捐赠是终身累计的，不对局、不属于任何赛季（见 docs/adr/0010）
        const currentBalance = await getCurrentBalance(env.DB);
        const newBalance = roundMoney(currentBalance + amount);
        const result = await env.DB.prepare(
          `INSERT INTO prize_pool_transactions (player_id, type, amount, description, balance)
           VALUES (?, 'donation', ?, ?, ?)`
        ).bind(playerId, amount, description || '慈善捐赠', newBalance).run();

        // 捐完把新的累计额与称谓一起返回，前端不用再请求一次
        const totalRow = await env.DB.prepare(
          `SELECT ROUND(COALESCE(SUM(amount), 0), 2) as total
           FROM prize_pool_transactions WHERE type = 'donation' AND player_id = ?`
        ).bind(playerId).first();

        return json({
          success: true,
          new_balance: newBalance,
          transaction_id: result.meta.last_row_id,
          player_total: totalRow.total,
          title: donationTitle(totalRow.total),
        });
      }

      // DELETE /api/prize-pool/donation/:id — 删除一笔捐赠（录错了重录）
      const donateDeleteMatch = path.match(/^\/api\/prize-pool\/donation\/(\d+)$/);
      if (donateDeleteMatch && method === 'DELETE') {
        if (!checkAuth(request, env)) return json({ error: '密码错误' }, 401);
        const id = parseInt(donateDeleteMatch[1]);

        const row = await env.DB.prepare(
          `SELECT id, type FROM prize_pool_transactions WHERE id = ?`
        ).bind(id).first();
        if (!row) return json({ error: '记录不存在' }, 404);
        // 这个端点只删捐赠。罚金是赛季结算的产物、支取是账务动作，都不该从这里被删掉。
        if (row.type !== 'donation') return json({ error: '只能删除慈善捐赠记录' }, 400);

        // 余额链是「取 id 最大那一行的 balance」读出来的（见 getCurrentBalance）。
        // 中间抽掉一条、后面不重写，之后所有展示都会错，而且**不会自愈** ——
        // 必须从被删那条的前一条余额起，按 id 升序把后面每一行的 balance 重新续一遍。
        const prev = await env.DB.prepare(
          `SELECT balance FROM prize_pool_transactions WHERE id < ? ORDER BY id DESC LIMIT 1`
        ).bind(id).first();
        let running = roundMoney(prev ? prev.balance : 0);

        const { results: after } = await env.DB.prepare(
          `SELECT id, amount FROM prize_pool_transactions WHERE id > ? ORDER BY id ASC`
        ).bind(id).all();

        const statements = [env.DB.prepare(`DELETE FROM prize_pool_transactions WHERE id = ?`).bind(id)];
        for (const r of after) {
          running = roundMoney(running + r.amount);
          statements.push(
            env.DB.prepare(`UPDATE prize_pool_transactions SET balance = ? WHERE id = ?`)
              .bind(running, r.id)
          );
        }
        await env.DB.batch(statements);

        return json({ success: true, new_balance: running, rewritten: after.length });
      }

      // GET /api/prize-pool/transactions — 奖池流水列表
      if (path === '/api/prize-pool/transactions' && method === 'GET') {
        const limit = Math.min(parseInt(url.searchParams.get('limit')) || 50, 200);
        const offset = parseInt(url.searchParams.get('offset')) || 0;

        const stmt = env.DB.prepare(
          `SELECT ppt.*, p.name as player_name, s.name as season_name
           FROM prize_pool_transactions ppt
           LEFT JOIN players p ON ppt.player_id = p.id
           LEFT JOIN seasons s ON ppt.season_id = s.id
           ORDER BY ppt.created_at DESC, ppt.id DESC
           LIMIT ? OFFSET ?`
        );
        const { results } = await stmt.bind(limit, offset).all();

        const countRow = await env.DB.prepare(
          `SELECT COUNT(*) as total FROM prize_pool_transactions`
        ).first();

        return json({ transactions: results, total: countRow.total });
      }

      // POST /api/prize-pool/withdraw — 支取奖池
      if (path === '/api/prize-pool/withdraw' && method === 'POST') {
        if (!checkAuth(request, env)) return json({ error: '密码错误' }, 401);
        const body = await request.json();
        const amount = parseFloat(body.amount);
        const description = body.description || '';

        if (!amount || amount <= 0) {
          return json({ error: '支取金额必须大于 0' }, 400);
        }
        // 和捐赠同一个理由：金额会进入余额链，三位以上小数会让链上每个数字都变脏。
        // 前端 input 的 step="0.01" 只是提示、不是约束，必须在这里挡住。
        if (!hasAtMostTwoDecimals(amount)) {
          return json({ error: '支取金额最多两位小数' }, 400);
        }

        const currentBalance = await getCurrentBalance(env.DB);
        if (amount > currentBalance) {
          return json({ error: '奖池余额不足' }, 400);
        }

        // **必须收口到分**：`currentBalance - amount` 在浮点下不精确，
        // 35.7 - 5.7 = 30.000000000000004。不 round 就会把这个尾巴写进 balance 列、
        // 在奖池流水里原样展示给玩家（线上真的发生过，id 15）。
        const newBalance = roundMoney(currentBalance - amount);
        const result = await env.DB.prepare(
          `INSERT INTO prize_pool_transactions (type, amount, description, balance)
           VALUES ('withdrawal', ?, ?, ?)`
        ).bind(-amount, description || '支取', newBalance).run();

        return json({ success: true, new_balance: newBalance, transaction_id: result.meta.last_row_id });
      }

      return json({ error: '未找到端点' }, 404);
    } catch (err) {
      return json({ error: err.message }, 500);
    }
  }
};
