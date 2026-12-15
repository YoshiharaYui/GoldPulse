import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clamp, extractJson, maskKey, round } from './utils.js';

const CONFIG_PATH = fileURLToPath(new URL('../data/ai-config.json', import.meta.url));

export const PROVIDERS = {
  deepseek: {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-flash',
    needsKey: true,
  },
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    needsKey: true,
  },
  ollama: {
    label: 'Ollama 本地',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b',
    needsKey: false,
  },
  custom: {
    label: '自定义接口',
    baseUrl: '',
    model: '',
    needsKey: false,
  },
};

function normalizeBaseUrl(baseUrl) {
  const value = String(baseUrl || '').trim();
  if (!value) return '';
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('接口地址不是合法的 URL');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('接口地址必须使用 http 或 https');
  return value.replace(/\/+$/, '');
}

function resolveEndpoint(baseUrl) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) throw new Error('尚未配置 AI 接口地址');
  if (/\/chat\/completions$/i.test(base)) return base;
  if (/\/v1$/i.test(base)) return `${base}/chat/completions`;
  return `${base}/v1/chat/completions`;
}

async function readConfigFile() {
  try {
    const text = await readFile(CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export async function getAIConfig({ includeKey = false } = {}) {
  const file = await readConfigFile();
  const envKey = process.env.AI_API_KEY || process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY || '';
  let provider = process.env.AI_PROVIDER || (process.env.DEEPSEEK_API_KEY ? 'deepseek' : process.env.OPENAI_API_KEY ? 'openai' : '');
  let baseUrl = process.env.AI_BASE_URL || '';
  let model = process.env.AI_MODEL || '';
  let apiKey = envKey;
  let source = envKey ? 'env' : 'none';

  if (file?.provider && PROVIDERS[file.provider]) provider = file.provider;
  if (file?.baseUrl) baseUrl = file.baseUrl;
  if (file?.model) model = file.model;
  if (file?.apiKey) {
    apiKey = file.apiKey;
    source = 'file';
  } else if (file?.provider || file?.baseUrl || file?.model) {
    source = source === 'env' ? 'env' : 'file';
  }

  if (!provider) provider = apiKey ? (process.env.OPENAI_API_KEY ? 'openai' : 'deepseek') : 'deepseek';
  const defaults = PROVIDERS[provider] || PROVIDERS.custom;
  if (!baseUrl) baseUrl = defaults.baseUrl;
  if (!model) model = defaults.model;

  const ready = Boolean(baseUrl && model && (apiKey || provider === 'ollama' || provider === 'custom'));
  return {
    provider,
    providerLabel: defaults.label,
    baseUrl,
    model,
    apiKey,
    source,
    configured: ready,
    needsKey: defaults.needsKey,
    configPath: CONFIG_PATH,
  };
}

export async function getAIStatus() {
  const config = await getAIConfig();
  return {
    configured: config.configured,
    provider: config.provider,
    providerLabel: config.providerLabel,
    baseUrl: config.baseUrl,
    model: config.model,
    source: config.source,
    maskedKey: maskKey(config.apiKey),
    needsKey: config.needsKey,
    note: config.configured
      ? '已接入大模型，分析将结合实时行情、技术指标与最新资讯生成。'
      : '未接入大模型。当前使用内置量化研判引擎，仍会基于实时行情与资讯生成分析。',
  };
}

export async function saveAIConfig(input = {}) {
  const current = await getAIConfig({ includeKey: true });
  if (input.clear === true) {
    await rm(CONFIG_PATH, { force: true });
    return getAIStatus();
  }

  const provider = String(input.provider || current.provider || 'deepseek');
  if (!PROVIDERS[provider]) throw new Error('不支持的 AI 服务商');
  const defaults = PROVIDERS[provider];
  const baseUrl = normalizeBaseUrl(input.baseUrl || defaults.baseUrl);
  const model = String(input.model || defaults.model || '').trim();
  if (!baseUrl) throw new Error('请填写接口地址');
  if (!model) throw new Error('请填写模型名称');

  let apiKey;
  if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
    apiKey = input.apiKey.trim();
    if (apiKey.length > 400) throw new Error('API Key 长度异常');
  } else {
    // 仅在服务商未变化、且密钥原本保存在本地配置中时沿用，避免把环境变量密钥写入磁盘或带到其他服务商。
    apiKey = provider === current.provider && current.source === 'file' ? current.apiKey || '' : '';
  }

  const payload = {
    provider,
    baseUrl,
    model,
    apiKey,
    updatedAt: new Date().toISOString(),
  };
  await mkdir(dirname(CONFIG_PATH), { recursive: true });
  await writeFile(CONFIG_PATH, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  return getAIStatus();
}

export async function testAIConfig() {
  const config = await getAIConfig({ includeKey: true });
  if (!config.configured) throw new Error('尚未配置 AI 模型');
  const started = Date.now();
  const result = await callAI(
    config,
    [
      { role: 'system', content: '你是连接测试助手。' },
      { role: 'user', content: '请只回复四个字：连接成功' },
    ],
    { maxTokens: 32, jsonMode: false },
  );
  return {
    ok: true,
    model: config.model,
    provider: config.provider,
    latencyMs: Date.now() - started,
    reply: String(result.content || '').slice(0, 120),
  };
}

export function buildPrompt({ snapshot, news, question = '' }) {
  const d = snapshot.domestic || {};
  const intl = snapshot.international || {};
  const fx = snapshot.fx || {};
  const ind = snapshot.indicators || {};
  const macro = (snapshot.macro || [])
    .map((item) => `${item.label} ${item.value}${item.unit ? ` ${item.unit}` : ''}（${signed(item.changePct)}%）`)
    .join('；');
  const items = (news?.items || []).slice(0, 10);
  const newsLines = items.length
    ? items
        .map(
          (item, index) =>
            `[${index + 1}] ${item.title}｜${item.source}｜${item.publishedAt.slice(0, 10)}｜${item.tag}｜情绪:${impactLabel(item.impact)}`,
        )
        .join('\n')
    : '暂无可用的最新资讯';

  const support = (ind.support || []).join(' / ') || '待计算';
  const resistance = (ind.resistance || []).join(' / ') || '待计算';
  const cleanQuestion = String(question || '').replace(/[\u0000-\u001f]/g, ' ').slice(0, 500).trim();

  return `你是「金脉 GoldPulse」的贵金属与宏观研究助手。请基于下面给定的实时行情、技术指标和新闻标题，分析当前国际局势与国内黄金价格走势之间的关系。今天是 ${snapshot.serverTime}（北京时间）。

【国内黄金】
${d.name || 'Au99.99'}：${d.price} 元/克，涨跌 ${signed(d.change)} 元（${signed(d.changePct)}%），今开 ${d.open}，最高 ${d.high}，最低 ${d.low}，昨收 ${d.prevClose}。${d.source || ''}

【国际黄金】
${intl.name || '伦敦金现货'}：${intl.priceUsd} 美元/盎司（${signed(intl.changePct)}%），最高 ${intl.high}，最低 ${intl.low}。
按 USD/CNY ${fx.price} 折算：${intl.cnyPerGram} 元/克；国内较国际溢价 ${signed(intl.premiumPct)}%。

【宏观背景】
${macro || '暂无宏观数据'}。

【技术指标（日线）】
均线：MA5 ${ind.ma5}，MA10 ${ind.ma10}，MA20 ${ind.ma20}，MA60 ${ind.ma60}。
RSI(14)：${ind.rsi14}；20 日年化波动率：${ind.vol20}%；ATR：${ind.atrPct}%。
20 日区间：${ind.low20} - ${ind.high20}，当前分位：${ind.position20}%；5 日涨跌：${signed(ind.change5d)}%；20 日涨跌：${signed(ind.change20d)}%。
趋势：${ind.trend?.label || '未知'}（${ind.trend?.detail || ''}）。
支撑：${support}；阻力：${resistance}。

【最新资讯（按重要度排序，编号仅用于引用）】
${newsLines}

【用户关注】
${cleanQuestion || '（用户未填写补充关注点，请将 focus 留空，并按默认目标做综合研判。）'}

请严格只输出一个 JSON 对象，不要输出 Markdown 代码块、前后缀或额外解释。JSON 结构必须为：
{
  "headline": "不超过 30 字的结论式标题",
  "stance": "bullish | bearish | neutral",
  "confidence": 0-100 的整数,
  "summary": "2-3 句核心判断，必须包含具体价格或指标",
  "focus": "直接回应用户【用户关注】的 2-4 句回答；没有具体关注点时写空字符串",
  "geopolitics": "地缘政治如何传导至金价，2-4 句",
  "technical": "技术面与关键价位，2-4 句",
  "drivers": [
    {"title": "驱动因素名称", "direction": "bullish | bearish | neutral", "weight": 1-5, "detail": "基于给定数据的具体解释", "refs": [1, 2]}
  ],
  "scenarios": [
    {"name": "基准情景", "probability": 50, "path": "价格路径", "trigger": "触发或验证条件"}
  ],
  "levels": {"support": [数字, 数字], "resistance": [数字, 数字]},
  "riskNote": "一句风险提示"
}

硬性要求：
1. 全部使用简体中文；结论要克制、可验证，不编造输入中不存在的事实或新闻。
2. drivers 给 3-5 条；scenarios 恰好 3 条（基准/上行/下行），probability 为整数且合计 100。
3. levels 必须是数字（元/克），支撑低于现价、阻力高于现价，优先采用技术指标给出的价位。
4. 地缘分析必须说明传导链条（例如：冲突 → 避险/能源 → 美元与美债 → 金价），并指出反向风险。
5. 引用新闻时在 refs 中使用上面的编号；没有引用则给空数组。资讯不足时要明确说明。
6. 不是投资建议；避免“必涨/必跌”等绝对化表述。
7. 必须优先回应用户的【用户关注】：在 focus 字段中直接回答，并让相关驱动、情景或关键价位服务于该问题；如果问题超出给定数据，明确说明“现有数据无法判断”，不要绕开问题只输出通用分析。没有具体关注点时 focus 留空。`;
}

function signed(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '0.00';
  return `${n > 0 ? '+' : ''}${n.toFixed(2)}`;
}

function impactLabel(impact) {
  if (impact === 'bullish') return '利多';
  if (impact === 'bearish') return '利空';
  return '中性';
}

export async function callAI(config, messages, { maxTokens = 2400, jsonMode = true } = {}) {  const endpoint = resolveEndpoint(config.baseUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 95_000);
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': 'GoldPulse/1.0',
  };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

  // DeepSeek 默认开启 thinking，推理 token 也占用输出预算；
  // 为 V4-Pro 保留足够空间，避免只返回 reasoning_content 而正文为空。
  const effectiveMaxTokens =
    config.provider === 'deepseek' && maxTokens < 4000 ? 12000 : maxTokens;

  const body = {
    model: config.model,
    messages,
    temperature: 0.35,
    max_tokens: effectiveMaxTokens,
    stream: false,
  };
  if (jsonMode && ['deepseek', 'openai'].includes(config.provider)) {
    body.response_format = { type: 'json_object' };
  }

  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('模型响应超时（95 秒）');
    throw new Error(`无法连接模型服务：${error?.message || '网络错误'}`);
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    // handled below
  }

  if (!response.ok) {
    const message =
      payload?.error?.message || payload?.message || text.slice(0, 260) || `HTTP ${response.status}`;
    const error = new Error(`模型服务返回 HTTP ${response.status}：${message}`);
    error.status = response.status;
    throw error;
  }
  if (!payload) throw new Error('模型返回了无法解析的响应');

  const rawContent = payload?.choices?.[0]?.message?.content;
  const content = Array.isArray(rawContent)
    ? rawContent.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('')
    : String(rawContent || '');
  if (!content.trim()) throw new Error('模型返回内容为空');
  return { content, usage: payload.usage || null, model: payload.model || config.model };
}

function normalizeStance(value) {
  const text = String(value || '').toLowerCase();
  if (/bull|多|看涨|偏强/.test(text)) return 'bullish';
  if (/bear|空|看跌|偏弱/.test(text)) return 'bearish';
  return 'neutral';
}

function normalizeDirection(value) {
  const stance = normalizeStance(value);
  return stance;
}

function asText(value, fallback = '') {
  if (typeof value === 'string' && value.trim()) return value.trim();
  return fallback;
}

function normalizeLevels(value, fallback, price = 0) {
  const toLevels = (input) =>
    (Array.isArray(input) ? input : [])
      .map((item) => {
        const match = String(item).match(/-?\d+(?:\.\d+)?/);
        return match ? Number(match[0]) : NaN;
      })
      .filter((number) => Number.isFinite(number) && number > 0)
      .slice(0, 3);
  const support = toLevels(value?.support).filter((level) => !price || level < price);
  const resistance = toLevels(value?.resistance).filter((level) => !price || level > price);
  return {
    support: support.length ? support : fallback.support,
    resistance: resistance.length ? resistance : fallback.resistance,
  };
}

function normalizeAIResult(raw, fallback, price = 0) {
  const root = raw?.analysis && typeof raw.analysis === 'object' ? raw.analysis : raw;
  if (!root || typeof root !== 'object') throw new Error('模型没有返回结构化分析');
  const scenariosRaw = Array.isArray(root.scenarios) ? root.scenarios.slice(0, 3) : [];
  if (scenariosRaw.length < 2) throw new Error('模型返回的情景分析不完整');

  let scenarios = scenariosRaw.map((item, index) => ({
    name: asText(item?.name, ['基准情景', '上行情景', '下行情景'][index] || `情景 ${index + 1}`),
    probability: Math.round(clamp(Number(item?.probability) || 0, 0, 100)),
    path: asText(item?.path, '待观察'),
    trigger: asText(item?.trigger, '待观察'),
  }));
  const scenarioSum = scenarios.reduce((sum, item) => sum + item.probability, 0);
  if (scenarioSum <= 0) {
    scenarios = fallback.scenarios;
  } else if (scenarioSum !== 100) {
    let used = 0;
    scenarios = scenarios.map((item, index) => {
      const probability =
        index === scenarios.length - 1 ? 100 - used : Math.round((item.probability / scenarioSum) * 100);
      used += probability;
      return { ...item, probability };
    });
  }

  const driversRaw = Array.isArray(root.drivers) ? root.drivers.slice(0, 5) : [];
  const drivers = driversRaw
    .map((item) => ({
      title: asText(item?.title, '市场驱动'),
      direction: normalizeDirection(item?.direction),
      weight: Math.round(clamp(Number(item?.weight) || 3, 1, 5)),
      detail: asText(item?.detail, ''),
      refs: (Array.isArray(item?.refs) ? item.refs : [])
        .map((ref) => Number(ref))
        .filter((ref) => Number.isInteger(ref) && ref >= 1 && ref <= 10)
        .slice(0, 4),
    }))
    .filter((item) => item.detail);

  return {
    headline: asText(root.headline, fallback.headline).slice(0, 60),
    stance: normalizeStance(root.stance),
    confidence: Math.round(clamp(Number(root.confidence) || fallback.confidence, 0, 100)),
    summary: asText(root.summary, fallback.summary),
    focus: asText(root.focus, fallback.focus || '').slice(0, 1200),
    geopolitics: asText(root.geopolitics, fallback.geopolitics),
    technical: asText(root.technical, fallback.technical),
    drivers: drivers.length ? drivers : fallback.drivers,
    scenarios,
    levels: normalizeLevels(root.levels, fallback.levels, price),
    riskNote: asText(root.riskNote, fallback.riskNote),
    generatedAt: new Date().toISOString(),
    mode: 'ai',
    model: '',
  };
}

function friendlyAIError(error) {
  if (error?.status === 401 || error?.status === 403) return 'API Key 无效或没有模型权限';
  if (error?.status === 429) return '模型服务触发限流，请稍后重试';
  if (error?.status === 404) return '模型名称或接口地址不存在';
  const message = String(error?.message || '模型调用失败');
  if (/超时|timeout/i.test(message)) return '模型响应超时';
  if (/无法连接|fetch failed/i.test(message)) return '无法连接模型服务';
  return message.slice(0, 160);
}

export function localAnalysis({ snapshot, news, question = '' }) {
  const d = snapshot.domestic || {};
  const intl = snapshot.international || {};
  const ind = snapshot.indicators || {};
  const fx = snapshot.fx || {};
  const macroMap = Object.fromEntries((snapshot.macro || []).map((item) => [item.key, item]));
  const items = (news?.items || []).slice(0, 10);
  const bullish = items.filter((item) => item.impact === 'bullish');
  const bearish = items.filter((item) => item.impact === 'bearish');
  const dxy = macroMap.dxy;
  const sp500 = macroMap.sp500;
  const price = Number(d.price) || 0;
  const changePct = Number(d.changePct) || 0;
  const rsi = Number(ind.rsi14) || 50;
  const ma20 = Number(ind.ma20) || price;
  const supportLevels = Array.isArray(ind.support) && ind.support.length ? ind.support : [round(price * 0.98, 2)];
  const resistanceLevels =
    Array.isArray(ind.resistance) && ind.resistance.length ? ind.resistance : [round(price * 1.02, 2)];
  const s1 = supportLevels[0];
  const s2 = supportLevels[1] || round(s1 * 0.985, 2);
  const r1 = resistanceLevels[0];
  const r2 = resistanceLevels[1] || round(r1 * 1.015, 2);
  const f2 = (value) => (Number.isFinite(Number(value)) ? Number(value).toFixed(2) : '—');
  const priceText = f2(price);
  const s1Text = f2(s1);
  const s2Text = f2(s2);
  const r1Text = f2(r1);
  const r2Text = f2(r2);

  let score = clamp(changePct * 4.2, -32, 32);
  if (rsi < 30) score += 10;
  else if (rsi > 70) score -= 10;
  if (ma20) score += price >= ma20 ? 8 : -8;
  if (dxy) score += clamp((Number(dxy.changePct) || 0) * -6, -10, 10);
  if (sp500) score += clamp((Number(sp500.changePct) || 0) * -4, -7, 7);
  score += clamp((bullish.length - bearish.length) * 4, -16, 16);
  const premium = Number(intl.premiumPct) || 0;
  if (premium > 1.2) score -= 4;
  if (premium < -1.2) score += 4;
  score = clamp(score, -100, 100);

  const stance = score >= 16 ? 'bullish' : score <= -16 ? 'bearish' : 'neutral';
  const confidence = Math.round(clamp(56 + Math.abs(score) * 0.7 + Math.min(items.length, 8), 55, 88));
  const stanceLabel = stance === 'bullish' ? '偏多' : stance === 'bearish' ? '偏空' : '中性';
  const headline =
    stance === 'bearish'
      ? `空头动能占优，关注 ${s1Text} 元支撑`
      : stance === 'bullish'
        ? `避险与估值共振，上探 ${r1Text} 元`
        : `多空拉锯，${s1Text}–${r1Text} 元区间待突破`;

  const topNews = items.slice(0, 3);
  const topNewsText = topNews.length
    ? topNews.map((item) => `「${item.title}」`).join('、')
    : '';
  const geopolitics = items.length
    ? `本轮扫描到 ${items.length} 条相关资讯，其中利多黄金 ${bullish.length} 条、利空 ${bearish.length} 条。焦点包括${topNewsText}。地缘风险主要通过“避险需求 + 能源价格 + 美元/美债收益率”传导：冲突升级通常先利多金价，但若推高通胀预期并迫使央行维持高利率，实际利率上行会形成反向压制。当前资讯情绪${
        bullish.length > bearish.length ? '略偏避险' : bearish.length > bullish.length ? '偏风险偏好' : '多空均衡'
      }。`
    : '暂未获取到有效的最新资讯，以下判断主要基于价格、汇率与技术指标，地缘维度需要后续补充验证。';

  const technical = `现价 ${priceText} 元/克，位于 MA20（${f2(ind.ma20)}）${
    price >= ma20 ? '上方' : '下方'
  }；RSI(14) 为 ${rsi}，${rsi < 30 ? '进入超卖区，存在技术性反抽可能' : rsi > 70 ? '处于超买区，追高性价比下降' : '处于中性区间'}。20 日年化波动率 ${Number(ind.vol20 || 0).toFixed(1)}%，ATR 占价格 ${Number(ind.atrPct || 0).toFixed(2)}%。短线支撑 ${s1Text} / ${s2Text}，上方阻力 ${r1Text} / ${r2Text}。`;

  const summary = `国内 Au99.99 报 ${priceText} 元/克，日内 ${signed(changePct)}%；伦敦金 ${f2(intl.priceUsd)} 美元/盎司，折算 ${f2(intl.cnyPerGram)} 元/克，内外价差 ${signed(premium)}%。技术面与资讯情绪合并打分 ${Math.round(score)}，当前判断${stanceLabel}。`;

  const focus = question
    ? `你关注的是「${String(question).slice(0, 100)}」。按当前数据，规则引擎判断${stanceLabel}，更建议把 ${s1Text}–${r1Text} 作为观察区间：${
        stance === 'bearish'
          ? `反抽 ${r1Text} 受阻或跌破 ${s1Text} 时下行风险偏大`
          : stance === 'bullish'
            ? `站稳 ${r1Text} 后上行空间才进一步打开`
            : `区间未突破前不宜追涨杀跌`
      }。这是本地规则引擎的简要回答；开放性问题建议结合 AI 研判。`
    : '';

  const drivers = [
    {
      title: '价格动能与日内结构',
      direction: changePct > 0.3 ? 'bullish' : changePct < -0.3 ? 'bearish' : 'neutral',
      weight: 5,
      detail: `Au99.99 日内 ${signed(changePct)}%，较昨收 ${f2(d.prevClose)} 元变动 ${signed(d.change)} 元；最高 ${f2(d.high)}、最低 ${f2(d.low)}，${Math.abs(changePct) > 2 ? '波动显著放大' : '波动相对温和'}。`,
      refs: [],
    },
    {
      title: '均线与 RSI 结构',
      direction: ind.trend?.score >= 1 ? 'bullish' : ind.trend?.score <= -1 ? 'bearish' : 'neutral',
      weight: 4,
      detail: `MA5 ${f2(ind.ma5)} / MA20 ${f2(ind.ma20)}，趋势为「${ind.trend?.label || '待确认'}」；RSI ${rsi}。${rsi < 30 ? '超卖不等于见底，需等待止跌信号。' : rsi > 70 ? '超买区需警惕获利回吐。' : '指标未给出极端信号。'}`,
      refs: [],
    },
    {
      title: '美元与风险资产',
      direction: dxy && Number(dxy.changePct) > 0 ? 'bearish' : dxy && Number(dxy.changePct) < 0 ? 'bullish' : 'neutral',
      weight: 3,
      detail: `美元指数 ${dxy ? `${f2(dxy.value)}（${signed(dxy.changePct)}%）` : '暂缺'}；标普 500 期货 ${
        sp500 ? `${f2(sp500.value)}（${signed(sp500.changePct)}%）` : '暂缺'
      }。美元走强或风险偏好回升通常压制金价，反之则提供支撑。`,
      refs: [],
    },
    {
      title: '地缘与资讯情绪',
      direction: bullish.length > bearish.length ? 'bullish' : bearish.length > bullish.length ? 'bearish' : 'neutral',
      weight: 4,
      detail: items.length
        ? `利多 ${bullish.length} 条、利空 ${bearish.length} 条。${topNews[0] ? `最高热度资讯为「${topNews[0].title}」（${topNews[0].source}）。` : ''}`
        : '暂无可核实的资讯，地缘因子暂按中性处理。',
      refs: topNews.map((_, index) => index + 1),
    },
    {
      title: '内外价差与汇率',
      direction: premium > 1.2 ? 'bearish' : premium < -1.2 ? 'bullish' : 'neutral',
      weight: 2,
      detail: `USD/CNY ${fx.price || '—'}；国际金价折算 ${f2(intl.cnyPerGram)} 元/克，国内溢价 ${signed(premium)}%。${
        Math.abs(premium) > 1.2 ? '价差偏离较大，需关注回归压力。' : '价差处于常见区间，暂未形成独立驱动。'
      }`,
      refs: [],
    },
  ];

  const scenarios =
    stance === 'bullish'
      ? [
          { name: '基准情景', probability: 45, path: `守住 ${s1Text} 后反复测试 ${r1Text}`, trigger: `美元指数不破前高、避险情绪维持` },
          { name: '上行情景', probability: 35, path: `有效突破 ${r1Text}，打开至 ${r2Text} 的空间`, trigger: `地缘升级 / 降息预期升温 / 美元走弱` },
          { name: '下行情景', probability: 20, path: `跌破 ${s1Text}，回测 ${s2Text}`, trigger: `风险事件缓和 / 美元与美债收益率同步走强` },
        ]
      : stance === 'bearish'
        ? [
            { name: '基准情景', probability: 45, path: `反抽 ${r1Text} 受阻后维持弱势，围绕 ${s1Text} 震荡`, trigger: `美元维持强势、资讯面无新增避险催化` },
            { name: '上行情景', probability: 20, path: `收复 ${r1Text} 后修复至 ${r2Text}`, trigger: `地缘突然升级 / 美元急跌 / 超卖反弹` },
            { name: '下行情景', probability: 35, path: `失守 ${s1Text} 后下探 ${s2Text}`, trigger: `抛售延续 / 实际利率上行 / 停火或和谈进展` },
          ]
        : [
            { name: '基准情景', probability: 50, path: `在 ${s1Text}–${r1Text} 区间反复，等待方向选择`, trigger: `美元与地缘均无超预期变化` },
            { name: '上行情景', probability: 25, path: `突破 ${r1Text} 后上探 ${r2Text}`, trigger: `避险升温 / 美元走弱` },
            { name: '下行情景', probability: 25, path: `跌破 ${s1Text} 后下探 ${s2Text}`, trigger: `风险偏好回升 / 美元走强` },
          ];

  return {
    headline,
    stance,
    confidence,
    summary,
    focus,
    geopolitics,
    technical,
    drivers,
    scenarios,
    levels: { support: supportLevels.slice(0, 3), resistance: resistanceLevels.slice(0, 3) },
    riskNote: '本报告由本地量化规则引擎基于公开行情与资讯生成，仅供研究参考，不构成任何投资建议。',
    generatedAt: new Date().toISOString(),
    mode: 'local',
    model: 'local-quant-engine',
  };
}

export async function runAnalysis({ snapshot, news, question = '' }) {
  const started = Date.now();
  const config = await getAIConfig({ includeKey: true });
  const fallback = localAnalysis({ snapshot, news, question });

  if (!config.configured) {
    return {
      analysis: fallback,
      meta: {
        mode: 'local',
        fallback: false,
        reason: '尚未配置 AI 模型，已使用本地量化研判引擎',
        elapsedMs: Date.now() - started,
        provider: null,
        model: fallback.model,
      },
    };
  }

  try {
    const prompt = buildPrompt({ snapshot, news, question });
    const result = await callAI(config, [
      { role: 'system', content: '你是严谨的贵金属与宏观研究助手，只输出符合要求的 JSON。' },
      { role: 'user', content: prompt },
    ]);
    const parsed = extractJson(result.content);
    if (!parsed) throw new Error('模型未返回可解析的 JSON');
    const analysis = normalizeAIResult(parsed, fallback, snapshot.domestic?.price || 0);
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
        reason: `AI 调用失败，已切换本地引擎：${friendlyAIError(error)}`,
        elapsedMs: Date.now() - started,
        provider: config.provider,
        model: fallback.model,
      },
    };
  }
}
