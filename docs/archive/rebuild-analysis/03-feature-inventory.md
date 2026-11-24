# 03 · 全量功能模块清单与隐藏业务逻辑

> 本文档按 M1–M9 九大功能域列出当前产品的全部显式功能模块，并在第 2 章专门拆解**仅通过网页与操作无法察觉、必须逐行审计源代码才能发现的 25 项隐藏业务逻辑**。

---

## 1. 全量功能模块清单（M1–M9）

| 模块编号 | 子功能名称 | 用户 / 触发入口 | 后端核心代码 | 前端核心代码 | 环境限制（Demo / CSV / OpenD / Mock） | 核心业务规则摘要 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **M1.1** | 单用户登录鉴权 | `/login`、`#/login`、`/api/auth/*` | `web/auth.py`, `web/security.py`, `passwords.py`, `web/routers/auth.py` | `views/LoginView.vue`, `stores/app.ts`, `api/client.ts` | 鉴权关闭时全员放行（`user="local"`） | PBKDF2-SHA256（60 万次）+ 旧 SHA-256 兼容；Cookie 与 Bearer 共用 30 天无状态 HMAC 令牌；8 次/300s IP 限流 |
| **M1.2** | 访客自动演示模式 | 匿名直访 `/` 或 `/me/`、`/login` 点访客体验 | `web/demo_data.py`, `web/demo_service.py`, `web/security.py` | `stores/app.ts`, `App.vue` | 仅在开启鉴权且**无认证提示**时激活 | 放行 `GET` 12 组白名单接口；展示 8 只固定模拟持仓，并对 23 只 `demo_universe` 标的叠加线上实时 moomoo 行情与 K 线 |
| **M1.3** | 进程级 `--mock` 沙盒 | CLI `run/sync --mock`、`demo.bat` | `runtime.py`, `services/sources.py`, `services/sync.py` | 全应用透明消费 | 隔离至 `<data_dir>/mock/state.db` | 使用 `MockSource` + 正弦模拟行情 + 模拟 K 线 + 模拟基本面，启用 `TradingService(mock=True)` |
| **M2.1** | 嘉信 API 持仓与现金同步 | 后台调度 `30s/300s`、手动刷新、`cli sync` | `brokers/schwab.py`, `services/sources.py`, `store/repositories.py` | `SyncHealthCard.vue`, `AppTopNav.vue` | 需 `mode=api` 且完成 OAuth | 拉取多账户持仓与 `currentBalances` 现金；ETF 自动归一化；跳过净空头与零股；按代码跨账户加权合并并保留 `lots` |
| **M2.2** | 嘉信 CSV 导入解析 | 设置页 / 持仓页打开 `ImportCsvModal`、`cli import-csv` | `brokers/schwab_csv.py`, `services/sources.py`, `web/routers/sync.py` | `modals/ImportCsvModal.vue` | **仅 `mode=csv` 可用**；`api` 与 `--mock` 报错 400 | 限制 `<=3 MB` 及 `.csv`/`.txt`；支持文件内多账户横幅与重复表头；两轮列匹配；识别正负现金与融资借方；空持仓护盾防误清空 |
| **M2.3** | 现金流水追踪 | 每次持仓同步 / CSV 导入 | `services/sources.py`, `store/repositories.py` | 展示总现金与各账户覆盖 | API 与 CSV 共用 `kv["csv_cash"]` | 缺失现金行时 `cash_mark_stale()` 保留旧现金；变更时记录 `cash_history` 并自动与最后一条去重（上限 500 条） |
| **M3.1** | moomoo 自选股分组校验 | 后台 600s 对账、`POST /api/watchlist/preview` | `services/sync.py`, `brokers/moomoo_*.py` | `SyncHealthCard.vue` | 需 `moomoo.enabled=true` | 校验目标自选分组是否已存在于 moomoo App（OpenAPI 不可建组），计算 `desired` 与 `actual` 差集 |
| **M3.2** | 自选股镜像同步引擎 | 持仓变动 45s 防抖后、定时对账、手动对齐 | `services/sync.py`, `brokers/protocols.py`, `store/repositories.py` | `SyncHealthCard.vue`, `SyncConfigForm.vue` | 支持 `dry_run` 仅记录不实际修改 | 支持 `mirror`/`additive`、`ours`/`all`；基于 `watch_state.added_by_us` 保护手动自选；分批（100/200）写入遇致命错熔断、普通错降级单票重试 |
| **M4.1** | 多通道实时行情抓取 | 后台 20s/300s、手动刷新、下单前补齐 | `services/quotes.py`, `brokers/moomoo_*.py` | 所有资产与详情页 | REST 400/批（含 32 项 `extra`）；OpenD 200/批（无 `extra`） | 根据美东交易日历识别盘前/盘中/盘后/夜盘，优先选取对应延展盘价格 |
| **M4.2** | 新浪美股兜底行情 | moomoo 缺失/故障、`provider=sina` | `services/quotes.py`, `store/repositories.py` | 自动无感消费 | 仅支持 `^[A-Z]{1,6}$` 纯字母美股 | 全局 60s 冷却防封，每次上限 80 只（40/批），GBK 解码；入库通过 `COALESCE` 保留旧 `extra` |
| **M5.1** | 双粒度资产净值快照 | 每次行情刷新成功（市值+现金>0） | `services/sync.py`, `store/repositories.py` | `OverviewHero.vue` | 纯现金账户（现金>0）同样记录 | 盘中每 `600s`（10 分钟）记桶保留 40 天；日快照按展示时区落库保留 450 天 |
| **M5.2** | 净值曲线与绩效风险分析 | 首页 5 区间切换、洞察风控 Tab | `services/equity.py`, `services/analytics.py` | `EquityCurveChart.vue`, `RiskPanel.vue` | `1d`/`1w`/`1m` 无 `metrics`，仅 `6m`/`1y` 有 | 盘中区间按桶重采样并前向填充防断崖；计算累计收益、最大回撤、峰值/谷底/恢复日、水下线、年化波动率、日胜率、月度收益 |
| **M6.1** | 多周期交互 K 线与技术指标 | 标的详情页 `/s/:symbol` | `brokers/moomoo_rest.py`, `web/routers/portfolio.py` | `KlineChart.vue`, `useKlineChart.ts`, `utils/indicators.ts` | **仅 moomoo REST 通道可用**（OpenD 报 503） | 服务端缓存 20s（Demo 60s），拉取日/周/60m/5m 最多 370 根；前端计算 SMA5/20、BOLL(20,2)、MACD、RSI14 并绘制私有成本线 |
| **M6.2** | 深度基本面与个股研究 | 后台 30m 轮询、进入详情页 `/s/:symbol` | `services/profile.py`, `services/gics.py` | `DetailFundamentals.vue`, `DetailDividends.vue` | **仅 moomoo REST 通道可用** | 静态资料 12h 刷新（分红/板块/ETF 持仓/分布/风格箱）、7d 刷新拆股回购；详情页实时拉估值/评级/做空/资料/资金流（10m 缓存，上限 256） |
| **M7.1** | ETF X-Ray 底层穿透 | 洞察中心 `/insight/xray` | `services/xray.py`, `services/gics.py` | `XrayPanel.vue` | 依赖 REST 采集的 ETF 持仓与行业分布 | 按分账户 `lots` 比例分摊；成分占比 `>=30%` 视为可穿透，超 100% 归一化；合并直接与间接持仓（`mixed`），余数生成 `residual`；映射 GICS 11 行业 |
| **M7.2** | 组合分红分析与预测 | 总览、持仓分红视图、洞察分红 Tab | `services/gics.py` | `DividendPanel.vue`, `DividendBarChart.vue` | Demo 提供合成 4 季历史；实时靠 REST | 后端汇总过去 365 天 TTM 派息与未来已宣告除息；**前端独立派生**组合股息率、月均现金流、12 月趋势图及单期推算 |
| **M7.3** | 14 天事件日历、榜单与异动 | 洞察中心、首页近期关注 | `services/insight.py`, `timeutil.py` | `CalendarPanel.vue`, `MoversPanel.vue`, `UpcomingCard.vue` | **仅 moomoo REST 通道可用**（异动需 F10 权限） | 财报按 7 天分段取 Top 300 过滤持仓；宏观取 ≥2 星前 6 条并中文化；盘外 4 时段 Top 100 交集；前 40 重仓近 7 日异动（403 熔断 1h） |
| **M8.1** | 嘉信现货交易两步下单/改单 | 持仓页、详情页、命令面板、`OrdersPanel` | `services/trading.py`, `brokers/schwab.py`, `web/routers/trade.py` | `TradeOrderModal.vue`, `stores/trade.ts` | **访客 Demo 禁用**；需 `trading.enabled=true` 或 `--mock` | 强制预检生成 180s 单次 `preview_token`（绑定参数 SHA-256 指纹），配合 600s `idempotency_key` 提交；支持 4 订单类型×4 时段×2 有效期校验与模拟/演练账本 |
| **M8.2** | 委托查询、撤单与成交反推 | `OrdersPanel.vue`、详情页、后台 20s/60s 轮询 | `services/trading.py`, `services/sync.py`, `store/repositories.py` | `OrdersPanel.vue`, `DetailView.vue` | 读接口仅需登录（未校验 `trading.enabled`） | 20 态订单归一化与加权成交均价；后台 `check_fills` 通过 `orders_seen` 检测新成交并触发立刻刷新持仓 |
| **M9.1** | CSV 导出与公式防注入 | 持仓页/设置页导出、命令面板 | `services/export.py`, `web/routers/portfolio.py` | `api/client.ts` | Demo 与 Live 均可用 | UTF-8 BOM + CRLF，16 列持仓数据 + 正现金合成 `CASH` 行；文本首字符 `= + - @ \t \r` 加单引号防公式注入；Android 自动切换原生下载 |
| **M9.2** | 热配置、8 协程调度与运维 | 设置页、`cli.py`、`scripts/*` | `config.py`, `services/scheduler.py`, `services/oauth.py`, `cli.py` | `SettingsView.vue`, `SyncConfigForm.vue` | Demo 下热配置只读 | 13 项白名单配置热生效（不改 `config.yaml`）；8 协程调度（含 3h 保活、6h 动态日历）；8 个 CLI 子命令及远程发版/备份/双层回滚脚本 |

