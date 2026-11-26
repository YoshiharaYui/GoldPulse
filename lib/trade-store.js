import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { calculatePortfolio, TradeValidationError } from './portfolio.js';
import { round } from './utils.js';

const TRADES_PATH = fileURLToPath(new URL('../data/trades.json', import.meta.url));

export class TradeNotFoundError extends Error {
  constructor() {
    super('交易记录不存在或已被删除');
    this.name = 'TradeNotFoundError';
    this.status = 404;
  }
}

function normalizeTradeInput(input = {}) {
  const side =
    input.side === 'sell' ? 'sell' : input.side === 'interest' ? 'interest' : input.side === 'buy' ? 'buy' : '';
  if (!side) throw new TradeValidationError('交易方向必须是买入、卖出或结息');

  const volume = Number(input.volume);
  if (!Number.isFinite(volume) || volume <= 0) throw new TradeValidationError('交易量必须大于 0');
  if (volume > 100_000_000) throw new TradeValidationError('交易量异常');

  let normalizedPrice = 0;
  if (side !== 'interest') {
    const price = Number(input.price);
    if (!Number.isFinite(price) || price <= 0) throw new TradeValidationError('成交价必须大于 0');
    if (price > 1_000_000) throw new TradeValidationError('成交价格异常');
    normalizedPrice = round(price, 2);
    if (normalizedPrice <= 0) throw new TradeValidationError('成交价必须大于 0');
  }

  const executedAt = new Date(input.executedAt);
  if (Number.isNaN(executedAt.getTime())) throw new TradeValidationError('成交时间格式不正确');
  if (executedAt.getTime() > Date.now() + 5 * 60_000) {
    throw new TradeValidationError('成交时间不能晚于当前时间');
  }

  const normalizedVolume = round(volume, 6);
  if (normalizedVolume <= 0) throw new TradeValidationError('交易量至少为 0.000001 克');

  return {
    side,
    price: normalizedPrice,
    volume: normalizedVolume,
    executedAt: executedAt.toISOString(),
    amount: side === 'interest' ? 0 : round(normalizedPrice * normalizedVolume, 2),
  };
}

/**
 * 单用户本地台账。写入 data/trades.json，不进入 Git。
 * 每次变更都会重新校验整份台账，防止删除买单后留下超卖记录。
 */
export class TradeStore {
  constructor(filePath = TRADES_PATH) {
    this.filePath = filePath;
    this.trades = [];
    this.loaded = false;
    this.writeChain = Promise.resolve();
  }

  async load() {
    if (this.loaded) return;
    try {
      const text = await readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : parsed?.trades;
      this.trades = Array.isArray(list)
        ? list.filter((trade) => trade && typeof trade === 'object' && trade.id)
        : [];
      // 启动时校验一次：数据若被手工改坏，不让后续卖出越过持仓。
      calculatePortfolio(this.trades, 0);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        this.trades = [];
      } else if (error instanceof TradeValidationError) {
        throw new Error(`交易台账数据异常：${error.message}`);
      } else if (error instanceof SyntaxError) {
        throw new Error('交易台账文件不是合法 JSON，请检查 data/trades.json');
      } else {
        throw error;
      }
    }
    this.loaded = true;
  }

  async list() {
    await this.load();
    return this.trades.map((trade) => ({ ...trade }));
  }

  async count() {
    await this.load();
    return this.trades.length;
  }

  async add(input) {
    await this.load();
    const now = new Date().toISOString();
    const trade = {
      id: randomUUID(),
      ...normalizeTradeInput(input),
      createdAt: now,
      updatedAt: now,
    };
    const next = [...this.trades, trade];
    calculatePortfolio(next, 0);
    this.trades = next;
    await this.persist();
    return { ...trade };
  }

  async update(id, input) {
    await this.load();
    const index = this.trades.findIndex((trade) => trade.id === id);
    if (index < 0) throw new TradeNotFoundError();
    const current = this.trades[index];
    const nextTrade = {
      id: current.id,
      ...normalizeTradeInput({ ...current, ...input }),
      createdAt: current.createdAt,
      updatedAt: new Date().toISOString(),
    };
    const next = this.trades.map((trade, tradeIndex) => (tradeIndex === index ? nextTrade : trade));
    calculatePortfolio(next, 0);
    this.trades = next;
    await this.persist();
    return { ...nextTrade };
  }

  async remove(id) {
    await this.load();
    const exists = this.trades.some((trade) => trade.id === id);
    if (!exists) throw new TradeNotFoundError();
    const next = this.trades.filter((trade) => trade.id !== id);
    // 删除买单可能导致后续卖出超卖，此时拒绝删除，避免台账自相矛盾。
    calculatePortfolio(next, 0);
    this.trades = next;
    await this.persist();
  }

  async clear() {
    await this.load();
    this.trades = [];
    await this.persist();
  }

  async persist() {
    const snapshot = `${JSON.stringify(
      {
        version: 1,
        updatedAt: new Date().toISOString(),
        trades: this.trades,
      },
      null,
      2,
    )}\n`;
    const filePath = this.filePath;
    const write = async () => {
      await mkdir(dirname(filePath), { recursive: true });
      const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(tempPath, snapshot, { encoding: 'utf8', mode: 0o600 });
      await rename(tempPath, filePath);
    };
    this.writeChain = this.writeChain.catch(() => {}).then(write);
    return this.writeChain;
  }
}
