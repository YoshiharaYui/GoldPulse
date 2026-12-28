const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const RANGE_META = {
  '1d': { label: '日内分钟线', source: '东方财富 · 上海黄金交易所' },
  '5d': { label: '5 日分钟线', source: '东方财富 · 上海黄金交易所' },
  '1m': { label: '近 1 月日线', source: '东方财富 · 上海黄金交易所' },
  '3m': { label: '近 3 月日线', source: '东方财富 · 上海黄金交易所' },
};

const PROVIDER_DEFAULTS = {
  deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash' },
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  ollama: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b' },
  custom: { baseUrl: '', model: '' },
};

const LOADING_STAGES = [
  ['正在汇总实时行情...', '读取 Au99.99 报价、汇率与技术指标'],
  ['正在扫描地缘与宏观资讯...', '解析最新新闻标题、来源与风险情绪'],
  ['正在推演金价情景...', '计算支撑阻力、概率分布与传导链条'],
  ['正在生成结构化研判...', '校验模型输出并整理为可读报告'],
];

const PORTFOLIO_LOADING_STAGES = [
  ['正在汇总持仓与成本...', '读取持仓均价、浮盈亏与交易结构'],
  ['正在读取行情与技术面...', '对齐当前金价、趋势、支撑与阻力'],
  ['正在扫描资讯与风险...', '结合地缘与宏观信息评估持仓风险'],
  ['正在生成持仓评价与建议...', '输出评价、情景预测和条件化操作建议'],
];

const state = {
  snapshot: null,
  history: null,
  news: null,
  aiStatus: null,
  range: '1d',
  chart: null,
  historyRequest: 0,
  aiRequest: 0,
  aiLoading: false,
  analysis: null,
  timers: [],
  stageTimer: null,
  stageIndex: 0,
  toastTimer: null,
  lastSnapshotErrorAt: 0,
  aiController: null,
  portfolio: null,
  portfolioChart: null,
  portfolioRequest: 0,
  portfolioErrorAt: 0,
  tradeSide: 'buy',
  editingTradeId: null,
  portfolioAnalysis: null,
  portfolioAnalysisStale: false,
  portfolioSignature: '',
  portfolioAnalysisRestored: false,
  portfolioAiLoading: false,
  portfolioAiRequest: 0,
  portfolioAiController: null,
  portfolioAiStageTimer: null,
  portfolioAiStageIndex: 0,
};

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeUrl(value) {
  try {
    const url = new URL(String(value));
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '#';
  } catch {
    return '#';
  }
}

function formatNumber(value, digits = 2) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '--';
  return number.toLocaleString('zh-CN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function signed(value, digits = 2) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '--';
  return `${number > 0 ? '+' : ''}${number.toFixed(digits)}`;
}

function formatSignedNumber(value, digits = 2) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '--';
  return `${number > 0 ? '+' : ''}${formatNumber(number, digits)}`;
}

function formatFullDateTime(value) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return '--';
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

function formatDateShort(value) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return '--';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hourCycle: 'h23',
  })
    .format(date)
    .replace(/\//g, '-');
}

function toShanghaiInput(value) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return '';
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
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
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

function fromShanghaiInput(value) {
  if (!value) throw new Error('请选择成交时间');
  const suffix = value.length === 16 ? ':00+08:00' : '+08:00';
  const date = new Date(`${value}${suffix}`);
  if (Number.isNaN(date.getTime())) throw new Error('成交时间格式不正确');
  return date.toISOString();
}

function setPnlClass(element, value) {
  if (!element) return;
  const number = Number(value);
  element.classList.toggle('positive', number > 0.005);
  element.classList.toggle('negative', number < -0.005);
}

function formatCompact(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '--';
  const abs = Math.abs(number);
  if (abs >= 1e8) return `${(number / 1e8).toFixed(2)} 亿`;
  if (abs >= 1e4) return `${(number / 1e4).toFixed(1)} 万`;
  return number.toLocaleString('zh-CN');
}

function formatVolume(value, side = '') {
  const number = Number(value);
  if (!Number.isFinite(number)) return '--';
  let digits = 2;
  if (side === 'interest' || Math.abs(number) < 1) digits = 4;
  else if (Math.abs(number - Math.round(number * 10000) / 10000) > 1e-9) digits = 6;
  return `${formatNumber(number, digits)} g`;
}

function formatTime(value, withSeconds = false) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return '--:--';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    ...(withSeconds ? { second: '2-digit' } : {}),
    hourCycle: 'h23',
  }).format(date);
}

function formatDateTime(value) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return '--';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(date)
    .replace(/\//g, '-');
}

function relativeTime(value) {
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return '';
  const diff = Math.max(0, Date.now() - time);
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return `${Math.floor(diff / 86_400_000)} 天前`;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toast(message, type = '', duration = 3400) {
  const el = $('#toast');
  clearTimeout(state.toastTimer);
  el.textContent = message;
  el.className = `toast show ${type}`.trim();
  state.toastTimer = setTimeout(() => {
    el.className = 'toast';
  }, duration);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    // handled below
  }
  if (!response.ok) {
    throw new Error(payload?.error || `请求失败（HTTP ${response.status}）`);
  }
  return payload;
}

/* ---------------- Clock ---------------- */
function tickClock() {
  const el = $('#clockTime');
  if (!el) return;
  el.textContent = formatTime(new Date(), true);
}

/* ---------------- Snapshot ---------------- */
async function loadSnapshot({ silent = false } = {}) {
  try {
    const snapshot = await api('/api/snapshot');
    state.snapshot = snapshot;
    renderSnapshot(snapshot);
    return snapshot;
  } catch (error) {
    if (!silent && Date.now() - state.lastSnapshotErrorAt > 20_000) {
      state.lastSnapshotErrorAt = Date.now();
      toast(`行情获取失败：${error.message}`, 'error');
    }
    const dot = $('#dataDot');
    const note = $('#dataNote');
    if (dot) dot.className = 'status-dot error';
    if (note) note.textContent = '行情连接中断，正在自动重试...';
    throw error;
  }
}

function renderSnapshot(snapshot) {
  const d = snapshot.domestic || {};
  const intl = snapshot.international;
  const fx = snapshot.fx || {};
  const price = Number(d.price);
  const changePct = Number(d.changePct) || 0;
  const isUp = changePct > 0.005;
  const isDown = changePct < -0.005;

  $('#quoteName').textContent = d.symbol || 'Au99.99';
  $('#priceValue').textContent = Number.isFinite(price) ? formatNumber(price) : '--';

  const badge = $('#changeBadge');
  badge.className = `change-badge ${isUp ? 'up' : isDown ? 'down' : 'flat'}`;
  badge.textContent = `${signed(d.change)}  ${signed(changePct)}%`;

  $('#openValue').textContent = formatNumber(d.open);
  $('#highValue').textContent = formatNumber(d.high);
  $('#lowValue').textContent = formatNumber(d.low);
  $('#prevCloseValue').textContent = formatNumber(d.prevClose);
  $('#amountValue').textContent = d.amount ? formatCompact(d.amount) : '--';

  const dot = $('#dataDot');
  dot.className = `status-dot ${snapshot.stale ? 'warn' : ''}`;
  $('#dataNote').textContent = `${snapshot.stale ? '备用数据源 · ' : ''}数据每 5 秒自动刷新 · 最近更新 ${formatTime(d.updatedAt, true)}`;

  if (intl) {
    $('#intlPrice').textContent = formatNumber(intl.priceUsd);
    const intlChange = $('#intlChange');
    intlChange.textContent = `${signed(intl.changePct)}%`;
    intlChange.className = Number(intl.changePct) >= 0 ? 'up' : 'down';
    $('#intlCny').textContent = formatNumber(intl.cnyPerGram);
    const premium = $('#premiumValue');
    premium.textContent = `溢价 ${signed(intl.premiumPct)}%`;
    premium.className = `premium-pill ${Number(intl.premiumPct) > 1.2 ? 'hot' : Number(intl.premiumPct) < -1.2 ? 'cold' : ''}`;
  } else {
    $('#intlPrice').textContent = '--';
    $('#intlCny').textContent = '--';
    $('#intlChange').textContent = '--';
    $('#premiumValue').textContent = '--';
  }

  $('#fxRate').textContent = fx.price ? Number(fx.price).toFixed(4) : '--';
  const fxChange = $('#fxChange');
  fxChange.textContent = fx.changePct !== undefined ? `${signed(fx.changePct)}%` : '在岸汇率';
  fxChange.className = Number(fx.changePct) >= 0 ? 'up' : 'down';
  if (fx.changePct === undefined) fxChange.className = '';

  renderMacro(snapshot.macro || []);
  renderMarket(snapshot.market);
  renderIndicators(snapshot.indicators, snapshot.domestic);

  if (Number.isFinite(price)) {
    document.title = `${formatNumber(price)} · 金脉 GoldPulse`;
  }
}

function renderMacro(macro) {
  const track = $('#macroTrack');
  if (!macro.length) {
    track.innerHTML = '<span class="ticker-placeholder">宏观数据暂不可用</span>';
    return;
  }
  track.innerHTML = macro
    .map((item) => {
      const change = Number(item.changePct);
      const cls = change > 0 ? 'up' : change < 0 ? 'down' : '';
      return `<div class="ticker-item">
        <span>${escapeHtml(item.label)}</span>
        <b>${escapeHtml(formatNumber(item.value, item.key === 'dxy' ? 3 : 2))}</b>
        <em class="${cls}">${signed(change)}%</em>
      </div>`;
    })
    .join('');
}

function renderMarket(market) {
  if (!market) return;
  const badge = $('#marketBadge');
  const statusClass = market.status === 'open' ? '' : market.status;
  badge.className = `market-badge ${statusClass}`.trim();
  $('#marketLabel').textContent = market.label;

  const chip = $('#marketStatusChip');
  chip.textContent = market.label;
  chip.className = `status-chip ${market.status === 'open' ? '' : market.status}`.trim();

  $('#sessionTitle').textContent = market.status === 'open' ? '交易中' : market.label;
  $('#sessionDetail').textContent = market.detail || '上海黄金交易所';
  $('#sessionNext').textContent = market.next || '--';
  $('#sessionDot').className = `session-dot ${market.status === 'open' ? '' : market.status}`.trim();
}

