# GoldPulse · English Documentation

> Real-time Chinese gold market dashboard · trade journal & P&L · AI position review

GoldPulse is a self-hosted web application for monitoring **Au99.99** gold on the Shanghai Gold Exchange, recording personal buy/sell/interest transactions, visualizing P&L, and using AI to review market conditions or the current position.

It has **zero runtime npm dependencies**. ECharts is bundled locally and the server runs on native Node.js.

---

## Features

### Market monitoring

- Au99.99 real-time quote, refreshed every 5 seconds
- Daily change, open / high / low / previous close / turnover
- Intraday, 5-day, 1-month and 3-month charts with volume
- London spot gold, USD/CNY, domestic premium
- US Dollar Index, COMEX silver, WTI crude, S&P 500 futures
- MA5 / MA20 / MA60, RSI, 20-day annualized volatility, ATR, 20-day range position
- Support and resistance levels, trend structure

### News

- Google News Chinese search
- Jin10 real-time flashes
- Automatic tags (geopolitics / Fed / central banks / USD / gold market) and sentiment
- Jin10 fallback when Google News is unavailable

### Trade journal

- Record buy, sell and interest accrual transactions
- Execution time (Beijing time), price, volume
- Automatic position, average cost and cost basis
- Realized P&L, unrealized P&L, total P&L, cumulative return
- Closed-trade win rate, total buys/sells, accrued interest
- Edit, delete and clear records
- Data persists locally across server restarts

### P&L visualization

- Cumulative P&L curve
- Position-size bars
- Daily mark-to-market replay using daily closes
- Last point valued at the current live price
- Key levels and portfolio overview

### AI analysis

- **Market AI review**: combines live quotes, technicals, FX and news to analyze geopolitics vs. gold
- **Portfolio AI diagnosis**: reviews the current position, forecasts the next 2–4 weeks, highlights risks and returns 3–5 conditional suggestions
- Optional focus question: the report shows your question and a dedicated answer at the top
- Copy report or export Markdown
- Falls back to local rule-based engines when no model is configured or the API call fails

---

## Quick start

### Requirements

- Node.js **>= 20** (22/26 recommended)
- Windows, macOS or Linux

### Run

```bash
cd goldpulse
npm start
```

On Windows you can also double-click **`start.bat`**.

Open:

```text
http://127.0.0.1:4173
```

No `npm install` is required.

Development mode:

```bash
npm run dev
```

Custom port:

```bash
PORT=4180 npm start
```

PowerShell:

```powershell
$env:PORT=4180
npm start
```

---

## AI configuration

### Through the UI (recommended)

1. Click the gear icon in the top-right corner.
2. Choose a provider:
   - **DeepSeek**: `https://api.deepseek.com/v1`, default model `deepseek-flash`
   - **OpenAI**: `https://api.openai.com/v1`, e.g. `gpt-4o-mini`
   - **Ollama**: `http://127.0.0.1:11434/v1`
   - **Custom**: any OpenAI-compatible `/chat/completions` endpoint
3. Enter the API key and model name.
4. Save and click “Test connection”.

The key is stored in `data/ai-config.json` on the local machine. The browser only receives a masked value.

### Through `.env`

Copy `.env.example` to `.env`:

```ini
DEEPSEEK_API_KEY=sk-xxxxxxxxxxxxxxxx
AI_MODEL=deepseek-flash
```

Or with Ollama:

```ini
AI_PROVIDER=ollama
AI_BASE_URL=http://127.0.0.1:11434/v1
AI_MODEL=qwen2.5:7b
```

Restart the server after editing `.env`. UI-saved settings take precedence.

### Without an API key

- Market analysis uses the built-in quantitative engine.
- Portfolio diagnosis uses the built-in position engine.
- Reports are clearly labeled as local-engine output.
- Nothing breaks and the page remains usable.

When a key is configured, failed calls (invalid key, rate limit, timeout, etc.) automatically fall back to the local engine with an explanation.

---

## Trade journal and P&L rules

- Single-user local journal; no login.
- Data is stored in `data/trades.json` (ignored by Git).
- Currency: CNY; price: CNY per gram; volume: grams.
- Volume is stored with up to 6 decimal places (0.000001 g).
- For amount-based purchases: grams = amount ÷ execution price; amount = price × grams, rounded to cents.
- **Moving weighted-average cost method**:
  - Buy: increase position and cost basis.
  - Sell: transfer cost at the current average cost.
  - Realized P&L = sell proceeds − cost of sold grams.
  - Unrealized P&L = (current price − average cost) × position.
  - Total P&L = realized + unrealized.
  - Cumulative return = total P&L ÷ cumulative buy amount.
- **Interest accrual**:
  - Records extra grams credited by a bank gold account.
  - Added at zero cost; does not increase cumulative buy amount.
  - Lowers average cost and contributes to unrealized P&L.
  - Can be added, edited or deleted manually.
  - Interest only increases the position; it does not automatically clear it.
- Selling more than the position at that time is rejected.
- Deleting/editing a buy can be rejected if it would make a later sell oversell.
- Fees, slippage and deferral charges are not included.
- Rounding of interest or trade volumes can leave a small residual position; always reconcile with the bank statement.