---

## 2. 隐藏业务逻辑专章（代码级逆向发现 · 共 26 项）

以下全部业务规则均**无法从界面 UI 直接看出**，必须逐行阅读源码才能识别，并在系统重建时必须显式决策保留或重构：

1. **访客 Demo 与过期用户的精准分流（`AuthManager.has_auth_hint` — `web/security.py:220-234`, `web/server.py:172-189`）**
   - 中间件并非简单地“未登录就进 Demo”。只有当请求**既不带 `panel_session` Cookie、也不带 `Authorization` 头**时，才判定为匿名访客并放行进入 Demo 模式；一旦携带了任意失效/篡改的 Cookie 或 Header，系统立即判定 `has_auth_hint=True`，拒绝降级 Demo，强制拦截返回 `401` 或 `302 /login`。
2. **Android WebView `/me/` 初始 Demo 态自动升权（`frontend/src/App.vue:114-124`, `stores/app.ts:292-315`）**
   - 因为 `/me/` 在服务端放行且首次冷启动可能 Cookie 尚未同步，`server` 会下发 `data-demo="1"`。前端挂载后若检测 `localStorage["folio.token"]` 存在未过期 Bearer 令牌，会主动调用 `GET /api/auth/me` 校验；一旦成功，立刻把 `app.isDemo` 置为 `false`，清空演示快照并重新拉取所有者真实持仓。
