# Folio Workstation v4 · 多券商美股投研与交易终端架构

## 1. 架构概览

本项目是专注于**美股与 ETF（纯正股 + 碎股，零期权交易、零非美标的、零新浪行情、零 `/api/v1/unusual`）**的自托管个人跨境资产驾驶舱与风控委托终端 **Folio Workstation v4**，严格遵循 Clean / Hexagonal Architecture（六边形分层架构）。

### 技术栈选型

| 层级 | 技术选型 | 选型理由与职责 |
| :--- | :--- | :--- |
| **后端服务与 CLI** | **Go 1.26** (`net/http` + `shopspring/decimal` + `gorilla/websocket` + `golang.org/x/crypto` + `golang.org/x/sync` + `gopkg.in/yaml.v3`) | 单静态二进制（内嵌 `time/tzdata` 与 `schema.sql`）、极低内存占用、原生并发调度、Ed25519 签名与 AES-256-GCM 令牌加密 |
| **持久化存储** | **SQLite (WAL) via `modernc.org/sqlite`**（纯 Go 零 CGO） | 规范化 **28 张关系表**（Schema v11）、4 路并发只读池 + 串行 `BEGIN IMMEDIATE` 写连接、单事务多券商增量同步、增量真空回收、多券商持仓/流水物理隔离 |
| **前端 SPA & PWA** | **React 19 + TypeScript (Strict) + Vite 6 + Tailwind CSS v4 + TanStack Query v5 + KLineChart v10** | Meridian 私行极简设计系统（4 套表面皮肤：Warm Paper / Porcelain 浅色与 Graphite / Midnight 暗色 + 4 套强调色预设，默认日间浅色）、内联首屏 `/api/v1/bootstrap` 预取（含 `ts` TTL 与错误态透传）、悬停意图预加载与两段式 K 线、5 大可拖拽 12 列网格工作台 + `/lab`、KLineChart v10 交互看盘、移动端高密矩阵与 Portal 抽屉、SSE 实时流、Cache-First SWR Hybrid Service Worker v4.29（Navigation Preload + 剥离缓存 `Link` 预加载头 + `/llms.txt` 与 `/.well-known/` 显式直通 + 私有响应防 Logo 缓存 + 异常模块加载自愈重载）与并行 Brotli/GZip 预压缩 |
| **自动化验证** | Go `vet` + `testing` + `httptest` + Vitest + React Testing Library + `verify-live.ps1` | 后端单元/HTTP 契约测试、前端组件/安全回归测试与本地模拟进程全链路验收 |

---

## 2. 后端核心分层与模块职责

1. **多券商统一抽象与适配层 (`internal/broker`, `internal/adapters/*`)**
   - **`schwab.Client`、`schwab.Streamer` & 通用 CSV 映射 (`csv_mapper.go`)**：对接 Charles Schwab Trader API v1 与 Market Data API（AES-256-GCM 持久化单次 `refresh_token`、Web OAuth 2.0 设置页重授权与保活 `/api/v1/schwab/*`、账户净值与保证金健康快照、60 天分段交易流水、缺失分红代码自动识别补全 `symbol_resolver.go`、行情/K 线/`SPX` 异动广度）及 WSS `LEVELONE_EQUITIES` / `ACCT_ACTIVITY` 实时流；同时兼容嘉信导出 CSV 与**任意美股券商通用 CSV 交互列映射导入**（`/api/v1/import/csv/preview`、`/api/v1/import/template`）。官方交易通道严格限定整股（`FractionalShares: false, DollarOrders: false`），并兼容存量碎股与 DRIP 流水展示。
   - **`ibkr.Client`**：支持 **官方远程 MCP（OAuth 2.1 + 自动续期保活，免本地网关，支持多币种碎股持仓同步与 MCP 整股委托协议）**、**本地 Client Portal Web API Gateway** 与 **IBKR Flex Query (`flex.go`)** 三通道协同；Gateway 模式原生支持**美股碎股**（最高 4 位小数）与**按金额下单**（`cashQty`），Flex Query 支持通过设置页（`/api/v1/ibkr/flex*`）AES-256-GCM 加密绑定、在线连通性测试与一键清除，补全长周期历史成交、股息、预扣税与 HIFO 批次对账。
   - **`moomoo.RestClient`**：基于 Ed25519 签名的官方 OpenAPI REST 客户端，提供美股深度投研（财报超预期、营收拆分、主力筹码/Form 4/ARK、形态信号、十档盘口）与自选分组镜像同步。
   - **`sec.Client` (`internal/adapters/sec/edgar.go`, `nport.go`)**：零 Key 对接美国证监会 SEC EDGAR 官方接口，按 6 小时缓存拉取美股 `10-K`/`10-Q`/`8-K`/`Form 4` 原始公告并流式解析 **Form NPORT-P** 全量 ETF 底层持仓穿透（含 SEC 注册基金目录自动纠正券商误标 ETF、衍生品策略基金归类、串行时间槽限速与 `singleflight` 去重）。
