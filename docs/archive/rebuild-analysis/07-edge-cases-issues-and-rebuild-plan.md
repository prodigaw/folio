# 07 · 边界条件、现存问题全景审计与从零重建蓝图

> 本文档汇总代码审计发现的 16 类边界条件处理、按 **P0 / P1 / P2 / P3** 分级的全部代码实证缺陷、业务流程重构方案，以及可落地的从零重建目标架构与分阶段迁移路线图。

---

## 1. 全系统边界条件与异常处理矩阵

| 场景类别 | 当前代码实际行为 | 隐患与缺失保护 |
| :--- | :--- | :--- |
| **1. 空持仓 / 全清仓** | `Portfolio.to_dict()` 安全返回 `count=0, mv=0.0, unrealized_pl=None`；`xray()` 返回零值；`watch_state` 将在组股票移出 | 若因配置错误导致 `account_hashes` 匹配 0 个账户，会误触发全清空流程抹除本地历史持仓快照 |
| **2. 纯现金账户** | `refresh_quotes()` 仍执行 `_record_snapshot()` 记录每日与盘中总资产；`export_positions_csv` 追加 `CASH` 行 | CSV 若未含现金行会走 `cash_mark_stale()` 延续旧值；而显式填入 `$0.00` 现金时解析出空字典，无法清除旧非零现金 |
| **3. 负现金 / 融资借方** | `D()` 支持 `-` 与括号负数 `($1,200)`；`schwab_csv` 与 `parse_api_cash` 均保留负数 | ① `sync.py:364` 在 `mv + cash <= 0` 时静默跳过快照；② `export.py:72` 仅 `cash > 0` 导出 `CASH` 行，融资负现金丢失；③ `trading.py:608` 在 `bp <= 0` 时跳过本地购买力拦截 |
| **4. 零成本持仓** | Schwab API/CSV 均发警告并置 `avg_cost=0`；`unrealized_pct` 因 `if not cb:` 安全返回 `None` 避免除零 | CSV 若把赠股成本写成 `--` 则正常置 0；`DetailFundamentals` 等计算以成本 `>0` 控制成本线显隐 |
| **5. 做空持仓** | Schwab API 解析对 `qty < 0` 打警告跳过；CSV 对 `qty <= 0` **静默跳过**；交易风控禁做空；X-Ray 跳过 `mv <= 0` | 无法监控空头仓位、备兑对冲或空头盈亏 |
| **6. 期权 / 固收 / CUSIP** | 默认 `include_asset_types` 剔除 `OPTION`；`trading.py` 硬编码单腿 `EQUITY` | ① 虽开启 `FIXED_INCOME`，但 CSV 代码正则 `^[A-Z]...` **直接丢弃数字开头的 CUSIP（如国债 `912797...`）**；② 全系统无期权 100x 乘数支持 |
| **7. 碎股与仙股（`< USD 1`）** | 持仓数量与成本支持 `q4`（4 位小数），交易下单强制正整数股禁止碎股，下单价 `< USD 1` 用 4 位小数 | `Position.to_dict()["last_price"]` 与 Moomoo 报价入库强制 **`q2`（2 位小数）截断**，导致美股亚分仙股行情与市值失真 |
| **8. 多币种（港股/非美元）** | `Position.currency` 持久化存储；`symbol_map` 支持 `HK.`/`SH.` 等 9 种前缀 | **全系统零汇率表与 FX 换算**：`Portfolio`、`xray`、`export` 直接将不同币种市值相加；CSV 导入硬编码 `currency="USD"` |
| **9. 退市 / 无报价标的** | `last_price=None` 并记录 `quote_error`；不计入 `market_value` 与 `priced_cost_basis`，但计入 `cost_basis` | 若总市值 `>0`，`to_dict()` 会给无报价持仓赋 `weight: 0.0`（而非 `null`）；市价单预检会阻断 `no_reference_price` |
| **10. 部分报价中断** | 仅对有报价持仓求和 `market_value` | **`_record_snapshot()` 照常把缩水总市值写入历史曲线表**，制造虚假的巨额回撤与波动率毛刺；Demo `apply_quotes()` 也会让 `priced` 计数与 mock 市值矛盾 |
| **11. 多账户与末四位碰撞** | 按代码合并并拼接 `"…4402+…8801"` 存入主键；`lots` 记录拆解 | ① 任一账户清仓即改写主键，产生假 `removed + added`；② 两个不同账户若末四位相同，`parse_api_cash` 直接互相覆盖而非累加；③ `aggregate_by_symbol` 多账户分支丢弃实时行情与 `fund` |
| **12. 日历 / 时区 / 半日市** | Moomoo `trading-days` 覆盖 `[-20d, +420d]` 含半日市计算；静态 `HOLIDAYS` 覆盖 2025–2027；夏令时按 UTC 差计算 | ① 2028 年起 OpenD 模式无节假日表；② 半日市 `market_session` 仍把 `"post"` 延展至 `20:00 ET`；③ `UpcomingCard` 跨年对无年份 `MM-DD` 排序错位；④ `Equity` 年化波动把跨周末缺口当单日 |
| **13. CSV 异常与防注入** | Web 限制 `<= 3 MB`、`.csv/.txt`；支持 `utf-8-sig`；导出防 `= + - @ \t \r` 公式注入 | ① `csv.Sniffer` 遇顶部含逗号的说明文字易猜错分隔符；② 文件名含 `" · "` 在前端上传时会被截断丢扩展名；③ 导出漏过 `symbol`/`asset_type` 字段防注入 |
| **14. 上游限流 / 停服 / F10 403** | Schwab `110/60s` + 429 等待；Moomoo REST 重试 429/439/`-11`；异动 403 熔断 1h；洞察回退旧 KV | ① 新浪 60s 冷却被交易市价单预检失败白白消耗；② 财报 Top 300 截断遗漏小盘股；③ OpenD 不可用 `Profile`/`Insight`/`K线` |
| **15. 并发与跨进程竞争** | 单进程有 `TradingService._lock`、`SchwabClient._token_lock`、`Database.lock` | ① **多进程（如 `cli sync` 与 Web 同时运行）无文件锁保护单次 `refresh_token`**，可能直接打废 7 天授权；② 模拟单 KV 读写未加锁；③ 同幂等键改参数重放不校验指纹 |
| **16. 离线与 Android 低版本** | 前端靠 `folio.snapshot.v2`（24h）兜底冷启动首屏渲染 | ① 断网冷启动 Android 壳未进 `index.html` 直接白屏报错；② 轮询断网无退避；③ Android 6–9 导出 CSV 因无存储权限外跳无 Cookie 浏览器误下 Demo |