3. **访客 Demo 混合叠加真实生产行情与 K 线（`web/demo_service.py:29-245`）**
   - 访客 Demo 并非纯粹静态假数据：服务端允许访客调用线上真实已连接的 `moomoo` 通道，但严格白名单锁定仅限 `demo_universe()`（8 只模拟持仓 + VOO/SCHD 前 10 大成分股共 **23 个去重代码**）进行 `20s` 快照行情与 `60s` K 线缓存叠加；若上游故障则触发 `120s` 冷却并回退至基于每日确定性 SHA-256 种子生成的伪行情。
4. **`WatchRepository` 的“归属粘性”与手动防误删机制（`store/repositories.py:347-355`）**
   - 同步 moomoo 自选股时，`watch_state` 表的 `added_by_us` 字段承担精细的归属管理：对于“早已存在于目标分组且本次维持保留（`action="keep"`）”的代码，代码传入 `added_by_us=False`，仓储层**故意忽略 `False` 并保留库中原有的 `added_by_us` 值**（因此系统先前加过的股票即便重启也不丢失“由我添加”标记，而用户自己手工在 App 加的股票保持 `0` 永不被 `ours` 模式清理）；仅当**切换分组**或**执行过 `remove` 移出操作且 `present=0`** 时，才把 `added_by_us` 清零——防止用户稍后手动加回该股时被误删。
