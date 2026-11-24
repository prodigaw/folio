# Folio Workstation v4 · 全新架构升级与验收记录

> 最后更新时间：2026-11-25  
> 工程目录：项目根目录（历史逆向分析文档已归档至 `docs/archive/rebuild-analysis/`）

## Workstation v4 演进验收总览

| 阶段 | 内容 | 状态 | 验收方式与结果 |
| :--- | :--- | :---: | :--- |
| **v4 Phase 1** | 配置与领域核心升级：IBKR / HIFO 配置与迁移清理、`BrokerCapabilities`、碎股与按金额下单验证、`ComputeTaxLots` (HIFO/FIFO/AVG)、`BenchmarkSeriesPt`、Schema v2 22 表与多券商位置/现金隔离 | 已完成 | `go test ./internal/config/... ./internal/domain/... ./internal/storage/sqlite/...` 全通过 |
| **v4 Phase 2** | 多券商适配与深度行情投研：`broker.Registry`、`ibkr.Client`（碎股+`cashQty`）、`schwab` 流水/保证金/MarketData/`Streamer` WSS、`moomoo/research.go`（零期权）+ 彻底删除 `adapters/sina` | 已完成 | `go test ./internal/broker/... ./internal/adapters/...` 全通过 |
| **v4 Phase 3–5** | 应用层、SSE 网关与调度器：`stream.Hub`、Moomoo->Schwab K线/行情/基准、双券商 Demo 对等、`ledger.Service`、零 `/api/v1/unusual` 的 Research/Radar/Watchlist、Trading 按券商校验与 HIFO 卖单预演、全量 `httpapi` 集成测试 | 已完成 | `go test ./...` 全通过，`cmd/folio` 编译通过 |
| **v4 Phase 6–8** | Workstation v4 React SPA：Meridian 高密主题、SSE `useLiveStream`、`WorkstationShell`（收起侧栏+40px 脉冲条+5 移动底栏）、`OrderTicketDrawer`（Schwab 整股计算器 vs IBKR 碎股/金额+HIFO 抵扣）、`QuickPeekDrawer`、K 线 B/S 标记、5 大工作台与精简 3Tab 设置 | 已完成 | `npm run typecheck`、`vitest run`、`vite build` 构建成功 |
| **v4 Verification** | 本地端到端构建与实时 Mock 验证：`build.ps1` + `verify-live.ps1` | 已完成 | `build.ps1`（`tsc`、`vitest` 5/5、`vite build`、`go build`）、`go test -count=1 ./...`（5 包全绿）与 `verify-live.ps1`（28 项 v4 API、HIFO、Schwab 拒小数/IBKR 碎股预览撤单、`/api/v1/unusual` 404）全部通过 |
| **v4 Production Deploy** | 香港生产 VPS（`https://folio.example.com`）热备数据库并原子升级至 v4（Release `20261123-163723`） | 已上线 | `folio-db-pre-20261123-163723.db` 热备份完成；SQLite 无损升至 Schema v2（22 表）；Schwab OAuth 令牌无感延续（50 实盘持仓、293 条真实流水、1 条保证金快照、520 条基准 K 线自动同步）；公网 HTTPS `/cockpit`、`version: 4.0.0`、`/api/v1/unusual` 404 与 `/api/v1/stream` SSE 实时无缓冲推送全绿 |

---

## 生产发布与回滚信息（Release `20261123-163723`）

- **服务单元**：`folio-v3.service`（`active`，运行于 `127.0.0.1:8787`，RSS ~103 MB）
- **版本目录**：`/opt/folio-v3/current -> /opt/folio-v3/releases/20261123-171633`（含中文/拼音/容错模糊搜索 `GET /api/v1/search` 与全站智能检索框）
- **升库前热备份**：`/opt/folio-v3/backups/folio-db-pre-20261123-171633.db`（`chmod 600`）
- **交易状态**：已开启实盘模式（`trading.enabled: true`、`dry_run: false`、`require_preview: true`、`max_order_notional: 25000`、`schwab.scope: api`；匿名公网访问 `/api/v1/trade/*` 返回 `401 auth_required`）
- **上一个可用版本**：`/opt/folio-v3/releases/20261123-171419`（一键回滚：`python scripts/deploy.py rollback-prev`）

---

## v4 重点能力清单

- [x] **无登录访客公开演示 100% 功能对等**：Demo 模式模拟双券商 (`Schwab · …4402` + `IBKR · U***8801`)、碎股持仓、120 天 HIFO 税务批次流水、真实 vs 45 天预计股息、保证金健康及 SPY/QQQ 基准 Alpha 曲线。
- [x] **HIFO 默认税务批次引擎**：按分账户仓位池以最高成本优先（同价位优先旧仓）计算已实现盈亏，支持与 FIFO / AVG 实时切换对照，并在卖出预检展示拟扣减税批与预计盈亏。
- [x] **按券商粒度约束的美股/碎股委托**：Schwab 账户严格拒绝小数/金额下单并内嵌整股计算器；IBKR 账户全面开放 `0.0001+` 碎股与 `cash_amount` 按金额委托。
- [x] **零期权、零新浪、零 `/api/v1/unusual`**：全面删除期权相关接口与视图及过期接口，采用 Schwab Market Data API 作为行情/K线官方兜底并补充基本面、`SPX` 广度与可融券状态。
