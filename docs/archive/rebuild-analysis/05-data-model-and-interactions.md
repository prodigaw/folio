# 05 · 数据库实体关系、领域模型与前后端数据交互

> 本文档完整还原系统的数据精度模型、SQLite 物理 Schema、`kv` 隐式文档实体、逻辑 ER 关系、内存缓存策略，以及前端 `api/client.ts` 与 Pinia Store 的数据流转和契约差异。

---

## 1. 核心领域模型与金融计算公式字典

### 1.1 高精度数值处理（`schwab_sync/models.py`）
系统统一使用 Python `decimal.Decimal` 处理一切资金与股数，严禁使用二进制 `float` 参与计算与落库：
- **`D(value, default=ZERO)`**：清洗字符串中的 `,`、货币符号（`$`/`¥`/`€`/`£`）、不间断空格、Unicode 负号（`−`）、会计括号负数（`(123.45)` → `-123.45`），并主动拒绝 `NaN`/`Infinity`。
- **舍入规则**：`q2` 保留 2 位小数（金额）、`q4` 保留 4 位小数（股数/平均成本），统一采用 **`ROUND_HALF_UP`**；`fmt_qty` 在 `q4` 后消除无意义尾零且杜绝 `"-0"` 输出。
- **核心实体**：
  - `Position`：核心字段（`symbol`, `quantity`, `avg_cost`, `account`, `asset_type`, `description`, `currency`, `source`, `as_of`）+ 运行期字段（`last_price`, `prev_close`, `quote_source`, `quote_as_of`, `quote_error`, `fund`, `lots`）。**序列化特征**：`to_dict()` 不输出 `source` 与 `prev_close`，并将 `last_price` 强制 `q2` 截断。
  - `Portfolio`：聚合 `positions` + `cash`，区分 `priced`（仅 `last_price is not None`）与全量持仓。
  - `TokenSet`（`brokers/tokens.py`）：`access_token`（默认 1800s）、`refresh_token`（7d）、`access_expires_at`、`refresh_expires_at`、`scope`、`token_type`、`obtained_at`。

### 1.2 全系统计算公式与客户端口径分叉对照表

| 指标名称 | 后端权威公式（所在模块） | 前端独立/重复计算公式（所在模块） | 口径差异与隐患 |
| :--- | :--- | :--- | :--- |
| **持仓成本** `cost_basis` | `q2(quantity * avg_cost)` (`models.py`) | — | 无 |
| **持仓市值** `market_value` | `q2(quantity * last_price)`；未报价返 `None` | — | 无 |
| **浮动盈亏与比例** | `q2(mv - cb)`；`pl / cb * 100` (`cb=0` 返 `None`) | — | 后端组合级浮盈分母只含已报价持仓 `priced_cost_basis` |
| **组合总资产** `total_assets` | `q2(market_value + cash)` | `portfolio.total_assets ?? (market_value + cash)` (`stores/portfolio.ts`) | 正常一致 |
| **个股权重** `weight` | `q2(mv_val / total_mv * 100)` (`models.py`) | 前端在缺失时兜底用 `mv / total_mv * 100` | 分母仅含股票总市值，**不含现金**；未报价持仓在 `total_mv>0` 时得 `0.0` |
| **今日涨跌幅** `dayChangePct` | 仅计算个股 `(last - prev) / prev * 100`；组合只返 `day_change` 金额 | `day_change / (market_value - day_change) * 100` (`stores/portfolio.ts`) | 组合今日涨跌幅完全由前端推算 |
| **总收益/波动/回撤/胜率** | `compute_metrics()` (`analytics.py`)：基于日末含现金净值比值（非 TWR）；年化波动 `pstdev(active_rets) * sqrt(252) * 100`；胜率统计非零日 | `EquityCurveChart.vue` 另自行用筛选首尾点算 `(last/base - 1) * 100` | ① 后端仅对 `6m`/`1y` 算指标，导致首页默认 `1m` 显示 `—`；② 出入金扭曲收益；③ 图表顶部实时涨跌与底部后端指标可能分叉 |
| **年化股息与组合股息率** | 仅下发个股 `div_ps_ttm`（过去 365 天之和）、`divy`、`next_ps` | `annualDividend = Σ(div_ps_ttm * qty_num)`；`yield = annual / market_value * 100`；缺 `next_ps` 时用 `div_ps_ttm / div_count` 或 `/ 4` 推算 | `DetailDividends.vue` 直接读原始 `fund.next_ps`/`fund.divy`，导致与持仓页推算值显示不一致；`DividendBarChart` 用现持股数反推过去 12 个月派息 |
| **K 线技术指标** | 无 | 全由 `utils/indicators.ts` 计算：`SMA5/20`、`BOLL(20,2)` 总体标准差、`MACD(12,26,9)` A股 2 倍柱、`RSI(14)` Wilder 平滑 | K 线横轴时间戳混合 `America/New_York`（分时）与 `UTC`（日/周 K `toBizDay`） |
| **其他前端独有计算** | 无 | `top5Concentration`（`AllocationCard`）、按 `lots` 分账户市值（`AllocationDonut`）、`w52Pct` 52 周分位与分析师目标价空间（`DetailFundamentals`）、主力资金占比（`DetailDividends`）、持仓盈亏贡献（`RiskPanel`） | 均依赖前端视图组件内局部计算，无跨端一致性保障 |