5. **未变更持仓跳过写库导致的 `as_of` 时间冻结（`store/repositories.py:88-96`）**
   - `PositionRepository.apply()` 在判断 `(asset_type, description, quantity, avg_cost, currency, source, lots_json)` 与数据库完全一致时直接 `continue` 跳过 `UPDATE`。隐藏副作用是数据库行上的 `as_of` 时间戳**停留在“上次持仓发生变化的时刻”**，而非“最近一次核对同步时间”（同步时间需另读 `kv["last_position_sync"]`）。
6. **`aggregate_by_symbol()` 合成主键引发的伪变动与数据丢弃（`models.py:177-234`）**
   - 当同一只股票在嘉信多个子账户持有时，合并函数的 `account` 字段会用 `"+"` 拼接排序后的账号（如 `"…4402+…8801"`），并连同 `symbol` 一起作为 SQLite `positions` 表联合主键。隐藏隐患：① 如果用户清仓其中一个子账户，合并后主键变成 `"…8801"`，`apply_positions` 会误报一对 `removed` + `added` 事件；② 代码在 `len(group) > 1` 分支创建新 `Position` 时**未复制 `last_price`、`prev_close`、`quote_*` 和 `fund` 字段**。
7. **未报价持仓的隔离与权重分母口径（`models.py:247-344`）**
   - `Portfolio` 计算总市值（`market_value`）和浮盈成本基数（`priced_cost_basis`）时**仅统计 `last_price is not None` 的已报价持仓**，避免暂无行情的新股或退市股把组合浮盈拉成 `-100%`；但在 `cost_basis` 总成本中仍计入未报价持仓，在 `to_dict()` 中若整体 `total_mv > 0`，未报价持仓会被赋值为 `"weight": 0.0`（而非 `null`），且所有持仓 `weight` 分母均为**权益总市值**，不包含现金。
8. **Schwab ETF 类型二次归一化与零成本隐式回退（`brokers/schwab.py:534-568`）**
   - 嘉信官方 API 返回的 ETF 往往外层标为 `assetType = "COLLECTIVE_INVESTMENT"`、内层 `instrument.type = "EXCHANGE_TRADED_FUND"`；解析器在入库前主动将其归一化为 `"ETF"`。此外当 API 的 `averagePrice` 为 `None` 或 `0` 时，静默回退读取 `averageLongPrice`；遇到净空头（`quantity < 0`）在 API 解析时记警告跳过、在 CSV 解析时静默跳过。
9. **Schwab CSV 智能解析、多账户横幅与防误清空（`brokers/schwab_csv.py`, `services/sync.py:119-122`）**
   - CSV 解析器先嗅探 `,`/`;`/`\t` 分隔符，支持单文件内出现多个账户横幅行（自动切换默认账户为 `…末四位`）和多次重复表头；采用两轮贪婪列映射并显式拦截 `"change"`/`"per share"` 列名冲突；使用正则识别现金行（支持括号负数融资借方 `($1,200.00)`）；且当 `CsvSource` 本次解析返回空持仓但历史 `kv["csv_positions"]` 并不空时，**同步引擎拒绝覆盖数据库以防误清空快照**（`sync.py:119-122`）。
10. **引号外行情兜底的“字段保活”机制（`store/repositories.py:151`, `services/quotes.py`）**
    - 新浪行情只返回现价和昨收（`extra=None`），而 moomoo REST 会返回含 PE、股息率、盘前盘后等 32 个字段的 `extra` JSON。入库 SQL 使用 `extra = COALESCE(excluded.extra, quotes.extra)`，从而保证新浪兜底刷新现价时**不会擦除**此前缓存的估值与分红字段。
