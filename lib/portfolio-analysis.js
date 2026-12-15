import { callAI, getAIConfig } from './analysis.js';
import { clamp, extractJson, round } from './utils.js';

function fmt(value, digits = 2) {
  const number = Number(value);
  return Number.isFinite(number) ? number.toFixed(digits) : '—';
}

function signedPct(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  return `${number > 0 ? '+' : ''}${number.toFixed(2)}%`;
}

function tradeTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '未知';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(date)
    .replace(/\//g, '-');
}

function buildPortfolioPrompt({ portfolio, snapshot, news, question }) {
  const s = portfolio.summary || {};
  const ind = snapshot.indicators || {};
  const d = snapshot.domestic || {};
  const intl = snapshot.international || {};
  const macro = (snapshot.macro || [])
    .map((item) => `${item.label} ${fmt(item.value)}（${signedPct(item.changePct)}）`)
    .join('；');
  const items = (news?.items || []).slice(0, 8);
  const newsLines = items.length
    ? items
        .map(
          (item, index) =>
            `[${index + 1}] ${item.title}｜${item.source}｜${item.publishedAt.slice(0, 10)}｜${item.tag}｜情绪:${item.impact === 'bullish' ? '利多' : item.impact === 'bearish' ? '利空' : '中性'}`,
        )
        .join('\n')
    : '暂无可用资讯';
  const tradeLines = (portfolio.trades || [])
    .slice(-20)
    .map((trade, index) => {
      const side = trade.side === 'buy' ? '买入' : trade.side === 'sell' ? '卖出' : '结息';
      const price = trade.side === 'interest' ? '—' : `${fmt(trade.price)} 元/克`;
      return `[${index + 1}] ${tradeTime(trade.executedAt)}｜${side}｜${fmt(trade.volume, 4)} g｜${price}｜金额 ${trade.side === 'interest' ? '—' : `¥${fmt(trade.amount)}`}${trade.side === 'sell' ? `｜实现盈亏 ${fmt(trade.realizedPnl)} 元` : ''}`;
    })
    .join('\n');
  const cleanQuestion = String(question || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 400);

  return `你是「金脉 GoldPulse」的持仓复盘助手。请基于用户的真实交易台账和当前市场数据，评价现有黄金持仓，并给出条件化的操作建议。今天是 ${snapshot.serverTime || new Date().toISOString()}（北京时间）。

【账户持仓概览】
当前持仓：${fmt(s.position, 4)} g；持仓均价：${fmt(s.avgCost)} 元/克；持仓成本：¥${fmt(s.costBasis)}。
当前价：${fmt(portfolio.currentPrice)} 元/克；当前市值：¥${fmt(s.marketValue)}。
已实现盈亏：${fmt(s.realizedPnl)} 元；浮动盈亏：${fmt(s.unrealizedPnl)} 元；总盈亏：${fmt(s.totalPnl)} 元；累计收益率：${signedPct(s.returnPct)}。
累计买入：¥${fmt(s.totalBuyAmount)} / ${fmt(s.totalBuyVolume, 4)} g；累计卖出：¥${fmt(s.totalSellAmount)} / ${fmt(s.totalSellVolume, 4)} g。
买入 ${s.buyCount || 0} 笔，卖出 ${s.sellCount || 0} 笔，结息 ${s.interestCount || 0} 笔，结息累计 ${fmt(s.totalInterestVolume || 0, 4)} g；已平仓胜率 ${s.winRate == null ? '—' : `${s.winRate}%`}。
记录区间：${s.firstTradeAt ? tradeTime(s.firstTradeAt) : '—'} 至 ${s.lastTradeAt ? tradeTime(s.lastTradeAt) : '—'}。

【最近交易记录（按时间升序，最多 20 笔）】
${tradeLines || '暂无交易记录'}

【市场快照】
${d.name || 'Au99.99'}：${fmt(d.price)} 元/克（${signedPct(d.changePct)}%）；国际金价 ${fmt(intl.priceUsd)} 美元/盎司，折算 ${fmt(intl.cnyPerGram)} 元/克，溢价 ${signedPct(intl.premiumPct)}%。
宏观：${macro || '暂无'}。

【技术指标】
MA5 ${fmt(ind.ma5)}，MA10 ${fmt(ind.ma10)}，MA20 ${fmt(ind.ma20)}，MA60 ${fmt(ind.ma60)}；RSI(14) ${fmt(ind.rsi14, 1)}；20 日年化波动率 ${fmt(ind.vol20, 1)}%；ATR 占价格 ${fmt(ind.atrPct, 2)}%。
20 日区间 ${fmt(ind.low20)}–${fmt(ind.high20)}，当前分位 ${fmt(ind.position20, 0)}%；趋势：${ind.trend?.label || '未知'}（${ind.trend?.detail || ''}）。
支撑：${(ind.support || []).join(' / ') || '—'}；阻力：${(ind.resistance || []).join(' / ') || '—'}。

【最新资讯】
${newsLines}

【用户关注】
${cleanQuestion || '（用户未填写补充关注点，请将 focus 留空，并按默认目标做综合诊断。）'}

请严格只输出一个 JSON 对象，不要 Markdown 代码块或额外解释。结构：
{
  "headline": "不超过 32 字的结论式标题",
  "stance": "bullish | bearish | neutral",
  "confidence": 0-100 的整数,
  "summary": "2-3 句，包含具体持仓/价格/盈亏数据",
  "focus": "直接回应用户【用户关注】的 2-4 句回答；没有具体关注点时写空字符串",
  "positionReview": "评价当前持仓：成本、浮盈亏、仓位结构、结息/零头、交易行为；2-4 句",
  "outlook": "未来 2-4 周金价与持仓的基准预测；引用技术面和资讯，2-4 句",
  "risk": "主要风险，包括市场风险、数据/流动性限制和用户自身信息不足，2-3 句",
  "suggestions": [
    {
      "action": "hold | reduce | add | hedge | wait | cleanup",
      "title": "动作标题（不超过 16 字）",
      "detail": "具体、条件化的建议，结合当前持仓与价位",
      "trigger": "触发或验证条件"
    }
  ],
  "scenarios": [
    {"name": "基准情景", "probability": 50, "path": "价格路径与持仓影响", "trigger": "触发条件"}
  ],
  "levels": {"support": [数字, 数字], "resistance": [数字, 数字]},
  "riskNote": "一句风险提示"
}

硬性要求：
1. 全部使用简体中文；只基于输入数据，不编造新闻或事实。
2. suggestions 给 3-5 条，必须包含“继续持有/等待”或“减仓/清理”等可执行选项，并写清触发条件；不要使用“必涨/必跌/稳赚”等词。
3. scenarios 恰好 3 条（基准/上行/下行），probability 为整数且合计 100。
4. levels 必须是数字（元/克），支撑低于现价、阻力高于现价。
5. 当前没有用户总资产、风险承受能力、资金用途等信息，禁止给出精确仓位百分比或保证收益的承诺；建议要说明“需结合自身风险承受能力”。
6. 如果持仓极小（如少于 0.05g）或属于结息零头，要明确指出交易成本/点差可能高于波动，并单独讨论是否清理；不要为了极小持仓频繁交易。
7. 不是投资建议；避免绝对化表述。
8. 必须优先回答用户的【用户关注】：在 focus 字段中直接作答（2-4 句），并让相关操作建议/情景服务于该问题；如果问题超出给定数据，明确说明“现有数据无法判断”，不要绕开问题只输出通用诊断。没有具体关注点时 focus 留空。`;
}