function renderIndicators(ind, domestic = {}) {
  if (!ind || !ind.available) {
    $('#indTrend').textContent = '数据不足';
    $('#indRsi').textContent = '--';
    $('#indVol').textContent = '--';
    $('#indPos').textContent = '--';
    $('#indAsOf').textContent = '日线 · 等待数据';
    ['dayAmp', 'change5d', 'change20d', 'atrPct'].forEach((id) => {
      const el = $(`#${id}`);
      if (el) {
        el.textContent = '--';
        el.className = '';
      }
    });
    return;
  }

  $('#indAsOf').textContent = `日线 · ${ind.asOf}`;
  $('#indTrend').textContent = ind.trend?.label || '--';
  $('#indTrendDetail').textContent = ind.trend?.detail || '均线结构待确认';

  const trendScore = Number(ind.trend?.score) || 0;
  const trendFill = $('#trendFill');
  trendFill.style.width = `${Math.max(8, Math.min(100, 50 + (trendScore / 3) * 50))}%`;
  trendFill.className = trendScore >= 2 ? 'positive' : trendScore <= -2 ? 'negative' : '';

  $('#indRsi').textContent = Number(ind.rsi14).toFixed(1);
  const rsi = Number(ind.rsi14) || 50;
  $('#rsiMarker').style.left = `${rsi}%`;
  $('#rsiLabel').textContent =
    rsi < 30 ? '超卖区 · 关注止跌信号' : rsi > 70 ? '超买区 · 警惕回撤' : '中性区间';

  $('#indVol').textContent = `${Number(ind.vol20).toFixed(1)}%`;
  const volFill = $('#volFill');
  volFill.style.width = `${Math.max(4, Math.min(100, (Number(ind.vol20) / 40) * 100))}%`;
  volFill.className = Number(ind.vol20) > 28 ? 'negative' : '';

  $('#indPos').textContent = `${Number(ind.position20).toFixed(0)}%`;
  const pos = Number(ind.position20) || 50;
  $('#posFill').style.width = `${pos}%`;
  $('#posMarker').style.left = `${pos}%`;
  $('#rangeText').textContent = `${formatNumber(ind.low20)} – ${formatNumber(ind.high20)}`;

  $('#levelSupport').textContent = (ind.support || []).slice(0, 2).map((v) => formatNumber(v)).join(' / ') || '--';
  $('#levelResistance').textContent =
    (ind.resistance || []).slice(0, 2).map((v) => formatNumber(v)).join(' / ') || '--';
  $('#levelMa').textContent = `MA5 ${formatNumber(ind.ma5)} · MA20 ${formatNumber(ind.ma20)}`;

  const amplitude =
    domestic.prevClose > 0 ? ((Number(domestic.high) - Number(domestic.low)) / Number(domestic.prevClose)) * 100 : 0;
  setSignedStat('#dayAmp', `${Number(amplitude).toFixed(2)}%`, 0);
  setSignedStat('#change5d', Number.isFinite(Number(ind.change5d)) ? `${signed(ind.change5d)}%` : '--', ind.change5d);
  setSignedStat(
    '#change20d',
    Number.isFinite(Number(ind.change20d)) ? `${signed(ind.change20d)}%` : '--',
    ind.change20d,
  );
  const atr = $('#atrPct');
  if (atr) {
    atr.textContent = `${Number(ind.atrPct).toFixed(2)}%`;
    atr.className = '';
  }
}

function setSignedStat(selector, text, value) {
  const el = $(selector);
  if (!el) return;
  el.textContent = text;
  const number = Number(value);
  el.className = number > 0.005 ? 'up' : number < -0.005 ? 'down' : '';
}

/* ---------------- Chart ---------------- */
function initChart() {
  if (state.chart) return state.chart;
  const dom = $('#mainChart');
  if (!dom || typeof echarts === 'undefined') return null;
  state.chart = echarts.init(dom, null, { renderer: 'canvas' });
  window.addEventListener(
    'resize',
    () => {
      clearTimeout(state.chartResizeTimer);
      state.chartResizeTimer = setTimeout(() => state.chart?.resize(), 120);
    },
    { passive: true },
  );
  return state.chart;
}

function renderChart(payload) {
  const chart = initChart();
  if (!chart) return;
  const rawPoints = payload?.points || [];
  const points = rawPoints.filter((point) => {
    const price = Number(point?.price);
    return Number.isFinite(price) && price > 0;
  });
  const meta = payload?.meta || {};
  if (!points.length) {
    chart.clear();
    chart.setOption({
      graphic: {
        type: 'text',
        left: 'center',
        top: 'middle',
        style: { text: '暂无走势数据', fill: '#657082', fontSize: 12 },
      },
    });
    return;
  }

  const labels = points.map((point) => point.label || point.t);
  const prices = points.map((point) => Number(point.price));
  const volumes = points.map((point) => Number(point.volume) || 0);
  const prevClose = Number(meta.prevClose) || Number(state.snapshot?.domestic?.prevClose) || 0;
  const isIntraday = payload.range === '1d' || payload.range === '5d';
  const volumeColors = points.map((point, index) => {
    const previous = index > 0 ? points[index - 1].price : prevClose || point.price;
    return Number(point.price) >= Number(previous) ? 'rgba(53, 214, 164, 0.32)' : 'rgba(255, 100, 124, 0.3)';
  });

  const option = {
    animation: true,
    animationDuration: 650,
    animationEasing: 'cubicOut',
    grid: [
      { left: 10, right: 16, top: 26, bottom: 78, containLabel: true },
      { left: 10, right: 16, height: 38, bottom: 22, containLabel: true },
    ],
    tooltip: {
      trigger: 'axis',
      axisPointer: {
        type: 'cross',
        lineStyle: { color: 'rgba(232, 180, 90, 0.35)', type: 'dashed' },
        crossStyle: { color: 'rgba(232, 180, 90, 0.25)' },
        label: { backgroundColor: '#2a2419', color: '#f5d79a', fontSize: 9 },
      },
      backgroundColor: 'rgba(9, 12, 18, 0.97)',
      borderColor: 'rgba(232, 180, 90, 0.22)',
      borderWidth: 1,
      padding: [10, 12],
      textStyle: { color: '#dfe5ee', fontSize: 11 },
      extraCssText: 'box-shadow: 0 18px 45px rgba(0,0,0,.45); border-radius: 9px;',
      formatter(params) {
        const index = params?.[0]?.dataIndex;
        const point = points[index];
        if (!point) return '';
        const price = Number(point.price);
        const reference =
          payload.range === '1d' ? prevClose : index > 0 ? Number(points[index - 1].price) : prevClose;
        const diff = reference ? price - reference : 0;
        const pct = reference ? (diff / reference) * 100 : 0;
        const color = diff >= 0 ? '#35d6a4' : '#ff647c';
        return `<div style="font-family:monospace;font-size:10px;color:#7f8a9d;margin-bottom:7px;">${escapeHtml(point.t)}</div>
          <div style="display:flex;align-items:baseline;gap:7px;">
            <span style="color:#8d97a8;font-size:9px;">Au99.99</span>
            <b style="font-family:monospace;font-size:16px;font-weight:600;color:#f7d38b;">${formatNumber(price)}</b>
            <span style="font-family:monospace;font-size:9px;color:${color};">${signed(diff)} / ${signed(pct)}%</span>
          </div>
          <div style="display:flex;gap:16px;margin-top:6px;font-size:9px;color:#707b8d;">
            <span>高 ${formatNumber(point.high || price)}</span>
            <span>低 ${formatNumber(point.low || price)}</span>
            <span>量 ${formatCompact(point.volume)}</span>
          </div>`;
      },
    },
    axisPointer: {
      link: [{ xAxisIndex: 'all' }],
    },
    xAxis: [
      {
        type: 'category',
        data: labels,
        boundaryGap: false,
        axisLine: { lineStyle: { color: 'rgba(255,255,255,0.07)' } },
        axisTick: { show: false },
        axisLabel: {
          color: '#596374',
          fontSize: 9,
          hideOverlap: true,
          formatter: (value) => (isIntraday ? value : String(value).slice(0, 5)),
        },
      },
      {
        type: 'category',
        gridIndex: 1,
        data: labels,
        boundaryGap: true,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { show: false },
      },
    ],
    yAxis: [
      {
        type: 'value',
        scale: true,
        position: 'left',
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: 'rgba(255,255,255,0.045)', type: 'dashed' } },
        axisLabel: { color: '#596374', fontSize: 9, formatter: (value) => Number(value).toFixed(0) },
      },
      {
        type: 'value',
        gridIndex: 1,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { show: false },
      },
    ],
    series: [
      {
        name: 'Au99.99',
        type: 'line',
        data: prices,
        smooth: 0.1,
        showSymbol: false,
        symbol: 'circle',
        symbolSize: 5,
        lineStyle: {
          width: 2,
          color: '#e8b45a',
          shadowColor: 'rgba(232, 180, 90, 0.3)',
          shadowBlur: 12,
        },
        itemStyle: { color: '#f7d38b' },
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: 'rgba(232, 180, 90, 0.26)' },
            { offset: 0.55, color: 'rgba(232, 180, 90, 0.06)' },
            { offset: 1, color: 'rgba(232, 180, 90, 0)' },
          ]),
        },
        markLine: prevClose
          ? {
              silent: true,
              symbol: 'none',
              data: [{ yAxis: prevClose }],
              lineStyle: { color: 'rgba(255,255,255,0.2)', type: 'dashed', width: 1 },
              label: {
                show: true,
                position: 'insideEndTop',
                formatter: `昨收 ${formatNumber(prevClose)}`,
                color: '#7f8a9d',
                fontSize: 8,
                backgroundColor: 'rgba(9,12,18,0.65)',
                padding: [2, 4],
              },
            }
          : undefined,
        markPoint: {
          symbol: 'circle',
          symbolSize: 5,
          data: [
            { type: 'max', name: '高点', label: { position: 'top' } },
            { type: 'min', name: '低点', label: { position: 'bottom' } },
          ],
          itemStyle: { color: '#f7d38b', borderColor: '#0a0d13', borderWidth: 1 },
          label: {
            show: true,
            position: 'top',
            color: '#c9a25e',
            fontSize: 8,
            formatter: (params) => formatNumber(params.value),
          },
        },
        z: 4,
      },
      {
        name: '成交量',
        type: 'bar',
        xAxisIndex: 1,
        yAxisIndex: 1,
        data: volumes.map((value, index) => ({ value, itemStyle: { color: volumeColors[index] } })),
        barWidth: '58%',
        silent: true,
        z: 2,
      },
    ],
  };

  chart.clear();
  chart.setOption(option, true);
  const metaRange = RANGE_META[payload.range] || RANGE_META['1d'];
  $('#chartRangeLabel').textContent = meta.label || metaRange.label;
  $('#chartSource').textContent = meta.source || metaRange.source;
  $('#chartFromTo').textContent = `${String(points[0].t).replace(/^20\d\d-/, '')} → ${String(points.at(-1).t).replace(/^20\d\d-/, '')}`;
  $('#chartUpdated').textContent = `更新于 ${formatTime(new Date(), true)}`;
}

async function loadHistory(range = state.range, { silent = false } = {}) {
  const requestId = ++state.historyRequest;
  if (!silent) {
    const chart = initChart();
    if (chart) {
      chart.showLoading('default', {
        text: '正在加载走势...',
        color: '#e8b45a',
        textColor: '#7f8a9d',
        maskColor: 'rgba(9,12,18,0.45)',
        fontSize: 11,
      });
    }
  }
  try {
    const payload = await api(`/api/history?range=${encodeURIComponent(range)}`);
    if (requestId !== state.historyRequest) return;
    state.history = payload;
    const chart = initChart();
    chart?.hideLoading();
    renderChart(payload);
  } catch (error) {
    if (requestId !== state.historyRequest) return;
    const chart = initChart();
    chart?.hideLoading();
    if (chart) {
      chart.clear();
      chart.setOption({
        graphic: {
          type: 'text',
          left: 'center',
          top: 'middle',
          style: { text: `走势加载失败：${error.message}`, fill: '#ff647c', fontSize: 11 },
        },
      });
    }
    $('#chartFromTo').textContent = '--';
    $('#chartUpdated').textContent = '加载失败';
    if (!silent) toast(`走势加载失败：${error.message}`, 'error');
  }
}