11. **现金历史自动去重与跨源共享槽位（`services/sources.py:18,21-54`, `store/repositories.py:602-624`）**
    - Schwab API 和 CSV 两种模式读写同一个 SQLite KV 键 `kv["csv_cash"]`。此外 `SnapshotRepository.record_cash()` 插入前会读取最新一条 `cash_history` 记录，若总现金和规范化排序后的 `by_account` JSON 完全一致（即使 `source` 字段不同），直接跳过写入；且留存上限固定 500 条。
12. **纯现金账户快照与异常负总资产静默跳过（`services/sync.py:364-384`）**
    - 即使当前没有任何股票持仓，只要 `market_value + cash > 0`（如纯现金账户），`refresh_quotes()` 仍会触发 `_record_snapshot()` 记录净值曲线；相反，若净资产 `<= 0`（如重度融资负现金），快照直接被跳过不记。
13. **交易预检令牌“先销毁再发单”防重放陷阱（`services/trading.py:638-660, 951-953`）**
    - 提交下单或改单时，`TradingService` 在检验输入与风控后、**实际调用 `SchwabClient.place_order` 之前**就已从 `_previews` 字典 `pop()` 销毁了 `preview_token`。虽然杜绝了并发双花，但如果嘉信返回业务拒单或网络超时，前端界面仍留在确认页且旧令牌已废，用户直接点击重试必报 `"预检令牌无效或已使用"`。
14. **交易幂等键的并发锁与 600 秒重放机制（`services/trading.py:874-900`）**
    - 下单/改单必须附带 8–128 位 `idempotency_key`。系统用 `_inflight_idempotency` 集合阻挡并发同键请求（返回 `409 duplicate_inflight`），并将成功结果在 `_idempotency` 缓存 `600s`（上限 500 条），重放时原样返回响应并附加 `"duplicate": true`——但重放时**并不校验新请求参数是否与原订单一致**。
15. **`dry_run` 演练模式的混合半实盘语义（`services/trading.py:781-1163`）**
    - 当 `trading.enabled=true` 且 `trading.dry_run=true` 时，**预检阶段依然真调嘉信官方 `previewOrder` 接口获取实时风控告警与预估购买力**；仅在下单/改单/撤单阶段分流到本地 SQLite `kv["trade_dry_run_orders"]`（生成 `DRY-*` 委托号）。为防误操作，系统对混杂在列表中的真实嘉信委托（非 `MOCK-`/`DRY-` 开头）拦截一切改单/撤单请求（`403 dry_run_protected`）。
16. **市价单预检隐藏的“行情自举”及其冷却副作用（`services/trading.py:552-561`, `quotes.py:180-187`）**
    - 用户下或预览非本地持仓冷门标的的 `MARKET` 市价单时，为了计算 `$25,000` 限额，`TradingService._reference_price()` 会在服务端同步触发一次 `engine.quotes.refresh([sym])`。若此时走了新浪兜底，哪怕单次失败也会把全局 `_last_sina` 冷却时钟重置，导致随后 60 秒内全组合的新浪兜底刷新全部跳过。
17. **Schwab 客户端对写请求的破例“401 单次令牌刷新重试”（`brokers/schwab.py:306-336`）**
    - `POST`/`PUT`/`DELETE` 请求默认 `allow_retry=False`（`effective_retries=1`，严禁 5xx 或网络抖动自动重试防重复下单）；但代码中循环从 `attempt=0` 开始允许 `1` 次附加重试专门留给 HTTP `401`——当 `attempt==0` 遭遇 401 时，通过 `refresh(expected_access=token)` 原子刷新一次 Access Token 并重新提交该笔交易请求。
18. **Moomoo OpenD 双端口与全局 `SysConfig.TOKEN` 切换黑魔法（`brokers/moomoo_api.py:92-112`）**
    - 配置了桌面客户端 `moomoo.app_key` 时，Moomoo 客户端内部维护两个独立的 TCP `OpenQuoteContext`：行情通道连 `port=11112` 并写入模块全局 `SysConfig.TOKEN = app_key`，自选股管理通道连 `opend_port=11111` 并把全局 `SysConfig.TOKEN` 置空 `""`；若连接异常则缓存 15 秒失败标记快速失败。