---

## 2. 现存问题全景审计（代码实证清单）

### 2.1 P0 — 严重安全漏洞、资损隐患与运行时崩溃
1. **[安全-高危] Cloudflare Flexible 明文回源**（`docs/DEPLOY-HK.md`）：Cloudflare 到 HK VPS `:80` 走公网明文 HTTP，登录口令、30 天 `panel_session` Cookie、Bearer 令牌与实盘下单请求在公网中间段可被窃听篡改。
2. **[安全-高危] 无状态会话不可吊销 + `localStorage` 存令牌 + 零 CSRF + 缺失 CSP**（`web/auth.py`, `web/server.py`, `api/client.ts`）：改密或登出不失效既有 30 天凭证；`localStorage["folio.token"]` 暴露在同源 XSS 风险下；`CORSMiddleware` 开放 `*`；写操作（含实盘下单与 `text/csv` 上传）无 CSRF 令牌或 `Origin` 校验；全站无 `Content-Security-Policy`；`GET /logout` 通过 GET 修改会话状态。
3. **[崩溃-高危] `--mock` 模式启动/全量同步运行时崩溃**（`services/sync.py:455-462` vs `store/repositories.py:502-519`）：`_seed_mock_snapshots()` 向要求 `dict` 列表的 `record_snapshots_many()` 传入了 7 元组列表，触发 `TypeError: tuple indices must be integers or slices, not str`。
4. **[资产/可用性] 跨进程 OAuth 刷新竞态打废 7 天授权**（`brokers/schwab.py`, `brokers/tokens.py`）：`refresh_token` 为单次有效旋转，进程内 `_token_lock` 无法阻止 `cli doctor/sync` 与 Web 进程同时刷新导致 `invalid_grant`；且 Token 明文存储于 `schwab_tokens.json`，Windows ACL 加固存在后置竞争窗口。
5. **[交易/风控] 前端 `schwab_auth` 401 误踢登出**（`api/client.ts:160-166` vs `services/trading.py:756`）：嘉信上游 Token 过期时交易接口返回 `401 {code: "schwab_auth"}`（无 `need_login`），前端误当作 Folio 会话失效直接清 Token 踢回登录页。
6. **[交易/资损] 下单弹窗三大交易隐患**（`TradeOrderModal.vue`）：① 切换账户时 `heldQtyInAccount` 在当前账户无持仓时**回退取跨账户总持仓**，误导可卖数量；② 在弹窗内修改标的代码后**未重置旧标的限价**（极易导致高价买入低价股的乌龙指）；③ 后端在调用嘉信下单前即 `pop()` 销毁 `preview_token`，下单被拒时前端留在 Step 2 且点重试必死锁失败。
7. **[交易/风控] 购买力绕过与零值穿透**（`services/trading.py:484-495, 608`）：① 账户 `buying_power <= 0` 时本地跳过购买力阻断；② 解析账户余额使用 `or` 链，将合法 `0.0` 误判为假值并跌落读取其他余额字段；③ `SchwabApiSource.fetch()` 用配置项 `account_hashes` 直接比对明文 `accountNumber`（未调用 `/accountNumbers` 解析加密 `hashValue`），填入真实哈希会失败关闭并**清空全表持仓**。
8. **[供应链安全] Android Keystore 密码硬编码入 Git 且允许 ADB 备份**（`mobile/android-shell/build.ps1:18`, `AndroidManifest.xml:11`）：构建脚本将 Keystore 签名口令以明文硬编码并提交在代码库，`allowBackup="true"` 允许通过云端或 ADB 备份提取含 30 天实盘交易令牌的 WebView 数据目录。

