# Folio Workstation v4 · 多券商美股投研与交易终端架构

## 架构概览

本项目是专注于**美股与 ETF（纯正股 + 碎股，零期权、零非美标的）**的个人跨境资产驾驶舱与交易终端 **Folio Workstation v4**，严格遵循 Clean / Hexagonal Architecture。

### 技术栈选型

| 层级 | 技术选型 | 选型理由 |
| :--- | :--- | :--- |
| **后端服务与 CLI** | **Go 1.26** (`net/http` + `shopspring/decimal` + `gorilla/websocket` + `golang.org/x/crypto` + `gopkg.in/yaml.v3`) | 单静态二进制、低内存占用、原生 Goroutine 并发与 WebSocket 流、标准库原生 Ed25519 与 AES-256-GCM |
| **持久化存储** | **SQLite (WAL) via `modernc.org/sqlite`**（纯 Go 零 CGO） | 规范化 **22 张关系表**（Schema v2）、独立读池 + 串行写事务、多券商持仓/流水隔离 |
| **前端 SPA** | **React 19 + TypeScript + Vite 6 + Tailwind CSS v4 + TanStack Query v5 + Lightweight Charts v5** | 5 大高密工作台（驾驶舱 / 持仓组合 / 个股投研 / 账本与分红 / 市场雷达）+ 双抽屉工单 + SSE 实时行情与委托推送 |
| **测试体系** | Go `testing` + `httptest`（后端单元测试与集成契约测试） + Vitest + React Testing Library | 前后端全自动端到端回归 |

### 核心模块与多券商抽象 (`internal/broker`)

1. **`broker.Adapter` & `broker.Registry`**：
   - **`schwab.Client` (`internal/adapters/schwab`)**：Trader API v1（OAuth AES-256-GCM 持久化 + 账户净值与保证金健康快照 + 60 天分段交易流水 `FetchTransactions` + Market Data API quotes/pricehistory/instruments/SPX movers）+ **`schwab.Streamer`**（WSS `LEVELONE_EQUITIES` 与 `ACCT_ACTIVITY` 实时推送）。嘉信官方 Trader API **严格限定整股委托**（`FractionalShares: false, DollarOrders: false`），同时兼容同步持仓中已存在的碎股与 DRIP 流水。
   - **`ibkr.Client` (`internal/adapters/ibkr`)**：Interactive Brokers Client Portal Web API（`/v1/api/portfolio/*`, `/iserver/account/*`），原生支持**美股碎股**（最多 4 位小数）与**按金额下单**（`cashQty`）。
2. **`ledger.Service` (`internal/app/ledger`) & `domain/lots.go`**：
   - 分账户隔离的 **HIFO（最高成本优先，默认）** / FIFO / AVG 税务批次匹配引擎与售前预演 (`PreviewHIFOSell`)；
   - 严格区分**已真实到账股息**与**未来 45 天预计除息**；
   - K 线历史买卖点标记与 `hifo_next_cost` 成本参考线数据源。
3. **`stream.Hub` (`internal/app/stream`) & `/api/v1/stream`**：
   - SSE 广播 `pulse`、WSS `quote_tick`、`order_update`、`sync_complete`；
   - `gzipMiddleware` 显式放行 `/api/v1/stream` 与 `text/event-stream` 防缓冲。
4. **`insights` & `quotes`（已剔除 Sina 与 `/api/v1/unusual`）**：
   - 行情采用 `moomoo REST -> Schwab Market Data API` 容灾链与 `research_cache`；
   - 新增个股深度投研（财报超预期、营收构成、十大机构/Form 4 内幕/ARK、形态与指标回测、十档盘口）及美股专精自选池（自动过滤非美代码）。

### 数据库规范化设计（22 张物理表，Schema v2）

在 v3 原有 18 张表基础上（`accounts`, `instruments`, `account_positions`, `cash_balances`, `cash_ledger`, `quotes`, `fundamentals`, `watchlist_items`, `equity_snapshots`, `trade_orders` 扩展 `broker`/`order_mode`/`cash_amount`, `order_audit_events`, `seen_fills`, `sessions`, `broker_tokens`, `runtime_settings`, `insight_cache`, `trading_calendar_days`, `system_events`），新增：

19. `broker_transactions` — 标准化跨券商买卖成交、股息、出入金与融资利息流水
20. `margin_snapshots` — 分账户权益、购买力、维持保证金、缓冲率与 Margin Call 状态快照
21. `benchmark_bars` — 缓存 `SPY` / `QQQ` 日线与盘中基准 K 线用于 Alpha 归因对照
22. `research_cache` — 个股投研（财报、主力筹码、信号、新闻）按 TTL 持久化缓存