---

## 2. SQLite 物理数据库 Schema（`SCHEMA_VERSION = 4`）

物理数据库位于 `<data_dir>/state.db`（`--mock` 模式下位于 `<data_dir>/mock/state.db`）。

### 2.1 连接、并发与迁移机制（`schwab_sync/store/db.py`）
- **连接配置**：单进程持久单连接（`check_same_thread=False`, `timeout=30`, `isolation_level=None`），开启 `PRAGMA journal_mode=WAL`、`synchronous=NORMAL`、`busy_timeout=30000`、`foreign_keys=ON`（但全库无任何外键约束）。
- **锁与事务**：`read()` 与 `transaction()` 共用一把 `threading.RLock()`（阻塞同进程读写并发）。写事务显式执行 `BEGIN IMMEDIATE`，同一线程嵌套进入自动切为 `SAVEPOINT sp_{depth}`，防止 WAL 模式下读升写触发 `SQLITE_BUSY`。
- **版本迁移史（`_migrate`）**：通过 `PRAGMA user_version` 管理并兼容老库幂等补列：
  - `v0 → v1`：`quotes` 表补 `extra TEXT`。
  - `v1 → v2`：`positions` 表补 `lots TEXT NOT NULL DEFAULT ''`。
  - `v2 → v3`：`snapshots` 与 `snapshots_intraday` 表补 `cash TEXT NOT NULL DEFAULT '0'`。
  - `v3 → v4`：`snapshots` 与 `snapshots_intraday` 表补 `total TEXT NOT NULL DEFAULT '0'` 并按 `q2(market_value + cash)` 回填历史行。

### 2.2 全量 10 张物理表定义