### 2.2 P1 — 高危功能失效、数据污染与运维脆弱性
9. **[功能失效] `OrdersPanel.vue` 空/错操作按钮永不渲染**：传给 `EmptyState` 的“重试”与“新建下单”按钮未放在 `#action` 具名插槽中，被彻底吞掉。
10. **[UI/语义错乱] A 股红涨绿跌模式污染全站系统状态色**（`tokens.css`）：全局互换 `--up`/`--down` 且缺少独立 `--danger`/`--success`，导致 CN 模式下错误提示、撤单/删除确认框、实盘高危按钮变成**绿色**，成功横幅与健康运行变为**红色**。
11. **[同步死循环] `preview_watch_diff()` 遗漏 `symbol_overrides`**（`services/sync.py:176`）：调用 `to_schwab(c)` 未传入映射覆盖字典，导致任何含 `symbol_overrides` 的自选股每轮校准都被反复增删。
12. **[配置脱节] `app.state.cfg` 与 `demo_svc.cfg` 启动后永久过期**（`web/server.py`）：未引用合并 `settings_override` 后的 `bundle.cfg`，导致热更新配置后 `/api/config`、页面 `data-tz` 与 Demo 服务始终读旧配置。
13. **[净值数据污染] 部分报价中断污染历史曲线与非 TWR 失真**：半数标的行情失败直接落库低估净值，永久歪曲最大回撤与波动率；出入金直接混入净值计算导致收益率失真；`scheduler._loop_insight` 传无价格持仓破坏异动 Top 40 排序；`Scheduler.wake()` 单 `Event` 抢占清零导致其余 7 个循环无法唤醒；启动 `_warmup` 与 `scheduler` 第 0 秒撞车并发拉取。
14. **[认证/信息泄露与 DoS] 登录 CPU 阻塞与健康接口暴露**：登录验证在主事件循环同步执行 60 万–120 万次 PBKDF2 且无 Body 大小限制，用户名不存在时 0.01ms 立即返回构成**用户名枚举时序侧信道**；`GET /api/health` 无鉴权泄露真实持仓数量与运行态；Demo 与真实用户共用 `kline_cache` 且未校验 `ktype` 白名单，可被刷爆共享缓存与上游配额。
15. **[交易读越权与账本并发]** `/api/trade/accounts` 与 `/orders` 未校验 `trading.enabled`；模拟单读写缺锁、改撤单不校验原单归属账户、幂等重放不核对请求载荷指纹、防做空未扣除在途未成交卖单、预览倒计时受后台标签页休眠漂移、订单变更后 `OrdersPanel` 静默重置为 14 天。
16. **[前端关键交互失效]** `OverviewHero` 默认 `1m` 区间下 4 项核心指标永远显示 `—`；`MoversPanel` 切换盘前/盘后/夜盘 Tab 时未消费 `by_session`（榜单静止不变）；`CommandPalette` 空搜索 14 条截断把全部“快捷操作”完全裁掉。
17. **[移动端与发布流水线脆弱]** Android 6–9 导出 CSV 失败降级外跳无 Cookie 浏览器下载到 Demo；`latest.json` 不校验 `sha256` 与域名；`release.ps1` 先 `git push` 后跑后端测试；`deploy.py` 在线删 `web/dist` 并原地覆盖跑 900s 测试制造停机窗口；`rollback.sh` **不回滚 SQLite DB**且自回滚不恢复现行 `config.yaml`；3 分钟 `journalctl` 检查可能因部署前报错触发误回滚。