function normalizePortfolioResult(raw, fallback, price) {
  const root = raw?.analysis && typeof raw.analysis === 'object' ? raw.analysis : raw;
  if (!root || typeof root !== 'object') throw new Error('模型没有返回结构化持仓分析');

  const scenariosRaw = Array.isArray(root.scenarios) ? root.scenarios.slice(0, 3) : [];
  if (scenariosRaw.length < 2) throw new Error('模型返回的情景分析不完整');
  let scenarios = scenariosRaw.map((item, index) => ({
    name: String(item?.name || ['基准情景', '上行情景', '下行情景'][index] || `情景 ${index + 1}`).slice(0, 30),
    probability: Math.round(clamp(Number(item?.probability) || 0, 0, 100)),
    path: String(item?.path || '待观察').slice(0, 300),
    trigger: String(item?.trigger || '待观察').slice(0, 200),
  }));
  const sum = scenarios.reduce((total, item) => total + item.probability, 0);
  if (sum <= 0) {
    scenarios = fallback.scenarios;
  } else if (sum !== 100) {
    let used = 0;
    scenarios = scenarios.map((item, index) => {
      const probability = index === scenarios.length - 1 ? 100 - used : Math.round((item.probability / sum) * 100);
      used += probability;
      return { ...item, probability };
    });
  }

  const allowedActions = ['hold', 'reduce', 'add', 'hedge', 'wait', 'cleanup'];
  const suggestions = (Array.isArray(root.suggestions) ? root.suggestions : [])
    .slice(0, 5)
    .map((item) => ({
      action: allowedActions.includes(item?.action) ? item.action : 'hold',
      title: String(item?.title || '观察').slice(0, 30),
      detail: String(item?.detail || '').slice(0, 400),
      trigger: String(item?.trigger || '待观察').slice(0, 200),
    }))
    .filter((item) => item.detail);

  const toLevels = (input) =>
    (Array.isArray(input) ? input : [])
      .map((item) => Number(String(item).match(/-?\d+(?:\.\d+)?/)?.[0]))
      .filter((number) => Number.isFinite(number) && number > 0)
      .slice(0, 3);
  const support = toLevels(root.levels?.support).filter((level) => !price || level < price);
  const resistance = toLevels(root.levels?.resistance).filter((level) => !price || level > price);

  const rawStance = String(root.stance || '').toLowerCase();
  const stance = /bull|多|看涨|偏强/.test(rawStance)
    ? 'bullish'
    : /bear|空|看跌|偏弱/.test(rawStance)
      ? 'bearish'
      : 'neutral';

  return {
    headline: String(root.headline || fallback.headline).slice(0, 60),
    stance,
    confidence: Math.round(clamp(Number(root.confidence) || fallback.confidence, 0, 100)),
    summary: String(root.summary || fallback.summary),
    focus: String(root.focus || fallback.focus || '').slice(0, 1200),
    positionReview: String(root.positionReview || fallback.positionReview),
    outlook: String(root.outlook || fallback.outlook),
    risk: String(root.risk || fallback.risk),
    suggestions: suggestions.length >= 2 ? suggestions : fallback.suggestions,
    scenarios,
    levels: {
      support: support.length ? support : fallback.levels.support,
      resistance: resistance.length ? resistance : fallback.levels.resistance,
    },
    riskNote: String(root.riskNote || fallback.riskNote),
    generatedAt: new Date().toISOString(),
    mode: 'ai',
    model: '',
  };
}

