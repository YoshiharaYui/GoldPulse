import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnvFile } from './lib/env.js';
import { MarketService } from './lib/market.js';
import { NewsService } from './lib/news.js';
import {
  buildPortfolioSeries,
  buildTradePriceSeries,
  calculatePortfolio,
  TradeValidationError,
} from './lib/portfolio.js';
import { runPortfolioAnalysis } from './lib/portfolio-analysis.js';
import { TradeNotFoundError, TradeStore } from './lib/trade-store.js';
import {
  getAIStatus,
  getAIConfig,
  runAnalysis,
  saveAIConfig,
  testAIConfig,
} from './lib/analysis.js';

loadEnvFile();

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PUBLIC_DIR = join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 4173;
const HOST = process.env.HOST || '127.0.0.1';
const STARTED_AT = Date.now();

const market = new MarketService();
const newsService = new NewsService();
const tradeStore = new TradeStore();
const analysisCache = new Map();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function securityHeaders() {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  };
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...securityHeaders(),
  });
  res.end(body);
}

function sendText(res, status, body, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...securityHeaders(),
  });
  res.end(body);
}

async function readBody(req, limit = 32 * 1024) {
  return new Promise((resolvePromise, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new HttpError(413, '请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolvePromise({});
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolvePromise(text ? JSON.parse(text) : {});
      } catch {
        reject(new HttpError(400, '请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

async function serveStatic(req, res, pathname) {
  let pathPart = pathname;
  if (pathPart === '/') pathPart = '/index.html';
  let decoded;
  try {
    decoded = decodeURIComponent(pathPart);
  } catch {
    return sendText(res, 400, 'Bad Request');
  }
  if (decoded.includes('\0')) return sendText(res, 400, 'Bad Request');
  const filePath = resolve(PUBLIC_DIR, `.${decoded}`);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + sep)) {
    return sendText(res, 403, 'Forbidden');
  }
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return sendText(res, 404, 'Not Found');
    const ext = extname(filePath).toLowerCase();
    const body = await readFile(filePath);
    const cacheControl = decoded.startsWith('/vendor/') ? 'public, max-age=3600' : 'no-cache';
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': cacheControl,
      'Content-Length': body.length,
      ...securityHeaders(),
    });
    res.end(body);
  } catch {
    sendText(res, 404, 'Not Found');
  }
}

function normalizeQuestion(value) {
  return String(value || '')
    .replace(/[\u0000-\u001f]/g, ' ')
    .trim()
    .slice(0, 500);
}

function analyzeCacheKey(snapshot, news, question) {
  return [
    snapshot.domestic?.price ?? 0,
    snapshot.domestic?.changePct ?? 0,
    snapshot.updatedAt?.slice(0, 16) ?? '',
    news?.updatedAt ?? '',
    question,
  ].join('|');
}

function mapTradeError(error) {
  if (error instanceof TradeValidationError) return new HttpError(400, error.message);
  if (error instanceof TradeNotFoundError) return new HttpError(404, error.message);
  return error;
}

async function buildPortfolioPayload() {
  const trades = await tradeStore.list();
  const [snapshotResult, barsResult] = await Promise.allSettled([
    market.getSnapshot(),
    trades.length ? market.getDailyBars(500) : Promise.resolve([]),
  ]);
  const snapshot = snapshotResult.status === 'fulfilled' ? snapshotResult.value : null;
  const bars = barsResult.status === 'fulfilled' ? barsResult.value : [];
  const fallbackPrice = bars.length ? Number(bars.at(-1).close) : 0;
  const currentPrice = Number(snapshot?.domestic?.price) || fallbackPrice || 0;
  const calc = calculatePortfolio(trades, currentPrice);
  const dailySeries = trades.length ? buildPortfolioSeries(trades, bars, currentPrice) : [];
  const series =
    dailySeries.length >= 2
      ? dailySeries
      : trades.length
        ? buildTradePriceSeries(trades, currentPrice)
        : [];
  const seriesSource = dailySeries.length >= 2 ? 'daily' : series.length ? 'trade-prices' : 'none';
  return {
    trades: calc.trades,
    summary: calc.summary,
    series,
    seriesSource,
    currentPrice: calc.summary.currentPrice,
    priceUpdatedAt: snapshot?.domestic?.updatedAt || null,
    priceSource: snapshot ? 'live' : fallbackPrice ? 'daily-close' : 'unavailable',
    valuationAvailable: calc.summary.valuationAvailable,
    methodology: {
      cost: 'moving-average',
      unit: 'CNY/gram',
      fees: false,
      note: '移动加权平均成本法；卖出时按当时平均成本结转，不含手续费。',
    },
    updatedAt: new Date().toISOString(),
  };
}

async function handleApi(req, res, url) {
  const { pathname } = url;

  if (req.method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      uptimeSec: Math.round((Date.now() - STARTED_AT) / 1000),
      time: new Date().toISOString(),
      marketCached: Boolean(market.snapshot),
      newsCached: Boolean(newsService.cache),
      tradeCount: await tradeStore.count().catch(() => 0),
    });
  }

  if (req.method === 'GET' && pathname === '/api/snapshot') {
    const snapshot = await market.getSnapshot();
    return sendJson(res, 200, snapshot);
  }

  if (req.method === 'GET' && pathname === '/api/history') {
    const range = url.searchParams.get('range') || '1d';
    const history = await market.getHistory(range);
    return sendJson(res, 200, history);
  }

  if (req.method === 'GET' && pathname === '/api/news') {
    const force = url.searchParams.get('force') === '1';
    const news = await newsService.getNews({ force });
    return sendJson(res, 200, news);
  }

  if (req.method === 'GET' && pathname === '/api/trades') {
    return sendJson(res, 200, await buildPortfolioPayload());
  }

  if (req.method === 'POST' && pathname === '/api/portfolio/analyze') {
    const body = await readBody(req);
    const question = normalizeQuestion(body.question);
    const portfolio = await buildPortfolioPayload();
    if (!portfolio.trades.length) {
      throw new HttpError(400, '还没有交易记录，请先记录买入、卖出或结息');
    }
    const [snapshot, news] = await Promise.all([market.getSnapshot(), newsService.getNews()]);
    const result = await runPortfolioAnalysis({ portfolio, snapshot, news, question });
    return sendJson(res, 200, {
      ...result,
      question,
      context: {
        tradeCount: portfolio.summary.tradeCount,
        position: portfolio.summary.position,
        avgCost: portfolio.summary.avgCost,
        currentPrice: portfolio.currentPrice,
        totalPnl: portfolio.summary.totalPnl,
        newsCount: news.items?.length || 0,
      },
    });
  }

  if (req.method === 'POST' && pathname === '/api/trades') {
    const body = await readBody(req);
    try {
      await tradeStore.add(body);
    } catch (error) {
      throw mapTradeError(error);
    }
    return sendJson(res, 200, { ok: true, ...(await buildPortfolioPayload()) });
  }

  if (req.method === 'DELETE' && pathname === '/api/trades') {
    try {
      await tradeStore.clear();
    } catch (error) {
      throw mapTradeError(error);
    }
    return sendJson(res, 200, { ok: true, ...(await buildPortfolioPayload()) });
  }

  const tradePathMatch = pathname.match(/^\/api\/trades\/([^/]+)$/);
  if (tradePathMatch && (req.method === 'PUT' || req.method === 'DELETE')) {
    let id;
    try {
      id = decodeURIComponent(tradePathMatch[1]);
    } catch {
      throw new HttpError(400, '交易记录 ID 格式不正确');
    }
    try {
      if (req.method === 'PUT') {
        const body = await readBody(req);
        await tradeStore.update(id, body);
      } else {
        await tradeStore.remove(id);
      }
    } catch (error) {
      throw mapTradeError(error);
    }
    return sendJson(res, 200, { ok: true, ...(await buildPortfolioPayload()) });
  }

  if (req.method === 'GET' && pathname === '/api/ai/status') {
    const status = await getAIStatus();
    return sendJson(res, 200, status);
  }

  if (req.method === 'POST' && pathname === '/api/ai/config') {
    const body = await readBody(req);
    try {
      const status = await saveAIConfig(body);
      analysisCache.clear();
      return sendJson(res, 200, { ok: true, status });
    } catch (error) {
      throw new HttpError(400, error.message || 'AI 配置保存失败');
    }
  }

  if (req.method === 'POST' && pathname === '/api/ai/test') {
    try {
      const result = await testAIConfig();
      return sendJson(res, 200, result);
    } catch (error) {
      throw new HttpError(400, `模型连接失败：${error.message || '未知错误'}`);
    }
  }

  if (req.method === 'POST' && pathname === '/api/analyze') {
    const body = await readBody(req);
    const question = normalizeQuestion(body.question);
    const [snapshot, news] = await Promise.all([market.getSnapshot(), newsService.getNews()]);
    const key = analyzeCacheKey(snapshot, news, question);
    const cached = analysisCache.get(key);
    if (cached && Date.now() - cached.at < 90_000) {
      return sendJson(res, 200, { ...cached.value, cached: true });
    }

    const result = await runAnalysis({ snapshot, news, question });
    const payload = {
      ...result,
      question,
      context: {
        price: snapshot.domestic?.price,
        changePct: snapshot.domestic?.changePct,
        internationalPrice: snapshot.international?.priceUsd,
        premiumPct: snapshot.international?.premiumPct,
        newsCount: news.items?.length || 0,
        newsUpdatedAt: news.updatedAt,
      },
    };
    analysisCache.set(key, { at: Date.now(), value: payload });
    if (analysisCache.size > 30) {
      const oldest = [...analysisCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) analysisCache.delete(oldest[0]);
    }
    return sendJson(res, 200, payload);
  }

  if (pathname.startsWith('/api/')) {
    return sendJson(res, 404, { error: '接口不存在' });
  }
  return null;
}