### 2.3 P2 — 中危架构、精度、一致性和性能缺陷
18. **[数据与精度]** `aggregate_by_symbol` 用 `"+"` 拼主键造成账户增减误判且多账户分支丢弃行情/基本面；报价与 `to_dict()` `q2` 截断亚分仙股；未报价持仓赋予 `weight: 0.0`；`equity.py` 每日曲线按数据库行数（非自然日）截断且遗留死代码；`EquityCurveChart` Y 轴文字与 14% 绘图内边距错位。
19. **[洞察与口径分叉]** `gics.py` 简单子串匹配将“Electric Vehicles / Water / Power Tools”误归为 Utilities；`parse_dividends` 把未来除息日写入 `last_ex`；`profile.py` 漏拉非 `ETF` 类型的互惠基金成分导致 X-Ray 永久缺失；X-Ray 行业总和超 100% 未缩回，且按账户过滤未更新 `kind`；`DividendBarChart` 用现持股数反推历史分红；`DetailDividends` 绕过 `portfolio.ts` 推算导致同股两页数值矛盾。
20. **[架构与性能]** `App.vue` `<component :key="r.path">` 致切 Tab / 切股整页重建销毁 K 线；`trade` Store 缺单飞与防乱序；`DetailView` 停轮询；安全与缓存中间件置于 `require_login` 内侧致使 401/302 缺安全头；异步接口内直接跑同步 SQLite 查询；单 `RLock` 阻塞 WAL 读并发；`is_trusted_proxy` 盲信所有 RFC1918 私网、取 `X-Forwarded-For` 最左端（易伪造绕过登录限流）且无条件信 `X-Forwarded-Proto`；CSV 零现金无法清旧值且末四位同号覆盖；三套错误信封与前后端 9+ 处 TS 类型/Demo 契约漂移。

### 2.4 P3 — 低危体验、无障碍、死代码、测试盲区与文档漂移
21. **桌面/移动体验缺口**：手机端持仓卡缺多账户 `lots` 展开、52 周区间、每股年息与委托有效期；暗色热力图强涨跌幅白字对比度不达标；`TradeOrderModal` 部分 `label for` 绑定无效且缺数字键盘 `inputmode`；`BaseButton` 禁用态链接仍可键盘激活；`SyncHealthCard` 因行情报错触发红灯却不打印行情错误内容，且与 `SystemStatusSection` 重复展示 4 项指标；`UpcomingCard` 12 月末与 1 月跨年排序倒置；Android 更新弹窗 `21KB` 安装包显示 `0.0 MB`、状态栏永暗、无离线页、`onSaveInstanceState` 死写入。
22. **遗留死代码与测试盲区**：6 个前端未消费后端 API、`Panel`/`BrandMark` 未实现 CSS 变体、`login.html` 主题/模板双轨漂移；全仓库零 Vue 组件渲染测试、零 E2E 测试、零 Android 自动化测试、零 Moomoo OpenD 测试、零 `Scheduler`/`OAuth` 服务测试，且核心文档长期处于与交易/架构真相严重撕裂状态。