### AI portfolio diagnosis

Entry: the “Open diagnosis” button above the trade journal.

Sent to the configured model:

- Position, average cost, cost basis, unrealized/realized P&L, return
- Accrued interest
- Recent buy/sell/interest records
- Current market data, technicals and news

Returned:

- Position review
- 2–4 week outlook
- Key risks
- 3–5 actionable suggestions with trigger conditions
- Three scenarios with probabilities
- Key support/resistance levels

If no model is configured, data is not sent externally and the local position engine is used.

> **Privacy:** with an AI provider configured, clicking diagnosis sends the portfolio summary and recent transactions to that provider. Review the provider’s data policy first.

---

## Data sources and refresh rates

| Data | Source | Refresh |
| --- | --- | --- |
| Au99.99 quote | Eastmoney / Shanghai Gold Exchange | 5 s; 3.5 s server cache |
| Intraday / 5-day minute bars | Eastmoney / SGE | 35 s |
| 1-month / 3-month daily bars | Eastmoney / SGE | 35 s; 5 min server cache |
| London gold, silver, crude, S&P futures, USD/CNY | Sina Finance | with snapshot |
| US Dollar Index | Yahoo Finance / ICE | with snapshot |
| Geopolitical / macro news | Google News Chinese + Jin10 | 2 min; 8 min server cache |
| Trade journal | local `data/trades.json` | writes immediately; 10 s valuation refresh |

Resilience:

- Domestic quote falls back to Sina Au(T+D) if Eastmoney is unavailable.
- A single failed macro/international source does not block the snapshot.
- News shows partial results when some sources fail and uses cache when all fail.
- Minute data falls back to locally collected ticks.

> Third-party endpoints may change or rate-limit access. No uptime guarantee is provided.

---

## Project structure

```text
goldpulse/
├─ server.js                 # HTTP server, API, static files, security headers
├─ lib/
│  ├─ market.js              # market data aggregation
│  ├─ indicators.js          # technical indicators
│  ├─ news.js                # news fetching and classification
│  ├─ analysis.js            # market AI
│  ├─ portfolio.js           # journal calculations and P&L series
│  ├─ portfolio-analysis.js  # portfolio AI and local engine
│  ├─ trade-store.js         # journal persistence
│  ├─ env.js                 # .env loader
│  └─ utils.js               # shared utilities
├─ public/
│  ├─ index.html
│  ├─ styles.css
│  ├─ app.js
│  ├─ favicon.svg
│  └─ vendor/echarts.min.js
├─ data/                     # local runtime data (not committed)
├─ .env.example
├─ .gitignore
├─ start.bat
├─ package.json
├─ README.md
├─ README.zh-CN.md
└─ README.en.md
```

---

## API

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/health` | health check |
| GET | `/api/snapshot` | market snapshot |
| GET | `/api/history?range=1d\|5d\|1m\|3m` | chart data |
| GET | `/api/news` | news; `?force=1` to refresh |
| GET | `/api/trades` | journal, portfolio summary, P&L series |
| POST | `/api/trades` | add transaction |
| PUT | `/api/trades/:id` | update transaction |
| DELETE | `/api/trades/:id` | delete transaction |
| DELETE | `/api/trades` | clear journal |
| POST | `/api/portfolio/analyze` | AI portfolio diagnosis |
| GET | `/api/ai/status` | model config status |
| POST | `/api/ai/config` | save/clear model config |
| POST | `/api/ai/test` | test model connection |
| POST | `/api/analyze` | market AI review |

Transaction body:

```json
{
  "side": "buy",
  "executedAt": "2026-11-20T10:00:00+08:00",
  "price": 760,
  "volume": 10
}
```

Interest:

```json
{
  "side": "interest",
  "executedAt": "2026-11-20T12:00:00+08:00",
  "volume": 0.0001
}
```

`side` supports `buy`, `sell` and `interest`.

---

## Security and privacy

- Listens on `127.0.0.1` only by default; no built-in authentication.
- Do not expose this project directly to the public internet.
- For LAN access, set `HOST=0.0.0.0`, but add authentication, HTTPS and access control first.
- `data/trades.json` and `data/ai-config.json` are ignored by `.gitignore`.
- This distribution contains **no personal trade records and no real API key**.

---

## Troubleshooting

### Port already in use

```powershell
$env:PORT=4180
npm start
```

### No news

Google News may be blocked in some networks; Jin10 is used as fallback. Check connectivity and refresh later.

### AI keeps falling back to the local engine

1. Verify the endpoint (usually ends with `/v1`).
2. Verify the model name is enabled for your account.
3. Click “Test connection” for the specific error.

### Quote says “backup source”

Eastmoney is temporarily unavailable and the app switched to Sina Au(T+D).

### Small difference between the journal and the bank

It may come from rounding in volume/interest, fees or bank-specific rules. Reconcile with the bank statement and correct the transaction fields if needed.

---

## Disclaimer

This project is for technical research and data visualization only. It is **not investment advice**. Market data and news come from third-party public endpoints and may be delayed, missing or incorrect. AI-generated content may also be inaccurate. All decisions and consequences are the user’s responsibility.