2. **领域核心 (`internal/domain`)**
   - **税务批次引擎 (`lots.go`)**：分账户隔离的 **HIFO（最高成本优先，默认）** / FIFO / AVG 批次计算与售前扣减预演 (`PreviewHIFOSell`)。
   - **净值归因与实验室 (`analytics.go`, `lab.go`, `xray.go`, `search.go`)**：`TWR` 时间加权收益率、`MWR (XIRR)` 资金加权收益率、`Sharpe` / `Sortino` 风险调整收益指标、`SPY`/`QQQ` Alpha 对比、ETF X-Ray 底层穿透、**ETF 费率汇总与低费替代建议 (`XRayFeeSummary`)**、**0–100 组合健康度体检 (`PortfolioHealthCheck`)**、HIFO 税损收割与 IRS §1091 30 天洗售（Wash Sale）扫描、总资产口径跨券商目标权重再平衡、历史危机压测与蒙特卡洛模拟、Black-Scholes 期权覆盖收益/希腊字母测算、中英/拼音/容错模糊检索。
3. **应用服务编排 (`internal/app/*`)**
   - **`quotes` + `Coalescer` + `stream.Hub`**：`moomoo -> schwab` 行情容灾链；大盘脉冲条支持 `$SPX` / `.NDX`（Schwab `$NDX` + moomoo `US..NDX` 补充）/ `$VIX`；WSS 高频 Tick 经 3 秒 `Coalescer` 合并批量落库并失效内存快照；SSE 网关按 Owner / Demo 角色隔离广播 `pulse`、`quote_tick`、`order_update`、`alert_triggered`、`sync_complete`，并与前端 `KlineChart` 联动实现零重渲染实时 K 线增量更新。
   - **`insights` & `analytics`**：面向持仓与非持仓标的的统一投研与归因服务，提供按时段自适应 TTL 的实时报价缓存与批量补全、自动淘汰过期快照价、基于 `kline_daily_cache` 的增量日线缓存与跨数据源双时间戳去重归一化（`domain/kline.go`）、moomoo 夜盘分时融合、NYSE 半日市与夜盘区间处理、非持仓标的按需拉取分红/拆合股/ETF 十大重仓与基础资料回退、Schwab 百万美元口径市值归一化、搜索结果实时报价补全，以及 `1D`（滚动 24h / 10m）/ `1W`（1h）休市平线连续延展与活跃交易时段基准对齐。
   - **`trading`**：五模式（`mock` / `disabled` / `unavailable` / `dry_run` / `live`）多层风控现货交易，含 64 位大整数订单/流水 ID 精确保真、单笔金额上限、分账户防做空、购买力核验、180s 单次预检令牌与 600s 参数指纹幂等锁。
   - **`alerts` & `metrics`**：后台周期巡检价格/涨跌/回撤/保证金缓冲阈值，支持站内与抗 SSRF 的 AES-256-GCM 加密 Webhook 告警推送，以及 Prometheus 文本/JSON 双格式遥测指标。
