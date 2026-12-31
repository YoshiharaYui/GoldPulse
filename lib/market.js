import { computeIndicators } from './indicators.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  clamp,
  fetchJson,
  fetchText,
  formatFullShanghai,
  getMarketStatus,
  isNum,
  parseSinaPayload,
  pctChange,
  round,
  toNum,
} from './utils.js';

const TICKS_FILE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'data',
  'live-ticks.json',
);
const MAX_TICKS = 2400;
const TICK_MIN_INTERVAL_MS = 5 * 60_000;

const SINA_HEADERS = {
  Referer: 'https://finance.sina.com.cn',
  Accept: 'text/plain,*/*',
};
const EASTMONEY_HEADERS = {
  Referer: 'https://quote.eastmoney.com/',
  Accept: 'application/json,text/plain,*/*',
};
const OUNCE_GRAMS = 31.1034768;

const EM_QUOTE_URL =
  'https://push2.eastmoney.com/api/qt/stock/get?secid=118.AU9999&fields=f43,f44,f45,f46,f47,f48,f57,f58,f59,f60,f86,f169,f170,f171,f168';
const EM_TRENDS_URL =
  'https://push2his.eastmoney.com/api/qt/stock/trends2/get?secid=118.AU9999&fields1=f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13&fields2=f51,f52,f53,f54,f55,f56,f57,f58&iscr=0&ndays=';
const EM_KLINE_URL =
  'https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=118.AU9999&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&klt=101&fqt=0&beg=20200101&end=20500101&lmt=';
const SINA_BUNDLE_URL =
  'https://hq.sinajs.cn/list=hf_XAU,hf_GC,hf_SI,hf_CL,hf_ES,gds_AUTD,fx_susdcny';
const DXY_URL =
  'https://query1.finance.yahoo.com/v8/finance/chart/DX-Y.NYB?interval=1d&range=5d';
const SGE_DAILY_URL = 'https://www.sge.com.cn/graph/Dailyhq';
const SGE_QUOTES_URL = 'https://www.sge.com.cn/graph/quotations';
const SGE_SYMBOL = 'Au99.99';
const SGE_HEADERS = {
  Referer: 'https://www.sge.com.cn/',
  'X-Requested-With': 'XMLHttpRequest',
  Accept: 'application/json, text/javascript, */*; q=0.01',
  'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
};