| 表名 | 核心字段与类型 | 主键 / 约束 / 索引 | 业务说明与隐藏写入行为 |
| :--- | :--- | :--- | :--- |
| **`positions`** | `account TEXT`, `symbol TEXT`, `asset_type TEXT`, `description TEXT`, `quantity TEXT`, `avg_cost TEXT`, `currency TEXT`, `source TEXT`, `as_of TEXT`, `lots TEXT` | `PRIMARY KEY (account, symbol)` | 金额数量均为 Decimal 字符串。`apply()` 全量对比，未变行跳过 `UPDATE`（冻结 `as_of`），消失行直接硬删除；`lots` 为空时读库兜底合成单账户 lot |
| **`quotes`** | `symbol TEXT`, `last TEXT`, `prev_close TEXT`, `source TEXT`, `as_of TEXT`, `error TEXT`, `extra TEXT` | `PRIMARY KEY (symbol)` | 写入使用 `COALESCE(excluded.extra, quotes.extra)`，保护 Moomoo REST 32 项深度指标不被新浪兜底抹除 |
| **`fundamentals`** | `symbol TEXT`, `data TEXT`, `updated_at TEXT` | `PRIMARY KEY (symbol)` | `data` 存完整基本面 JSON（含分红、板块、ETF 持仓、行业分布、拆股、回购）；`get_all()` 读取时动态注入 `"_updated_at"`；按现持仓清理退仓标的 |
| **`watch_state`** | `symbol TEXT`, `group_name TEXT`, `added_by_us INTEGER`, `present INTEGER`, `last_action TEXT`, `last_action_at TEXT`, `last_error TEXT` | `PRIMARY KEY (symbol)` | **主键仅为 `symbol`**（不支持同时追踪多个分组）。`added_by_us` 在同组保持时保留原值，仅换组或 `remove` 成功时归零 |
| **`events`** | `id INTEGER`, `ts TEXT`, `level TEXT`, `kind TEXT`, `message TEXT`, `payload TEXT` | `PRIMARY KEY AUTOINCREMENT (id)` | 记录同步、交易、认证、系统事件；每次写入自动裁剪保留最新 ~2,001 条 |
| **`orders_seen`** | `order_id TEXT`, `status TEXT`, `filled_qty TEXT`, `updated_at TEXT` | `PRIMARY KEY (order_id)` | 记录嘉信已见成交订单（`check_fills` 用），**无任何容量裁剪策略** |
| **`kv`** | `key TEXT`, `value TEXT` | `PRIMARY KEY (key)` | JSON 通用键值对存储，实质承载系统**一半以上的隐式业务表** |
| **`snapshots`** | `day TEXT`, `market_value TEXT`, `cost_basis TEXT`, `unrealized_pl TEXT`, `day_change TEXT`, `cash TEXT`, `total TEXT`, `updated_at TEXT` | `PRIMARY KEY (day)` | `day` 为展示时区日期（`YYYY-MM-DD`），`total = mv + cash`；按传入 `day` 向前保留 **450 天** |
| **`snapshots_intraday`** | `ts INTEGER`, `market_value TEXT`, `cost_basis TEXT`, `unrealized_pl TEXT`, `day_change TEXT`, `cash TEXT`, `total TEXT` | `PRIMARY KEY (ts)` | 10 分钟对齐 Unix 秒时间戳；保留最近 **40 天** |
| **`cash_history`** | `id INTEGER`, `ts INTEGER`, `total TEXT`, `by_account TEXT`, `source TEXT` | `PRIMARY KEY AUTOINCREMENT (id)` + **`idx_cash_history_ts (ts DESC)`** | **全库唯一的二级索引**。写入时与上一条比对 `(total, by_account)` 去重；保留最新 500 条 |

---

## 3. `kv` 表隐式业务实体字典（12 个关键实体）

除 10 张物理表外，`kv` 表存储了 12 类核心业务状态与账本数据（均以 JSON 序列化存储）：