export function localPortfolioAnalysis({ portfolio, snapshot, news, question = '' }) {
  const s = portfolio.summary || {};
  const ind = snapshot.indicators || {};
  const price = Number(portfolio.currentPrice) || Number(snapshot.domestic?.price) || 0;
  const position = Number(s.position) || 0;
  const avgCost = Number(s.avgCost) || 0;
  const unrealized = Number(s.unrealizedPnl) || 0;
  const realized = Number(s.realizedPnl) || 0;
  const total = Number(s.totalPnl) || 0;
  const isFlat = position < 0.00005;
  const isTiny = position > 0 && position < 0.05;
  const bearish = Number(ind.trend?.score) <= -1 || (ind.ma20 && price < Number(ind.ma20));
  const bullish = !bearish && !isFlat && (Number(ind.trend?.score) >= 1 || (ind.ma20 && price > Number(ind.ma20)));
  const rsi = Number(ind.rsi14) || 50;
  const support = (ind.support || []).slice(0, 2);
  const resistance = (ind.resistance || []).slice(0, 2);
  const s1 = support[0] || round(price * 0.98, 2);
  const s2 = support[1] || round(s1 * 0.985, 2);
  const r1 = resistance[0] || round(price * 1.02, 2);
  const r2 = resistance[1] || round(r1 * 1.015, 2);
  const stance = isFlat ? 'neutral' : bearish ? 'bearish' : bullish ? 'bullish' : 'neutral';
  const headline = isFlat
    ? '当前空仓，等待趋势与价位确认'
    : isTiny
      ? `持仓仅 ${fmt(position, 4)}g，优先处理零头与交易成本`
      : bearish
        ? '浮亏持仓承压，先控制风险再谈反弹'
        : '持仓结构稳定，等待关键价位突破';

  const summary = isFlat
    ? `当前无持仓；已实现盈亏 ${fmt(realized)} 元，总盈亏 ${fmt(total)} 元。当前金价 ${fmt(price)} 元/克，技术面${ind.trend?.label || '待确认'}，建议先观察支撑 ${fmt(s1)} 与阻力 ${fmt(r1)} 的得失。`
    : `当前持仓 ${fmt(position, 4)} g，持仓均价 ${fmt(avgCost)} 元/克，现价 ${fmt(price)} 元/克；浮动盈亏 ${fmt(unrealized)} 元，已实现 ${fmt(realized)} 元，总盈亏 ${fmt(total)} 元。技术面${ind.trend?.label || '待确认'}，RSI ${fmt(rsi, 1)}。`;

  const positionReview = isFlat
    ? `台账显示当前无持仓，历史交易已全部平仓。需要确认最后一笔卖出是否包含了全部结息克数；如果银行仍有结息零头，建议补记结息或按实际流水校正卖出。`
    : `持仓规模为 ${fmt(position, 4)} g，${isTiny ? '属于极小零头/结息级别，交易点差和手续费可能高于可预期收益，评价意义有限。' : '当前持仓与历史买入相比仍有实际敞口。'} 持仓均价 ${fmt(avgCost)} 元/克，现价 ${fmt(price)} 元/克，浮动盈亏 ${fmt(unrealized)} 元，累计收益率 ${signedPct(s.returnPct)}。台账中结息累计 ${fmt(s.totalInterestVolume || 0, 4)} g。`;

  const outlook = `未来 2–4 周，价格处于 ${fmt(ind.low20)}–${fmt(ind.high20)} 的 20 日区间内，当前分位 ${fmt(ind.position20, 0)}%。${bearish ? `均线结构偏空，反弹需要先收复 ${fmt(ind.ma20)}；` : `价格在均线附近，方向仍需确认；`}短线支撑 ${fmt(s1)} / ${fmt(s2)}，阻力 ${fmt(r1)} / ${fmt(r2)}。RSI ${fmt(rsi, 1)}，${rsi < 30 ? '接近超卖，可能出现技术性反抽，但超卖不等于见底。' : rsi > 70 ? '处于超买区，追高性价比下降。' : '处于中性区间，趋势信号不强。'}`;

  const risk = `主要风险包括：金价继续跌破 ${fmt(s1)} 支撑、美元/实际利率走强、地缘事件快速反转，以及行情/资讯接口延迟。当前没有你的总资产、风险承受能力和资金用途信息，无法判断这笔持仓占你总资产的比例，也不能给出精确仓位百分比建议。${isTiny ? '极小持仓本身还面临点差、最低交易单位和银行规则的摩擦。' : ''}`;

  const suggestions = [];
  if (isFlat) {
    suggestions.push(
      {
        action: 'wait',
        title: '保持空仓等待',
        detail: `当前没有持仓，不需要为了“参与行情”而追单。等待金价站稳 MA20 或有效突破 ${fmt(r1)} 后再评估。`,
        trigger: `收盘站上 ${fmt(ind.ma20)} 且回踩不破`,
      },
      {
        action: 'hold',
        title: '保留现金与耐心',
        detail: '在趋势未确认前，保留现金可以避免在震荡区反复止损；若要做多，优先等待支撑附近出现止跌信号。',
        trigger: `价格回到 ${fmt(s1)} 附近并出现放量止跌`,
      },
      {
        action: 'wait',
        title: '先核对待确认事项',
        detail: '如果你认为银行账户已经清零，先核对最后一笔卖出是否包含全部结息克数；确认后再决定是否补记交易，不要用估算数字强行把持仓改成 0。',
        trigger: '银行流水与台账记录核对完成',
      },
    );
  } else if (isTiny) {
    suggestions.push(
      {
        action: 'cleanup',
        title: '考虑清理零头',
        detail: `当前仅 ${fmt(position, 4)} g，按现价约 ¥${fmt(position * price)}；交易点差、手续费和操作成本可能高于这点波动。若银行支持卖出且你希望台账清晰，可考虑清理。`,
        trigger: '银行允许交易且有可执行的卖出规则',
      },
      {
        action: 'hold',
        title: '或保留观察',
        detail: `如果不想承担交易摩擦，可以把它当作结息残留继续观察；它对你整体资产的影响很小，不必因此频繁交易。`,
        trigger: '你希望保留结息记录或不方便卖出',
      },
      {
        action: 'wait',
        title: '等待趋势确认再处理',
        detail: `无论清理还是保留，都不建议因为短期涨跌追单；等待价格站稳 ${fmt(ind.ma20)} 或跌破 ${fmt(s1)} 再执行。`,
        trigger: `有效站稳 ${fmt(ind.ma20)} 或跌破 ${fmt(s1)}`,
      },
    );
  } else if (bearish) {
    suggestions.push(
      {
        action: 'reduce',
        title: '反弹减仓控制风险',
        detail: `若价格反抽 ${fmt(r1)} 受阻，且持仓浮亏扩大，可考虑分批降低敞口；不要在下跌加速阶段一次性情绪化割肉。`,
        trigger: `反抽 ${fmt(r1)} 受阻或跌破 ${fmt(s1)}`,
      },
      {
        action: 'wait',
        title: '等待止跌信号',
        detail: `RSI ${fmt(rsi, 1)} 尚未给出可靠反转信号，先观察 ${fmt(s1)} 是否守住；企稳前不宜盲目补仓。`,
        trigger: `连续收盘站稳 ${fmt(s1)} 且 RSI 回升`,
      },
      {
        action: 'hold',
        title: '保留底仓观察',
        detail: `若你的资金周期较长，可保留部分底仓，但需要用 ${fmt(s2)} 作为风险控制参考，并接受继续波动的可能。`,
        trigger: `未跌破 ${fmt(s2)} 且地缘风险未继续升级`,
      },
    );
  } else {
    suggestions.push(
      {
        action: 'hold',
        title: '持有并跟踪均线',
        detail: `当前趋势尚未明显转弱，可以继续持有，但把 ${fmt(ind.ma20)} 作为多空分水岭；跌破后再降低敞口。`,
        trigger: `跌破 ${fmt(ind.ma20)}`,
      },
      {
        action: 'wait',
        title: '等待突破再加仓',
        detail: `若价格有效突破 ${fmt(r1)} 并回踩确认，可再评估加仓；未突破前不宜追高。`,
        trigger: `放量突破 ${fmt(r1)} 后回踩不破`,
      },
      {
        action: 'reduce',
        title: '设置止盈/止损纪律',
        detail: `若价格快速冲向 ${fmt(r2)} 后回落，或跌破 ${fmt(s1)}，建议按预设规则减仓，避免把浮盈变浮亏。`,
        trigger: `冲高回落或跌破 ${fmt(s1)}`,
      },
    );
  }

  const focus = question
    ? `你关注的是「${String(question).slice(0, 100)}」。${
        isFlat
          ? '当前台账没有持仓，规则引擎只能建议先观察，等出现明确趋势和价位信号后再评估，不能替你判断是否追单。'
          : isTiny
            ? `当前仅 ${fmt(position, 4)} g，属于结息零头级别；若你问的是“要不要清理”，规则引擎倾向于优先考虑交易成本，清理或保留观察都比频繁交易更合理。`
            : bearish
              ? `当前持仓 ${fmt(position, 4)} g 且技术面偏空；若你问的是“要不要减仓”，更稳妥的做法是等待反抽 ${fmt(r1)} 受阻或跌破 ${fmt(s1)} 时再按纪律处理，而不是在下跌加速时情绪化操作。`
              : `当前持仓 ${fmt(position, 4)} g 且趋势未明显转弱；若你问的是“要不要继续持有”，可以把 ${fmt(ind.ma20)} 作为多空分水岭，跌破再降低敞口。`
      }这是本地持仓引擎的简要回答；开放性问题建议重新用 AI 诊断。`
    : '';

  const scenarios = [
    {
      name: '基准情景',
      probability: 50,
      path: `金价在 ${fmt(s1)}–${fmt(r1)} 区间震荡，持仓盈亏随价格温和波动。`,
      trigger: '美元与地缘均无超预期变化',
    },
    {
      name: '上行情景',
      probability: 25,
      path: `突破 ${fmt(r1)} 后上探 ${fmt(r2)}，持仓浮亏收窄或转为浮盈。`,
      trigger: '美元走弱 / 避险升温 / 技术面收复均线',
    },
    {
      name: '下行情景',
      probability: 25,
      path: `跌破 ${fmt(s1)} 后下探 ${fmt(s2)}，浮亏扩大。`,
      trigger: '美元走强 / 停火缓和 / 抛售延续',
    },
  ];

  return {
    headline,
    stance,
    confidence: 62,
    summary,
    focus,
    positionReview,
    outlook,
    risk,
    suggestions,
    scenarios,
    levels: { support: support.length ? support : [s1, s2], resistance: resistance.length ? resistance : [r1, r2] },
    riskNote: '本报告由本地量化规则引擎基于你的台账与公开行情生成，仅供研究参考，不构成投资建议；请结合自身总资产、风险承受能力和资金用途独立决策。',
    generatedAt: new Date().toISOString(),
    mode: 'local',
    model: 'local-portfolio-engine',
  };
}

