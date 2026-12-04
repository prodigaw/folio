# Folio Workstation v4 · 多券商美股投研与交易终端

面向跨境美股投资者的自托管个人资产驾驶舱、深度个股投研、ETF 穿透分析、策略风控实验室与多层风控现货委托终端。

> **核心定位与架构不变量**
> - **纯美股正股 + 碎股**：聚焦美股与美股 ETF，零期权行情/委托、零非美标的、零新浪行情、零 `/api/v1/unusual`（`/lab` 仅保留纯离线 Black-Scholes 备兑期权覆盖测算）。
> - **单二进制轻量化自托管**：Go 1.26 单体服务 + 内嵌时区与 SQLite WAL（28 张关系表），零 CGO、零外部数据库/缓存依赖。
> - **语义色彩严格解耦**：行情涨跌色（`--market-up` / `--market-down`，支持红涨绿跌与绿涨红跌切换）与系统状态色（`--status-success` / `--status-danger` / `--status-warning` / `--status-info`）完全隔离。

---

## 目录

- [技术栈与架构概览](#技术栈与架构概览)
- [核心功能与工作台视图](#核心功能与工作台视图)
- [快速开始](#快速开始)
- [券商接入与配置说明](#券商接入与配置说明)
- [只读远程 MCP 与 AI 开放接口](#只读远程-mcp-与-ai-开放接口)
- [CLI 命令速查](#cli-命令速查)
- [测试、验收与部署](#测试验收与部署)
- [目录结构与工程文档](#目录结构与工程文档)

---

## 技术栈与架构概览

| 层级 | 技术选型 | 核心职责 |
| :--- | :--- | :--- |
| **后端服务与 CLI** | **Go 1.26** (`net/http`, `shopspring/decimal`, `gorilla/websocket`, `golang.org/x/crypto`, `golang.org/x/sync`, `gopkg.in/yaml.v3`) | 单静态二进制（内嵌 `time/tzdata` 与 SQLite Schema）、多券商同步调度、风控委托、SSE 广播、只读 MCP 端点 |
| **持久化存储** | **SQLite (WAL) via `modernc.org/sqlite`** | 28 张规范化物理表（Schema v7）、4 路只读连接池 + 串行 `BEGIN IMMEDIATE` 写连接、券商/账户物理隔离 |
| **前端 SPA & PWA** | **React 19 + TypeScript (Strict) + Vite 6 + Tailwind CSS v4 + TanStack Query v5 + KLineChart v10** | Nova Bento 日夜双主题工作台（默认浅色）、内联 `/api/v1/bootstrap` 预取、ETag 304 与 Brotli/GZip 预压缩、12 列可拖拽网格与 Network-First Hybrid SW v4.15 |
| **安全与鉴权** | Argon2id / AES-256-GCM / RFC 6238 TOTP MFA / SSRF 防护 / Origin CSRF / 分级限流 | 单用户强认证、密钥加密落盘、可吊销会话表、防源站 IP 伪造与匿名只读演示模式 |

```mermaid
flowchart LR
  subgraph Brokers["外部券商与行情源"]
    S["Charles Schwab<br/>Trader API v1 / WSS / CSV"]
    I["Interactive Brokers<br/>Remote MCP OAuth 2.1 / Gateway"]
    M["moomoo / Futu<br/>OpenAPI REST (Ed25519)"]
  end

  subgraph Core["Go 核心引擎 (folio)"]
    AD["Adapters & Unified Registry"]
    QT["Quotes Coalescer (3s) & Insights"]
    LD["HIFO / FIFO / AVG Ledger & Lab"]
    TR["Guarded Trading Engine"]
    DB[("SQLite WAL<br/>28 Tables · Schema v7")]
    API["HTTP API · SSE · Logo Proxy · /mcp · /api/ai/v1/*"]
  end

  subgraph Clients["客户端与 AI 助手"]
    WEB["React 19 SPA / Mobile PWA"]
    AI["外部 AI 助手 (Read-Only MCP & REST)"]
  end

  S & I & M --> AD
  AD --> QT & LD & TR
  QT & LD & TR <--> DB
  DB --> API
  API <--> WEB
  API <--> AI
```

---

## 核心功能与工作台视图

### 1. 多券商统一账本与保证金快照
- **Charles Schwab & 通用 CSV 导入**：原生对接 Trader API v1 & Market Data API（AES-256-GCM 加密持久化单次 `refresh_token`、Web OAuth 2.0 设置页重授权与保活、64 位大整数订单/流水 ID 精确保真、60 天分段交易流水同步、缺失分红代码自动识别补全、保证金健康快照）与 WSS `LEVELONE_EQUITIES` / `ACCT_ACTIVITY` 实时推送；同时支持嘉信导出 CSV 与**任意美股券商通用 CSV 交互列映射导入**（自动表头探测 + 预览校验 + 标准模板下载）。
- **Interactive Brokers (IBKR)**：支持 **官方远程 MCP（OAuth 2.1 + 自动续期保活，免本地网关）**、**本地 Client Portal Web API Gateway** 与 **IBKR Flex Query 历史账单（支持 Web 设置页 AES-256-GCM 加密绑定、在线连通性测试与一键清除）** 三通道协同；支持多币种过滤（默认 `USD`）、碎股持仓同步、按金额下单（`cashQty`）及全量历史成交/股息/预扣税/拆股回补。
- **moomoo OpenAPI REST & SEC EDGAR**：采用 Ed25519 签名接入美股深度投研数据（财报超预期、营收拆分、主力筹码/Form 4/ARK、形态信号、十档盘口）与自选股分组镜像同步，并零 Key 直连美国证监会 **SEC EDGAR** 官方接口展示 10-K / 10-Q / 8-K / Form 4 原始公告。

### 2. HIFO 税务批次与分红现金流
- 默认采用 **HIFO（最高成本优先）** 税务批次匹配引擎，支持与 **FIFO / AVG** 实时切换对照，并在卖出预检时展示拟扣减批次与预计已实现盈亏。
- 严格区分**已真实到账股息**与**未来 45 天预计除息**。

### 3. 实时行情链路、净值归因与非持仓投研
- 行情采用 `moomoo OpenAPI REST -> Schwab Market Data API` 容灾链，配合 3 秒异步批量写库合并器（`Coalescer`）与 `/api/v1/stream` SSE 推送（`pulse`、`quote_tick`、`order_update`、`alert_triggered`、`sync_complete`）。
- 非持仓个股与 ETF 支持按需实时行情与基本面补全（按交易时段自适应 TTL、自动替换过期快照价、自动识别 ETF 并加载十大重仓、搜索即时附带实时报价与涨跌幅）。
- 多粒度净值曲线（1D 保持滚动 24 小时 10 分钟分辨率、1W 采用 1 小时聚合，含休市平线连续延展与 `<80%` 报价覆盖率防毛刺护盾），支持 `TWR` / `MWR (XIRR)` / `Sharpe` / `Sortino` 风险调整收益指标、活跃交易时段 `SPY` / `QQQ` 基准对齐、Alpha 对照与 `1D / 1W / 1M / 6M / YTD` 区间归因。

### 4. 按券商粒度约束的多层风控委托
- 默认关闭交易（`trading.enabled: false`），支持 `mock` / `disabled` / `unavailable` / `dry_run` / `live` 五种运行模式。
- **Schwab** 严格校验整股数量约束；**IBKR Gateway** 支持 `0.0001+` 碎股与按金额（`cashQty`）下单；**IBKR MCP** 支持整股委托协议。
- 内置单笔金额上限（默认 `$25,000`）、分账户防做空、购买力核验、180s 单次预检令牌与 600s 参数指纹幂等锁，以及 `PUT / DELETE` 改撤单。

### 5. 工作台页面路由一览

| 路由 | 模块 | 核心能力 |
| :--- | :--- | :--- |
| `/cockpit` | **资产驾驶舱** | 总净值与分券商汇总、大盘脉冲条（`$SPX` / `.NDX` / `$VIX`）、净值曲线与基准对比、12 列可拖拽自定义看板 |
| `/portfolio` | **持仓组合矩阵** | 持仓分布热力图、高密多维持仓矩阵（移动端首列冻结 + 横滑自定义列序）、ETF X-Ray 行业与底层穿透、**0–100 组合健康度体检**与 **ETF 费率透视/低费替代建议** |
| `/research/:symbol` | **个股与 ETF 投研** | KLineChart v10（分时/1m/5m/15m/30m/60m/日/周/月/季/年、SQLite 日线增量缓存、moomoo 夜盘融合与盘前盘后默认分时、SSE 实时 Tick 推演、分周期缩放自动记忆、ATR/VWAP、均价/HIFO 成本线、目标价、成交锚点与画线）、财报/筹码/十档盘口/新闻与 SEC EDGAR 公告（10-K/10-Q/8-K/Form 4） |
| `/ledger` | **账本与分红** | 标准化跨券商成交/股息/出入金/融资利息流水、HIFO/FIFO/AVG 税务批次明细、分红现金流日历 |
| `/radar` | **市场雷达** | 中英/拼音容错搜索、美股自选与异动榜、财报与宏观事件日历 |
| `/lab` | **策略与风控实验室** | HIFO 税损收割与 IRS §1091 30 天洗售扫描、总资产口径跨券商再平衡、危机压测与蒙特卡洛扇形模拟、多通道告警规则、诊断简报、离线 Black-Scholes 备兑测算 |
| `/ai` | **AI 开放接口与 MCP** | 可吊销只读 AI 访问密钥管理（`flk_ro_`）、Claude / Cursor / ChatGPT / cURL 接入指南、`/llms.txt` 与 OpenAPI 文档、在线 Playground 与一键复制 Markdown 组合快照 |
| `/settings` | **系统设置** | Schwab & IBKR 双券商 Web OAuth 授权与保活、**IBKR Flex Query 网页端加密绑定与测试**、通用多券商 CSV 交互列映射导入与导出、TOTP 双因素认证绑定、行涨跌色/主题偏好与系统遥测 |
| `/login` | **身份认证** | 管理员口令登录 + TOTP 验证码/恢复码二次验证 |

### 6. 安全边界与访客演示模式
- **认证与会话**：Argon2id 口令哈希（兼容 PBKDF2-SHA256 与旧 SHA-256）、RFC 6238 TOTP MFA（AES-256-GCM 加密密钥、防重放步长与 8 枚一次性恢复码）、服务端可吊销 `sessions` 表、`HttpOnly; SameSite=Lax` Cookie 与 Origin CSRF 校验。
- **Web 防护**：CSP / HSTS / COOP / CORP / `X-Robots-Tag: noindex, nofollow`、`/robots.txt`、`/.well-known/security.txt`、缺失静态资源严格 `404 no-store`、抗 DNS 重绑定 SSRF 防护与受信任代理下的源 IP 分级限流。
- **演示模式**：开启鉴权且 `web.public_demo: true` 时，无凭据访客自动进入双券商同构只读演示模式；过期或无效凭据严格返回 `401` 不降级。

---

## 快速开始

### 环境要求
- **Go**: `1.26+`
- **Node.js & npm**: `Node.js 20+` / `npm 10+`（构建前端 `web/dist`）

### 方式 A：3 分钟零配置沙盒体验（推荐）

无需配置任何券商账号或 API 密钥，即可启动双券商模拟沙盒（数据隔离写入 `data/mock/`）：

```powershell
# Windows（一键校验并构建前端与 folio.exe）
.\scripts\build.ps1

# 启动零配置双券商模拟沙盒（默认监听 http://127.0.0.1:8787）
.\folio.exe serve --mock
```

Linux / macOS 下可直接手动构建后运行：

```bash
cd web && npm ci && npm run build && cd ..
go build -trimpath -o folio ./cmd/folio
./folio serve --mock
```

浏览器访问 `http://127.0.0.1:8787` 即可体验完整驾驶舱、K 线投研、HIFO 账本、策略实验室与模拟下单流程。

### 方式 B：前后端联动开发模式

1. 终端 1 启动 Go 后端（可使用 `--mock` 或真实 `--config config.yaml`）：
   ```bash
   go run ./cmd/folio serve --mock
   ```
2. 终端 2 启动 Vite 前端开发服务器（默认端口 `5173`，自动将 `/api`、`/static` 代理至 `http://127.0.0.1:8787`）：
   ```bash
   cd web
   npm install
   npm run dev
   ```
3. 访问 `http://127.0.0.1:5173`。

---

## 券商接入与配置说明

复制模板生成本地配置文件（`config.yaml` 已被 `.gitignore` 忽略，**严禁提交至 Git**）：

```bash
cp config.example.yaml config.yaml
```

完整配置字段及说明见 [config.example.yaml](config.example.yaml)，关键模块如下：

1. **Web 管理员口令（公网部署必配）**
   ```bash
   ./folio hash-password "你的强密码"
   ```
   将输出写入 `config.yaml` 的 `web.auth_user` 与 `web.auth_password_hash`；首次登录后可在 `/settings` 绑定 TOTP 双因素认证（MFA）。
2. **Charles Schwab**
   - CSV 模式：`schwab.mode: csv`，通过 CLI `import-csv` 或设置页上传嘉信持仓 CSV。
   - API 模式：`schwab.mode: api`，配置 `client_id` / `client_secret` / `redirect_uri` 后执行 `./folio auth --config config.yaml --broker schwab` 完成 OAuth 授权。
3. **Interactive Brokers (IBKR)**
   - **远程 MCP 模式（推荐，免本地网关）**：`ibkr.enabled: true`、`ibkr.mode: mcp`，可通过 Web 设置页或 `./folio auth --config config.yaml --broker ibkr` 完成 OAuth 2.1 授权并自动续期保活。
   - **本地 Gateway 模式**：`ibkr.mode: gateway`，连接本地 Client Portal Gateway（默认 `https://127.0.0.1:5000/v1/api`），支持美股碎股及按金额下单（`fractional_enabled: true`）。
4. **moomoo OpenAPI REST**
   - 配置 `moomoo.enabled: true`、`appkey_id`、`appkey_pem` 及 `group` 自选分组名称。
5. **交易风控开关**
   - `trading.enabled` 与 `trading.dry_run`、`trading.max_order_notional` **仅允许通过服务器 `config.yaml` 或环境变量控制，不可通过 Web UI 修改**，防止未授权放开实盘权限。

### 常用环境变量覆盖

所有敏感配置均支持环境变量覆盖（优先级高于 `config.yaml`）：

| 分组 | 支持的环境变量 |
| :--- | :--- |
| **基础运行** | `APP_HOST`、`APP_PORT`、`APP_DATA_DIR`、`APP_DISPLAY_TIMEZONE`、`APP_PUBLIC_URL`、`APP_SECURITY_CONTACT`、`LEDGER_COST_BASIS_METHOD` |
| **Schwab** | `SCHWAB_MODE`、`SCHWAB_CLIENT_ID`、`SCHWAB_CLIENT_SECRET`、`SCHWAB_REDIRECT_URI`、`SCHWAB_PROXY` |
| **IBKR** | `IBKR_ENABLED`、`IBKR_MODE`、`IBKR_BASE_URL`、`IBKR_MCP_URL`、`IBKR_OAUTH_REDIRECT_URI`、`IBKR_OAUTH_SCOPE`、`IBKR_KEEPALIVE_SECONDS`、`IBKR_ACCOUNT_IDS`、`IBKR_VERIFY_SSL`、`IBKR_FRACTIONAL_ENABLED`、`IBKR_AUTO_CONFIRM_WARNINGS`、`IBKR_FLEX_TOKEN`、`IBKR_FLEX_QUERY_ID` |
| **moomoo** | `MOOMOO_ENABLED`、`MOOMOO_APPKEY_ID`、`MOOMOO_APPKEY_PEM`、`MOOMOO_GROUP` |
| **交易与安全** | `TRADING_ENABLED`、`TRADING_DRY_RUN`、`TRADING_MAX_ORDER_NOTIONAL`、`WEB_AUTH_USER`、`WEB_AUTH_PASSWORD_HASH`、`WEB_AUTH_TTL_DAYS`、`WEB_STATIC_DIST_DIR`、`MCP_ENABLED`、`MCP_READONLY_TOKEN` |

---

## 只读远程 MCP 与 AI 开放接口

Folio 内置遵循 **MCP Streamable HTTP (`2025-03-26`) JSON-RPC 2.0** 规范的只读服务端点（`POST /mcp`）以及同源只读 **AI REST API（`/api/ai/v1/*`）**，供 Claude / Cursor / ChatGPT / 自定义 Agent 安全读取实时组合与投研摘要：

- **开启与密钥管理**：支持在工作台 `/ai` 页面创建可设过期时间、随时吊销的数据库只读密钥（`flk_ro_*`，SHA-256 哈希落盘至 `ai_tokens` 表），同时兼容 `config.yaml`（`mcp.enabled: true` + `mcp.readonly_token`）或环境变量（`MCP_ENABLED` / `MCP_READONLY_TOKEN`）静态密钥；全部使用常量时间比对 `Authorization: Bearer <token>` 鉴权并独立限流，严格与交易及写操作隔离。
- **零 PII 公开自发现文档**：`GET /llms.txt`、`GET /api/ai/v1/openapi.json`、`GET /api/ai/v1/catalog`。
- **同构只读端点（8 项 MCP 工具 / 8 个 `/api/ai/v1/*` REST 端点，`serverInfo` `4.2.0`）**：
  - `get_full_portfolio_snapshot`（`GET /api/ai/v1/snapshot`）：单次调用返回**全量不截断**组合快照（全部美股与 ETF 持仓、分券商批次/基本面/ETF 费率/可选 HIFO 税务批次、现金与保证金账户、0–100 健康度体检、ETF 费率汇总、X-Ray 穿透敞口与 TWR/MWR/Sharpe 绩效归因）
  - `get_today_asset_summary`（`GET /api/ai/v1/summary`）：今日实时总资产、现金、市值、当日盈亏、未实现盈亏、美股交易时段、健康评分、ETF 费率估算、分账户汇总及完整紧凑持仓列表
  - `get_holdings`（`GET /api/ai/v1/holdings`）：当前全部美股与 ETF 持仓明细（含碎股、权重、成本、浮盈亏、基本面、ETF 费率、分券商分布与可选 HIFO 批次，支持按 `symbol` / `broker` / `sort_by` / `limit` 过滤）
  - `get_daily_briefing`（`GET /api/ai/v1/briefing`）：今日组合结构化诊断简报与风险提示
  - `get_portfolio_xray`（`GET /api/ai/v1/xray`）：GICS 行业分布、ETF 底层穿透、费率汇总、健康度体检与集中度 X-Ray 指标
  - `get_symbol_research`（`GET /api/ai/v1/research/{symbol}`）：个股/ETF 实时行情、带确定性三态校验（`ok` / `not_meaningful`）的估值指标、分析师目标价、SEC EDGAR 官方原始公告与当前持仓概览
  - `get_tax_lots_and_wash_sale`（`GET /api/ai/v1/tax-lots`）：HIFO / FIFO / AVG 未平仓税务批次、税损收割候选与 IRS §1091 30 天洗售风险扫描
  - `get_dividends_and_ledger`（`GET /api/ai/v1/dividends`）：已到账现金分红、未来 45 天除息预测、税后净股息率估算与近期跨券商标准化流水

最小调用示例（`tools/list`）：

```bash
curl -X POST http://127.0.0.1:8787/mcp \
  -H "Authorization: Bearer <YOUR_MCP_READONLY_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

---

## CLI 命令速查

```text
folio serve [--config config.yaml] [--mock] [--host 127.0.0.1] [--port 8787]
folio sync [--config config.yaml] [--mock] [--what full|positions|quotes|watchlist|transactions|benchmarks]
folio auth [--config config.yaml] [--broker schwab|ibkr] [--manual] [--import-token <file|->]
folio doctor [--config config.yaml]
folio import-csv <positions.csv> [--config config.yaml]
folio export-watchlist [--config config.yaml] [--output watchlist.txt]
folio hash-password <password>
folio migrate-legacy <old-state.db> [--config config.yaml] [--tokens schwab_tokens.json]
```

- `serve` / `run`：启动 HTTP 服务、后台同步调度器与 SSE 网关。
- `sync`：手动执行一次全量或指定维度的同步任务。
- `auth`：完成 Schwab OAuth 2.0 或 IBKR MCP OAuth 2.1 授权（支持 `--manual` 人工粘贴回调 URL 与 `--import-token` 导入令牌）。
- `doctor`：检查配置文件、数据库连通性、券商配置与令牌健康状态。
- `import-csv` / `export-watchlist`：导入嘉信持仓 CSV 或导出自选股代码清单。
- `hash-password`：生成 Argon2id 管理员口令哈希。
- `migrate-legacy`：从旧版 SQLite 数据库无损迁移历史状态（可选导入加密 Schwab 令牌）。

---

## 测试、验收与部署

### 本地质量门禁

```bash
# 前端类型检查、Vitest 单元测试与生产构建
cd web && npm run typecheck && npm test && npm run build && cd ..

# 后端静态检查与全量测试
go vet ./... && go test ./...
```

### 端到端实时验收（Windows）

```powershell
# 启动模拟进程并验证全套 REST API v4 + 多券商风控委托链路
powershell -ExecutionPolicy Bypass -File .\scripts\verify-live.ps1
```

### 生产发布与回滚脚本

```powershell
python scripts/deploy.py inspect        # 只读巡检远端服务状态
python scripts/deploy.py deploy         # 门禁测试 -> Linux 静态交叉编译 -> 热备 DB -> 原子升级与健康验收（失败自动回滚）
python scripts/deploy.py status         # 查看线上服务与日志
python scripts/deploy.py rollback-prev  # 回滚至上一可用版本
```

---

## 目录结构与工程文档

```text
.
├── cmd/folio/                # Go 服务与 CLI 入口
├── internal/
│   ├── adapters/             # 外部券商与行情适配层（schwab / ibkr / moomoo / sec）
│   ├── app/                  # 应用服务编排（alerts / auth / demo / insights / lab / ledger / metrics / quotes / scheduler / stream / sync / trading）
│   ├── broker/               # 多券商统一抽象与注册表
│   ├── config/               # 配置加载、环境变量覆盖与运行时热更新设置
│   ├── domain/               # 核心领域模型、HIFO 税务批次、绩效归因、策略实验室、X-Ray、模糊检索
│   ├── httpapi/              # REST API、SSE 网关、Logo 缓存代理、只读 MCP 端点、安全中间件与集成测试
│   ├── security/             # Argon2id、TOTP MFA、AES-256-GCM、CSRF、SSRF 防护、分级限流
│   └── storage/sqlite/       # 28 表 Schema v7（读写连接分离 + WAL）与仓储实现
├── web/                      # React 19 + TypeScript + Vite 6 + Tailwind v4 + KLineChart v10 前端 SPA（含 Hybrid SW）
├── scripts/                  # 本地构建（build.ps1）、实时端到端验收（verify-live.ps1）与原子生产部署（deploy.py）
├── docs/                     # 架构设计（ARCHITECTURE.md）、演进记录（PROGRESS.md）与旧版归档（archive/）
└── config.example.yaml       # 配置文件模板
```

### 相关文档

- 架构与数据库设计：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- 版本演进与发布记录：[docs/PROGRESS.md](docs/PROGRESS.md)
- 旧版系统逆向分析归档：[docs/archive/rebuild-analysis/README.md](docs/archive/rebuild-analysis/README.md)
- 项目协作与工程规范：[AGENTS.md](AGENTS.md)
- 配置模板：[config.example.yaml](config.example.yaml)

> **安全提醒**：`config.yaml`、`data/`、`*.db`、`*.pem`、`*.key`、`SHARED_INFRA.md`、`PERSONAL_TAX_RULES.md` 等运行期数据与凭证文件已全部纳入 `.gitignore` 忽略，请勿提交至任何 Git 仓库。