| `kv.key` | 写入方 | 读取方 | JSON 结构与用途 | 裁剪 / 留存策略 |
| :--- | :--- | :--- | :--- | :--- |
| `settings_override` | `routers/system.py` | `runtime.py`, `routers/system.py` | 仅保存相对启动基线的配置差异字典（不含 `group`） | 恢复默认时删除 |
| `moomoo_group_override` | `SyncEngine.set_group()` | `SyncEngine.group` | 字符串：运行时热切换的 moomoo 自选分组名 | 恢复默认时清除 |
| `csv_positions` | `CsvSource.import_text()` | `CsvSource.fetch()`, `sync.py` | `list[dict]`：最近一次成功导入的持仓原始数组（合并前） | 每次新导入全量覆盖 |
| `csv_cash` | `save_api_cash()`, `CsvSource`, `cash_mark_stale()` | `SyncEngine.cash_balance()` | `{total, by_account, source, as_of, stale}`（**API 与 CSV 共享此槽位**） | 永久留存至下次覆盖 |
| `last_position_sync` | `SyncEngine.refresh_positions()` | `SyncEngine.status_payload()` | `{at, count, trigger, changed, ms}` | 永久覆写 |
| `last_watch_sync` | `SyncEngine.sync_watchlist()` | `SyncEngine.status_payload()` | `{at, added, removed, failed, skipped?}` | 永久覆写 |
| `trading_calendar` | `InsightService.refresh_trading_days()` | `runtime.py` 恢复至 `timeutil` | `{rows, source, start, end, updated_at}` | 12h 周期刷新 |
| `insight_calendar:{days}` | `InsightService.calendar()` | `InsightService.calendar()` | 聚合后的财报、分红、拆股、回购与宏观日历对象 | 内存 TTL 30m；KV 永久兜底 |
| `insight_movers` | `InsightService.movers()` | `InsightService.movers()` | 当前/最近时段 Top 100 异动与持仓交集 | 内存 TTL 3m；KV 永久兜底 |
| `insight_unusual` | `InsightService.unusual()` | `InsightService.unusual()` | `{flags, checked, updated_at, errors}` | 内存 TTL 1h；KV 永久兜底 |
| `trade_mock_orders` | `TradingService` (`mock` 模式) | `TradingService.list_orders()` | `list[dict]`：`MOCK-*` 模拟委托完整账本 | 每次最多保留 **100 条** |
| `trade_dry_run_orders` | `TradingService` (`dry_run` 模式) | `TradingService.list_orders()` | `list[dict]`：`DRY-*` 演练委托完整账本 | 每次最多保留 **100 条** |

---

## 4. 数据库逻辑实体关系图与缓存/留存治理

```mermaid
erDiagram
    POSITIONS {
        text account PK "多账户合并以加号拼接"
        text symbol PK
        text quantity "Decimal字符串"
        text avg_cost "Decimal字符串"
        text lots "JSON: 分账户数量成本数组"
    }
    QUOTES {
        text symbol PK
        text last
        text prev_close
        text extra "JSON: 32项估值与盘外数据"
    }
    FUNDAMENTALS {
        text symbol PK
        text data "JSON: 分红/板块/ETF持仓与分布"
        text updated_at
    }
    WATCH_STATE {
        text symbol PK
        text group_name
        int added_by_us "1=由系统添加 0=手动"
        int present
    }
    SNAPSHOTS {
        text day PK "YYYY-MM-DD"
        text market_value
        text cash
        text total "mv + cash"
    }
    SNAPSHOTS_INTRADAY {
        int ts PK "600s对齐时间戳"
        text market_value
        text cash
        text total
    }
    CASH_HISTORY {
        int id PK
        int ts "有DESC二级索引"
        text total
        text by_account "JSON"
    }
    ORDERS_SEEN {
        text order_id PK
        text status
        text filled_qty
    }
    EVENTS {
        int id PK
        text level
        text kind
        text payload
    }
    KV_IMPLICIT {
        text key PK "csv_cash/trade_*_orders/insight_*"
        text value "JSON负载"
    }

    POSITIONS ||--o| QUOTES : "按 symbol 关联报价"
    POSITIONS ||--o| FUNDAMENTALS : "按 symbol 关联基本面及ETF成分"
    POSITIONS ||--o| WATCH_STATE : "按 symbol 对齐自选股归属"
    POSITIONS }o..|| KV_IMPLICIT : "csv_positions / csv_cash 供源"
    SNAPSHOTS }o..o{ CASH_HISTORY : "按时间点汇总总资产现金"
    ORDERS_SEEN }o..o{ POSITIONS : "新成交触发持仓刷新"
```