19. **美东夜盘窗口判定与 2027 年节假日兜底截止（`timeutil.py:18-31, 285-300`）**
    - 系统将夜盘定义为：周日至周四 `20:00–24:00 ET` 且次日为交易日，**或者** 当日为交易日的 `00:00–04:00 ET`。交易日历优先读 Moomoo REST 缓存的 `[-20d, +420d]` 范围（支持半日市提前收盘计算），超出范围后退化到 `timeutil.py` 内置的 2025–2027 年写死节假日表（2028 年起若无 REST 通道将无法识别美股节假日）。
20. **ETF X-Ray 穿透阈值、超百缩放与残差隔离（`services/xray.py:11-265`）**
    - 仅当某只基金识别出的有效普通股成分总占比 `>= 30%` 时才判定穿透成功；若十大持仓/成分占比合计超过 `100%` 则乘以 `100 / equity_pct` 同比缩回；真实市值减去已穿透股票部分若大于 `$0.005`，自动生成 `fund:{etf}`（`"未披露"`）残差节点保持总市值守恒。
21. **异动扫描的 `403` 自动熔断与 Top 40 截取（`services/insight.py:530-598`）**
    - 异动扫描每次最多遍历前 40 只按市值降序的持仓（每只间隔 0.55s 发 2 个请求）；一旦 Moomoo 返回 HTTP `403` 或错误码 `-12006`（未购买 F10 权限），立刻熔断中止本轮扫描并将 `_unusual_denied` 置位 `1 小时`（防止每轮继续轰炸被限流），仅当手动点击强制刷新时重置该熔断器。
22. **财报日历 7 天自动切片与宏观星级过滤（`services/insight.py:273-450`）**
    - 因 Moomoo 财报日历接口硬限制单次跨度超过 7 天直接报 `ret=-3`，后台自动把 14 天（最高 45 天）请求切分为连续 7 天切片、每片间隔 `0.55s` 拉取市值前 300 财报再本地交集持仓；宏观日历则只保留 `star >= 2`、距今不超过 1 小时且映射于内置 60 条中文词典后的美国优先前 6 条事件。
23. **CSV 导出防 Excel 公式注入与仅正现金行（`services/export.py:18-76`）**
    - 导出前对 `description`、`account`、`sector` 字段检测首字符是否为 `= + - @ \t \r`，命中即前置单引号 `'` 防止打开 CSV 时触发 Excel/WPS 宏/公式注入（`symbol` 字段漏过此检查）；且末尾合成 `CASH` 行仅在 `cash > 0` 时写入（负融资余额不导出）。
24. **Android 壳下载路径规避 `blob:` URL（`frontend/src/api/client.ts:195`, `MainActivity.java`）**
    - Android 原生 `WebView` `DownloadManager` 无法处理前端生成的 `blob:` 内存下载链接（触发即 Toast 报错）。前端 `downloadFile()` 显式探测 `window.FolioApp` 桥接对象，在 Android 壳内自动绕过 `fetch+Blob`，回退成普通 `<a href="/api/export.csv">` 交由原生下载器携带 Cookie 接管。
25. **移动端与前端私自估算的差异口径（`frontend/src/stores/portfolio.ts`, `DividendBarChart.vue`, `OverviewHero.vue`）**
    - 前端多个数字并非后端下发，而是浏览器端二次估算：`DividendBarChart` 用**当前持仓股数**乘以**历史每次每股派息**回溯计算过去 12 个月每月现金流（忽略了历史买卖变动）；`portfolio.ts` 在 `next_ps` 缺失时擅自用 `div_ps_ttm / div_count` 或 `/ 4` 推算下次分红（而详情页 `DetailDividends.vue` 却直接读取原始空值，导致列表有数字而详情页显示 `—`）。
26. **配置热更新双轨持久化与 `app.state.cfg` 脱节（`runtime.py:69-77`, `web/routers/system.py:87-143`, `web/server.py`）**
    - 前端修改的 13 项设置与自选分组名只写入 SQLite `kv["settings_override"]` 和 `kv["moomoo_group_override"]`，**永远不会回写 `config.yaml`**；启动时若无 `config.yaml` 会静默加载 `config.example.yaml`。且 `server.py` 初始化时未将 `app.state.cfg` 与 `demo_svc.cfg` 指向合并覆写后的 `bundle.cfg`，导致 `/api/config` 与页面注入 `data-tz` 始终停留在启动前原始静态配置。
