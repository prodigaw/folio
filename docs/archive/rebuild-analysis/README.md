# Folio（schwab-sync）从零重建逆向分析文档集

> [!NOTE]
> **历史归档说明**：本目录（`01`–`07`）保存的是 **v3 旧版 Python (FastAPI) + Vue 3 (`stockpanel`) 系统在重构为 Folio Workstation v4 (Go + React) 之前的逐行逆向工程基线归档**，仅供追溯历史业务逻辑与迁移对照。当前现行生产架构、25 表 SQLite Schema v3 与工程规范请查阅仓库根目录 [README.md](../../../README.md) 与 [docs/ARCHITECTURE.md](../../ARCHITECTURE.md)。

> **原分析说明**：本目录全部文档基于对旧版仓库源代码（后端 Python、前端 Vue 3 SPA、Android WebView 壳、自动化测试、部署与运维脚本）的逐行逆向工程生成。**本阶段未对原项目任何代码、配置、脚本或已有文档做任何修改。**

---

## 1. 当前系统全景运行架构图

```mermaid
flowchart TB
    Browser["桌面浏览器 / 移动浏览器"] --> CF["Cloudflare Edge (Flexible SSL)"]
    APK["Android WebView 壳 com.example.folio (21.3KB)"] --> CF
    CF -- "公网明文 HTTP :80" --> Caddy["Caddy 反代 / gzip / static 7天缓存"]
    Caddy --> FastAPI["FastAPI + Uvicorn (127.0.0.1:8787 / stockpanel.service)"]

    subgraph Backend["schwab_sync 模块化后端"]
        Middleware["中间件栈: CORS(*) -> GZip -> require_login -> security_headers -> cache_headers"]
        Routers["7大路由模块 (42 HTTP 路由) + Visitor Demo Overlay"]
        Engine["SyncEngine + QuoteService + ProfileService + InsightService + TradingService"]
        Sched["Scheduler (8个异步后台协程)"]
        Store["SQLite Store (WAL / BEGIN IMMEDIATE / 10物理表 + 12 kv隐式实体)"]
    end

    FastAPI --> Middleware --> Routers --> Engine --> Store
    Sched --> Engine

    Engine -- "Trader API v1 / OAuth2 (或 CSV导入)" --> Schwab["Charles Schwab API"]
    Engine -- "Ed25519 REST (或 OpenD TCP)" --> Moomoo["moomoo OpenAPI"]
    Engine -- "60s 冷却兜底 (无yfinance)" --> Sina["新浪美股行情"]
```

---

## 2. 文档导航与需求映射表

| 文档 | 标题与核心产出摘要 | 覆盖的用户要求重点 |
| :--- | :--- | :--- |
| [01-product-prd.md](01-product-prd.md) | **产品需求文档（PRD）**：产品定位演进、文档 vs 代码重大漂移（含实盘交易引擎真相）、7 大核心业务域、4 维运行模式矩阵、单用户角色认证体系与全量权限边界、硬约束 | 1. 产品定位和核心业务<br>5. 用户角色和权限 |
| [02-pages-and-routes.md](02-pages-and-routes.md) | **页面清单与路由体系**：服务端 11+ 个页面/静态路由与 HTML 注入契约、Vue Router 11 条路由规则、6 大视图逐组件拆解、双轨登录页对比、全局快捷键、18 个 UI 原子组件与响应式断点、Android 壳详情 | 2. 所有页面和路由 |
| [03-feature-inventory.md](03-feature-inventory.md) | **功能模块与隐藏逻辑清单**：M1–M9 全量功能模块矩阵表（区分 Demo/CSV/OpenD/Mock 能力），以及 **26 项必须读源码才能发现的隐性业务规则** | 3. 所有功能模块<br>（含隐藏业务逻辑深挖） |
| [04-business-flows.md](04-business-flows.md) | **完整核心业务流程**：涵盖启动装配与 8 协程调度、Schwab OAuth 与 401 防重放、持仓同步与成交反推、自选股归属状态机、全时段行情选价、嘉信下单闭环、X-Ray 穿透、双轨登录与 Demo 分流、热更新、部署回滚与 APK 自更新 | 4. 完整业务流程 |
| [05-data-model-and-interactions.md](05-data-model-and-interactions.md) | **数据实体关系与前后端交互**：`Decimal` 规范、15+ 项金融与指标计算公式（含前端分叉口径）、SQLite v4 全 10 张物理表 + `kv` 表 12 个隐式实体字典、ER 图、缓存留存表、`api/client.ts` / 4 大 Pinia Store / 14 个 `localStorage` 键、前后端类型与 Demo 契约漂移 | 6. 前后端数据交互<br>7. 数据库实体和业务关系 |
| [06-api-and-integrations.md](06-api-and-integrations.md) | **API 接口与第三方服务**：中间件顺序与 3 套错误信封、全量 42 个 HTTP 路由详细规格（含 6 个前端未消费历史接口）、Schwab / Moomoo REST / Moomoo OpenD / 新浪行情集成细节、生产代理澄清及 Android 桥接契约 | 8. API 接口和第三方服务 |
| [07-edge-cases-issues-and-rebuild-plan.md](07-edge-cases-issues-and-rebuild-plan.md) | **边界条件、问题审计与重建蓝图**：16 类系统边界场景矩阵、按 P0/P1/P2/P3 分级的实证代码缺陷全景、核心业务流程重构方案、Clean Architecture 与目标 ER 模型设计、无损迁移策略与 Phase 0–4 重建路线图 | 9. 所有边界条件和异常处理<br>10. 现存问题与可优化流程<br>（附完整重建建议） |