/* ---------------- News ---------------- */
async function loadNews(force = false) {
  const btn = $('#refreshNewsBtn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '扫描中...';
  }
  try {
    const news = await api(`/api/news?force=1&t=${Date.now()}`);
    state.news = news;
    renderNews(news);
  } catch (error) {
    $('#newsList').innerHTML = `<div class="news-empty">资讯加载失败：${escapeHtml(error.message)}</div>`;
    $('#newsStats').textContent = '资讯源暂时不可用';
    if (force) toast(`资讯刷新失败：${error.message}`, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '刷新资讯';
    }
  }
}

function renderNews(news) {
  const items = news?.items || [];
  const list = $('#newsList');
  if (!items.length) {
    list.innerHTML = '<div class="news-empty">暂未扫描到相关资讯，稍后会自动重试。</div>';
    $('#newsStats').textContent = '0 条相关资讯';
    return;
  }
  list.innerHTML = items
    .map((item) => {
      const impactClass = item.impact === 'bullish' ? 'bullish' : item.impact === 'bearish' ? 'bearish' : '';
      return `<a class="news-item" href="${escapeHtml(safeUrl(item.link))}" target="_blank" rel="noopener noreferrer">
        <span class="news-impact ${impactClass}"></span>
        <div class="news-content">
          <div class="news-title">${escapeHtml(item.title)}</div>
          <div class="news-meta">
            <span class="news-tag">${escapeHtml(item.tag)}</span>
            <span>${escapeHtml(item.source)}</span>
            <i></i>
            <span>${escapeHtml(item.timeAgo || relativeTime(item.publishedAt))}</span>
          </div>
        </div>
      </a>`;
    })
    .join('');
  const stats = news.stats || {};
  $('#newsStats').textContent = `${stats.total ?? items.length} 条 · 地缘 ${stats.geopolitical ?? 0} · 利多 ${stats.bullish ?? 0} / 利空 ${stats.bearish ?? 0}`;
}

/* ---------------- Trade journal ---------------- */
async function loadPortfolio({ silent = false } = {}) {
  const requestId = ++state.portfolioRequest;
  try {
    const payload = await api('/api/trades');
    if (requestId !== state.portfolioRequest) return;
    renderPortfolio(payload);
    if (!state.portfolioAnalysisRestored) {
      state.portfolioAnalysisRestored = true;
      restoreLastPortfolioAnalysis();
    }
  } catch (error) {
    if (!silent && Date.now() - state.portfolioErrorAt > 20_000) {
      state.portfolioErrorAt = Date.now();
      toast(`交易台账加载失败：${error.message}`, 'error');
    }
  }
}

function renderPortfolio(payload) {
  if (!payload) return;
  state.portfolio = payload;
  const s = payload.summary || {};
  const trades = payload.trades || [];
  const hasTrades = trades.length > 0;
  const displayPrice = Number(payload.currentPrice) || Number(state.snapshot?.domestic?.price) || 0;
  const signature = trades.map((trade) => `${trade.id}:${trade.updatedAt}`).sort().join('|');
  if (state.portfolioSignature && signature !== state.portfolioSignature) {
    if (state.portfolioAnalysis) {
      state.portfolioAnalysisStale = true;
      const viewLast = $('#viewLastPortfolioAiBtn');
      if (viewLast) viewLast.hidden = false;
      if ($('#portfolioAiModal')?.classList.contains('open') && !state.portfolioAiLoading) {
        renderPortfolioAiReport(state.portfolioAnalysis);
      }
    }
  }
  state.portfolioSignature = signature;

  const total = $('#pTotalPnl');
  total.textContent = hasTrades ? formatSignedNumber(s.totalPnl) : '--';
  setPnlClass(total, s.totalPnl);

  const totalPct = $('#pTotalPct');
  totalPct.textContent = hasTrades ? `累计收益率 ${formatSignedNumber(s.returnPct)}%` : '累计收益率 --';
  setPnlClass(totalPct, s.returnPct);

  const realized = $('#pRealized');
  realized.textContent = hasTrades ? formatSignedNumber(s.realizedPnl) : '--';
  setPnlClass(realized, s.realizedPnl);

  const unrealized = $('#pUnrealized');
  unrealized.textContent = hasTrades && payload.valuationAvailable ? formatSignedNumber(s.unrealizedPnl) : '--';
  setPnlClass(unrealized, s.unrealizedPnl);
  $('#pValuationNote').textContent = hasTrades && !payload.valuationAvailable
    ? '现价暂不可用'
    : payload.priceSource === 'daily-close'
      ? '按最近收盘价估值'
      : '按现价估值';

  $('#pPosition').textContent = hasTrades ? formatVolume(s.position) : '0.0000 g';
  $('#pAvgCost').textContent = hasTrades ? `均价 ${formatNumber(s.avgCost)} 元/克` : '均价 --';
  $('#pMarketValue').textContent = hasTrades ? `¥${formatNumber(s.marketValue)}` : '¥0.00';
  $('#pCurrentPrice').textContent = displayPrice
    ? `现价 ${formatNumber(displayPrice)} 元/克`
    : '现价 --';

  $('#pCounts').textContent = `${s.buyCount || 0} 买 / ${s.sellCount || 0} 卖 / ${s.interestCount || 0} 结息`;
  $('#pBuyAmount').textContent = `¥${formatNumber(s.totalBuyAmount || 0)}`;
  $('#pSellAmount').textContent = `¥${formatNumber(s.totalSellAmount || 0)}`;
  $('#pInterestVolume').textContent = formatVolume(s.totalInterestVolume || 0, 'interest');
  $('#pWinRate').textContent = s.winRate === null || s.winRate === undefined ? '--' : `${formatNumber(s.winRate, 1)}%`;
  $('#pRange').textContent =
    s.firstTradeAt && s.lastTradeAt
      ? `${formatDateShort(s.firstTradeAt)} → ${formatDateShort(s.lastTradeAt)}`
      : '--';

  $('#clearTradesBtn').hidden = !hasTrades;
  $('#tradeCountLabel').textContent = `${trades.length} 笔`;

  const table = $('#tradeTable');
  const empty = $('#tradeEmpty');
  table.hidden = !hasTrades;
  empty.hidden = hasTrades;

  const tbody = $('#tradeRows');
  tbody.innerHTML = [...trades]
    .reverse()
    .map((trade) => {
      const isInterest = trade.side === 'interest';
      const sideLabel = trade.side === 'buy' ? '买入' : trade.side === 'sell' ? '卖出' : '结息';
      const pnlClass =
        isInterest || trade.side !== 'sell'
          ? 'neutral'
          : Number(trade.realizedPnl) > 0.005
            ? 'positive'
            : Number(trade.realizedPnl) < -0.005
              ? 'negative'
              : 'neutral';
      const pnlText = trade.side === 'sell' ? `${formatSignedNumber(trade.realizedPnl)} 元` : '—';
      return `<tr>
        <td data-label="时间">${escapeHtml(formatFullDateTime(trade.executedAt))}</td>
        <td data-label="方向"><span class="side-tag ${trade.side}">${sideLabel}</span></td>
        <td data-label="成交价">${isInterest ? '—' : formatNumber(trade.price)}</td>
        <td data-label="交易量">${formatVolume(trade.volume, trade.side)}</td>
        <td data-label="金额">${isInterest ? '—' : `¥${formatNumber(trade.amount)}`}</td>
        <td data-label="实现盈亏"><span class="trade-pnl ${pnlClass}">${pnlText}</span></td>
        <td data-label="操作">
          <div class="trade-row-actions">
            <button type="button" data-action="edit" data-id="${escapeHtml(trade.id)}">编辑</button>
            <button type="button" class="delete" data-action="delete" data-id="${escapeHtml(trade.id)}">删除</button>
          </div>
        </td>
      </tr>`;
    })
    .join('');

  renderPortfolioChart(payload.series || [], payload.seriesSource || 'daily');
}

function initPortfolioChart() {
  if (state.portfolioChart) return state.portfolioChart;
  const dom = $('#portfolioChart');
  if (!dom || typeof echarts === 'undefined') return null;
  state.portfolioChart = echarts.init(dom, null, { renderer: 'canvas' });
  window.addEventListener(
    'resize',
    () => {
      clearTimeout(state.portfolioResizeTimer);
      state.portfolioResizeTimer = setTimeout(() => state.portfolioChart?.resize(), 140);
    },
    { passive: true },
  );
  return state.portfolioChart;
}