4. **HTTP 网关、安全边界与传输层 (`internal/httpapi`, `internal/security`, `internal/netx`)**
   - **外到内安全中间件链**：`Recovery -> Metrics -> SecurityHeaders (CSP/HSTS/COOP/CORP/X-Frame/X-Robots-Tag) -> CORS -> Pooled GZip (SSE & 图片显式旁路) -> CacheHeaders -> CSRF Origin -> IdentityResolver -> DemoRateLimit`（支持受信任代理后的 Cloudflare `CF-Connecting-IP` 校验以防源站直连伪造 IP）。
   - **静态资源、加速缓存、认证与安全端点**：内置 **RFC 6238 TOTP 双因素认证**（`internal/security/totp.go`、`/api/v1/auth/mfa/*`、防重放步长与 8 枚一次性恢复码）；提供 `GET /api/v1/bootstrap` 首屏聚合端点（单 RTT 并行组装 `session`/`state`/`workspace_layout`/`equity_curve`）与 `resp_cache.go` 服务端短 TTL 响应缓存；SPA 入口支持强/弱 `ETag` 304 协商缓存与 HTTP `Link` preload/modulepreload 预加载头；提供 `/.well-known/security.txt`、`/robots.txt` 与全局 `X-Robots-Tag: noindex, nofollow` 防索引；缺失静态资源（`/assets/*` 及常见静态后缀）严格返回 `404` + `Cache-Control: no-store`（绝不回退为 `200` SPA HTML）；`/static/download/` 对 `latest.json` 与 `folio-latest.apk` 强制 `no-cache, no-store, must-revalidate` 绕过 CDN 缓存。
   - **同源股票 Logo 代理 (`/api/v1/logo/{symbol}`)**：`singleflight` 并发去重 + 本地 `data/logos/` 30 天磁盘缓存 + ETag 协商缓存，并对上游纯白透明单色 PNG 自动重着色以保障浅色底板清晰可见。
   - **只读远程 MCP 与 AI 开放接口 (`POST /mcp`, `/api/ai/v1/*`, `/llms.txt`)**：遵循 MCP Streamable HTTP (`2025-03-26`) JSON-RPC 2.0 规范（`serverInfo` `4.2.0`），并提供同源只读 AI REST API（`/api/ai/v1/snapshot`、`summary`、`holdings`、`briefing`、`xray`、`research/{symbol}`、`tax-lots`、`dividends`）与零 PII 公开自发现文档（`/llms.txt`、`/api/ai/v1/openapi.json`、`/api/ai/v1/catalog`）；统一使用常量时间比对静态 `config.yaml` Token 或数据库可吊销只读密钥（`ai_tokens` 表）鉴权并独立限流，支持工作台 `/ai` 页面密钥全生命周期管理、在线 Playground 调试与一键 Markdown 快照导出。

---

## 3. 前端工作台与语义视觉规范 (`web/src`)

- **路由与懒加载分包**：`/` 自动导向 `/cockpit`，包含 `/cockpit`（驾驶舱）、`/portfolio`（持仓组合）、`/research/:symbol`（个股/ETF 投研）、`/ledger`（HIFO 账本与分红）、`/radar`（市场雷达）、`/lab`（策略与风控实验室）、`/ai`（AI 开放接口与 MCP）、`/settings`（系统设置）与 `/login`，页面级与重型抽屉/弹窗全部按需 `React.lazy` 切分，`klinecharts` 独立拆包为 `charts` chunk。
- **语义色彩严格解耦与反闪屏主题同步**：通过 `web/index.html` 中经过 CSP SHA-256 哈希校验的内联脚本与 `PreferencesContext` 同步 `data-theme`、`meta[name="theme-color"]` 与 Android 壳 `FolioApp.setSystemBars`（首次访问默认日间浅色主题，手动切换后持久化），同时在首屏即刻发起 `/api/v1/bootstrap` 预取；行情涨跌方向色（`--market-up` / `--market-down`，支持绿涨红跌与红涨绿跌切换）与系统状态色（`--status-success` / `--status-danger` / `--status-warning` / `--status-info`）完全独立，切换涨跌配色绝不污染系统健康与风控语义。
- **桌面与移动双态体验**：桌面端支持侧栏宽度拖拽、顶栏日夜主题切换、`CommandPalette` 终端快捷命令语法与 12 列网格组件自由编排（云端持久化至 `user_workspace_layouts`）；移动端仅驾驶舱保留顶栏（其余页面隐藏顶栏并保留 `safe-top` 护垫），提供精简流式驾驶舱、首列冻结 + 横滑自定义列序持仓矩阵、KLineChart v10 移动端抗抖动缩放、挂载至 `document.body` 的 `QuickPeekDrawer` 半屏速览与投研底栏快捷下单条。