---

## 3. 核心基线数字速览（源码统计）

- **数据库与实体**：`SCHEMA_VERSION = 4`，**10 张**物理 SQLite 表 + **12 个**基于 `kv` 表的隐式业务实体 + **1 个**二级索引（`idx_cash_history_ts`）。
- **后端 HTTP 接口**：**7 个**模块化 Router，共计 **42 个** HTTP 路由（其中 6 个历史/运维接口未被当前 Vue SPA 调用）。
- **前端 SPA 路由与组件**：**11 条** Vue Router 路由规则（6 个主视图 + 5 个重定向/兜底），**4 个** Pinia Store，**18 个**基础 UI 原语组件，**5 个**全局弹窗浮层。
- **后台异步任务**：**8 个** `Scheduler` 并发协程（持仓、成交、自选、行情、基本面、洞察、交易日历、OAuth 保活）。
- **交易引擎**：**5 种**交易模式（`mock` / `disabled` / `unavailable` / `dry_run` / `live`），**20 种**订单状态映射。
- **自动化测试覆盖**：现有 **263 项**测试（后端 `pytest` 22 份文件 228 项 + 前端 `Vitest` 7 份文件 35 项），Android 壳 / UI 组件 / E2E / OpenD / 调度器循环测试目前空白。

---

## 4. 重要业务功能与分析需求完整性核查清单

以下逐项核对确保本分析文档集无任何重要业务功能或分析维度遗漏：

- [x] **产品定位与演进真相**：已还原单用户跨境资产驾驶舱定位，并显式纠偏仓库文档“纯只读/双前端/Tailwind/SW/8表”等重大漂移（`01-product-prd.md`）。
- [x] **所有页面与路由**：已完整盘点 `/`、`/me/`、`/m`、`/login`、`/logout` 等全部服务端入口及 Vue Router 11 条路由、桌面/移动差异与 Android 壳（`02-pages-and-routes.md`）。
- [x] **持仓同步与 CSV 双源**：已覆盖 Schwab API 解析、ETF 归一化、CSV 多账户横幅/两轮匹配/空库护盾、多账户 `lots` 聚合与现金历史去重（`03` / `04` / `05`）。
- [x] **Moomoo 自选股镜像**：已覆盖 REST 与 OpenD 双通道差异、分组前置限制、`mirror/additive`、`ours/all`、`added_by_us` 粘性归属、45s 防抖与分批熔断（`03` / `04` / `06`）。
- [x] **全时段行情与净值曲线**：已覆盖盘前/盘中/盘后/夜盘判定与选价、新浪 60s 冷却兜底、`COALESCE` 保活 `extra`、10m 盘中与 450d 日终快照及 `analytics` 绩效指标（`03` / `04` / `05`）。
- [x] **标的详情与 K 线看盘**：已覆盖 `lightweight-charts` v5 四周期、前端 `MA/BOLL/MACD/RSI`、成本线、估值/分析师/做空/资金流/分红/资料（`02` / `03` / `05`）。
- [x] **组合洞察（X-Ray / 分红 / 日历 / 异动 / 风控）**：已覆盖 ETF 30% 穿透与残差节点、GICS 11 行业规则、分红估算分叉、7 天分段财报与 60 项中文化宏观事件、4 时段榜单及 403 异动熔断（`02` / `03` / `04` / `05`）。
- [x] **嘉信美股现货交易闭环**：已覆盖 `TradingService` 5 模式、15s 账户购买力缓存、订单参数交叉限制、`$25,000` 限额与防做空、180s 单次预检令牌、600s 幂等锁、改撤单、模拟/演练账本与成交触发刷新（`01` / `03` / `04` / `06`）。
- [x] **认证、权限与访客演示模式**：已覆盖 PBKDF2 与旧 SHA-256、Cookie+Bearer 双轨、8 次/300s IP 限流、无 Auth Hint 进 Demo、`data-demo=1` 自动升权与 Demo vs Live 10 处契约差异（`01` / `04` / `05` / `06`）。
- [x] **运维、CLI、配置热更新与 Android 壳**：已覆盖三层配置覆盖与 13 项热更新、8 个 CLI 子命令、`release.ps1` / `deploy.py` / `rollback.sh` / `live_check.py` / `socks5_proxy.py`、`MainActivity` 桥接与 `latest.json` 自更新（`02` / `03` / `04` / `06` / `07`）。
- [x] **边界条件、缺陷分级与重建规划**：已记录 16 类边界场景、P0–P3 实证问题清单、目标六边形架构、重构 ER 图、安全/客户端/运维升级策略与 Phase 0–4 无损迁移路线图（`07-edge-cases-issues-and-rebuild-plan.md`）。
