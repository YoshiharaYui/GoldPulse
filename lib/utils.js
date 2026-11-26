const SHANGHAI_TZ = 'Asia/Shanghai';
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export function isNum(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

export function toNum(value, fallback = 0) {
  const n = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
  return Number.isFinite(n) ? n : fallback;
}

export function round(value, digits = 2) {
  if (!isNum(Number(value))) return 0;
  const base = 10 ** digits;
  return Math.round(Number(value) * base) / base;
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function pctChange(current, previous) {
  const a = Number(current);
  const b = Number(previous);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0) return 0;
  return ((a - b) / b) * 100;
}

export async function fetchText(url, options = {}) {
  const { timeout = 12_000, headers = {}, method = 'GET', body } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, {
      method,
      body,
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: '*/*',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.7',
        ...headers,
      },
    });
    if (!response.ok) {
      throw new Error(`上游返回 HTTP ${response.status}`);
    }
    const contentType = response.headers.get('content-type') || '';
    const charsetMatch = /charset=([^;\s]+)/i.exec(contentType);
    let charset = charsetMatch?.[1]?.trim().toLowerCase() || '';
    if (charset === 'gb2312' || charset === 'gbk') charset = 'gb18030';
    if (charset && !['utf-8', 'utf8', 'us-ascii'].includes(charset)) {
      const buffer = await response.arrayBuffer();
      try {
        return new TextDecoder(charset).decode(buffer);
      } catch {
        return new TextDecoder('utf-8').decode(buffer);
      }
    }
    return await response.text();
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new Error(`请求超时（${Math.round(timeout / 1000)}s）`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchJson(url, options = {}) {
  const text = await fetchText(url, options);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('上游返回了无法解析的数据');
  }
}

export function parseSinaPayload(text) {
  const result = {};
  const re = /var\s+hq_str_([A-Za-z0-9_]+)="([^"]*)";/g;
  let match;
  while ((match = re.exec(text)) !== null) {
    result[match[1]] = match[2];
  }
  return result;
}

export function decodeEntities(input = '') {
  return String(input)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&amp;/g, '&')
    .trim();
}

export function stripTags(input = '') {
  return decodeEntities(String(input).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

export function shanghaiParts(date = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: SHANGHAI_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(
    formatter
      .formatToParts(date)
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value]),
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: parts.weekday,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

export function formatShanghai(date = new Date(), withSeconds = true) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: SHANGHAI_TZ,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    ...(withSeconds ? { second: '2-digit' } : {}),
    hourCycle: 'h23',
  })
    .format(date)
    .replace(/\//g, '-');
}

export function formatFullShanghai(date = new Date()) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: SHANGHAI_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
    .format(date)
    .replace(/\//g, '-');
}

/**
 * 上海黄金交易所 Au99.99 交易时段：
 * 日盘 09:00-11:30 / 13:30-15:30，夜盘 20:00-次日 02:30。
 */
export function getMarketStatus(date = new Date()) {
  const p = shanghaiParts(date);
  const { minutes, weekday } = p;
  const weekdaySession = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(weekday);
  const earlySession = ['Tue', 'Wed', 'Thu', 'Fri', 'Sat'].includes(weekday) && minutes < 150;
  const nightSession = weekdaySession && minutes >= 1200;

  let status = 'closed';
  let label = '已收盘';
  let detail = '非交易时段';
  let next = '';

  if (weekdaySession && minutes >= 540 && minutes < 690) {
    status = 'open';
    label = '交易中';
    detail = '日盘 · 上午';
    next = '11:30 午间休市';
  } else if (weekdaySession && minutes >= 810 && minutes < 930) {
    status = 'open';
    label = '交易中';
    detail = '日盘 · 下午';
    next = '15:30 收盘';
  } else if (nightSession) {
    status = 'open';
    label = '交易中';
    detail = '夜盘';
    next = '次日 02:30 收盘';
  } else if (earlySession) {
    status = 'open';
    label = '交易中';
    detail = '夜盘';
    next = '02:30 收盘';
  } else if (weekdaySession && minutes >= 690 && minutes < 810) {
    status = 'break';
    label = '午间休市';
    detail = '11:30-13:30';
    next = '13:30 开盘';
  } else if (weekdaySession && minutes >= 930 && minutes < 1200) {
    next = '20:00 夜盘开盘';
  } else if (weekdaySession && minutes >= 150 && minutes < 540) {
    next = '09:00 开盘';
  } else if (weekday === 'Sat' || weekday === 'Sun') {
    next = '周一 09:00 开盘';
  } else {
    next = '09:00 开盘';
  }

  const sessions = [
    { name: '日盘', time: '09:00 - 11:30 / 13:30 - 15:30' },
    { name: '夜盘', time: '20:00 - 次日 02:30' },
  ];

  return {
    status,
    label,
    detail,
    next,
    sessions,
    serverTime: date.toISOString(),
  };
}

export function timeAgo(value) {
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return '';
  const diff = Math.max(0, Date.now() - time);
  const minute = 60_000;
  if (diff < minute) return '刚刚';
  if (diff < 60 * minute) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < 24 * 60 * minute) return `${Math.floor(diff / (60 * minute))} 小时前`;
  return `${Math.floor(diff / (24 * 60 * minute))} 天前`;
}

export function maskKey(key = '') {
  if (!key) return '';
  if (key.length <= 8) return '••••••••';
  return `${key.slice(0, 3)}••••••••${key.slice(-4)}`;
}

export function extractJson(text = '') {
  let value = String(text).trim();
  value = value.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  try {
    return JSON.parse(value);
  } catch {
    // fall through
  }
  const start = value.indexOf('{');
  const end = value.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(value.slice(start, end + 1));
    } catch {
      // fall through
    }
  }
  return null;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createSeededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}