---

## 4. 数据库规范化设计（28 张物理表，Schema v10）

SQLite 采用 WAL 模式，分离 4 路只读连接池（`query_only=ON`）与单路串行写连接（`BEGIN IMMEDIATE`），当前 `PRAGMA user_version = 10`，共 **28 张物理表**：

- **v1 核心账本、行情与安全基线（1–18）**：
  `accounts`、`instruments`、`account_positions`、`cash_balances`、`cash_ledger`、`quotes`、`fundamentals`、`watchlist_items`、`equity_snapshots`、`trade_orders`、`order_audit_events`、`seen_fills`、`sessions`、`broker_tokens`、`runtime_settings`、`insight_cache`、`trading_calendar_days`、`system_events`
- **v2 多券商流水、保证金与深度投研扩展（19–22）**：
  19. `broker_transactions` — 标准化跨券商买卖成交、股息、出入金与融资利息流水
  20. `margin_snapshots` — 分账户权益、购买力、维持保证金、缓冲率与 Margin Call 状态快照
  21. `benchmark_bars` — 缓存 `SPY` / `QQQ` 日线与盘中基准 K 线用于 Alpha 归因对照
  22. `research_cache` — 个股投研（财报、主力筹码、技术信号、舆情快讯）按 TTL 持久化缓存
- **v3 云端工作台布局与多通道实时告警扩展（23–25）**：
  23. `user_workspace_layouts` — 管理员自定义工作台网格布局、预设与组件配置云端同步存储
  24. `alert_rules` — 价格、日内涨跌幅、组合回撤、保证金安全垫等多通道告警规则与冷却配置
  25. `alert_events` — 告警触发历史、推送状态与投递错误审计记录
- **v4 双因素认证安全扩展（26）**：
  26. `auth_mfa` — 管理员 TOTP MFA 密钥（AES-256-GCM 加密）、8 枚一次性恢复码哈希与防重放步长
- **v5 持久化日线缓存扩展（27）**：
  27. `kline_daily_cache` — 个股与 ETF 历史日线持久化缓存，支持增量拉取、拆合股全量替换与离线回退
- **v6 只读 AI 访问密钥扩展（28）**：
  28. `ai_tokens` — 可吊销、可配置过期时间的只读 AI / MCP 访问密钥（仅存储 SHA-256 哈希与前缀 `flk_ro_`），用于外部 AI 助手安全接入
- **v7 日线缓存双时间戳去重迁移**：
  - 一次性清洗 `kline_daily_cache` 中因 Schwab EST/CST 跨时区时间戳产生的同日重复 K 线行，配合写入侧按交易日去重归一化保证日/周/月/季/年 K 线连续唯一
- **v8 交易幂等唯一索引与查询索引加固**：
  - 将 `idx_trade_orders_idem` 升级为部分唯一索引（`WHERE idempotency_key <> ''`）配合实盘 write-ahead `PENDING_SUBMIT` 意图行防双单；新增 `broker_transactions(symbol, tx_time DESC)`、`(tx_time DESC)` 与 `benchmark_bars(granularity, ts)` 索引；将 `migrateScientificBrokerIDs` 纳入版本门控避免每次启动全表扫描
- **v9–v10 索引精简、增量回收与高频查询加速**：
  - 清理 5 个冗余二级索引（`idx_watchlist_group`、`idx_sessions_token_hash`、`idx_system_events_id`、`idx_alert_events_created`、`idx_kline_daily_cache_sym_ts`）以降低 WAL 写放大；新增 `idx_quotes_as_of` 与 `idx_broker_tx_acct_label` 索引，并对存量库一次性启用 `PRAGMA auto_vacuum = INCREMENTAL` + `VACUUM`，配合周期 housekeeping 回收空闲页与 `PRAGMA optimize`
