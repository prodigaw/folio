<div align="center">

<img src="web/public/icon-512.png" width="96" height="96" alt="Folio logo" />

# Folio Workstation

**自托管的多券商美股投研与交易终端**

一个二进制，汇总 Schwab · IBKR · moomoo 的持仓、账本、行情与投研，<br/>
并以 HIFO 税务批次和多层风控守住每一笔委托。

[![CI](https://github.com/prodigaw/folio/actions/workflows/ci.yml/badge.svg)](https://github.com/prodigaw/folio/actions/workflows/ci.yml)
![Go](https://img.shields.io/badge/Go-1.26-00ADD8?logo=go&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?logo=sqlite&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-read--only-8A2BE2)

[快速开始](#-快速开始) · [功能亮点](#-功能亮点) · [架构](#-架构) · [配置](#-券商接入与配置) · [AI / MCP](#-ai-开放接口与只读-mcp) · [开发与部署](#-开发测试与部署) · [文档](#-相关文档)

</div>

> [!IMPORTANT]
> **生产实例状态（2026-12-29）**：原维护者的公网生产实例（原自托管于 Azure 香港 VPS）已于 **2026-12-29 随服务器退役删除而下线**，删除前的数据库一致性快照已离线备份保存（不随本仓库分发）。**本地 `--mock` 沙盒与自行部署不受影响**；如需公网运行，请使用你自己的服务器、域名与券商凭证，并参考下方已更新的生产发布说明。

---

## ✨ 为什么是 Folio

| | |
| :--- | :--- |
| 🏦 **一个账本，多家券商** | Schwab（Trader API / WSS / CSV）、IBKR（远程 MCP / Gateway / Flex Query）、moomoo OpenAPI 与任意券商通用 CSV，统一归并到一套跨券商账本 |
| 🧾 **税务优先** | 默认 **HIFO** 批次匹配，可与 FIFO / AVG 实时对照；卖出预检即显示扣减批次与预计已实现盈亏，内置 IRS §1091 洗售扫描 |
| 🛡️ **默认安全** | 交易默认关闭；单笔上限、防做空、购买力核验、预检令牌与幂等锁层层把关；交易开关只能在服务器端修改 |
| 📦 **极简自托管** | Go 单静态二进制 + 内嵌 SQLite（WAL），零 CGO、零外部数据库与缓存，`--mock` 一条命令即可体验 |
| 🤖 **AI 友好** | 内置只读 MCP 端点与 `/api/ai/v1/*` REST，可让 Claude / Cursor / ChatGPT 安全读取组合快照，与交易链路完全隔离 |

> [!NOTE]
> **范围约定**：Folio 只做**美股正股、ETF 与碎股**。不接入任何期权行情或期权委托（`/lab` 仅保留纯离线的 Black-Scholes 备兑测算器），不支持非美标的。

---

## 🚀 快速开始

**环境要求**：Go `1.26+` · Node.js `22.12+` / npm `10+`

### 零配置沙盒（推荐先体验）

无需任何券商账号或 API 密钥，启动双券商模拟沙盒（数据隔离写入 `data/mock/`）：

```powershell
# Windows：一键校验并构建前端与 folio.exe
.\scripts\build.ps1
.\folio.exe serve --mock
```

```bash
# Linux / macOS
cd web && npm ci && npm run build && cd ..
go build -trimpath -o folio ./cmd/folio
./folio serve --mock
```

打开 <http://127.0.0.1:8787>，即可体验驾驶舱、K 线投研、HIFO 账本、策略实验室与模拟下单的完整流程。

### 前后端联动开发

```bash
# 终端 1：后端（--mock 或 --config config.yaml）
go run ./cmd/folio serve --mock

# 终端 2：Vite 开发服务器（:5173，自动代理 /api 与 /static 到 :8787）
cd web && npm install && npm run dev
```

---

## 🧭 功能亮点

### 工作台一览

| 路由 | 模块 | 你能做什么 |
| :--- | :--- | :--- |
| `/cockpit` | **资产驾驶舱** | 总净值与分券商汇总、大盘脉冲（`$SPX` / `.NDX` / `$VIX`）、净值曲线与基准对比、12 列可拖拽看板 |
| `/portfolio` | **持仓组合** | 持仓热力图、多维持仓矩阵、ETF X-Ray 穿透、0–100 组合健康度体检、ETF 费率透视与低费替代建议 |
| `/research/:symbol` | **个股 / ETF 投研** | KLineChart 多周期 K 线（分时至年线、夜盘融合、实时 Tick、ATR/VWAP、成本线与画线）、财报、筹码、十档盘口、新闻与 SEC EDGAR 公告 |
| `/ledger` | **账本与分红** | 跨券商标准化流水、HIFO / FIFO / AVG 批次明细、分红现金流日历 |
| `/radar` | **市场雷达** | 中英 / 拼音容错搜索、自选与异动榜、财报与宏观事件日历 |
| `/lab` | **策略与风控实验室** | 税损收割与洗售扫描、跨券商再平衡、危机压测与蒙特卡洛模拟、告警规则、诊断简报、离线备兑测算 |
| `/ai` | **AI 开放接口** | 只读 AI 密钥管理、Claude / Cursor / ChatGPT 接入指南、OpenAPI 文档与在线 Playground |
| `/settings` | **系统设置** | Schwab / IBKR Web OAuth、Flex Query 加密绑定、通用 CSV 映射导入、TOTP 双因素、涨跌色与主题偏好 |

### 核心能力

<details>
<summary><b>多券商接入与统一账本</b></summary>

- **Charles Schwab**：Trader API v1 + Market Data API，`refresh_token` AES-256-GCM 加密落盘与 Web 端重授权保活；60 天分段流水同步、64 位订单 ID 精确保真、保证金健康快照；WSS `LEVELONE_EQUITIES` / `ACCT_ACTIVITY` 实时推送。
- **Interactive Brokers**：官方**远程 MCP**（OAuth 2.1，免本地网关）、本地 **Client Portal Gateway** 与 **Flex Query** 历史账单三通道协同；多币种过滤、碎股持仓、按金额下单（`cashQty`）及历史成交 / 股息 / 预扣税 / 拆股回补。
- **moomoo OpenAPI REST**：Ed25519 签名接入财报、营收拆分、主力筹码 / Form 4 / ARK、形态信号与十档盘口，并镜像同步自选分组。
- **SEC EDGAR & Form NPORT-P**：零 Key 直连官方接口，展示 10-K / 10-Q / 8-K / Form 4 原始公告，并流式解析最新 Form NPORT-P 全量 ETF 底层持仓穿透（含券商误标 ETF 自动识别与衍生品策略基金归类）。
- **通用 CSV**：嘉信导出 CSV 与任意券商 CSV 交互式列映射导入（表头自动探测、预览校验、模板下载）。

</details>

<details>
<summary><b>行情、净值与绩效归因</b></summary>

- 行情容灾链 `moomoo → Schwab Market Data`，3 秒批量写库合并器 + `/api/v1/stream` SSE 推送（`pulse` / `quote_tick` / `order_update` / `alert_triggered` / `sync_complete`）。
- 非持仓标的按需补全行情与基本面，TTL 随交易时段自适应，自动识别 ETF 并加载十大重仓。
- 多粒度净值曲线（1D 10 分钟分辨率、1W 小时聚合，休市平线延展与低覆盖率防毛刺）；`TWR` / `MWR (XIRR)` / `Sharpe` / `Sortino`、`SPY` / `QQQ` 基准与 Alpha 对照、`1D / 1W / 1M / 6M / YTD` 区间归因。
- 严格区分**已到账股息**与**未来 45 天预计除息**。

</details>

<details>
<summary><b>多层风控委托</b></summary>

- 默认 `trading.enabled: false`；支持 `mock` / `disabled` / `unavailable` / `dry_run` / `live` 五种运行模式。
- 按券商约束：**Schwab** 仅整股；**IBKR Gateway** 支持 `0.0001+` 碎股与按金额下单；**IBKR MCP** 整股委托。
- 单笔金额上限（默认 `$25,000`）、分账户防做空、购买力核验、180s 一次性预检令牌、600s 参数指纹幂等锁，以及 `PUT / DELETE` 改撤单。

</details>

<details>
<summary><b>安全边界与访客演示</b></summary>

- **认证**：Argon2id 口令哈希、RFC 6238 TOTP MFA（加密密钥 + 防重放 + 8 枚恢复码）、服务端可吊销会话、`HttpOnly; SameSite=Lax` Cookie 与 Origin CSRF 校验。
- **Web 防护**：CSP / HSTS / COOP / CORP、`noindex`、`/.well-known/security.txt`、缺失静态资源严格 `404 no-store`、抗 DNS 重绑定的 SSRF 防护、受信任代理下的分级限流。
- **演示模式**：开启 `web.public_demo: true` 后，无凭据访客自动进入只读演示；过期或无效凭据严格返回 `401`，不会降级。

</details>

---

## 🏗️ 架构

```mermaid
flowchart LR
  subgraph Brokers["券商与数据源"]
    S["Charles Schwab<br/>Trader API · WSS · CSV"]
    I["Interactive Brokers<br/>Remote MCP · Gateway · Flex"]
    M["moomoo OpenAPI"]
    E["SEC EDGAR"]
  end

  subgraph Core["folio · Go 单二进制"]
    AD["Adapters & Broker Registry"]
    QT["Quotes Coalescer & Insights"]
    LD["HIFO / FIFO / AVG Ledger & Lab"]
    TR["Guarded Trading Engine"]
    DB[("SQLite WAL<br/>Schema v10")]
    API["HTTP API · SSE · /mcp · /api/ai/v1"]
  end

  subgraph Clients["客户端"]
    WEB["React SPA / PWA"]
    AI["AI 助手（只读）"]
  end

  S & I & M & E --> AD
  AD --> QT & LD & TR
  QT & LD & TR <--> DB
  DB --> API
  API <--> WEB
  API --> AI
```

| 层级 | 技术选型 | 职责 |
| :--- | :--- | :--- |
| 后端 / CLI | Go 1.26 · `net/http` · `shopspring/decimal` · `gorilla/websocket` | 单静态二进制（内嵌 tzdata 与 Schema）、同步调度、风控委托、SSE、只读 MCP |
| 存储 | SQLite（WAL）via `modernc.org/sqlite` | 28 张规范化表（Schema v11）、4 路只读连接池 + 串行写连接、增量空闲页回收、券商 / 账户隔离 |
| 前端 | React 19 · TypeScript strict · Vite 6 · Tailwind v4 · TanStack Query v5 · KLineChart v10 | Meridian 私行极简设计系统（4 套表面皮肤 × 4 套强调色）、bootstrap 预取、ETag / 预压缩、Cache-First SWR Service Worker v4.29 |
| 安全 | Argon2id · AES-256-GCM · TOTP · CSRF · SSRF 防护 · 分级限流 | 单用户强认证、密钥加密落盘、可吊销会话 |

> [!TIP]
> 涨跌色（`--market-up` / `--market-down`）与系统状态色（`--status-*`）完全解耦——切换「红涨绿跌 / 绿涨红跌」不会影响成功、警告、错误等状态提示的颜色。

更多设计细节见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

---

## 🔌 券商接入与配置

```bash
cp config.example.yaml config.yaml   # config.yaml 已被 .gitignore 忽略
```

完整字段见 [config.example.yaml](config.example.yaml)。常见步骤：

1. **管理员口令**（公网部署必配）：`./folio hash-password "你的强密码"`，写入 `web.auth_user` / `web.auth_password_hash`，登录后在 `/settings` 绑定 TOTP。
2. **Schwab**：`schwab.mode: csv` 直接导入 CSV；或 `schwab.mode: api` 配置 `client_id` / `client_secret` / `redirect_uri` 后执行 `./folio auth --broker schwab`。
3. **IBKR**：推荐 `ibkr.mode: mcp`（远程 MCP，Web 设置页或 `./folio auth --broker ibkr` 授权）；需要碎股与按金额下单时使用 `ibkr.mode: gateway` + `fractional_enabled: true`。
4. **moomoo**：`moomoo.enabled: true` 并配置 `appkey_id`、`appkey_pem` 与 `group`。
5. **交易开关**：`trading.enabled` / `trading.dry_run` / `trading.max_order_notional` **只能通过 `config.yaml` 或环境变量修改**，Web UI 无权放开实盘。

<details>
<summary><b>环境变量覆盖</b>（优先级高于 <code>config.yaml</code>）</summary>

| 分组 | 变量 |
| :--- | :--- |
| 基础运行 | `APP_HOST` `APP_PORT` `APP_LOG_LEVEL` `APP_DATA_DIR` `APP_DISPLAY_TIMEZONE` `APP_PUBLIC_URL` `APP_SECURITY_CONTACT` `LEDGER_COST_BASIS_METHOD` |
| Schwab | `SCHWAB_MODE` `SCHWAB_CLIENT_ID` `SCHWAB_CLIENT_SECRET` `SCHWAB_REDIRECT_URI` `SCHWAB_PROXY` |
| IBKR | `IBKR_ENABLED` `IBKR_MODE` `IBKR_BASE_URL` `IBKR_MCP_URL` `IBKR_OAUTH_REDIRECT_URI` `IBKR_OAUTH_SCOPE` `IBKR_KEEPALIVE_SECONDS` `IBKR_ACCOUNT_IDS` `IBKR_VERIFY_SSL` `IBKR_FRACTIONAL_ENABLED` `IBKR_AUTO_CONFIRM_WARNINGS` `IBKR_FLEX_TOKEN` `IBKR_FLEX_QUERY_ID` |
| moomoo | `MOOMOO_ENABLED` `MOOMOO_APPKEY_ID` `MOOMOO_APPKEY_PEM` `MOOMOO_GROUP` |
| 交易与安全 | `TRADING_ENABLED` `TRADING_DRY_RUN` `TRADING_MAX_ORDER_NOTIONAL` `WEB_AUTH_USER` `WEB_AUTH_PASSWORD_HASH` `WEB_AUTH_TTL_DAYS` `WEB_STATIC_DIST_DIR` `MCP_ENABLED` `MCP_READONLY_TOKEN` `FOLIO_MASTER_KEY` |
| 可选 LLM 简报 | `AI_API_KEY` `AI_BASE_URL` `AI_MODEL`（`/lab` 诊断简报可选 OpenAI 兼容增强） |

</details>

---

## 🤖 AI 开放接口与只读 MCP

Folio 内置 **MCP Streamable HTTP（`2025-03-26`）** 只读端点 `POST /mcp`，以及与之同构的 REST 接口 `/api/ai/v1/*`。

- **密钥**：在 `/ai` 页面创建可过期、可吊销的只读密钥（`flk_ro_*`，仅存 SHA-256 哈希），或使用 `mcp.readonly_token` 静态密钥；常量时间比对、独立限流，与交易及写操作完全隔离。
- **自发现**（零 PII）：`/llms.txt` · `/api/ai/v1/openapi.json` · `/api/ai/v1/catalog`

<details>
<summary><b>8 个只读工具 / 端点</b></summary>

| MCP 工具 | REST 端点 | 返回内容 |
| :--- | :--- | :--- |
| `get_full_portfolio_snapshot` | `/api/ai/v1/snapshot` | 全量不截断组合快照：持仓、批次、现金与保证金、健康度、X-Ray、绩效归因 |
| `get_today_asset_summary` | `/api/ai/v1/summary` | 今日总资产、现金、市值、当日 / 未实现盈亏与分账户汇总 |
| `get_holdings` | `/api/ai/v1/holdings` | 持仓明细，支持 `symbol` / `broker` / `sort_by` / `limit` 过滤 |
| `get_daily_briefing` | `/api/ai/v1/briefing` | 结构化诊断简报与风险提示 |
| `get_portfolio_xray` | `/api/ai/v1/xray` | 行业分布、ETF 穿透、费率汇总与集中度指标 |
| `get_symbol_research` | `/api/ai/v1/research/{symbol}` | 实时行情、估值指标、目标价、SEC 公告与持仓概览 |
| `get_tax_lots_and_wash_sale` | `/api/ai/v1/tax-lots` | 未平仓税务批次、税损收割候选与洗售风险 |
| `get_dividends_and_ledger` | `/api/ai/v1/dividends` | 已到账分红、45 天除息预测、税后股息率与近期流水 |

</details>

```bash
curl -X POST http://127.0.0.1:8787/mcp \
  -H "Authorization: Bearer <YOUR_MCP_READONLY_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

---

## 🛠️ 开发、测试与部署

<details>
<summary><b>CLI 命令速查</b></summary>

```text
folio serve          [--config config.yaml] [--mock] [--host 127.0.0.1] [--port 8787]
folio sync           [--config config.yaml] [--mock] [--what full|positions|quotes|watchlist|transactions|benchmarks]
folio auth           [--config config.yaml] [--broker schwab|ibkr] [--manual] [--import-token <file|->]
folio doctor         [--config config.yaml]
folio import-csv     <positions.csv> [--config config.yaml]
folio export-watchlist [--config config.yaml] [--output watchlist.txt]
folio hash-password  <password>
folio migrate-legacy <old-state.db> [--config config.yaml] [--tokens schwab_tokens.json]
```

| 命令 | 用途 |
| :--- | :--- |
| `serve` / `run` | 启动 HTTP 服务、后台同步调度与 SSE 网关 |
| `sync` | 手动执行一次全量或指定维度同步 |
| `auth` | Schwab OAuth 2.0 / IBKR MCP OAuth 2.1 授权（支持手动粘贴回调与导入令牌） |
| `doctor` | 检查配置、数据库、券商与令牌健康状态 |
| `import-csv` / `export-watchlist` | 导入嘉信持仓 CSV / 导出自选清单 |
| `hash-password` | 生成 Argon2id 口令哈希 |
| `migrate-legacy` | 从旧版数据库无损迁移 |

</details>

**质量门禁**

```bash
cd web && npm run typecheck && npm test && npm run build && cd ..   # 前端
go vet ./... && go test ./...                                        # 后端
```

**端到端验收（Windows）**

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\verify-live.ps1
```

**生产发布**

> [!NOTE]
> 发布脚本面向 Linux 生产服务器（`systemd` + 本机回环端口 + 反向代理架构）。**原维护者的香港 Azure 生产主机已于 2026-12-29 退役删除**，仓库维护者本地的旧部署目标已不再可达。在以下命令可用之前，请先在你自己的服务器上配置好运行目录（默认 `/opt/folio-v3`）、`systemd` 服务（`folio-v3.service`）、反向代理，并在本地创建 `.env.deploy`（已 gitignore）填入新主机的 `DEPLOY_HOST` / `DEPLOY_PORT` / `DEPLOY_USER` / `DEPLOY_KEY` / `DEPLOY_PUBLIC_URL` 等参数。`rollback-legacy` 依赖的历史 `/opt/stockpanel` 回滚目录属于原已删除环境，新部署无需关注。

```powershell
python scripts/deploy.py inspect        # 只读巡检（需目标服务器在线）
python scripts/deploy.py deploy         # 门禁 → 交叉编译 → 热备 DB → 原子升级 → 健康验收（失败自动回滚）
python scripts/deploy.py status         # 服务状态与日志
python scripts/deploy.py rollback-prev  # 回滚到上一版本
```

<details>
<summary><b>目录结构</b></summary>

```text
.
├── cmd/folio/              # 服务与 CLI 入口
├── internal/
│   ├── adapters/           # 券商与行情适配（schwab / ibkr / moomoo / sec）
│   ├── app/                # 应用服务编排（sync / quotes / ledger / trading / lab / alerts …）
│   ├── broker/             # 多券商统一抽象与注册表
│   ├── config/             # 配置加载、环境变量覆盖与运行时设置
│   ├── domain/             # 领域模型、税务批次、绩效归因、X-Ray、模糊检索
│   ├── httpapi/            # REST、SSE、MCP、安全中间件与集成测试
│   ├── netx/               # 共享 HTTP/TLS 客户端池与抗 SSRF 安全拨号
│   ├── security/           # Argon2id、TOTP、AES-GCM、CSRF、SSRF、限流
│   └── storage/sqlite/     # Schema v10 与仓储实现
├── web/                    # React 前端 SPA / PWA
├── scripts/                # 构建、端到端验收与部署脚本
├── docs/                   # 架构、演进记录与归档
└── config.example.yaml     # 配置模板
```

</details>

---

## 📚 相关文档

| 文档 | 内容 |
| :--- | :--- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 架构与数据库设计 |
| [docs/PROGRESS.md](docs/PROGRESS.md) | 版本演进与发布记录 |
| [docs/archive/rebuild-analysis](docs/archive/rebuild-analysis/README.md) | 旧版系统逆向分析归档 |
| [AGENTS.md](AGENTS.md) | 协作与工程规范 |
| [config.example.yaml](config.example.yaml) | 配置模板 |

> [!CAUTION]
> `config.yaml`、`data/`、`*.db`、`*.pem`、`*.key` 等运行期数据与凭证已纳入 `.gitignore`，**切勿提交到任何 Git 仓库**。