### 4.1 内存缓存与磁盘留存治理总表
| 存储层级 | 对象名称 | 容量上限 / 保留窗口 | TTL / 冷却 | 并发保护 |
| :--- | :--- | :--- | :--- | :--- |
| **SQLite 物理表** | `snapshots` / `snapshots_intraday` / `events` / `cash_history` | 450 天 / 40 天 / ~2,001 条 / 500 条 | — | `Database.lock` (`RLock`) |
| **SQLite 物理表** | `orders_seen` / `positions` / `quotes` | 无自动裁剪（`positions` 随快照全量替换） | — | `Database.lock` (`RLock`) |
| **SQLite `kv`** | `trade_mock_orders` / `trade_dry_run_orders` | 各 100 条 | — | **缺少跨读改写锁（竞态风险）** |
| **服务端内存** | `ProfileService._detail_cache` | 256 项 (FIFO) | 10 分钟 | 服务锁 |
| **服务端内存** | `TradingService._accounts_cache` / `_previews` / `_idempotency` | 无上限 / 200 项 / 500 项 | 15s / 180s / 600s | `TradingService._lock` |
| **服务端内存** | `app.state.kline_cache` | 256 项 (FIFO) | Auth 20s / Demo 60s（**混用**） | 事件循环单线程（无锁） |
| **服务端内存** | `DemoOverlayService.quote_cache` | 300 项 (FIFO) | 20s（失败 120s 冷却） | `threading.Lock` |
| **服务端内存** | `AuthManager.failures` / `pages._dist_cache` | 1,024 IP / 1 份 HTML | 300s 滑窗 / `st_mtime` 失效 | 事件循环单线程 |
| **服务端文件** | `data/logs/app.log` | 2 MB × 4 份轮转 | Windows 多进程锁定失败则静默跳过 | `SafeRotatingFileHandler` |
| **浏览器存储** | `localStorage["folio.snapshot.v2"]` | 1 份瘦身快照（260 点曲线、8 条事件） | 24 小时过期（按 `demo` 隔离） | 客户端读写节流 45s |

---

## 5. 前后端数据交互全解

### 5.1 HTTP 客户端机制（`frontend/src/api/client.ts`）
- **认证注入**：自动读取 `localStorage["folio.token"]`，若 `exp * 1000 <= Date.now()` 自动清理；否则附加 `Authorization: Bearer <token>`，所有请求附带 `credentials: "same-origin"`（携带 `HttpOnly` Cookie）及 `cache: "no-store"`。**未发送任何 CSRF Token 头**。
- **超时矩阵**：默认 `30s`；`symbolDetail` `40s`；`xray`/`calendar` `45s`；`sync`/`refreshFundamentals`/`importCsv` `120s`。
- **重试策略**：**仅 `GET` 请求在首次失败时重试 1 次**（网络/中断延迟 `500ms`、HTTP `502`/`503`/`504` 延迟 `600ms`）；所有写操作（`POST`/`PUT`/`DELETE` 含交易下单）**严禁自动重试**。
- **401 统一注销与误杀隐患**：收到任意非登录接口的 `401` 即清空 `localStorage` 令牌并在 `2,000ms` 防抖窗口内回调 `onUnauthorized` 跳登录页——**但未判断响应体 `need_login: true` 还是 `code: "schwab_auth"`**，导致嘉信上游授权过期时把用户从 Folio 本身强制登出。
- **局部降级解析**：仅 `unusual` 与 `symbolDetail` 设置 `allowPartial: true`，允许 `ok: false` 时仍返回已获取数据；其余接口一旦 `!res.ok || data.ok === false` 即抛 `ApiError`（对 FastAPI 422 数组型 `detail` 无法解析具体字段错误，一律回退 `"请求失败（422）"`）。