---

## 3. 核心业务流程优化建议

1. **认证与会话流程重构**：废除不可吊销无状态令牌，切换为服务端可吊销 Session/JWT（配合密码哈希派生密钥，改密即全部失效）；统一 `LoginView` 消除 `login.html` 双轨；所有状态修改接口校验 `Origin`/`Sec-Fetch-Site`（废弃 `GET /logout`），同源 Web/H5 全面收归 `HttpOnly; SameSite=Lax; Secure` Cookie 不落 `localStorage`；PBKDF2 移入线程池并用虚设哈希消除用户名枚举侧信道。
2. **交易闭环流程升级**：后端建立权威 `orders` 持久化账本与审计状态机，预检令牌仅在**实盘发送成功或业务硬拒绝**后销毁（超时保留状态或自动刷新），幂等键绑定请求体哈希校验；前端选定账户时严格按账户 `positions` 显示可卖股数、切标的清空价格、预检倒计时改用墙上时间戳；活跃订单开启 5–10s 条件轮询。
3. **账本、多账户与真实 TWR 净值重构**：持仓表严禁拼 `"+"` 主键，物理存储严格按 `(account_id, symbol)` 拆分，汇总视图仅在读模型层合并；引入独立 `cash_flows` 与 `fx_rates` 表支撑出入金记账与**时间加权收益率（TWR）**；快照写入增加报价覆盖率门槛（如覆盖 `< 90%` 禁止覆盖当日净值或对缺价标的沿用最近有效估值），根除断网导致的假回撤毛刺。
4. **前后端 SSOT 与可观测性统一**：所有财务、分红、风险归因指标收归后端领域层计算，K 线周期与指标契约标准化；用 `OpenAPI 3.1` 自动生成 TypeScript Client 消除类型与 Demo 漂移。

---

## 4. 从零重建目标架构与实施蓝图

### 4.1 目标系统分层架构
建议采用清晰的六边形（Clean / Hexagonal）分层架构，将基础设施、第三方券商协议与核心财务账本彻底解耦：

```mermaid
flowchart TB
    Edge["边缘层: Cloudflare (Full Strict TLS) / Tailscale / Caddy HTTPS"] --> Gateway["API 网关层 (FastAPI): 统一异常信封 / CORS白名单 / CSP / CSRF / 会话吊销 / 限流"]
    Gateway --> App["应用编排层 (Use Cases): Sync / Trading / Portfolio / Insights / Auth"]
    App --> Domain["纯领域核心层 (Domain Core): 精确账本聚合 / TWR绩效 / X-Ray算法 / 风控引擎 (零外部I/O依赖)"]
    App --> Worker["独立后台调度进程 (Worker): 任务锁 / 单循环间隔 / 节流队列"]
    App --> Ports["端口接口 (Ports)"]
    Ports --> Repo["持久化适配器: PostgreSQL / SQLite (读连接池+写串行+迁移工具)"]
    Ports --> BrokerAdapter["券商与行情适配器: Schwab (文件锁防重放) / Moomoo REST / Sina"]
    ClientWeb["前端单页应用: Vue 3 + Pinia + OpenAPI TS Client (单一登录流 / 语义化Theme Token)"] --> Edge
    ClientAnd["原生 Android 壳: Kotlin + Chrome Custom Tabs/Cookie同步 + SHA256强校验更新"] --> Edge
```

### 4.2 目标数据库实体关系重构方案（ER 设计）
彻底消除旧库 `positions` 拼接主键、`watch_state` 单分组局限与 `kv` 隐式杂烩：