function renderPortfolioChart(series, seriesSource = 'daily') {
  const chart = initPortfolioChart();
  if (!chart) return;
  const empty = $('#portfolioChartEmpty');
  if (!series.length) {
    chart.clear();
    empty.hidden = false;
    $('#portfolioChartMeta').textContent = '记录第一笔交易后生成';
    return;
  }
  empty.hidden = true;
  const dates = series.map((point) => point.date);
  const pnl = series.map((point) => Number(point.totalPnl));
  const positions = series.map((point) => Number(point.position));
  const lastPnl = pnl.at(-1) || 0;
  const areaColor =
    lastPnl >= 0
      ? ['rgba(53, 214, 164, 0.22)', 'rgba(53, 214, 164, 0.03)', 'rgba(53, 214, 164, 0)']
      : ['rgba(255, 100, 124, 0.2)', 'rgba(255, 100, 124, 0.03)', 'rgba(255, 100, 124, 0)'];

  const option = {
    animation: true,
    animationDuration: 550,
    grid: { left: 10, right: 18, top: 28, bottom: 28, containLabel: true },
    tooltip: {
      trigger: 'axis',
      axisPointer: {
        type: 'cross',
        lineStyle: { color: 'rgba(232, 180, 90, 0.32)', type: 'dashed' },
        crossStyle: { color: 'rgba(232, 180, 90, 0.2)' },
        label: { backgroundColor: '#2a2419', color: '#f5d79a', fontSize: 9 },
      },
      backgroundColor: 'rgba(9, 12, 18, 0.97)',
      borderColor: 'rgba(232, 180, 90, 0.22)',
      borderWidth: 1,
      padding: [10, 12],
      textStyle: { color: '#dfe5ee', fontSize: 10 },
      extraCssText: 'box-shadow: 0 18px 45px rgba(0,0,0,.45); border-radius: 9px;',
      formatter(params) {
        const index = params?.[0]?.dataIndex;
        const point = series[index];
        if (!point) return '';
        const pnlColor = Number(point.totalPnl) >= 0 ? '#35d6a4' : '#ff647c';
        return `<div style="font-family:monospace;font-size:10px;color:#7f8a9d;margin-bottom:6px;">${escapeHtml(point.date)}</div>
          <div style="display:flex;align-items:baseline;gap:8px;margin-bottom:5px;">
            <span style="color:#8d97a8;font-size:9px;">累计盈亏</span>
            <b style="font-family:monospace;font-size:15px;color:${pnlColor};">${formatSignedNumber(point.totalPnl)} 元</b>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 16px;font-size:9px;color:#707b8d;">
            <span>${seriesSource === 'trade-prices' ? '成交价' : '收盘'} ${formatNumber(point.close)}</span>
            <span>持仓 ${formatNumber(point.position, 2)} g</span>
            <span>均价 ${formatNumber(point.avgCost)}</span>
            <span>市值 ¥${formatNumber(point.marketValue)}</span>
            <span>已实现 ${formatSignedNumber(point.realizedPnl)}</span>
            <span>浮动 ${formatSignedNumber(point.unrealizedPnl)}</span>
          </div>`;
      },
    },
    xAxis: {
      type: 'category',
      data: dates,
      boundaryGap: false,
      axisLine: { lineStyle: { color: 'rgba(255,255,255,0.07)' } },
      axisTick: { show: false },
      axisLabel: {
        color: '#596374',
        fontSize: 9,
        hideOverlap: true,
        formatter: (value) => String(value).slice(5),
      },
    },
    yAxis: [
      {
        type: 'value',
        scale: true,
        name: '累计盈亏 / 元',
        nameTextStyle: { color: '#5f697b', fontSize: 8, padding: [0, 0, 4, 0] },
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: '#596374',
          fontSize: 8,
          formatter: (value) => {
            const n = Number(value);
            return Math.abs(n) >= 10000 ? `${(n / 10000).toFixed(1)}万` : `${Math.round(n)}`;
          },
        },
        splitLine: { lineStyle: { color: 'rgba(255,255,255,0.045)', type: 'dashed' } },
      },
      {
        type: 'value',
        name: '持仓 / g',
        nameTextStyle: { color: '#5f697b', fontSize: 8, padding: [0, 0, 4, 0] },
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: '#596374', fontSize: 8, formatter: (value) => `${Math.round(value)}` },
        splitLine: { show: false },
        min: 0,
      },
    ],
    series: [
      ...(series.length >= 3
        ? [
            {
              name: '持仓',
              type: 'bar',
              yAxisIndex: 1,
              data: positions,
              barWidth: '32%',
              itemStyle: { color: 'rgba(232, 180, 90, 0.07)', borderRadius: [2, 2, 0, 0] },
              silent: true,
              z: 1,
            },
          ]
        : []),
      {
        name: '累计盈亏',
        type: 'line',
        data: pnl,
        smooth: 0.12,
        showSymbol: series.length <= 2,
        symbol: 'circle',
        symbolSize: 5,
        lineStyle: { width: 2, color: '#e8b45a', shadowColor: 'rgba(232,180,90,.3)', shadowBlur: 10 },
        itemStyle: { color: '#f7d38b' },
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: areaColor[0] },
            { offset: 0.6, color: areaColor[1] },
            { offset: 1, color: areaColor[2] },
          ]),
        },
        markLine: {
          silent: true,
          symbol: 'none',
          data: [{ yAxis: 0 }],
          lineStyle: { color: 'rgba(255,255,255,0.2)', type: 'dashed', width: 1 },
          label: { show: false },
        },
        endLabel: {
          show: true,
          color: lastPnl >= 0 ? '#35d6a4' : '#ff647c',
          fontSize: 9,
          formatter: () => `${formatSignedNumber(lastPnl)}`,
        },
        z: 3,
      },
    ],
    dataZoom:
      series.length > 60
        ? [{ type: 'inside', start: Math.max(0, 100 - (90 / series.length) * 100), end: 100 }]
        : undefined,
  };

  chart.clear();
  chart.setOption(option, true);
  $('#portfolioChartMeta').textContent =
    seriesSource === 'trade-prices'
      ? `${series[0].date} – ${series.at(-1).date} · ${series.length} 个成交节点 · 日线暂不可用，按成交价回放`
      : `${series[0].date} – ${series.at(-1).date} · ${series.length} 个交易日`;
}

function currentTradePrice() {
  return Number(state.snapshot?.domestic?.price) || Number(state.portfolio?.currentPrice) || 0;
}

function tradeSubmitText() {
  if (state.editingTradeId) return '保存修改';
  return state.tradeSide === 'interest' ? '保存结息' : '保存记录';
}

function setTradeSide(side) {
  state.tradeSide = ['buy', 'sell', 'interest'].includes(side) ? side : 'buy';
  const isInterest = state.tradeSide === 'interest';
  $$('#tradeSideToggle button').forEach((button) => {
    button.classList.toggle('active', button.dataset.side === state.tradeSide);
  });
  $('#tradePriceField').hidden = isInterest;
  $('#tradeFormGrid').classList.toggle('single', isInterest);
  $('#tradePrice').disabled = isInterest;
  $('#tradePrice').required = !isInterest;
  $('#quickTradeAmounts').hidden = isInterest;
  $('#quickInterestAmounts').hidden = !isInterest;
  $('#tradeVolume').step = isInterest ? '0.0001' : '0.000001';
  $('#tradeVolume').min = isInterest ? '0.0001' : '0.000001';
  $('#tradeVolumeLabel').innerHTML = isInterest ? '结息数量 <em>克</em>' : '交易量 <em>克</em>';
  $('#tradeAmountLabel').textContent = isInterest ? '结息金额' : '成交金额';
  $('#tradeHint').textContent = isInterest
    ? '结息会增加持仓、按 0 成本计入，不产生买入金额；请按银行实际结息克数记录。'
    : '记录实际成交，不会自动下单；卖出数量不能超过当时的持仓。';
  $('#tradeModalTitle').textContent = state.editingTradeId
    ? isInterest
      ? '编辑结息'
      : '编辑交易'
    : isInterest
      ? '记录结息'
      : '记录交易';
  $('#tradeSubmit').textContent = tradeSubmitText();
  updateTradePreview();
}

function updateTradePreview() {
  const isInterest = state.tradeSide === 'interest';
  const price = Number($('#tradePrice').value);
  const volume = Number($('#tradeVolume').value);
  const amount = !isInterest && price > 0 && volume > 0 ? price * volume : 0;
  $('#tradeAmount').textContent = isInterest ? '—' : amount > 0 ? `¥${formatNumber(amount)}` : '--';
  const position = Number(state.portfolio?.summary?.position) || 0;
  $('#tradeAvailable').textContent = formatVolume(position);
  $('#tradeError').hidden = true;
}

function openTradeModal(trade = null) {
  state.editingTradeId = trade?.id || null;
  $('#tradeTime').value = toShanghaiInput(trade?.executedAt || new Date());
  $('#tradePrice').value = trade?.side === 'interest' ? '' : trade?.price ?? (currentTradePrice() || '');
  $('#tradeVolume').value = trade?.volume ?? 0.01;
  $('#tradeError').hidden = true;
  setTradeSide(trade?.side || 'buy');
  const modal = $('#tradeModal');
  modal.classList.add('open');
  modal.setAttribute('aria-hidden', 'false');
  syncBodyLock();
}

function tradeErrorMessage(error) {
  return error?.message || '保存失败，请稍后重试';
}

async function handleTradeSubmit(event) {
  event.preventDefault();
  const button = $('#tradeSubmit');
  const errorBox = $('#tradeError');
  const isInterest = state.tradeSide === 'interest';
  const price = Number($('#tradePrice').value);
  const volume = Number($('#tradeVolume').value);
  errorBox.hidden = true;

  if (!isInterest && (!Number.isFinite(price) || price <= 0)) {
    errorBox.textContent = '请填写有效的成交价';
    errorBox.hidden = false;
    return;
  }
  if (!Number.isFinite(volume) || volume <= 0) {
    errorBox.textContent = '请填写有效的交易量';
    errorBox.hidden = false;
    return;
  }

  let executedAt;
  try {
    executedAt = fromShanghaiInput($('#tradeTime').value);
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
    return;
  }

  const body = {
    side: state.tradeSide,
    executedAt,
    volume,
  };
  if (!isInterest) body.price = price;

  const wasEditing = Boolean(state.editingTradeId);
  button.disabled = true;
  button.textContent = '保存中...';
  try {
    const data = state.editingTradeId
      ? await api(`/api/trades/${encodeURIComponent(state.editingTradeId)}`, {
          method: 'PUT',
          body: JSON.stringify(body),
        })
      : await api('/api/trades', {
          method: 'POST',
          body: JSON.stringify(body),
        });
    renderPortfolio(data);
    closeModal('tradeModal');
    toast(
      wasEditing ? '交易记录已更新' : isInterest ? '结息记录已保存' : '交易记录已保存',
    );
    state.editingTradeId = null;
  } catch (error) {
    errorBox.textContent = tradeErrorMessage(error);
    errorBox.hidden = false;
  } finally {
    button.disabled = false;
    button.textContent = tradeSubmitText();
  }
}

async function deleteTrade(id) {
  const trade = state.portfolio?.trades?.find((item) => item.id === id);
  if (!trade) return;
  const sideLabel = trade.side === 'buy' ? '买入' : trade.side === 'sell' ? '卖出' : '结息';
  const detail =
    trade.side === 'interest'
      ? `${formatFullDateTime(trade.executedAt)} · ${formatVolume(trade.volume, trade.side)}`
      : `${formatFullDateTime(trade.executedAt)} · ${formatNumber(trade.price)} 元/克 · ${formatVolume(trade.volume, trade.side)}`;
  if (!window.confirm(`确定删除这笔${sideLabel}记录？\n${detail}`)) {
    return;
  }
  try {
    const data = await api(`/api/trades/${encodeURIComponent(id)}`, { method: 'DELETE' });
    renderPortfolio(data);
    toast('交易记录已删除');
  } catch (error) {
    toast(`删除失败：${error.message}`, 'error');
  }
}

async function clearTrades() {
  if (!state.portfolio?.trades?.length) return;
  if (!window.confirm('确定清空全部交易记录？此操作不可撤销，建议先确认已备份。')) return;
  try {
    const data = await api('/api/trades', { method: 'DELETE' });
    renderPortfolio(data);
    toast('交易台账已清空');
  } catch (error) {
    toast(`清空失败：${error.message}`, 'error');
  }
}

/* ---------------- Portfolio AI diagnosis ---------------- */
const ACTION_LABELS = {
  hold: '持有 / 观察',
  reduce: '减仓',
  add: '加仓',
  hedge: '对冲',
  wait: '等待',
  cleanup: '清理零头',
};

const PORTFOLIO_ANALYSIS_KEY = 'goldpulse:lastPortfolioAnalysis';

function saveLastPortfolioAnalysis(payload) {
  try {
    localStorage.setItem(
      PORTFOLIO_ANALYSIS_KEY,
      JSON.stringify({
        ...payload,
        portfolioSignature: state.portfolioSignature,
        savedAt: Date.now(),
      }),
    );
  } catch {
    // localStorage may be unavailable
  }
}