### 5.2 Pinia 4 大 Store 与防竞态机制（`frontend/src/stores/`）
- **`useAppStore`**：管理启动 `boot` 配置、用户外观与图表面板偏好、Toast 队列（最多 3 条 3.4s）、全局 `confirmDialog` Promise、登录/退出/进 Demo 模式（`resetSessionStores()` 会联动重置其他 3 个 Store）。
- **`usePortfolioStore`**：持有核心 `StateResponse`、`curveRows` 与 60s 区间缓存。使用 `stateSeq` 与 `curveSeq` 递增序列号拦截过期响应覆写，提供 2s `loadState` 防抖、单飞复用及后台轮询错误 Toast 节流；本地持久化主动剔除厚重字段后写入 `folio.snapshot.v2`。
- **`useInsightStore`**：内置 5 模块内存级缓存 TTL（`xray` 5m、`calendar` 10m、`movers` 2m、`unusual` 15m、`risk` 5m），使用 `inflight` Map 合并并发请求与 `reqSeq` 防脏写；`invalidateAll()` 仅清时间戳保留旧界面避免闪烁。
- **`useTradeStore`**：管理交易状态、账户列表、订单列表、12 项前端活跃状态判定、`TradeDraft` 模态状态。**缺陷**：`loadAccounts` 单飞判断有逻辑漏洞（冷启动 `accounts.length === 0` 时并发不合并），`loadOrders` 缺少 `reqSeq` 乱序防护，且 `afterOrderMutated()` 重刷订单时漏传用户当前选择的 `days`（默认 `14` 会覆盖 `3`/`30`）。

### 5.3 浏览器 `localStorage` 键清单（不使用 `sessionStorage` 与 `IndexedDB`）
共 14 项：`folio.token`、`folio.user`、`folio.token_exp`、`folio.snapshot.v2`、`folio.theme`、`folio.updown`、`folio.privacy`、`folio.refreshSec`、`folio.tableView`、`folio.posLayout`、`folio.klineRange`、`folio.subInd`、`folio.boll`、`folio.curveRange`。

### 5.4 轮询、页面可见性与重连机制（`frontend/src/App.vue`）
- 按 `app.refreshSec`（`5`–`60s`）周期后台静默拉取 `/api/state`，但当 `document.visibilityState !== "visible"` 或处于 `detail`/`login` 路由时暂停（**缺陷**：`DetailView` 停留期间头部市值与同步时间冻结不刷新；网络断开后 `pf.offline=true` 时仍以固定高频不断请求，无指数退避；活跃交易委托从不自动轮询）。
- `visibilitychange` 切回前台且距离上次拉取超过 `refreshSec` 时立即补刷；`online` 事件触发强刷。

### 5.5 前后端类型与契约漂移总表（`frontend/src/types/api.ts` vs 后端真实响应）
1. **活跃订单状态集合不一致**：前端 `ACTIVE_ORDER_STATUSES` 含 12 项（多出 `NEW`、`PENDING_REPLACE`、`PENDING_CANCEL`），后端 `services/trading.py` 仅定义 9 项。
2. **`EquityMetrics` 缺失与废弃字段**：前端类型缺少后端返回的 `underwater: Array<{day, pct}>`，却声明了已废弃的 `monthly[].key`。
3. **`UnusualResponse` 误读字段**：前端类型声明且界面读取 `denied?: boolean`，后端实际从不发送该字段（只发 `ok: false` + `message`），且前端类型漏掉了 `message`、`checked`、`updated_at`、`errors`。
4. **`MoversResponse` 幽灵字段**：前端声明并部分依赖 `by_session`，后端仅按当前时段返回单一 `board`/`top` 且额外附带 `note`、`errors`、`MoverItem.price`。
5. **`CalendarResponse` / `MacroEvent` 漏字段**：前端声明了无用的 `MacroEvent.date`，漏掉 `raw_title`、`ts`、`country`、`updated_at`、`count`、`errors`。
6. **`FundInfo` 漏字段**：漏掉 `splits` 与 `buybacks`。
7. **`XrayFund.holdings` 联合类型误标**：声明为 `number | EtfHolding[]`，后端实际恒为整数 `number`。
8. **`ImportCsvResponse` 漏字段**：漏掉后端返回的 `positions` 与 `watchlist` 摘要。
9. **Visitor Demo 与 Live 响应的 10 处结构差异**：详见 `06-api-and-integrations.md` 及 `07-edge-cases-issues-and-rebuild-plan.md`（如 Demo `state` 缺 `status.trading`、Demo ETF `fund.holdings` 是数字而 Live 是列表、Demo `lots` 恒空、Demo `xray.stocks[].via` 恒空、Demo `equity-curve` 缺 `cash`/`total` 等）。