```mermaid
erDiagram
    USERS ||--o{ SESSIONS : "1对多 可吊销会话"
    USERS ||--o{ BROKER_CONNECTIONS : "绑定券商授权(加密存储)"
    BROKER_CONNECTIONS ||--o{ ACCOUNTS : "发现子账户(真实hashValue)"
    ACCOUNTS ||--o{ POSITIONS : "严格按(account_id, symbol)存储"
    ACCOUNTS ||--o{ CASH_BALANCES : "分币种现金余额"
    ACCOUNTS ||--o{ CASH_FLOWS : "出入金流水(计算TWR)"
    ACCOUNTS ||--o{ ORDERS : "本地完整委托与风控审计账本"
    ORDERS ||--o{ ORDER_EVENTS : "状态变迁日志"
    INSTRUMENTS ||--o{ POSITIONS : "标的规范主档(含乘数/币种/GICS)"
    INSTRUMENTS ||--o{ QUOTES : "精确行情(保留4~6位小数)"
    INSTRUMENTS ||--o{ FUNDAMENTALS : "分红与ETF成分快照"
    WATCHLIST_ITEMS }o--|| INSTRUMENTS : "(provider, group_name, symbol)联合主键"
    EQUITY_SNAPSHOTS {
        string scope "组合或单账户"
        string bucket_ts "时间桶"
        decimal total_nav_usd
        decimal coverage_ratio "报价覆盖率防污染"
    }
```

### 4.3 API、前端、安全与运维重建规范
1. **API 与契约**：统一返回 `{ "ok": true, "data": ... }` / `{ "ok": false, "error": { "code", "message", "details" } }`（遵循 RFC 7807 语义）；通过 CI 管道用 `openapi-typescript` 从后端 Schema 自动生成前端客户端类型与请求方法，杜绝手工同步类型漂移；Visitor Demo 复用完全相同的序列化视图层保证结构 100% 对等。
2. **前端架构重建**：
   - 废除 Jinja2 `login.html`，统一由 SPA `/login` 承接鉴权，通过 `/api/auth/session` Cookie 态判定是否跳过；
   - `tokens.css` 彻底拆分**市场语义色**（`--market-up`/`--market-down`，随 US/CN 方案切换）与**系统语义色**（`--status-success`/`--status-danger`/`--status-warning`，恒定绿/红/黄）；
   - `<RouterView>` 不再使用完整 `:key="r.path"`，改由路由组件内部响应式监听 `params.symbol` 与 `params.tab`，保持页面切换零卡顿、K 线实例复用；
   - 桌面与移动卡片共享同一套领域视图模型（补齐手机端多账户拆分、52 周区间、委托有效期等）。
3. **部署、网络与 Android 升级**：
   - 使用 **Cloudflare Tunnel (`cloudflared`)** 或内网穿透直接打通本机回环 HTTPS/HTTP，**彻底消除公网 Flexible HTTP `:80` 裸奔**并解决 `:443` 端口被占问题；
   - 服务端发布改为：**先本地与远端测试 → 暂存目录解压构建 → 原子软链切换 → 重启验证新进程时间戳后日志 → 失败时代码与 SQLite DB 联合回滚**；
   - Android 壳迁移至标准 Gradle + Kotlin，开启 `allowBackup="false"`、下载更新校验 HTTPS 白名单与 SHA-256、同步状态栏明暗色调、内置离线兜底页与原生授权下载。

### 4.4 分阶段重建路线图与老数据无损迁移策略
- **Phase 0（契约与基础设施底座）**：搭建新仓库骨架、OpenAPI 统一信封、配置加密存储（Fernet/KMS）、迁移机制与 CI（Ruff + Pytest + Vitest + Typecheck + Playwright）。
- **Phase 1（领域核心与数据迁移器）**：落地新关系型 Schema，编写只读转换脚本从旧 `data/state.db` 无损迁移 `snapshots`、`snapshots_intraday`、`cash_history`、`watch_state`（保留宝贵的 `added_by_us` 归属）、`fundamentals` 及 `trade_*_orders` 模拟历史，拆分旧 `positions` 中的 `lots` JSON 为规范化分账户持仓行。
- **Phase 2（券商适配器与独立调度服务）**：重写 Schwab 客户端（加跨进程文件锁保护 `refresh_token`、支持 `/accountNumbers` 哈希映射与订单翻页）、Moomoo REST（加独立 Demo 配额隔离）与独立行情/同步 Worker。
- **Phase 3（统一前端 SPA 与完整交易/洞察工作台）**：构建 Token 解耦的 UI Kit、自动生成的 API Client、重做安全的两步交易表单与全端适配视图、补全前端 Vitest + 组件 + Playwright E2E 覆盖。
- **Phase 4（安全切换与 Android 客户端升级）**：通过 Cloudflare Tunnel 灰度切流验证无误后下线旧版，发布新版合规签名的 Android APK。