function friendlyError(error) {
  if (error?.status === 401 || error?.status === 403) return 'API Key 无效或没有模型权限';
  if (error?.status === 429) return '模型服务触发限流，请稍后重试';
  if (error?.status === 404) return '模型名称或接口地址不存在';
  const message = String(error?.message || '模型调用失败');
  if (/超时|timeout/i.test(message)) return '模型响应超时';
  return message.slice(0, 160);
}

export async function runPortfolioAnalysis({ portfolio, snapshot, news, question = '' }) {
  const started = Date.now();
  const fallback = localPortfolioAnalysis({ portfolio, snapshot, news, question });
  const config = await getAIConfig({ includeKey: true });

  if (!config.configured) {
    return {
      analysis: fallback,
      meta: {
        mode: 'local',
        fallback: false,
        reason: '尚未配置 AI 模型，已使用本地持仓研判引擎',
        elapsedMs: Date.now() - started,
        provider: null,
        model: fallback.model,
      },
    };
  }

  try {
    const prompt = buildPortfolioPrompt({ portfolio, snapshot, news, question });
    const result = await callAI(
      config,
      [
        { role: 'system', content: '你是严谨的黄金持仓复盘助手，只输出符合要求的 JSON，不承诺收益，不给出无依据的精确仓位建议。' },
        { role: 'user', content: prompt },
      ],
      { maxTokens: 6000, jsonMode: true },
    );
    const parsed = extractJson(result.content);
    if (!parsed) throw new Error('模型未返回可解析的 JSON');
    const analysis = normalizePortfolioResult(parsed, fallback, Number(portfolio.currentPrice) || 0);
    analysis.model = result.model || config.model;
    return {
      analysis,
      meta: {
        mode: 'ai',
        fallback: false,
        elapsedMs: Date.now() - started,
        provider: config.provider,
        model: analysis.model,
        usage: result.usage,
      },
    };
  } catch (error) {
    return {
      analysis: { ...fallback, mode: 'local' },
      meta: {
        mode: 'local',
        fallback: true,
        reason: `AI 调用失败，已切换本地持仓引擎：${friendlyError(error)}`,
        elapsedMs: Date.now() - started,
        provider: config.provider,
        model: fallback.model,
      },
    };
  }
}