function parseSinaTime(dateText, timeText) {
  if (!dateText || !timeText) return new Date().toISOString();
  const date = new Date(`${dateText}T${timeText}+08:00`);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

function sgeMinuteReached(time, now) {
  const toMinutes = (value) => {
    const m = String(value || '').match(/^(\d{1,2}):(\d{2})/);
    return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
  };
  const t = toMinutes(time);
  const n = toMinutes(now);
  if (!Number.isFinite(t)) return false;
  if (!Number.isFinite(n)) return true;
  if (n >= 20 * 60) return t >= 20 * 60 && t <= n;
  if (n <= 2 * 60 + 30) return t >= 20 * 60 || t <= n;
  if (n < 9 * 60) return t >= 20 * 60 || t <= 2 * 60 + 30;
  if (n <= 11 * 60 + 30) return t >= 20 * 60 || t <= 2 * 60 + 30 || (t >= 9 * 60 && t <= n);
  if (n < 13 * 60 + 30) return t >= 20 * 60 || t <= 2 * 60 + 30 || (t >= 9 * 60 && t <= 11 * 60 + 30);
  if (n <= 15 * 60 + 30) {
    return (
      t >= 20 * 60 ||
      t <= 2 * 60 + 30 ||
      (t >= 9 * 60 && t <= 11 * 60 + 30) ||
      (t >= 13 * 60 + 30 && t <= n)
    );
  }
  return true;
}

function parseSinaFutures(fields) {
  if (!fields || fields.length < 9) return null;
  const price = toNum(fields[0]);
  if (price <= 0) return null;
  const high = toNum(fields[4]);
  const low = toNum(fields[5]);
  const open = toNum(fields[7]);
  let prevClose = toNum(fields[8]);
  if (!prevClose || Math.abs(prevClose - price) / price > 0.25) prevClose = open || price;
  return {
    price,
    high,
    low,
    open,
    prevClose,
    change: round(price - prevClose, 2),
    changePct: round(pctChange(price, prevClose), 2),
    time: fields[6] || '',
    date: fields[12] || '',
    name: fields[13] || '',
    updatedAt: parseSinaTime(fields[12], fields[6]),
  };
}

function parseFx(fields) {
  if (!fields || fields.length < 3) return null;
  const bid = toNum(fields[1]);
  const ask = toNum(fields[2]);
  const last = toNum(fields[8]);
  const price = last > 0 ? last : (bid + ask) / 2;
  if (!price) return null;
  const prevClose = toNum(fields[3]) || toNum(fields[6]) || price;
  const reported = toNum(fields[10]);
  const changePct = Math.abs(reported) < 20 ? reported : pctChange(price, prevClose);
  return {
    pair: 'USD/CNY',
    name: '在岸人民币',
    price: round(price, 4),
    prevClose: round(prevClose, 4),
    changePct: round(changePct, 2),
    time: fields[0] || '',
    date: fields[17] || fields[16] || '',
    updatedAt: parseSinaTime(fields[17] || fields[16], fields[0]),
  };
}

function parseKlines(klines = []) {
  return klines
    .map((line) => {
      const [date, open, close, high, low, volume, amount, amplitude, changePct, change, turnover] = line.split(',');
      return {
        date,
        open: toNum(open),
        close: toNum(close),
        high: toNum(high),
        low: toNum(low),
        volume: toNum(volume),
        amount: toNum(amount),
        amplitude: toNum(amplitude),
        changePct: toNum(changePct),
        change: toNum(change),
        turnover: toNum(turnover),
      };
    })
    .filter((bar) => bar.date && bar.close > 0);
}

function downsample(points, maxPoints = 820) {
  if (points.length <= maxPoints) return points;
  const stride = Math.ceil(points.length / maxPoints);
  const sampled = [];
  for (let i = 0; i < points.length; i += stride) sampled.push(points[i]);
  if (sampled.at(-1)?.t !== points.at(-1)?.t) sampled.push(points.at(-1));
  return sampled;
}

export class MarketService {
  constructor() {
    this.snapshot = null;
    this.snapshotAt = 0;
    this.snapshotInflight = null;
    this.dailyAt = 0;
    this.dailyBars = [];
    this.dailyLimit = 0;
    this.dailySource = 'eastmoney';
    this.sgeDailyBars = [];
    this.sgeDailyAt = 0;
    this.trendsFailedAt = 0;
    this.historyCache = new Map();
    this.liveTicks = this.loadTicks();
    this.errors = [];
  }

  loadTicks() {
    try {
      const raw = fs.readFileSync(TICKS_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : parsed?.ticks || [];
      return list
        .filter(
          (tick) =>
            tick &&
            tick.t &&
            Number.isFinite(Number(tick.price)) &&
            Number(tick.price) > 0 &&
            !Number.isNaN(new Date(tick.t).getTime()),
        )
        .slice(-MAX_TICKS);
    } catch {
      return [];
    }
  }

  saveTicks() {
    try {
      fs.mkdirSync(path.dirname(TICKS_FILE), { recursive: true });
      const tmp = `${TICKS_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ updatedAt: new Date().toISOString(), ticks: this.liveTicks }));
      fs.renameSync(tmp, TICKS_FILE);
    } catch {
      // 行情采样持久化失败不影响主流程
    }
  }

  async getSnapshot({ force = false } = {}) {
    const fresh = this.snapshot && Date.now() - this.snapshotAt < 3500;
    if (!force && fresh) return this.snapshot;
    if (this.snapshotInflight) return this.snapshotInflight;

    this.snapshotInflight = this.loadSnapshot()
      .then((snapshot) => {
        this.snapshot = snapshot;
        this.snapshotAt = Date.now();
        this.rememberTick(snapshot);
        return snapshot;
      })
      .finally(() => {
        this.snapshotInflight = null;
      });
    return this.snapshotInflight;
  }

  rememberTick(snapshot) {
    const price = Number(snapshot?.domestic?.price);
    if (!Number.isFinite(price) || price <= 0) return;
    const point = {
      t: snapshot.updatedAt,
      price,
      volume: snapshot.domestic.volume || 0,
    };
    const last = this.liveTicks.at(-1);
    const lastAt = last?.t ? new Date(last.t).getTime() : 0;
    const pointAt = new Date(point.t).getTime() || Date.now();
    const priceChanged = !last || Math.abs(last.price - point.price) > 0.0001;
    const intervalDue = !last || pointAt - lastAt >= TICK_MIN_INTERVAL_MS;
    if (priceChanged || intervalDue || !last.t) {
      this.liveTicks.push(point);
      if (this.liveTicks.length > MAX_TICKS) this.liveTicks.splice(0, this.liveTicks.length - MAX_TICKS);
      this.saveTicks();
    }
  }

  async loadSnapshot() {
    const errors = [];
    const [emResult, sinaResult, dxyResult, dailyResult] = await Promise.allSettled([
      this.fetchEastmoneyQuote(),
      this.fetchSinaBundle(),
      this.fetchDxy(),
      this.getDailyBars(120),
    ]);

    const sina = sinaResult.status === 'fulfilled' ? sinaResult.value : {};
    let domestic = null;
    if (emResult.status === 'fulfilled') {
      domestic = emResult.value;
    } else {
      errors.push(`上金所主行情：${emResult.reason?.message || '获取失败'}`);
      if (sina.autd) {
        domestic = {
          symbol: 'AUTD',
          name: '黄金延期 Au(T+D)',
          exchange: '上海黄金交易所',
          price: round(sina.autd.price, 2),
          open: round(sina.autd.open, 2),
          high: round(sina.autd.high, 2),
          low: round(sina.autd.low, 2),
          prevClose: round(sina.autd.prevClose, 2),
          change: round(sina.autd.change, 2),
          changePct: round(sina.autd.changePct, 2),
          volume: toNum(sina.autd.volume),
          amount: null,
          updatedAt: sina.autd.updatedAt,
          source: '新浪财经 · Au(T+D)',
          isFallback: true,
        };
      }
    }

    if (domestic && !(Number(domestic.price) > 0)) {
      errors.push('国内金价接口返回价格为 0，已忽略本次报价');
      domestic = null;
    }
    if (!domestic && this.snapshot?.domestic && Number(this.snapshot.domestic.price) > 0) {
      domestic = { ...this.snapshot.domestic, isStale: true };
      errors.push('沿用上一次成功获取的国内金价');
    }
    if (!domestic) throw new Error(errors.join('；') || '国内金价暂不可用');

    const fx = sina.fx || {
      pair: 'USD/CNY',
      name: '在岸人民币',
      price: 7.1,
      prevClose: 7.1,
      changePct: 0,
      updatedAt: new Date().toISOString(),
    };
    if (!sina.fx) errors.push('美元/人民币汇率暂不可用，按参考值折算');

    const xau = sina.xau || sina.gc;
    let international = null;
    if (xau) {
      const cnyPerGram = (xau.price * fx.price) / OUNCE_GRAMS;
      international = {
        symbol: 'XAU',
        name: xau.name || '伦敦金现货',
        priceUsd: round(xau.price, 2),
        high: round(xau.high, 2),
        low: round(xau.low, 2),
        open: round(xau.open, 2),
        prevClose: round(xau.prevClose, 2),
        changePct: round(xau.changePct, 2),
        cnyPerGram: round(cnyPerGram, 2),
        premiumPct: round(pctChange(domestic.price, cnyPerGram), 2),
        updatedAt: xau.updatedAt,
        source: '新浪财经 · 伦敦金现货',
      };
    } else {
      errors.push('国际金价暂不可用');
    }

    const dailyBars = dailyResult.status === 'fulfilled' ? dailyResult.value : this.dailyBars;
    if (dailyResult.status === 'rejected') errors.push(`日线历史：${dailyResult.reason?.message || '获取失败'}`);
    const indicators = computeIndicators(dailyBars, domestic.price);

    const macro = [];
    if (dxyResult.status === 'fulfilled' && dxyResult.value) {
      macro.push({
        key: 'dxy',
        label: '美元指数',
        unit: '',
        value: dxyResult.value.price,
        changePct: dxyResult.value.changePct,
        updatedAt: dxyResult.value.updatedAt,
      });
    }
    const addMacro = (key, label, quote, unit) => {
      if (!quote) return;
      macro.push({
        key,
        label,
        value: round(quote.price, 2),
        changePct: quote.changePct,
        unit,
        updatedAt: quote.updatedAt,
      });
    };
    addMacro('silver', 'COMEX 白银', sina.si, '美元/盎司');
    addMacro('crude', 'WTI 原油', sina.cl, '美元/桶');
    addMacro('sp500', '标普 500 期货', sina.es, '');

    return {
      updatedAt: new Date().toISOString(),
      serverTime: formatFullShanghai(),
      domestic,
      international,
      fx,
      macro,
      indicators,
      market: getMarketStatus(),
      sources: [
        { name: '上海黄金交易所 / 东方财富', note: 'Au99.99 实时行情与分钟线' },
        { name: '新浪财经', note: '伦敦金、COMEX、汇率与宏观品种' },
        { name: 'ICE / Yahoo Finance', note: '美元指数' },
      ],
      stale: Boolean(domestic.isStale || domestic.isFallback),
      errors,
    };
  }

  async fetchEastmoneyQuote() {
    const payload = await fetchJson(EM_QUOTE_URL, { headers: EASTMONEY_HEADERS, timeout: 9000 });
    const data = payload?.data;
    if (!data || !isNum(data.f43)) throw new Error('行情字段缺失');
    const decimal = isNum(data.f59) ? clamp(data.f59, 0, 4) : 2;
    const scale = 10 ** decimal;
    const price = data.f43 / scale;
    if (!(price > 0)) throw new Error('行情价格为 0');
    const prevClose = data.f60 / scale;
    const open = data.f46 / scale;
    const high = data.f44 / scale;
    const low = data.f45 / scale;
    const updatedAt = isNum(data.f86) ? new Date(data.f86 * 1000).toISOString() : new Date().toISOString();
    return {
      symbol: data.f57 || 'AU9999',
      name: data.f58 || '黄金9999',
      exchange: '上海黄金交易所',
      price: round(price, decimal),
      open: round(open, decimal),
      high: round(high, decimal),
      low: round(low, decimal),
      prevClose: round(prevClose, decimal),
      change: round(price - prevClose, decimal),
      changePct: round(pctChange(price, prevClose), 2),
      volume: toNum(data.f47),
      amount: toNum(data.f48),
      updatedAt,
      source: '东方财富 · 上海黄金交易所',
      isFallback: false,
    };
  }

  async fetchSinaBundle() {
    const text = await fetchText(SINA_BUNDLE_URL, { headers: SINA_HEADERS, timeout: 10_000 });
    const map = parseSinaPayload(text);
    const split = (key) => (map[key] ? map[key].split(',') : null);
    const autdFields = split('gds_AUTD');
    let autd = null;
    if (autdFields) {
      const price = toNum(autdFields[0]);
      if (price > 0) {
        const prevClose = toNum(autdFields[8]) || toNum(autdFields[7]) || price;
        autd = {
          price,
          high: toNum(autdFields[4]),
          low: toNum(autdFields[5]),
          open: toNum(autdFields[7]),
          prevClose,
          change: round(price - prevClose, 2),
          changePct: round(pctChange(price, prevClose), 2),
          volume: toNum(autdFields[9]),
          time: autdFields[6],
          date: autdFields[12],
          updatedAt: parseSinaTime(autdFields[12], autdFields[6]),
        };
      }
    }
    return {
      xau: parseSinaFutures(split('hf_XAU')),
      gc: parseSinaFutures(split('hf_GC')),
      si: parseSinaFutures(split('hf_SI')),
      cl: parseSinaFutures(split('hf_CL')),
      es: parseSinaFutures(split('hf_ES')),
      autd,
      fx: parseFx(split('fx_susdcny')),
    };
  }

  async fetchDxy() {
    try {
      const payload = await fetchJson(DXY_URL, { timeout: 6500 });
      const result = payload?.chart?.result?.[0];
      const meta = result?.meta;
      if (!meta) return null;
      const price = toNum(meta.regularMarketPrice);
      if (!price) return null;
      const prevClose = toNum(meta.chartPreviousClose) || toNum(meta.previousClose) || price;
      return {
        price: round(price, 3),
        prevClose: round(prevClose, 3),
        changePct: round(isNum(meta.regularMarketChangePercent) ? meta.regularMarketChangePercent : pctChange(price, prevClose), 2),
        updatedAt: new Date().toISOString(),
      };
    } catch {
      return null;
    }
  }

  async getDailyBars(limit = 120) {
    const wanted = Math.max(limit, 120);
    if (
      this.dailyBars.length >= 30 &&
      Date.now() - this.dailyAt < 5 * 60_000 &&
      this.dailyLimit >= wanted
    ) {
      return this.dailyBars.slice(-limit);
    }
    let bars = [];
    let source = 'eastmoney';
    try {
      const payload = await fetchJson(`${EM_KLINE_URL}${wanted}`, {
        headers: EASTMONEY_HEADERS,
        timeout: 10_000,
      });
      bars = parseKlines(payload?.data?.klines || []);
      if (!bars.length) throw new Error('日线数据为空');
    } catch (primaryError) {
      try {
        bars = await this.fetchSgeDaily(Math.max(wanted, 500));
        source = 'sge';
      } catch (fallbackError) {
        if (this.dailyBars.length) return this.dailyBars.slice(-limit);
        throw new Error(`日线不可用：${primaryError.message}；上金所备用失败：${fallbackError.message}`);
      }
    }
    this.dailyBars = bars.slice(-Math.max(wanted, 500));
    this.dailyAt = Date.now();
    this.dailyLimit = wanted;
    this.dailySource = source;
    return this.dailyBars.slice(-limit);
  }

  async fetchSgeDaily(limit = 120) {
    const wanted = Math.max(limit, 120);
    if (this.sgeDailyBars.length >= 30 && Date.now() - this.sgeDailyAt < 5 * 60_000) {
      return this.sgeDailyBars.slice(-limit);
    }
    const payload = await fetchJson(SGE_DAILY_URL, {
      method: 'POST',
      headers: SGE_HEADERS,
      body: new URLSearchParams({ instid: SGE_SYMBOL }).toString(),
      timeout: 15_000,
    });
    const rows = Array.isArray(payload?.time) ? payload.time : [];
    const bars = rows
      .map((row) => {
        if (!Array.isArray(row) || row.length < 5) return null;
        const [date, open, close, low, high] = row;
        return {
          date: String(date || '').slice(0, 10),
          open: toNum(open),
          close: toNum(close),
          low: toNum(low),
          high: toNum(high),
          volume: 0,
        };
      })
      .filter((bar) => bar && /^\d{4}-\d{2}-\d{2}$/.test(bar.date) && bar.close > 0);
    if (!bars.length) throw new Error('上金所日线数据为空');
    this.sgeDailyBars = bars.slice(-Math.max(wanted, 500));
    this.sgeDailyAt = Date.now();
    return this.sgeDailyBars.slice(-limit);
  }

  async fetchSgeIntraday() {
    const payload = await fetchJson(SGE_QUOTES_URL, {
      method: 'POST',
      headers: SGE_HEADERS,
      body: new URLSearchParams({ instid: SGE_SYMBOL }).toString(),
      timeout: 15_000,
    });
    const times = Array.isArray(payload?.times) ? payload.times : [];
    const values = Array.isArray(payload?.data) ? payload.data : [];
    const nowClock = String(payload?.now || '').match(/\d{1,2}:\d{2}/)?.[0] || '';
    const points = [];
    const len = Math.min(times.length, values.length);
    for (let i = 0; i < len; i += 1) {
      const time = String(times[i] || '').slice(0, 5);
      const price = toNum(values[i]);
      if (!/^\d{2}:\d{2}$/.test(time) || !(price > 0)) continue;
      if (!sgeMinuteReached(time, nowClock)) continue;
      points.push({ t: time, label: time, price, volume: 0 });
    }
    if (points.length < 2) throw new Error('上金所分时数据为空');
    return {
      range: '1d',
      points: downsample(points),
      meta: {
        source: '上海黄金交易所 · 官方分时',
        count: points.length,
        rendered: Math.min(points.length, 820),
        prevClose: Number(this.snapshot?.domestic?.prevClose) || 0,
        from: points[0].t,
        to: points.at(-1).t,
        fallback: false,
      },
    };
  }

  localHistory(range) {
    const now = Date.now();
    const windowDays = range === '1d' ? 1 : range === '5d' ? 5 : range === '1m' ? 30 : 90;
    const minTime = now - windowDays * 24 * 60 * 60 * 1000;
    const ticks = this.liveTicks.filter(
      (tick) =>
        Number.isFinite(Number(tick.price)) &&
        Number(tick.price) > 0 &&
        new Date(tick.t).getTime() >= minTime,
    );
    if (!ticks.length && range === '1d' && Number(this.snapshot?.domestic?.price) > 0) {
      ticks.push({
        t: this.snapshot.updatedAt,
        price: Number(this.snapshot.domestic.price),
        volume: this.snapshot.domestic.volume || 0,
      });
    }
    if (!ticks.length || (range !== '1d' && ticks.length < 2)) return null;
    const labelFormatter = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      ...(range === '1d' ? {} : { month: '2-digit', day: '2-digit' }),
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    const points = ticks.map((tick) => ({
      t: tick.t,
      label: labelFormatter.format(new Date(tick.t)),
      price: tick.price,
      volume: tick.volume,
    }));
    const labels = {
      '1d': '日内本地采样',
      '5d': '5 日本地采样',
      '1m': '近 1 月本地采样',
      '3m': '近 3 月本地采样',
    };
    return {
      range,
      points: downsample(points),
      meta: {
        source: '本地实时采集',
        count: points.length,
        rendered: Math.min(points.length, 820),
        fallback: true,
        label: labels[range],
      },
    };
  }

  async getHistory(range = '1d') {
    const normalized = ['1d', '5d', '1m', '3m'].includes(range) ? range : '1d';
    const cached = this.historyCache.get(normalized);
    if (cached && Date.now() - cached.at < 20_000) return cached.value;
    const remember = (value) => {
      this.historyCache.set(normalized, { at: Date.now(), value });
      return value;
    };

    if (normalized === '1d') {
      try {
        return remember(await this.fetchSgeIntraday());
      } catch (sgeError) {
        try {
          return remember(await this.fetchTrends(1));
        } catch (emError) {
          const fallback = this.localHistory('1d');
          if (fallback) return remember(fallback);
          throw new Error(`日内走势不可用：上金所 ${sgeError.message}；东方财富 ${emError.message}`);
        }
      }
    }

    if (normalized === '5d') {
      if (Date.now() - this.trendsFailedAt > 5 * 60_000) {
        try {
          return remember(await this.fetchTrends(5));
        } catch {
          this.trendsFailedAt = Date.now();
        }
      }
      const fallback = this.localHistory('5d');
      if (fallback) return remember(fallback);
      throw new Error('5 日走势不可用：东方财富分钟线失败，本地采样不足');
    }

    try {
      return remember(await this.fetchDailyHistory(normalized === '1m' ? 30 : 90));
    } catch (error) {
      const fallback = this.localHistory(normalized);
      if (fallback) return remember(fallback);
      throw error;
    }
  }

  async fetchTrends(ndays) {
    const payload = await fetchJson(`${EM_TRENDS_URL}${ndays}`, {
      headers: EASTMONEY_HEADERS,
      timeout: 12_000,
    });
    const data = payload?.data;
    if (!data?.trends?.length) throw new Error('分钟线数据为空');
    const points = data.trends
      .map((line) => {
        const [time, open, close, high, low, volume, amount, avg] = line.split(',');
        return {
          t: time,
          label:
            ndays === 1
              ? time.slice(11)
              : `${time.slice(5, 10)} ${time.slice(11)}`,
          price: toNum(close),
          open: toNum(open),
          high: toNum(high),
          low: toNum(low),
          volume: toNum(volume),
          amount: toNum(amount),
          avg: toNum(avg),
        };
      })
      .filter((point) => point.price > 0);
    if (!points.length) throw new Error('分钟线数据为空');
    return {
      range: ndays === 1 ? '1d' : '5d',
      points: downsample(points),
      meta: {
        source: '东方财富 · 上海黄金交易所',
        count: points.length,
        rendered: Math.min(points.length, 820),
        prevClose: round(data.prePrice || data.preClose || 0, 2),
        from: points[0].t,
        to: points.at(-1).t,
        fallback: false,
      },
    };
  }

  async fetchDailyHistory(limit) {
    const bars = await this.getDailyBars(Math.max(limit, 120));
    const selected = bars.slice(-limit);
    const points = selected.map((bar) => ({
      t: bar.date,
      label: bar.date.slice(5),
      price: bar.close,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      volume: bar.volume,
    }));
    return {
      range: limit <= 30 ? '1m' : '3m',
      points,
      meta: {
        source: this.dailySource === 'sge' ? '上海黄金交易所 · 官方日线' : '东方财富 · 上海黄金交易所',
        count: points.length,
        prevClose: selected.length > 1 ? selected[selected.length - 2].close : 0,
        from: selected[0]?.date,
        to: selected.at(-1)?.date,
        fallback: false,
      },
    };
  }
}