const server = createServer(async (req, res) => {
  const started = Date.now();
  let url;
  try {
    url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  } catch {
    return sendText(res, 400, 'Bad Request');
  }

  try {
    if (url.pathname.startsWith('/api/')) {
      const handled = await handleApi(req, res, url);
      if (handled !== null) return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendText(res, 405, 'Method Not Allowed');
    }
    await serveStatic(req, res, url.pathname);
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    if (status >= 500) {
      console.error(`[${new Date().toISOString()}] ${req.method} ${url.pathname} ${status}`, error);
    }
    if (!res.headersSent) {
      const message =
        status >= 500 ? '行情或分析服务暂时不可用，请稍后重试' : error.message || '请求失败';
      sendJson(res, status, { error: message, detail: status >= 500 ? String(error.message || '') : undefined });
    } else {
      res.end();
    }
  } finally {
    const elapsed = Date.now() - started;
    if (url?.pathname.startsWith('/api/') && elapsed > 3000) {
      console.log(`[slow] ${req.method} ${url.pathname} ${elapsed}ms`);
    }
  }
});

server.keepAliveTimeout = 65_000;
server.headersTimeout = 70_000;

server.listen(PORT, HOST, async () => {
  console.log('');
  console.log('  金脉 GoldPulse · 国内黄金实时监控与 AI 研判');
  console.log(`  ➜  http://${HOST}:${PORT}`);
  console.log(`  ➜  数据源: 上海黄金交易所 / 东方财富 / 新浪财经 / Google 新闻`);
  const ai = await getAIConfig();
  console.log(`  ➜  AI: ${ai.configured ? `${ai.providerLabel} · ${ai.model}` : '未配置，使用本地研判引擎'}`);
  console.log('');

  Promise.allSettled([market.getSnapshot(), newsService.getNews()]).then((results) => {
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        console.warn(`[warmup] ${index === 0 ? '行情' : '资讯'}预取失败：${result.reason?.message || '未知错误'}`);
      }
    });
  });
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`端口 ${PORT} 已被占用，请设置 PORT 环境变量后重试。`);
    process.exit(1);
  }
  console.error(error);
  process.exit(1);
});

function shutdown(signal) {
  console.log(`\n收到 ${signal}，正在关闭 GoldPulse...`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// 定期刷新资讯缓存，避免用户首次点击分析时等待过久。
setInterval(() => {
  newsService.getNews({ force: true }).catch(() => {});
}, 10 * 60_000).unref();
