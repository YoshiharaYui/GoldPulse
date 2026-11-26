import { decodeEntities, fetchText, stripTags, timeAgo } from './utils.js';

const GOOGLE_NEWS = 'https://news.google.com/rss/search';
const JIN10_FLASH = 'https://flash-api.jin10.com/get_flash_list?channel=-8200&vip=1';
const JIN10_HEADERS = {
  Referer: 'https://www.jin10.com/',
  'x-app-id': 'bVBF4FyRTn5NJF5n',
  'x-version': '1.0.0',
  Accept: 'application/json,text/plain,*/*',
};
const QUERIES = [
  '黄金 金价 地缘政治 when:7d',
  '黄金 美联储 美元 利率 when:7d',
  '全球央行 黄金 储备 when:14d',
  '中东 俄乌 冲突 避险 when:7d',
];

const TAG_RULES = [
  { tag: '地缘', re: /地缘|冲突|战争|袭击|制裁|封锁|中东|俄乌|台海|关税|大选|停火|和谈|紧张|导弹|军事/ },
  { tag: '美联储', re: /美联储|降息|加息|利率|鲍威尔|通胀|CPI|非农|就业|缩表|经济数据/ },
  { tag: '央行', re: /央行|购金|增持|储备|ETF|金库/ },
  { tag: '美元', re: /美元|人民币|汇率|美债|收益率/ },
  { tag: '金市', re: /黄金|金价|沪金|金市|贵金属|金饰|金条/ },
];

const BULLISH = [
  '升级', '冲突', '战争', '袭击', '制裁', '封锁', '危机', '衰退', '降息', '通胀', '避险',
  '购金', '增持', '不确定性', '关税', '紧张', '违约', '停摆', '爆雷', '动荡', '美元走弱',
  '信用', '抛售美元', '创纪录', '新高', '暴涨', '大涨',
];
const BEARISH = [
  '停火', '和谈', '缓和', '达成协议', '加息', '美元走强', '风险偏好', '获利了结', '减持',
  '强劲', '复苏', '降温', '下跌', '回落', '跳水', '承压', '抛售', '走低', '疲软', '暴跌',
  '大跌', '急跌', '重挫', '跌超',
];

function readTag(block, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const match = block.match(re);
  return match ? decodeEntities(match[1]) : '';
}

function stripSourceSuffix(title, source) {
  if (!source) return title;
  const suffix = ` - ${source}`;
  return title.endsWith(suffix) ? title.slice(0, -suffix.length) : title;
}

function classifyTag(title) {
  for (const rule of TAG_RULES) {
    if (rule.re.test(title)) return rule.tag;
  }
  return '市场';
}

function classifyImpact(title) {
  let score = 0;
  for (const word of BULLISH) if (title.includes(word)) score += 1;
  for (const word of BEARISH) if (title.includes(word)) score -= 1;
  score = Math.max(-2, Math.min(2, score));
  return {
    impact: score > 0 ? 'bullish' : score < 0 ? 'bearish' : 'neutral',
    score,
    heat: Math.max(2, Math.min(5, 2 + Math.abs(score))),
  };
}

function parseGoogleRss(xml) {
  const blocks = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)].map((match) => match[1]);
  const items = [];
  for (const block of blocks) {
    const title = stripTags(readTag(block, 'title'));
    const link = readTag(block, 'link');
    const pubDate = readTag(block, 'pubDate');
    const source = stripTags(readTag(block, 'source')) || (title.match(/\s-\s([^-]{2,20})$/)?.[1] ?? '');
    const normalizedTitle = stripSourceSuffix(title, source)
      .replace(/\s+/g, ' ')
      .replace(/(?:_[^_\s]{1,16}){1,3}$/g, '')
      .trim();
    if (!normalizedTitle || normalizedTitle.length < 6) continue;
    const timestamp = new Date(pubDate).getTime();
    if (!Number.isFinite(timestamp)) continue;
    if (timestamp > Date.now() + 36 * 3600_000) continue;
    if (timestamp < Date.now() - 21 * 24 * 3600_000) continue;

    const goldRelevant = /黄金|金价|金市|贵金属|避险|央行购金/.test(normalizedTitle);
    const macroHits = (normalizedTitle.match(/地缘|冲突|战争|制裁|美联储|降息|加息|美元|关税|央行|通胀|避险|中东|俄乌/g) || []).length;
    if (!goldRelevant && macroHits < 2) continue;

    const { impact, score, heat } = classifyImpact(normalizedTitle);
    items.push({
      title: normalizedTitle,
      link,
      source: source || 'Google 新闻',
      publishedAt: new Date(timestamp).toISOString(),
      timeAgo: timeAgo(timestamp),
      tag: classifyTag(normalizedTitle),
      impact,
      impactScore: score,
      heat,
    });
  }
  return items;
}

