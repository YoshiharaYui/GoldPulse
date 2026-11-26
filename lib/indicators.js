import { clamp, isNum, round } from './utils.js';

function mean(values) {
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function sma(values, period) {
  if (values.length < period) return 0;
  return mean(values.slice(-period));
}

function stdDev(values) {
  if (values.length < 2) return 0;
  const avg = mean(values);
  const variance = values.reduce((sum, value) => sum + (value - avg) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

function computeRsi(closes, period = 14) {
  if (closes.length <= period) return 50;
  let gain = 0;
  let loss = 0;
  for (let i = closes.length - period; i < closes.length; i += 1) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gain += diff;
    else loss -= diff;
  }
  const avgGain = gain / period;
  const avgLoss = loss / period;
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function computeAtr(bars, period = 14) {
  if (bars.length < 2) return 0;
  const sample = bars.slice(-(period + 1));
  let sum = 0;
  for (let i = 1; i < sample.length; i += 1) {
    const bar = sample[i];
    const prevClose = sample[i - 1].close;
    sum += Math.max(bar.high - bar.low, Math.abs(bar.high - prevClose), Math.abs(bar.low - prevClose));
  }
  return sum / Math.max(1, sample.length - 1);
}

function uniqueLevels(levels) {
  const result = [];
  for (const level of levels) {
    if (!isNum(level) || level <= 0) continue;
    const value = round(level, 2);
    if (!result.some((item) => Math.abs(item - value) < 0.05)) result.push(value);
  }
  return result;
}

/**
 * @param {Array<{date:string,open:number,high:number,low:number,close:number,volume:number}>} bars
 * @param {number} livePrice
 */
export function computeIndicators(bars = [], livePrice = 0) {
  const valid = bars
    .filter((bar) => isNum(bar.close) && bar.close > 0 && bar.date)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  if (valid.length < 5) {
    return {
      available: false,
      asOf: null,
      ma5: 0,
      ma10: 0,
      ma20: 0,
      ma60: 0,
      rsi14: 50,
      vol20: 0,
      atrPct: 0,
      high20: 0,
      low20: 0,
      position20: 50,
      change5d: 0,
      change20d: 0,
      trend: { label: '数据不足', score: 0, detail: '等待更多历史行情' },
      support: [],
      resistance: [],
      levels: { pivot: 0, s1: 0, s2: 0, r1: 0, r2: 0 },
    };
  }

  const closes = valid.map((bar) => bar.close);
  const price = isNum(livePrice) && livePrice > 0 ? livePrice : closes.at(-1);
  const last = valid.at(-1);
  const ma5 = sma(closes, 5);
  const ma10 = sma(closes, 10);
  const ma20 = sma(closes, 20);
  const ma60 = sma(closes, 60);
  const rsi14 = computeRsi(closes, 14);
  const returns = [];
  for (let i = Math.max(1, closes.length - 21); i < closes.length; i += 1) {
    if (closes[i - 1] > 0) returns.push(closes[i] / closes[i - 1] - 1);
  }
  const vol20 = stdDev(returns) * Math.sqrt(252) * 100;
  const atr = computeAtr(valid, 14);
  const atrPct = price > 0 ? (atr / price) * 100 : 0;
  const recent20 = valid.slice(-20);
  const high20 = Math.max(...recent20.map((bar) => bar.high));
  const low20 = Math.min(...recent20.map((bar) => bar.low));
  const position20 = high20 > low20 ? clamp(((price - low20) / (high20 - low20)) * 100, 0, 100) : 50;
  const change5d = closes.length > 5 ? ((price - closes[closes.length - 6]) / closes[closes.length - 6]) * 100 : 0;
  const change20d = closes.length > 20 ? ((price - closes[closes.length - 21]) / closes[closes.length - 21]) * 100 : 0;

  let trendScore = 0;
  if (ma20) trendScore += price > ma20 ? 1 : -1;
  if (ma5 && ma20) trendScore += ma5 > ma20 ? 1 : -1;
  if (ma20 && valid.length >= 25) {
    const priorMa20 = sma(closes.slice(0, -5), 20);
    if (priorMa20) trendScore += ma20 > priorMa20 ? 1 : -1;
  }
  const trendLabel = trendScore >= 2 ? '多头排列' : trendScore <= -2 ? '空头排列' : '震荡整理';
  const trendDetail =
    trendScore >= 2
      ? '短中期均线向上，价格保持强势'
      : trendScore <= -2
        ? '短中期均线承压，反弹需先收复均线'
        : '均线方向分化，等待方向选择';

  const pivot = (last.high + last.low + last.close) / 3;
  const range = last.high - last.low;
  const s1 = pivot * 2 - last.high;
  const r1 = pivot * 2 - last.low;
  const s2 = pivot - range;
  const r2 = pivot + range;
  const support = uniqueLevels([s1, s2, low20, price * 0.98]).filter((level) => level < price).sort((a, b) => b - a).slice(0, 3);
  const resistance = uniqueLevels([r1, r2, high20, price * 1.02])
    .filter((level) => level > price)
    .sort((a, b) => a - b)
    .slice(0, 3);

  return {
    available: true,
    asOf: last.date,
    close: round(last.close, 2),
    ma5: round(ma5, 2),
    ma10: round(ma10, 2),
    ma20: round(ma20, 2),
    ma60: round(ma60, 2),
    rsi14: round(rsi14, 1),
    vol20: round(vol20, 1),
    atrPct: round(atrPct, 2),
    high20: round(high20, 2),
    low20: round(low20, 2),
    position20: round(position20, 1),
    change5d: round(change5d, 2),
    change20d: round(change20d, 2),
    trend: {
      label: trendLabel,
      score: trendScore,
      detail: trendDetail,
    },
    support,
    resistance,
    levels: {
      pivot: round(pivot, 2),
      s1: round(s1, 2),
      s2: round(s2, 2),
      r1: round(r1, 2),
      r2: round(r2, 2),
    },
  };
}
