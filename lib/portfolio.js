import { round } from './utils.js';

const EPSILON = 1e-7;
const SHANGHAI_TZ = 'Asia/Shanghai';

export class TradeValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TradeValidationError';
    this.status = 400;
  }
}

export function dateInShanghai(value) {
  const date = value instanceof Date ? value : new Date(value);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: SHANGHAI_TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .formatToParts(date)
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function formatTradeTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '未知时间';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: SHANGHAI_TZ,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(date)
    .replace(/\//g, '-');
}

function dateTimeInShanghai(value) {
  const date = value instanceof Date ? value : new Date(value);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: SHANGHAI_TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

export function sortTrades(trades = []) {
  return [...trades].sort((a, b) => {
    const timeDiff = new Date(a.executedAt).getTime() - new Date(b.executedAt).getTime();
    if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff;
    const createdDiff = String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
    if (createdDiff !== 0) return createdDiff;
    return String(a.id || '').localeCompare(String(b.id || ''));
  });
}

/**
 * 按移动加权平均成本法计算交易台账。
 * 买入增加持仓与成本；卖出按卖出时点的平均成本结转，差额计为已实现盈亏。
 */
export function calculatePortfolio(trades = [], currentPrice = 0) {
  const sorted = sortTrades(trades);
  let position = 0;
  let costBasis = 0;
  let realizedPnl = 0;
  let totalBuyAmount = 0;
  let totalSellAmount = 0;
  let totalBuyVolume = 0;
  let totalSellVolume = 0;
  let totalInterestVolume = 0;
  let buyCount = 0;
  let sellCount = 0;
  let interestCount = 0;
  let winCount = 0;
  const enriched = [];

  for (const trade of sorted) {
    const side = trade.side === 'sell' ? 'sell' : trade.side === 'interest' ? 'interest' : 'buy';
    const volume = Number(trade.volume);
    if (!Number.isFinite(volume) || volume <= 0) {
      throw new TradeValidationError('交易记录包含无效的交易量');
    }
    const price = Number(trade.price);
    if (side !== 'interest' && (!Number.isFinite(price) || price <= 0)) {
      throw new TradeValidationError('交易记录包含无效的成交价');
    }
    const amount = side === 'interest' ? 0 : round(price * volume, 2);

    if (side === 'interest') {
      // 结息是额外的黄金克数，按 0 成本计入持仓；不增加累计买入金额。
      position += volume;
      totalInterestVolume += volume;
      interestCount += 1;
      enriched.push({
        ...trade,
        side,
        price: 0,
        amount: 0,
        realizedPnl: 0,
        positionAfter: round(position, 4),
        avgCostAfter: round(position > 0 ? costBasis / position : 0, 2),
      });
      continue;
    }

    if (side === 'buy') {
      position += volume;
      costBasis += amount;
      totalBuyAmount += amount;
      totalBuyVolume += volume;
      buyCount += 1;
      enriched.push({
        ...trade,
        side,
        amount,
        realizedPnl: 0,
        positionAfter: round(position, 4),
        avgCostAfter: round(position > 0 ? costBasis / position : 0, 2),
      });
      continue;
    }

    if (volume > position + EPSILON) {
      throw new TradeValidationError(
        `${formatTradeTime(trade.executedAt)} 卖出 ${round(volume, 6)} 克超过当时持仓 ${round(position, 6)} 克`,
      );
    }
    const avgCost = position > 0 ? costBasis / position : 0;
    const costOut = avgCost * volume;
    const pnl = amount - costOut;
    realizedPnl += pnl;
    totalSellAmount += amount;
    totalSellVolume += volume;
    sellCount += 1;
    if (pnl > 0) winCount += 1;
    position -= volume;
    costBasis -= costOut;
    if (position < EPSILON) {
      position = 0;
      costBasis = 0;
    }
    enriched.push({
      ...trade,
      side,
      amount,
      realizedPnl: round(pnl, 2),
      positionAfter: round(position, 4),
      avgCostAfter: round(position > 0 ? costBasis / position : 0, 2),
    });
  }

  const avgCost = position > 0 ? costBasis / position : 0;
  const price = Number(currentPrice);
  const valuationAvailable = Number.isFinite(price) && price > 0;
  const unrealizedPnl = valuationAvailable ? (price - avgCost) * position : 0;
  const totalPnl = realizedPnl + unrealizedPnl;
  const marketValue = valuationAvailable ? price * position : 0;

  return {
    trades: enriched,
    summary: {
      position: round(position, 4),
      avgCost: round(avgCost, 2),
      costBasis: round(costBasis, 2),
      marketValue: round(marketValue, 2),
      realizedPnl: round(realizedPnl, 2),
      unrealizedPnl: round(unrealizedPnl, 2),
      totalPnl: round(totalPnl, 2),
      returnPct: totalBuyAmount > 0 ? round((totalPnl / totalBuyAmount) * 100, 2) : 0,
      totalBuyAmount: round(totalBuyAmount, 2),
      totalSellAmount: round(totalSellAmount, 2),
      totalBuyVolume: round(totalBuyVolume, 4),
      totalSellVolume: round(totalSellVolume, 4),
      totalInterestVolume: round(totalInterestVolume, 4),
      buyCount,
      sellCount,
      interestCount,
      winRate: sellCount > 0 ? round((winCount / sellCount) * 100, 1) : null,
      firstTradeAt: sorted[0]?.executedAt || null,
      lastTradeAt: sorted.at(-1)?.executedAt || null,
      currentPrice: valuationAvailable ? round(price, 2) : null,
      valuationAvailable,
      tradeCount: sorted.length,
    },
  };
}

/**
 * 用日线收盘价回放台账，生成累计盈亏曲线。
 * 每个点代表该交易日收盘后的持仓市值与累计盈亏。
 */
export function buildPortfolioSeries(trades = [], bars = [], currentPrice = 0) {
  const sorted = sortTrades(trades);
  if (!sorted.length) return [];
  const validBars = (Array.isArray(bars) ? bars : [])
    .filter((bar) => bar?.date && Number.isFinite(Number(bar.close)) && Number(bar.close) > 0)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const firstDate = dateInShanghai(sorted[0].executedAt);
  const points = [];

  for (const bar of validBars) {
    if (String(bar.date) < firstDate) continue;
    const cutoff = new Date(`${bar.date}T23:59:59.999+08:00`).getTime();
    const upTo = sorted.filter((trade) => new Date(trade.executedAt).getTime() <= cutoff);
    if (!upTo.length) continue;
    const calc = calculatePortfolio(upTo, Number(bar.close));
    const s = calc.summary;
    points.push({
      date: bar.date,
      close: round(Number(bar.close), 2),
      position: s.position,
      avgCost: s.avgCost,
      marketValue: s.marketValue,
      realizedPnl: s.realizedPnl,
      unrealizedPnl: s.unrealizedPnl,
      totalPnl: s.totalPnl,
    });
  }

  const today = dateInShanghai(new Date().toISOString());
  const price = Number(currentPrice);
  if (Number.isFinite(price) && price > 0) {
    const full = calculatePortfolio(sorted, price).summary;
    const currentPoint = {
      date: today,
      close: round(price, 2),
      position: full.position,
      avgCost: full.avgCost,
      marketValue: full.marketValue,
      realizedPnl: full.realizedPnl,
      unrealizedPnl: full.unrealizedPnl,
      totalPnl: full.totalPnl,
    };
    const last = points.at(-1);
    if (last && last.date === today) points[points.length - 1] = currentPoint;
    else if (!last || last.totalPnl !== currentPoint.totalPnl || last.position !== currentPoint.position) {
      points.push(currentPoint);
    }
  }

  return points.slice(-500);
}

/**
 * 日线源暂时不可用时的降级曲线：按每笔成交价回放持仓与盈亏。
 * 这不是每日收盘估值，只用于保证台账仍能看到盈亏走势。
 */
export function buildTradePriceSeries(trades = [], currentPrice = 0) {
  const sorted = sortTrades(trades);
  if (!sorted.length) return [];
  const points = [];
  let lastMarkPrice = Number(currentPrice) > 0 ? Number(currentPrice) : 0;

  sorted.forEach((trade, index) => {
    const tradePrice = Number(trade.price);
    const markPrice = trade.side === 'interest' ? lastMarkPrice : tradePrice;
    if (Number.isFinite(markPrice) && markPrice > 0) lastMarkPrice = markPrice;
    if (!Number.isFinite(markPrice) || markPrice <= 0) return;
    const calc = calculatePortfolio(sorted.slice(0, index + 1), markPrice);
    const s = calc.summary;
    points.push({
      date: dateTimeInShanghai(trade.executedAt),
      close: round(markPrice, 2),
      position: s.position,
      avgCost: s.avgCost,
      marketValue: s.marketValue,
      realizedPnl: s.realizedPnl,
      unrealizedPnl: s.unrealizedPnl,
      totalPnl: s.totalPnl,
      valuation: 'trade-price',
    });
  });

  const price = Number(currentPrice);
  if (Number.isFinite(price) && price > 0) {
    const full = calculatePortfolio(sorted, price).summary;
    points.push({
      date: dateTimeInShanghai(new Date()),
      close: round(price, 2),
      position: full.position,
      avgCost: full.avgCost,
      marketValue: full.marketValue,
      realizedPnl: full.realizedPnl,
      unrealizedPnl: full.unrealizedPnl,
      totalPnl: full.totalPnl,
      valuation: 'live',
    });
  }

  return points.slice(-500);
}