function parseJin10Time(id) {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(String(id || ''));
  if (!match) return Date.now();
  const timestamp = new Date(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}+08:00`).getTime();
  return Number.isFinite(timestamp) ? timestamp : Date.now();
}

function parseJin10(payload) {
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const items = [];
  for (const row of rows) {
    const data = row?.data || {};
    const content = stripTags(data.content || data.title || '');
    if (!content || content.length < 8) continue;
    const goldRelevant = /黄金|金价|金市|贵金属|沪金|现货黄金|金饰|央行购金|金条|金ETF/.test(content);
    const macroRelevant = /美联储|降息|加息|美元指数|美债|收益率|通胀|CPI|非农|地缘|冲突|战争|制裁|关税|中东|俄乌|避险|原油/.test(content);
    const macroHits = (content.match(/美联储|降息|加息|美元|美债|收益率|通胀|CPI|非农|地缘|冲突|战争|制裁|关税|中东|俄乌|避险|原油/g) || []).length;
    if (!goldRelevant && !(macroRelevant && macroHits >= 2)) continue;

    const bracketTitle = content.match(/^【([^】]{4,80})】/);
    const title = bracketTitle
      ? bracketTitle[1]
      : content.replace(/\s+/g, ' ').slice(0, 76).replace(/[，。；、]$/, '');
    if (title.length < 6) continue;

    const timestamp = parseJin10Time(row.id);
    if (timestamp < Date.now() - 10 * 24 * 3600_000) continue;
    const { impact, score, heat } = classifyImpact(content);
    items.push({
      title,
      link: `https://flash.jin10.com/detail/${encodeURIComponent(row.id || '')}`,
      source: '金十数据',
      publishedAt: new Date(timestamp).toISOString(),
      timeAgo: timeAgo(timestamp),
      tag: classifyTag(content),
      impact,
      impactScore: score,
      heat: Math.max(heat, row.important ? 5 : goldRelevant ? 4 : 3),
    });
  }
  return items;
}

export class NewsService {
  constructor() {
    this.cache = null;
    this.cacheAt = 0;
    this.inflight = null;
    this.errors = [];
  }

  async getNews({ force = false } = {}) {
    if (!force && this.cache && Date.now() - this.cacheAt < 8 * 60_000) return this.cache;
    if (this.inflight) return this.inflight;
    this.inflight = this.loadNews().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  async loadNews() {
    const googleRequests = QUERIES.map((query) => {
      const url = `${GOOGLE_NEWS}?q=${encodeURIComponent(query)}&hl=zh-CN&gl=CN&ceid=CN:zh-Hans`;
      return fetchText(url, { timeout: 8000, headers: { Accept: 'application/rss+xml,text/xml,*/*' } });
    });
    const requests = [
      ...googleRequests,
      fetchText(JIN10_FLASH, { timeout: 10_000, headers: JIN10_HEADERS }),
    ];
    const results = await Promise.allSettled(requests);

    const errors = [];
    const all = [];
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        errors.push(`${index === QUERIES.length ? '金十数据' : `资讯源 ${index + 1}`}：${result.reason?.message || '获取失败'}`);
        return;
      }
      if (index === QUERIES.length) {
        try {
          all.push(...parseJin10(JSON.parse(result.value)));
        } catch {
          errors.push('金十数据：返回格式异常');
        }
      } else {
        all.push(...parseGoogleRss(result.value));
      }
    });

    const seen = new Set();
    const deduped = [];
    for (const item of all) {
      const key = item.title
        .replace(/[\s\u3000，。、“”‘’：；！？·\-—|【】《》（）()]/g, '')
        .slice(0, 50);
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(item);
    }

    deduped.sort((a, b) => b.heat - a.heat || new Date(b.publishedAt) - new Date(a.publishedAt));
    let items = deduped.slice(0, 16);
    if (!items.length && this.cache?.items?.length) {
      items = this.cache.items;
      errors.push('资讯刷新失败，展示最近一次缓存');
    }

    const value = {
      items,
      updatedAt: new Date().toISOString(),
      stale: items.length > 0 && errors.length >= requests.length,
      errors,
      stats: {
        total: items.length,
        bullish: items.filter((item) => item.impact === 'bullish').length,
        bearish: items.filter((item) => item.impact === 'bearish').length,
        geopolitical: items.filter((item) => item.tag === '地缘').length,
      },
    };
    if (items.length) {
      this.cache = value;
      this.cacheAt = Date.now();
    }
    this.errors = errors;
    return value;
  }
}