function restoreLastPortfolioAnalysis() {
  try {
    const raw = localStorage.getItem(PORTFOLIO_ANALYSIS_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (!saved?.analysis) return;
    const stale =
      !saved.portfolioSignature ||
      Boolean(state.portfolioSignature && saved.portfolioSignature !== state.portfolioSignature);
    state.portfolioAnalysis = saved;
    state.portfolioAnalysisStale = stale;
    const viewLast = $('#viewLastPortfolioAiBtn');
    if (viewLast) viewLast.hidden = false;
  } catch {
    // ignore corrupted cache
  }
}

function openPortfolioAi({ autoRun = false } = {}) {
  if (!state.portfolio?.trades?.length) {
    toast('请先记录交易，再生成持仓诊断', 'error');
    return;
  }
  const modal = $('#portfolioAiModal');
  modal.classList.add('open');
  modal.setAttribute('aria-hidden', 'false');
  syncBodyLock();
  const body = $('.ai-drawer .drawer-body', modal);
  if (body) body.scrollTop = 0;
  if (!state.portfolioAiLoading) {
    if (state.portfolioAnalysis) renderPortfolioAiReport(state.portfolioAnalysis);
    else showPortfolioAiEmpty();
  }
  if (autoRun && !state.portfolioAnalysis && !state.portfolioAiLoading) {
    runPortfolioAnalysis();
  }
}

function showPortfolioAiEmpty() {
  $('#portfolioAiLoading').hidden = true;
  $('#portfolioAiEmpty').hidden = false;
  $('#portfolioAiReport').hidden = true;
  $('#portfolioAiReport').innerHTML = '';
  $('#copyPortfolioAiBtn').hidden = true;
  $('#downloadPortfolioAiBtn').hidden = true;
  const viewLast = $('#viewLastPortfolioAiBtn');
  if (viewLast) viewLast.hidden = true;
  $('#portfolioAiFootMeta').textContent = '数据驱动 · 非投资建议';
}

function showPortfolioAiError(message) {
  $('#portfolioAiLoading').hidden = true;
  $('#portfolioAiEmpty').hidden = true;
  const report = $('#portfolioAiReport');
  report.hidden = false;
  report.innerHTML = `<div class="ai-empty">
    <div class="empty-orb">!</div>
    <h3>诊断未完成</h3>
    <p>${escapeHtml(message)}</p>
    <button class="primary-btn compact-btn" id="portfolioAiRetryBtn" type="button">重新尝试 <span class="arrow">→</span></button>
  </div>`;
  $('#copyPortfolioAiBtn').hidden = true;
  $('#downloadPortfolioAiBtn').hidden = true;
  $('#portfolioAiFootMeta').textContent = '诊断失败 · 请检查网络或模型配置';
  $('#portfolioAiRetryBtn')?.addEventListener('click', () => runPortfolioAnalysis());
}

function updatePortfolioAiStage(index) {
  const [title, sub] = PORTFOLIO_LOADING_STAGES[index];
  $('#portfolioAiLoadTitle').textContent = title;
  $('#portfolioAiLoadSub').textContent = sub;
  $$('#portfolioAiStageTrack span').forEach((el, i) => {
    el.classList.toggle('active', i <= index);
  });
}

function setPortfolioAiLoading(on) {
  state.portfolioAiLoading = on;
  $('#portfolioAiBtn').disabled = on;
  $('#portfolioAiRun').disabled = on;
  const start = $('#portfolioAiStartBtn');
  if (start) start.disabled = on;
  if (on) {
    $('#portfolioAiLoading').hidden = false;
    $('#portfolioAiEmpty').hidden = true;
    $('#portfolioAiReport').hidden = true;
    $('#copyPortfolioAiBtn').hidden = true;
    $('#downloadPortfolioAiBtn').hidden = true;
    state.portfolioAiStageIndex = 0;
    updatePortfolioAiStage(0);
    clearInterval(state.portfolioAiStageTimer);
    state.portfolioAiStageTimer = setInterval(() => {
      state.portfolioAiStageIndex = (state.portfolioAiStageIndex + 1) % PORTFOLIO_LOADING_STAGES.length;
      updatePortfolioAiStage(state.portfolioAiStageIndex);
    }, 3200);
  } else {
    clearInterval(state.portfolioAiStageTimer);
    state.portfolioAiStageTimer = null;
    $('#portfolioAiLoading').hidden = true;
  }
}

async function runPortfolioAnalysis(questionOverride) {
  if (state.portfolioAiLoading) return;
  if (!state.portfolio?.trades?.length) {
    toast('请先记录交易，再生成持仓诊断', 'error');
    return;
  }
  const question = String(questionOverride ?? $('#portfolioAiQuestion').value ?? '').trim().slice(0, 200);
  const requestId = ++state.portfolioAiRequest;
  openPortfolioAi();
  setPortfolioAiLoading(true);
  const body = $('.ai-drawer .drawer-body', $('#portfolioAiModal'));
  if (body) body.scrollTop = 0;
  const controller = new AbortController();
  state.portfolioAiController = controller;
  const timeout = setTimeout(() => controller.abort(), 130_000);
  try {
    const [payload] = await Promise.all([
      api('/api/portfolio/analyze', {
        method: 'POST',
        body: JSON.stringify({ question }),
        signal: controller.signal,
      }),
      delay(900),
    ]);
    if (requestId !== state.portfolioAiRequest) return;
    state.portfolioAnalysis = payload;
    state.portfolioAnalysisStale = false;
    saveLastPortfolioAnalysis(payload);
    renderPortfolioAiReport(payload);
    if (payload.meta?.fallback) {
      toast('AI 诊断未成功，已自动使用本地持仓引擎', 'error', 4200);
    } else if (payload.meta?.mode === 'ai') {
      loadAIStatus().catch(() => {});
      toast('AI 持仓诊断已生成', '', 2200);
    }
  } catch (error) {
    if (requestId !== state.portfolioAiRequest) return;
    const message = error.name === 'AbortError' ? '诊断超时，请稍后重试或检查模型服务。' : error.message;
    showPortfolioAiError(message);
    toast(`诊断失败：${message}`, 'error', 4200);
  } finally {
    clearTimeout(timeout);
    if (state.portfolioAiController === controller) state.portfolioAiController = null;
    if (requestId === state.portfolioAiRequest) setPortfolioAiLoading(false);
  }
}

function renderFocusBlock(question, focus) {
  const q = String(question || '').trim();
  const answer = String(focus || '').trim();
  if (!q && !answer) return '';
  return `<section class="focus-card">
    <div class="focus-head"><span>◈</span> 关注点回应</div>
    ${q ? `<div class="focus-question"><span>你的补充关注</span><p>${escapeHtml(q)}</p></div>` : ''}
    ${
      answer
        ? `<div class="focus-answer"><span>针对关注点的回答</span><p>${escapeHtml(answer)}</p></div>`
        : '<div class="focus-answer"><p>本次输出未单列关注点回答，可重新生成或参考下方分析。</p></div>'
    }
  </section>`;
}

function renderPortfolioAiReport(payload) {
  const analysis = payload?.analysis;
  if (!analysis) return;
  const meta = payload.meta || {};
  const context = payload.context || {};
  const stance = ['bullish', 'bearish', 'neutral'].includes(analysis.stance) ? analysis.stance : 'neutral';
  const modeText = analysis.mode === 'ai' ? 'AI 生成' : '本地持仓引擎';
  const modelText = analysis.model || meta.model || '—';
  const isFallback = Boolean(meta.fallback);
  const noKeyLocal = analysis.mode === 'local' && !state.aiStatus?.configured;
  const notice = isFallback
    ? `<div class="fallback-note">${escapeHtml(meta.reason || 'AI 调用失败，已切换本地持仓引擎。')}</div>`
    : noKeyLocal
      ? '<div class="fallback-note">当前未配置 AI 模型，本报告由本地持仓引擎生成。可点击右上角设置接入模型。</div>'
      : '';
  const staleNotice = state.portfolioAnalysisStale
    ? '<div class="fallback-note">该诊断生成后交易记录已变化，以下内容基于当时的持仓，仅供历史参考。建议重新生成诊断。</div>'
    : '';

  const suggestions = (analysis.suggestions || [])
    .map((item) => {
      const action = ACTION_LABELS[item.action] ? item.action : 'hold';
      return `<div class="advice-item action-${action}">
        <div class="advice-top">
          <span class="advice-tag ${action}">${ACTION_LABELS[action]}</span>
          <strong>${escapeHtml(item.title)}</strong>
        </div>
        <p>${escapeHtml(item.detail)}</p>
        <small>触发：${escapeHtml(item.trigger)}</small>
      </div>`;
    })
    .join('');

  const scenarios = (analysis.scenarios || [])
    .map((scenario, index) => {
      const probability = Math.max(0, Math.min(100, Number(scenario.probability) || 0));
      return `<div class="scenario-card ${index === 0 ? 'base' : ''}">
        <div class="scenario-top"><span>${escapeHtml(scenario.name)}</span><b>${probability}%</b></div>
        <div class="probability-bar"><i style="width:${probability}%"></i></div>
        <p>${escapeHtml(scenario.path)}</p>
        <small>触发：${escapeHtml(scenario.trigger)}</small>
      </div>`;
    })
    .join('');

  const supports = (analysis.levels?.support || []).slice(0, 2);
  const resistances = (analysis.levels?.resistance || []).slice(0, 2);
  const levelCells = [
    ...supports.map((value, index) => `<div class="level-cell support"><span>支撑 ${index === 0 ? 'S1' : 'S2'}</span><b>${formatNumber(value)}</b></div>`),
    ...resistances.map((value, index) => `<div class="level-cell resistance"><span>阻力 ${index === 0 ? 'R1' : 'R2'}</span><b>${formatNumber(value)}</b></div>`),
  ].join('');

  const generated = analysis.generatedAt ? formatDateTime(analysis.generatedAt) : formatDateTime(new Date());
  const elapsed = meta.elapsedMs ? `${(meta.elapsedMs / 1000).toFixed(1)}s` : '--';
  const positionText = formatVolume(context.position ?? state.portfolio?.summary?.position ?? 0);
  const focusBlock = renderFocusBlock(payload.question, analysis.focus);

  const report = $('#portfolioAiReport');
  report.innerHTML = `${staleNotice}${notice}
    <div class="report-hero">
      <div class="report-badges">
        <span class="stance-badge ${stance}">${stanceText(stance)}</span>
        <span class="confidence-chip">置信度 ${Math.round(Number(analysis.confidence) || 0)}%</span>
        <span class="mode-chip">${analysis.mode === 'ai' ? 'AI 生成' : '本地引擎'}</span>
      </div>
      <h1>${escapeHtml(analysis.headline || '持仓诊断')}</h1>
      <p class="report-summary">${escapeHtml(analysis.summary || '')}</p>
      <div class="confidence-bar"><i style="width:${Math.max(0, Math.min(100, Number(analysis.confidence) || 0))}%"></i></div>
    </div>
    ${focusBlock}
    <div class="report-two-col">
      <section class="report-block">
        <h3><span>◈</span> 持仓评价</h3>
        <p>${escapeHtml(analysis.positionReview || '暂无评价')}</p>
      </section>
      <section class="report-block">
        <h3><span>◈</span> 走势预测</h3>
        <p>${escapeHtml(analysis.outlook || '暂无预测')}</p>
      </section>
    </div>
    <section class="report-block">
      <h3><span>◈</span> 主要风险</h3>
      <p>${escapeHtml(analysis.risk || '暂无风险分析')}</p>
    </section>
    <section class="report-block">
      <h3><span>◈</span> 操作建议</h3>
      <div class="advice-list">${suggestions || '<p>暂无操作建议</p>'}</div>
    </section>
    <section class="report-block">
      <h3><span>◈</span> 情景推演</h3>
      <div class="scenario-grid">${scenarios}</div>
    </section>
    <section class="report-block">
      <h3><span>◈</span> 关键价位</h3>
      <div class="level-grid">${levelCells || '<div class="level-cell"><span>暂无</span><b>--</b></div>'}</div>
    </section>
    <div class="risk-note">${escapeHtml(analysis.riskNote || '本报告仅供研究参考，不构成投资建议。')}</div>
    <div class="report-meta">
      <span>生成 ${escapeHtml(generated)}</span>
      <span>用时 ${escapeHtml(elapsed)}</span>
      <span>${escapeHtml(modeText)} · ${escapeHtml(modelText)}</span>
      <span>持仓 ${escapeHtml(positionText)}</span>
      <span>交易 ${context.tradeCount ?? state.portfolio?.summary?.tradeCount ?? '--'} 笔</span>
    </div>`;

  $('#portfolioAiLoading').hidden = true;
  $('#portfolioAiEmpty').hidden = true;
  report.hidden = false;
  $('#copyPortfolioAiBtn').hidden = false;
  $('#downloadPortfolioAiBtn').hidden = false;
  const viewLast = $('#viewLastPortfolioAiBtn');
  if (viewLast) viewLast.hidden = false;
  $('#portfolioAiFootMeta').textContent = `${modeText} · 持仓 ${positionText} · 非投资建议`;
}

function portfolioAnalysisMarkdown(payload) {
  const analysis = payload.analysis || {};
  const meta = payload.meta || {};
  const context = payload.context || {};
  return [
    '# 金脉 GoldPulse · AI 持仓诊断',
    '',
    `> 生成时间：${formatDateTime(analysis.generatedAt)}　|　模式：${analysis.mode === 'ai' ? 'AI 生成' : '本地持仓引擎'}　|　持仓：${formatVolume(context.position ?? 0)}`,
    '',
    '## 结论',
    `**${analysis.headline || ''}**`,
    '',
    analysis.summary || '',
    '',
    `- 立场：${stanceText(analysis.stance)}`,
    `- 置信度：${analysis.confidence ?? '--'}%`,
    `- 模型：${analysis.model || meta.model || '--'}`,
    '',
    ...(payload.question || analysis.focus
      ? [
          '## 关注点回应',
          ...(payload.question ? [`**你的补充关注：** ${payload.question}`, ''] : []),
          analysis.focus || '本次输出未单列关注点回答。',
          '',
        ]
      : []),
    '## 持仓评价',
    analysis.positionReview || '',
    '',
    '## 走势预测',
    analysis.outlook || '',
    '',
    '## 主要风险',
    analysis.risk || '',
    '',
    '## 操作建议',
    ...(analysis.suggestions || []).map(
      (item) => `- **${ACTION_LABELS[item.action] || '观察'} · ${item.title}**：${item.detail}（触发：${item.trigger}）`,
    ),
    '',
    '## 情景推演',
    ...(analysis.scenarios || []).map(
      (scenario) => `- **${scenario.name}（${scenario.probability}%）**：${scenario.path}；触发条件：${scenario.trigger}`,
    ),
    '',
    '## 关键价位',
    `- 支撑：${(analysis.levels?.support || []).map((v) => formatNumber(v)).join(' / ') || '--'}`,
    `- 阻力：${(analysis.levels?.resistance || []).map((v) => formatNumber(v)).join(' / ') || '--'}`,
    '',
    '---',
    analysis.riskNote || '本报告仅供研究参考，不构成投资建议。',
    '',
  ].join('\n');
}

async function copyPortfolioAiReport() {
  if (!state.portfolioAnalysis) return;
  const text = portfolioAnalysisMarkdown(state.portfolioAnalysis);
  try {
    await navigator.clipboard.writeText(text);
    toast('持仓诊断已复制');
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    textarea.remove();
    toast('持仓诊断已复制');
  }
}

function downloadPortfolioAiReport() {
  if (!state.portfolioAnalysis) return;
  const text = portfolioAnalysisMarkdown(state.portfolioAnalysis);
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  link.href = url;
  link.download = `goldpulse-position-${stamp}.md`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  toast('持仓诊断已导出');
}

/* ---------------- AI status ---------------- */
async function loadAIStatus() {
  try {
    state.aiStatus = await api('/api/ai/status');
  } catch {
    state.aiStatus = {
      configured: false,
      provider: 'deepseek',
      providerLabel: 'DeepSeek',
      model: 'deepseek-chat',
      baseUrl: 'https://api.deepseek.com/v1',
      source: 'none',
      maskedKey: '',
      needsKey: true,
      note: '模型状态读取失败，当前使用本地研判引擎。',
    };
  }
  applyAIStatus(state.aiStatus);
  return state.aiStatus;
}

function applyAIStatus(status) {
  const configured = Boolean(status?.configured);
  const modeText = configured ? status.providerLabel : '本地引擎';
  const badge = $('#aiModeBadge');
  badge.textContent = modeText;
  badge.className = `ai-mode ${configured ? 'live' : ''}`.trim();
  const modalBadge = $('#aiModalMode');
  modalBadge.textContent = modeText;
  modalBadge.className = `ai-mode ${configured ? 'live' : ''}`.trim();
  $('#aiStatusText').textContent = configured
    ? `${status.providerLabel} · ${status.model}`
    : '未配置模型时自动使用本地引擎';
  const portfolioMode = $('#portfolioAiMode');
  if (portfolioMode) {
    portfolioMode.textContent = modeText;
    portfolioMode.className = `ai-mode ${configured ? 'live' : ''}`.trim();
  }
  const eta = $('#aiEta');
  if (eta) {
    const isPro = /v4-pro/i.test(status.model || '');
    eta.textContent = configured ? (isPro ? '通常 30–90 秒' : '通常 10–40 秒') : '本地引擎 · 即时';
  }
  $('#miniAiModel').textContent = configured ? status.model : '本地量化引擎';
  if (!state.analysis) {
    $('#miniAiState').textContent = configured ? '就绪' : '待命';
    $('#miniAiTime').textContent = configured ? 'AI 已接入' : '本地引擎';
  }
  renderSettingsStatus(status);
}

function renderSettingsStatus(status) {
  if (!status) return;
  const banner = $('#settingsStatus');
  if (!banner) return;
  banner.innerHTML = `<span class="status-dot ${status.configured ? '' : 'warn'}"></span>
    <div>
      <strong>${status.configured ? `已接入 ${escapeHtml(status.providerLabel)} · ${escapeHtml(status.model)}` : '未接入大模型 · 使用本地量化引擎'}</strong>
      <small>${escapeHtml(status.note || '')}${status.source === 'env' ? ' · 密钥来自环境变量' : ''}</small>
    </div>`;
  const keyState = $('#keyState');
  if (keyState) {
    keyState.textContent = status.maskedKey
      ? `已保存 ${status.maskedKey}${status.source === 'env' ? '（环境变量）' : ''}`
      : status.configured
        ? '无需密钥'
        : '未配置';
  }
}

/* ---------------- AI report ---------------- */
function stanceText(stance) {
  if (stance === 'bullish') return '偏多';
  if (stance === 'bearish') return '偏空';
  return '中性';
}

function restoreLastAnalysis() {
  try {
    const raw = localStorage.getItem('goldpulse:lastAnalysis');
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (!saved?.analysis) return;
    state.analysis = saved;
    renderReport(saved, { quiet: true });
  } catch {
    // ignore corrupted local cache
  }
}

function saveLastAnalysis(payload) {
  try {
    localStorage.setItem(
      'goldpulse:lastAnalysis',
      JSON.stringify({
        ...payload,
        savedAt: Date.now(),
      }),
    );
  } catch {
    // localStorage may be unavailable
  }
}

function renderReport(payload, { quiet = false } = {}) {
  const analysis = payload?.analysis;
  if (!analysis) return;
  const meta = payload.meta || {};
  const stance = ['bullish', 'bearish', 'neutral'].includes(analysis.stance) ? analysis.stance : 'neutral';
  const modeText = analysis.mode === 'ai' ? 'AI 生成' : '本地量化引擎';
  const modelText = analysis.model || meta.model || (analysis.mode === 'ai' ? 'AI' : 'local-quant-engine');
  const isFallback = Boolean(meta.fallback);
  const noKeyLocal = analysis.mode === 'local' && !state.aiStatus?.configured;
  const notice = isFallback
    ? `<div class="fallback-note">${escapeHtml(meta.reason || 'AI 调用失败，已切换本地引擎。')}</div>`
    : noKeyLocal
      ? '<div class="fallback-note">当前未配置 AI 模型，本报告由内置量化引擎生成。你可以在右上角「设置」中接入 DeepSeek / OpenAI / Ollama，获得大模型研判。</div>'
      : '';

  const drivers = (analysis.drivers || [])
    .map((driver) => {
      const direction = ['bullish', 'bearish', 'neutral'].includes(driver.direction) ? driver.direction : 'neutral';
      const weight = Math.max(1, Math.min(5, Number(driver.weight) || 3));
      const dots = Array.from({ length: 5 }, (_, index) => (index < weight ? '●' : '<i>●</i>')).join('');
      const refs = Array.isArray(driver.refs) && driver.refs.length
        ? `<div class="driver-refs">参考资讯 ${driver.refs.map((ref) => `[${Number(ref)}]`).join(' ')}</div>`
        : '';
      return `<div class="driver-item">
        <div class="driver-top">
          <span class="impact-tag ${direction}">${direction === 'bullish' ? '利多' : direction === 'bearish' ? '利空' : '中性'}</span>
          <strong>${escapeHtml(driver.title)}</strong>
          <span class="weight-dots" title="影响权重 ${weight}/5">${dots}</span>
        </div>
        <p>${escapeHtml(driver.detail)}</p>
        ${refs}
      </div>`;
    })
    .join('');

  const scenarios = (analysis.scenarios || [])
    .map((scenario, index) => {
      const probability = Math.max(0, Math.min(100, Number(scenario.probability) || 0));
      return `<div class="scenario-card ${index === 0 ? 'base' : ''}">
        <div class="scenario-top"><span>${escapeHtml(scenario.name)}</span><b>${probability}%</b></div>
        <div class="probability-bar"><i style="width:${probability}%"></i></div>
        <p>${escapeHtml(scenario.path)}</p>
        <small>触发：${escapeHtml(scenario.trigger)}</small>
      </div>`;
    })
    .join('');

  const supports = (analysis.levels?.support || []).slice(0, 2);
  const resistances = (analysis.levels?.resistance || []).slice(0, 2);
  const levelCells = [
    ...supports.map((value, index) => `<div class="level-cell support"><span>支撑 ${index === 0 ? 'S1' : 'S2'}</span><b>${formatNumber(value)}</b></div>`),
    ...resistances.map((value, index) => `<div class="level-cell resistance"><span>阻力 ${index === 0 ? 'R1' : 'R2'}</span><b>${formatNumber(value)}</b></div>`),
  ].join('');

  const generated = analysis.generatedAt ? formatDateTime(analysis.generatedAt) : formatDateTime(new Date());
  const elapsed = meta.elapsedMs ? `${(meta.elapsedMs / 1000).toFixed(1)}s` : '--';
  const newsCount = payload.context?.newsCount;
  const focusBlock = renderFocusBlock(payload.question, analysis.focus);

  const report = $('#aiReport');
  report.innerHTML = `${notice}
    <div class="report-hero">
      <div class="report-badges">
        <span class="stance-badge ${stance}">${stanceText(stance)}</span>
        <span class="confidence-chip">置信度 ${Math.round(Number(analysis.confidence) || 0)}%</span>
        <span class="mode-chip">${analysis.mode === 'ai' ? 'AI 生成' : '本地引擎'}</span>
      </div>
      <h1>${escapeHtml(analysis.headline || '金价研判')}</h1>
      <p class="report-summary">${escapeHtml(analysis.summary || '')}</p>
      <div class="confidence-bar"><i style="width:${Math.max(0, Math.min(100, Number(analysis.confidence) || 0))}%"></i></div>
    </div>
    ${focusBlock}
    <div class="report-two-col">
      <section class="report-block">
        <h3><span>◈</span> 地缘传导</h3>
        <p>${escapeHtml(analysis.geopolitics || '暂无分析')}</p>
      </section>
      <section class="report-block">
        <h3><span>◈</span> 技术结构</h3>
        <p>${escapeHtml(analysis.technical || '暂无分析')}</p>
      </section>
    </div>
    <section class="report-block">
      <h3><span>◈</span> 核心驱动</h3>
      <div class="driver-list">${drivers || '<p>暂无驱动因素</p>'}</div>
    </section>
    <section class="report-block">
      <h3><span>◈</span> 情景推演</h3>
      <div class="scenario-grid">${scenarios}</div>
    </section>
    <section class="report-block">
      <h3><span>◈</span> 关键价位</h3>
      <div class="level-grid">${levelCells || '<div class="level-cell"><span>暂无</span><b>--</b></div>'}</div>
    </section>
    <div class="risk-note">${escapeHtml(analysis.riskNote || '本报告仅供研究参考，不构成投资建议。')}</div>
    <div class="report-meta">
      <span>生成 ${escapeHtml(generated)}</span>
      <span>用时 ${escapeHtml(elapsed)}</span>
      <span>${escapeHtml(modeText)} · ${escapeHtml(modelText)}</span>
      ${newsCount !== undefined ? `<span>资讯 ${newsCount} 条</span>` : ''}
      <span>${escapeHtml(itemContext(payload))}</span>
    </div>`;

  $('#aiLoading').hidden = true;
  $('#aiEmpty').hidden = true;
  report.hidden = false;
  $('#copyReportBtn').hidden = false;
  $('#downloadReportBtn').hidden = false;
  $('#aiFootMeta').textContent = `${modeText} · 数据驱动 · 非投资建议`;

  updateTeaser(payload);
  if (!quiet) {
    // report rendering itself is the success signal; a toast is intentionally avoided
  }
}

function itemContext(payload) {
  const context = payload.context || {};
  if (context.price) return `行情基准 ${formatNumber(context.price)} 元/克`;
  return '公开行情与资讯';
}

function updateTeaser(payload) {
  const analysis = payload.analysis;
  if (!analysis) return;
  const time = analysis.generatedAt || payload.savedAt || Date.now();
  $('#aiTeaserText').textContent = `${stanceText(analysis.stance)} · ${analysis.headline || analysis.summary || ''}`;
  $('#aiTeaserTime').textContent = `${relativeTime(time)} · ${analysis.mode === 'ai' ? 'AI' : '本地'}`;
  $('#miniAiState').textContent = analysis.mode === 'ai' ? 'AI 已研判' : '本地已研判';
  $('#miniAiModel').textContent =
    analysis.mode === 'ai' ? analysis.model || 'AI 模型' : '本地量化引擎';
  $('#miniAiTime').textContent = formatTime(time);
  const viewLast = $('#viewLastAiBtn');
  if (viewLast) viewLast.hidden = false;
}

function showAIEmpty() {
  $('#aiLoading').hidden = true;
  $('#aiEmpty').hidden = false;
  $('#aiReport').hidden = true;
  $('#aiReport').innerHTML = '';
  $('#copyReportBtn').hidden = true;
  $('#downloadReportBtn').hidden = true;
  const viewLast = $('#viewLastAiBtn');
  if (viewLast) viewLast.hidden = true;
  $('#aiFootMeta').textContent = '数据驱动 · 非投资建议';
}

function showAIError(message) {
  $('#aiLoading').hidden = true;
  $('#aiEmpty').hidden = true;
  const report = $('#aiReport');
  report.hidden = false;
  report.innerHTML = `<div class="ai-empty">
    <div class="empty-orb">!</div>
    <h3>分析未完成</h3>
    <p>${escapeHtml(message)}</p>
    <button class="primary-btn compact-btn" id="aiRetryBtn" type="button">重新尝试 <span class="arrow">→</span></button>
  </div>`;
  $('#copyReportBtn').hidden = true;
  $('#downloadReportBtn').hidden = true;
  $('#aiFootMeta').textContent = '分析失败 · 请检查网络或模型配置';
  $('#aiRetryBtn')?.addEventListener('click', () => runAnalysis());
}

function setLoading(on) {
  state.aiLoading = on;
  const loading = $('#aiLoading');
  const empty = $('#aiEmpty');
  const report = $('#aiReport');
  $('#analyzeBtn').disabled = on;
  $('#aiRunBtn').disabled = on;
  const emptyRun = $('#aiEmptyRun');
  if (emptyRun) emptyRun.disabled = on;
  if (on) {
    loading.hidden = false;
    empty.hidden = true;
    report.hidden = true;
    $('#copyReportBtn').hidden = true;
    $('#downloadReportBtn').hidden = true;
    state.stageIndex = 0;
    updateLoadingStage(0);
    clearInterval(state.stageTimer);
    state.stageTimer = setInterval(() => {
      state.stageIndex = (state.stageIndex + 1) % LOADING_STAGES.length;
      updateLoadingStage(state.stageIndex);
    }, 3200);
  } else {
    clearInterval(state.stageTimer);
    state.stageTimer = null;
    loading.hidden = true;
  }
}

function updateLoadingStage(index) {
  const [title, sub] = LOADING_STAGES[index];
  $('#aiLoadTitle').textContent = title;
  $('#aiLoadSub').textContent = sub;
  $$('#stageTrack span').forEach((el, i) => {
    el.classList.toggle('active', i <= index);
  });
}

async function runAnalysis(questionOverride) {
  if (state.aiLoading) return;
  const question = String(questionOverride ?? $('#aiQuestion').value ?? '').trim().slice(0, 200);
  const requestId = ++state.aiRequest;
  setLoading(true);
  const body = $('.ai-drawer .drawer-body');
  if (body) body.scrollTop = 0;
  const controller = new AbortController();
  state.aiController = controller;
  const timeout = setTimeout(() => controller.abort(), 130_000);
  try {
    const [payload] = await Promise.all([
      api('/api/analyze', {
        method: 'POST',
        body: JSON.stringify({ question }),
        signal: controller.signal,
      }),
      delay(900),
    ]);
    if (requestId !== state.aiRequest) return;
    state.analysis = payload;
    renderReport(payload);
    saveLastAnalysis(payload);
    if (payload.meta?.fallback) {
      toast('AI 调用未成功，已自动使用本地研判引擎', 'error', 4200);
    } else if (payload.meta?.mode === 'ai') {
      // 页面可能是在配置外部写入之前打开的，成功后同步一次模型状态。
      loadAIStatus().catch(() => {});
      toast('AI 研判已生成', '', 2200);
    }
  } catch (error) {
    if (requestId !== state.aiRequest) return;
    const message = error.name === 'AbortError' ? '分析超时，请稍后重试或检查模型服务。' : error.message;
    showAIError(message);
    toast(`分析失败：${message}`, 'error', 4200);
  } finally {
    clearTimeout(timeout);
    if (state.aiController === controller) state.aiController = null;
    if (requestId === state.aiRequest) setLoading(false);
  }
}

function openAIDrawer({ autoRun = false } = {}) {
  const modal = $('#aiModal');
  modal.classList.add('open');
  modal.setAttribute('aria-hidden', 'false');
  syncBodyLock();
  const body = $('.ai-drawer .drawer-body');
  if (body) body.scrollTop = 0;
  if (!state.aiLoading) {
    if (state.analysis) renderReport(state.analysis, { quiet: true });
    else showAIEmpty();
  }
  if (autoRun && !state.aiLoading) runAnalysis();
}

function closeModal(id) {
  const modal = $(`#${id}`);
  if (!modal) return;
  modal.classList.remove('open');
  modal.setAttribute('aria-hidden', 'true');
  if (id === 'aiModal') {
    state.aiRequest += 1;
    if (state.aiLoading) {
      state.aiController?.abort();
      state.aiController = null;
      setLoading(false);
      if (state.analysis) renderReport(state.analysis, { quiet: true });
      else showAIEmpty();
    }
  }
  if (id === 'portfolioAiModal') {
    state.portfolioAiRequest += 1;
    if (state.portfolioAiLoading) {
      state.portfolioAiController?.abort();
      state.portfolioAiController = null;
      setPortfolioAiLoading(false);
      if (state.portfolioAnalysis) renderPortfolioAiReport(state.portfolioAnalysis);
      else showPortfolioAiEmpty();
    }
  }
  syncBodyLock();
}

function syncBodyLock() {
  document.body.style.overflow = $('.modal-shell.open') ? 'hidden' : '';
}

function buildReportMarkdown(payload) {
  const analysis = payload.analysis || {};
  const meta = payload.meta || {};
  const lines = [
    '# 金脉 GoldPulse · 局势 × 金价研判',
    '',
    `> 生成时间：${formatDateTime(analysis.generatedAt)}　|　模式：${analysis.mode === 'ai' ? 'AI 生成' : '本地量化引擎'}　|　模型：${analysis.model || meta.model || '--'}`,
    '',
    '## 结论',
    `**${analysis.headline || ''}**`,
    '',
    analysis.summary || '',
    '',
    `- 立场：${stanceText(analysis.stance)}`,
    `- 置信度：${analysis.confidence ?? '--'}%`,
    '',
    ...(payload.question || analysis.focus
      ? [
          '## 关注点回应',
          ...(payload.question ? [`**你的补充关注：** ${payload.question}`, ''] : []),
          analysis.focus || '本次输出未单列关注点回答。',
          '',
        ]
      : []),
    '## 地缘传导',
    analysis.geopolitics || '',
    '',
    '## 技术结构',
    analysis.technical || '',
    '',
    '## 核心驱动',
    ...(analysis.drivers || []).map(
      (driver) => `- **${driver.title}**（${stanceText(driver.direction)}，权重 ${driver.weight}/5）：${driver.detail}`,
    ),
    '',
    '## 情景推演',
    ...(analysis.scenarios || []).map(
      (scenario) => `- **${scenario.name}（${scenario.probability}%）**：${scenario.path}；触发条件：${scenario.trigger}`,
    ),
    '',
    '## 关键价位',
    `- 支撑：${(analysis.levels?.support || []).map((v) => formatNumber(v)).join(' / ') || '--'}`,
    `- 阻力：${(analysis.levels?.resistance || []).map((v) => formatNumber(v)).join(' / ') || '--'}`,
    '',
    '---',
    analysis.riskNote || '本报告仅供研究参考，不构成投资建议。',
    '',
  ];
  return lines.join('\n');
}

async function copyReport() {
  if (!state.analysis) return;
  const text = buildReportMarkdown(state.analysis);
  try {
    await navigator.clipboard.writeText(text);
    toast('报告已复制到剪贴板');
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    textarea.remove();
    toast('报告已复制到剪贴板');
  }
}

function downloadReport() {
  if (!state.analysis) return;
  const text = buildReportMarkdown(state.analysis);
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  link.href = url;
  link.download = `goldpulse-ai-${stamp}.md`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  toast('报告已导出为 Markdown');
}

/* ---------------- Settings ---------------- */
async function openSettings() {
  const modal = $('#settingsModal');
  modal.classList.add('open');
  modal.setAttribute('aria-hidden', 'false');
  syncBodyLock();
  $('#settingsHint').textContent = '';
  $('#settingsHint').className = 'settings-hint';
  $('#apiKeyInput').value = '';
  await loadAIStatus();
  const status = state.aiStatus;
  $('#providerSelect').value = status.provider || 'deepseek';
  $('#baseUrlInput').value = status.baseUrl || PROVIDER_DEFAULTS[status.provider || 'deepseek'].baseUrl;
  $('#modelInput').value = status.model || PROVIDER_DEFAULTS[status.provider || 'deepseek'].model;
  renderSettingsStatus(status);
}

function populateProviderDefaults(provider) {
  const defaults = PROVIDER_DEFAULTS[provider] || PROVIDER_DEFAULTS.custom;
  $('#baseUrlInput').value = defaults.baseUrl;
  $('#modelInput').value = defaults.model;
}

function settingsHint(message, type = '') {
  const hint = $('#settingsHint');
  hint.textContent = message;
  hint.className = `settings-hint ${type}`.trim();
}

async function saveSettings({ silent = false } = {}) {
  const provider = $('#providerSelect').value;
  const baseUrl = $('#baseUrlInput').value.trim();
  const model = $('#modelInput').value.trim();
  const apiKey = $('#apiKeyInput').value.trim();
  if (!baseUrl) throw new Error('请填写接口地址');
  if (!model) throw new Error('请填写模型名称');
  const hasExistingKey = Boolean(state.aiStatus?.maskedKey && state.aiStatus?.provider === provider);
  if (['deepseek', 'openai'].includes(provider) && !apiKey && !hasExistingKey) {
    throw new Error('请填写 API Key，或在服务商中选择 Ollama / 自定义接口');
  }

  const body = { provider, baseUrl, model };
  if (apiKey) body.apiKey = apiKey;
  const data = await api('/api/ai/config', { method: 'POST', body: JSON.stringify(body) });
  state.aiStatus = data.status;
  applyAIStatus(data.status);
  $('#apiKeyInput').value = '';
  if (!silent) {
    settingsHint('配置已保存，下一次分析将使用新的模型。', 'success');
    toast('AI 配置已保存');
  }
  return data.status;
}

async function handleSaveSettings() {
  const button = $('#saveSettingsBtn');
  button.disabled = true;
  button.textContent = '保存中...';
  try {
    await saveSettings();
  } catch (error) {
    settingsHint(error.message, 'error');
    toast(`保存失败：${error.message}`, 'error');
  } finally {
    button.disabled = false;
    button.textContent = '保存配置';
  }
}

async function handleTestSettings() {
  const button = $('#testSettingsBtn');
  button.disabled = true;
  button.textContent = '测试中...';
  settingsHint('正在保存当前配置并测试连接...');
  try {
    await saveSettings({ silent: true });
    const result = await api('/api/ai/test', { method: 'POST', body: '{}' });
    settingsHint(`连接成功 · ${result.model} · ${(result.latencyMs / 1000).toFixed(2)}s`, 'success');
    toast(`模型连接成功（${(result.latencyMs / 1000).toFixed(2)}s）`);
  } catch (error) {
    settingsHint(`连接失败：${error.message}`, 'error');
    toast(`连接失败：${error.message}`, 'error', 4200);
  } finally {
    button.disabled = false;
    button.textContent = '测试连接';
  }
}

async function handleClearSettings() {
  if (!window.confirm('确定清除本机保存的 AI 配置？环境变量中的配置不会被删除。')) return;
  try {
    const data = await api('/api/ai/config', { method: 'POST', body: JSON.stringify({ clear: true }) });
    state.aiStatus = data.status;
    applyAIStatus(data.status);
    $('#apiKeyInput').value = '';
    settingsHint('本机配置已清除。', 'success');
    toast('AI 配置已清除');
  } catch (error) {
    settingsHint(`清除失败：${error.message}`, 'error');
  }
}

/* ---------------- Events ---------------- */
function bindEvents() {
  $('#refreshBtn').addEventListener('click', async () => {
    const button = $('#refreshBtn');
    button.classList.add('spinning');
    const results = await Promise.allSettled([
      loadSnapshot({ silent: true }),
      loadHistory(state.range, { silent: true }),
      loadNews(true),
      loadPortfolio({ silent: true }),
    ]);
    button.classList.remove('spinning');
    if (results.every((result) => result.status === 'fulfilled')) toast('数据已刷新', '', 1800);
  });

  $('#settingsBtn').addEventListener('click', openSettings);
  $('#analyzeBtn').addEventListener('click', () => openAIDrawer({ autoRun: true }));
  $('#viewLastAiBtn').addEventListener('click', () => openAIDrawer({ autoRun: false }));
  $('#aiEmptyRun').addEventListener('click', () => runAnalysis());
  $('#aiRunBtn').addEventListener('click', () => runAnalysis());
  $('#aiQuestion').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      runAnalysis();
    }
  });
  $('#copyReportBtn').addEventListener('click', copyReport);
  $('#downloadReportBtn').addEventListener('click', downloadReport);
  $('#refreshNewsBtn').addEventListener('click', () => loadNews(true));

  $('#addTradeBtn').addEventListener('click', () => openTradeModal());
  $('#tradeEmptyAdd').addEventListener('click', () => openTradeModal());
  $('#clearTradesBtn').addEventListener('click', clearTrades);
  $('#portfolioAiBtn').addEventListener('click', () => openPortfolioAi({ autoRun: true }));
  $('#viewLastPortfolioAiBtn').addEventListener('click', () => openPortfolioAi({ autoRun: false }));
  $('#portfolioAiStartBtn').addEventListener('click', () => runPortfolioAnalysis());
  $('#portfolioAiRun').addEventListener('click', () => runPortfolioAnalysis());
  $('#portfolioAiQuestion').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      runPortfolioAnalysis();
    }
  });
  $('#copyPortfolioAiBtn').addEventListener('click', copyPortfolioAiReport);
  $('#downloadPortfolioAiBtn').addEventListener('click', downloadPortfolioAiReport);
  $('#tradeForm').addEventListener('submit', handleTradeSubmit);
  $('#tradePrice').addEventListener('input', updateTradePreview);
  $('#tradeVolume').addEventListener('input', updateTradePreview);
  $('#tradeSideToggle').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-side]');
    if (button) setTradeSide(button.dataset.side);
  });
  $$('.quick-amounts button').forEach((button) => {
    button.addEventListener('click', () => {
      $('#tradeVolume').value = button.dataset.amount || '';
      updateTradePreview();
    });
  });
  $('#tradeRows').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const trade = state.portfolio?.trades?.find((item) => item.id === button.dataset.id);
    if (!trade) return;
    if (button.dataset.action === 'edit') openTradeModal(trade);
    if (button.dataset.action === 'delete') deleteTrade(trade.id);
  });

  $$('#rangeTabs button').forEach((button) => {
    button.addEventListener('click', () => {
      const range = button.dataset.range;
      if (!range || range === state.range) return;
      state.range = range;
      $$('#rangeTabs button').forEach((item) => {
        const active = item === button;
        item.classList.toggle('active', active);
        item.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      loadHistory(range);
    });
  });

  $$('[data-close]').forEach((element) => {
    element.addEventListener('click', () => {
      const modalId = {
        ai: 'aiModal',
        settings: 'settingsModal',
        trade: 'tradeModal',
        portfolioAi: 'portfolioAiModal',
      }[element.dataset.close];
      if (modalId) closeModal(modalId);
    });
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if ($('#portfolioAiModal').classList.contains('open')) closeModal('portfolioAiModal');
    else if ($('#tradeModal').classList.contains('open')) closeModal('tradeModal');
    else if ($('#aiModal').classList.contains('open')) closeModal('aiModal');
    else if ($('#settingsModal').classList.contains('open')) closeModal('settingsModal');
  });

  $('#providerSelect').addEventListener('change', (event) => populateProviderDefaults(event.target.value));
  $('#saveSettingsBtn').addEventListener('click', handleSaveSettings);
  $('#testSettingsBtn').addEventListener('click', handleTestSettings);
  $('#clearSettingsBtn').addEventListener('click', handleClearSettings);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      loadSnapshot({ silent: true }).catch(() => {});
      loadPortfolio({ silent: true });
    }
  });
}

function startPolling() {
  state.timers.push(
    setInterval(() => {
      if (!document.hidden) loadSnapshot({ silent: true }).catch(() => {});
    }, 5000),
    setInterval(() => {
      if (!document.hidden) loadHistory(state.range, { silent: true });
    }, 35_000),
    setInterval(() => {
      if (!document.hidden) loadNews(false);
    }, 120_000),
    setInterval(() => {
      if (!document.hidden) loadPortfolio({ silent: true });
    }, 10_000),
  );
}

async function init() {
  bindEvents();
  tickClock();
  state.timers.push(setInterval(tickClock, 1000));

  // 行情、走势、资讯、台账并行加载；走势不必等待资讯，避免首屏被单一数据源拖慢。
  loadHistory(state.range);
  loadSnapshot({ silent: true }).catch(() => {});
  loadNews();
  loadPortfolio({ silent: true });
  await loadAIStatus();
  restoreLastAnalysis();
  startPolling();
}

document.addEventListener('DOMContentLoaded', init);
