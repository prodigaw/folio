# 04 · 完整核心业务流程与状态机

> 本文档通过架构时序图、状态机与流程图还原当前系统 10 条核心业务流程的真实执行路径（含隐蔽分支、定时器协同、并发控制与错误回退）。

---

## 1. 应用启动、配置合并与 8 协程后台调度生命周期

### 1.1 配置加载与运行时装配
配置按 **`环境变量 > config.yaml（缺失时静默回退 config.example.yaml） > Dataclass 默认值`** 顺序加载，进入 `build_runtime(cfg, mock)` 后再应用 SQLite 覆盖：
1. 若 `mock=True`，重定向 `data_dir` 至 `<data_dir>/mock`（完全隔离 SQLite、日志与密钥）。
2. 初始化 `Store` 建表并执行 `SCHEMA_VERSION=4` 版本迁移，提取 `settings_baseline`。
3. 读取 `kv["settings_override"]`（剔除独立管理的 `group`），校验并覆写内存中的 `eff_cfg`。
4. 按优先级组装持仓源（`MockSource` → `CsvSource` → `SchwabApiSource`）与行情通道（`MoomooRestClient` → `MoomooClient` → `None`），并初始化 `SyncEngine`（含 `QuoteService`、`ProfileService`、`InsightService`、`TradingService`）。
5. 启动 `FastAPI` lifespan：异步发射非阻塞 `_warmup` 任务（`full_sync("startup")`），**同时**立刻启动 `Scheduler` 的 8 个后台协程循环（二者在启动第 0–1 秒存在并发请求撞车）。

### 1.2 8 协程后台调度周期表（`services/scheduler.py`）
```mermaid
flowchart LR
    Boot["应用启动 lifespan"] --> Warmup["异步任务: full_sync('startup')"]
    Boot --> Sched["Scheduler.start() 启动 8 协程"]
    Sched --> L1["1. _loop_positions (延迟0s): 盘中30s / 闭市300s"]
    Sched --> L2["2. _loop_orders (延迟5s): 活跃20s / 休市60s"]
    Sched --> L3["3. _loop_watchlist (延迟3s): 每15s防抖检查 + 600s校准"]
    Sched --> L4["4. _loop_quotes (延迟1s): 活跃或夜盘20s / 休市300s"]
    Sched --> L5["5. _loop_profile (延迟45s): 每1800s刷新静态基本面"]
    Sched --> L6["6. _loop_insight (延迟70s): 每120s榜单 + 每20m日历/异动"]
    Sched --> L7["7. _loop_trading_days (延迟25s): 每6h同步交易日历"]
    Sched --> L8["8. _loop_keepalive (延迟3h): 每3h滚动刷新Schwab令牌"]
```

- **动态日历与时钟唤醒**：`Scheduler` 依赖 `timeutil.py` 结合 Moomoo 动态交易日历（覆盖 `-20d ~ +420d`，含半日市）与 2025–2027 静态节假日，识别 `pre`/`regular`/`post`/`overnight`/`closed`/`holiday`。热更新配置后调用 `scheduler.wake()` 试图中断睡眠，但因 8 个协程共享单个 `asyncio.Event` 且首个唤醒者即调用 `_wake.clear()`，其余 7 个循环常无法立刻响应新周期。

---

## 2. Schwab OAuth 2.0 授权与 Token 滚动续期 / 防重放流程

```mermaid
sequenceDiagram
    actor User as 管理员 (CLI / 浏览器)
    participant CLI as "oauth.py / cli auth"
    participant HTTPS as "本地HTTPS :8443"
    participant Schwab as "Schwab OAuth Server"
    participant Store as "TokenStore (schwab_tokens.json)"

    User->>CLI: 执行 python -m schwab_sync auth
    CLI->>CLI: 生成 16B 随机 CSRF state (无PKCE)
    alt 自动浏览器回调模式
        CLI->>HTTPS: 生成/复用自签 RSA 证书启动 :8443
        CLI->>User: 打开 Schwab 授权页 (带 state)
        User->>Schwab: 登录并同意授权
        Schwab-->>HTTPS: 302 回调 ?code=...&state=...
        HTTPS->>HTTPS: 校验 path 与 expected_state
    else --manual 手动粘贴模式
        User->>CLI: 粘贴回调 URL 或 code (跳过 state 校验)
    end
    CLI->>Schwab: POST /v1/oauth/token (HTTP Basic Auth)
    Schwab-->>CLI: access_token(30m) + refresh_token(7d)
    CLI->>Store: mkstemp + fchmod 0600 + fsync + os.replace + icacls
```

- **运行时并发保活与 401 刷新竞争保护**：
  - `SchwabClient.ensure_access(leeway=90)` 持进程内 `_token_lock` 双重检查；同时 `TokenStore` 通过对比文件 `st_mtime_ns` 实现跨进程热感知。
  - 若业务请求（含 `POST`/`PUT`/`DELETE` 下单接口的 `attempt==0`）收到 `401`，调用 `refresh(expected_access=token)`：进入锁后若发现当前磁盘/内存 Token 已被同行线程更新且剩余寿命 `>=30s`，直接复用新令牌而不再消耗单次有效的 `refresh_token`。
  - 后台 `_loop_keepalive` 每 3 小时主动刷新一次，把 7 天 Refresh Token 过期窗口持续向后滚动（剩余 `< 2 天` 在状态页告警，`<= 0` 触发 `needs_reauth=true`）。

---

## 3. 持仓同步主链路（Schwab API、成交反推与 CSV 导入双通道）

```mermaid
flowchart TD
    Trigger["触发源: 定时30s / 手动sync / 订单新成交fill / CSV上传"] --> Source{"数据源判定"}
    Source -- "mode=api" --> API["SchwabClient.get_accounts('positions')"]
    API --> Filter["按 account_hashes 过滤 & ETF类型归一化"]
    Filter --> CashAPI["parse_api_cash -> 写入 kv['csv_cash'] + cash_history"]

    Source -- "mode=csv" --> CSV["CsvSource.import_text: 嗅探分隔符/多账户横幅/现金行"]
    CSV --> EmptyGuard{"本次空持仓且旧快照非空?"}
    EmptyGuard -- "是" --> Abort["中止覆盖, 保留上次快照"]
    EmptyGuard -- "否" --> SaveCSV["写入 kv['csv_positions'] 与 kv['csv_cash']"]

    CashAPI --> Merge["aggregate_by_symbol(): 跨账户加权平均 + lots 拆分"]
    SaveCSV --> Merge
    Merge --> Apply["PositionRepository.apply() 事务比对增删改"]
    Apply --> Diff{"存在数量或成本变动?"}
    Diff -- "是" --> Dirty["标记 _watch_dirty_at 准备防抖同步自选股"]
    Diff -- "否" --> Quotes["refresh_quotes() 刷新报价"]
    Dirty --> Quotes
    Quotes --> Snap{"market_value + cash > 0?"}
    Snap -- "是" --> Record["落库 snapshots(日) & snapshots_intraday(10分钟桶)"]
    Snap -- "否" --> End["跳过快照写入"]
```

- **成交轮询反推（`check_fills`）**：在 `mode=api` 且盘中活跃时段，`_loop_orders` 每 20 秒轮询 `GET /trader/v1/orders?days_back=2&status=FILLED`；一旦比对 `orders_seen` 表发现新订单号或 `filled_qty` 变更，立即记录事件并同步调用 `refresh_positions("fill")`，实现无需等待 30 秒仓位轮询的准实时持仓对齐。

---

## 4. Moomoo 自选股镜像同步与归属判定状态机

```mermaid
stateDiagram-v2
    [*] --> Unknown: 读取 moomoo 分组实际成员 actual 与持仓目标 desired
    Unknown --> AddedByUs: "desired 中有而 actual 无 -> ADD成功 (added_by_us=1, present=1)"
    Unknown --> ManualUserOwned: "原已在 actual 且非本工具添加 -> keep (added_by_us=0, present=1)"
    Unknown --> TrackedByUs: "原已在 actual 且表内 added_by_us=1 -> keep (保留 added_by_us=1)"

    ManualUserOwned --> ManualUserOwned: "移出持仓后: ours模式下不删 / all模式下删"
    TrackedByUs --> RemovedClean: "mirror模式移出分组 -> MOVE_OUT成功 (added_by_us=0, present=0)"
    AddedByUs --> RemovedClean: "mirror模式移出分组 -> MOVE_OUT成功 (added_by_us=0, present=0)"
    RemovedClean --> ManualUserOwned: "用户日后在App手动加回 -> 视为手动自选不再误删"
```

- **执行保护机制**：
  1. **防抖与定时对账**：持仓变化置位 `_watch_dirty_at`，需等待 `debounce_seconds`（默认 45s）合并连续变动再写；无变动则每 `reconcile_seconds`（默认 600s）做一次校准。
  2. **演练与熔断**：若 `sync.dry_run=true`，仅写日志并清除脏标记；真实执行采用分批（OpenD `100/3.2s`、REST `200/1.0s`），遭遇致命错误（401/403/429/439/5xx/`ret=-11`/断连）立即全线中止并进入 **120 秒冷却期**（`_watch_retry_after`），普通失败则降级逐只重试。

---

## 5. 全时段行情获取、多源兜底与选价流程

```mermaid
flowchart LR
    Start["refresh_quotes(symbols)"] --> Session["timeutil 判定当前有效时段: pre/regular/post/overnight/closed"]
    Session --> Mode{"provider 配置"}
    Mode -- "auto / moomoo" --> Moomoo["Moomoo REST(400/批) 或 OpenD(200/批)"]
    Moomoo --> Pick["pick_price(): 盘前选pre, 盘后选post, 夜盘选night, 否则last"]
    Pick --> CheckMiss{"仍有未返回报价标的?"}
    CheckMiss -- "sina_fallback=true" --> SinaCooldown{"距上次调新浪 >= 60s?"}
    Mode -- "sina" --> SinaCooldown
    SinaCooldown -- "是" --> Sina["过滤纯字母美股 <=80只, GBK解析 hq.sinajs.cn"]
    SinaCooldown -- "否" --> Preserve["沿用 SQLite 旧报价"]
    Sina --> Upsert["UPSERT quotes: extra = COALESCE(excluded.extra, quotes.extra)"]
    CheckMiss -- "否" --> Upsert
    Preserve --> Upsert
```

- **隐藏细节**：新浪兜底返回的 `extra` 为 `None`，凭借 SQLite `COALESCE` 语法，新浪仅更新最新现价与昨收，保留了此前通过 Moomoo REST 获取的 PE、股息、52 周高低等 32 项深度字段；但若部分标的报价中断导致市值计算缺失，随后的净值快照依然直接写入缩水后的总资产，形成净值断崖污染。

---

## 6. 嘉信现货下单 / 改单 / 撤单完整交易闭环

```mermaid
sequenceDiagram
    actor User as 交易者
    participant Modal as "TradeOrderModal.vue"
    participant Router as "web/routers/trade.py"
    participant Service as "TradingService (trading.py)"
    participant Schwab as "Schwab Trader API"

    User->>Modal: Step 1: 选账户/买卖/代码/整数股/类型/时段/有效期
    Modal->>Modal: 本地预校验 + 估算委托金额(<= $25,000) + 防做空
    User->>Modal: 点击“预检订单”
    Modal->>Router: POST /api/trade/preview
    Router->>Service: 校验输入 + 账户白名单 + _reference_price(市价单缺价则即时刷行情)
    alt mode in ("live", "dry_run")
        Service->>Schwab: POST .../previewOrder
        Schwab-->>Service: 佣金/预估购买力/告警与拒绝列表
    else mode == "mock"
        Service->>Service: 本地计算预估购买力
    end
    Service-->>Modal: 签发单次 preview_token (绑定 SHA-256 指纹, 180s有效)

    User->>Modal: Step 2: 核对回执与倒计时 -> 点击“确认提交”
    Modal->>Router: POST /api/trade/orders (+ preview_token + UUID idempotency_key)
    Router->>Service: 检查 _inflight_idempotency (409) & 600s 历史重放
    Service->>Service: pop() 消耗 preview_token -> 校验风控
    alt mode == "live"
        Service->>Schwab: POST .../orders (不自动重试5xx, 仅允许1次401刷令牌)
        Schwab-->>Service: 201 Location Header (order_id)
        Service->>Service: 清除账户缓存 + 触发 refresh_positions("trade")
    else mode in ("mock", "dry_run")
        Service->>Service: 写入 kv["trade_*_orders"] (市价单立即 FILLED, 限价单 WORKING)
    end
    Service-->>Modal: 返回 order_id
    Modal->>Modal: 关闭弹窗 -> 并行刷新委托列表、账户购买力与组合持仓
```

- **改单与撤单边界**：
  - 改单（`PUT /api/trade/orders/{order_id}`）复用同一套预检与幂等机制（指纹包含 `replace_order_id`，跳过购买力超限 pre-check）；
  - 撤单（`DELETE /api/trade/orders/{order_id}`）不走预检也不使用幂等键，直接触发二次确认弹窗；
  - 若运行在 `dry_run` 演练模式，列表页会合并展示真实委托与本地 `DRY-*` 模拟单，一旦试图改/撤真实嘉信订单，后端返回 `403 dry_run_protected`。

---

## 7. 基本面拉取、ETF X-Ray 穿透与洞察缓存流转

1. **静态基本面（`ProfileService.refresh`）**：每 `1800s` 检查一次，仅对距离上次成功超过 `12h`（或新 ETF 缺失 `holdings`）的持仓调 Moomoo REST 拉取分红与板块；ETF 额外拉 `top-holdings`、`investment-distribution`、`style-box`；个股每 `7d` 拉取 `splits` 与 `buybacks`；全部增量落入 SQLite `fundamentals`，并按最新持仓列表清理已清仓标的。
2. **个股详参（`ProfileService.detail`）**：用户打开 `/s/:symbol` 时触发，先查 10 分钟内存 `_detail_cache`（上限 256），未命中则调 up to 5 个 REST 接口（ETF 跳过估值与分析师）并将最新报价/静态资料/研究数据合并返回（允许局部错误）。
3. **ETF X-Ray 穿透算法（`services/xray.py`）**：
   - 遍历组合每个持仓，先通过 `p.lots` 按比例拆分到各所属账户。
   - 若判定为基金且持仓列表有效股票总权重 `>= 30%`，视为穿透成功（若成分权重和 `> 100%` 则等比缩回 `100%`），将市值分摊到底层 `stock:{plain_code}` 节点，同时对直持个股累加 `direct` 与 `via`（形成 `mixed`）；未穿透或未披露余额（`> $0.005`）归入 `fund:{etf}` 残差节点。
   - GICS 行业则按 `SECTORS` 分布（若总和 `<100%` 补`"未披露部分"`）和个股 `sector/to_gics(industry)` 分账户累加汇总。
4. **洞察双级缓存（`InsightService`）**：日历（30m）/ 榜单（3m）/ 异动（1h）优先读内存 `_cache`，其次读 SQLite `kv["insight_*"]`；上游报错时静默回退过期 KV 缓存并标注 `stale: true`；前端 `useInsightStore` 再叠加一层 `2m–15m` 浏览器内存防重复缓存。

---

## 8. 双轨认证、会话失效恢复与访客 Demo 沙盒判定流转

```mermaid
flowchart TD
    Req["HTTP 请求进入 require_login 中间件"] --> MobCheck{"path=='/' 且 Mobile UA?"}
    MobCheck -- "是" --> RedirMe["302 重定向 -> /me/"]
    MobCheck -- "否" --> AuthOn{"auth_mgr.enabled?"}
    AuthOn -- "否" --> Pass["放行 (本地免鉴权)"]
    AuthOn -- "是" --> Open{"属于 OPEN_PATHS 或 /me* /static* /assets*?"}
    Open -- "是" --> Pass
    Open -- "否" --> ValidUser{"Cookie 或 Bearer 验签有效?"}
    ValidUser -- "是" --> Pass
    ValidUser -- "否" --> HasHint{"请求携带了 Cookie 或 Authorization 头?"}
    HasHint -- "是" --> Expire["拒绝: /api/* 返 401(need_login:true); 页面 302 /login"]
    HasHint -- "否" --> DemoCheck{"GET 且命中 / 或 DEMO_API_PATHS 或 /api/symbol/*?"}
    DemoCheck -- "是" --> PassDemo["以 Visitor Demo 身份放行"]
    DemoCheck -- "否" --> Unauth["拒绝: /api/* 返 401; 页面 302 /login"]
```

- **客户端登出与过期恢复分叉**：
  - `/me/` 加载后若携带 `data-demo="1"` 但本地 `localStorage["folio.token"]` 有效，自动通过 `/api/auth/me` 升权至真实所有者；
  - 一旦运行期任意接口返回 `401`（含 2 秒防抖锁），`entry="app"` 跳转 SPA `#/login` 保留在单页内，而 `entry="web"` 执行整页跳转 `/login?next=...` 进入旧模板登录页（且因未检查 `need_login`，上游嘉信 `schwab_auth` 401 也会误触发踢出）。

---

## 9. 系统设置热更新与恢复默认流程

1. 设置页加载 `GET /api/settings` 获取当前生效值、启动基线 `defaults`、上下限 `limits`、枚举选项与时区列表；前端 `SyncConfigForm` 计算 `JSON.stringify(form) !== savedSnapshot` 并在变更时 Teleport 弹出悬浮保存条。
2. 点击保存提交 `POST /api/settings`，后端进入**二阶段原子校验**：先使用 `SETTING_LIMITS` 逐项校验类型（拒绝布尔混充数字）与数值边界，**全部通过后**才写入内存 `eng.cfg`。
3. 计算与 `app.state.settings_baseline` 的差值存入 `kv["settings_override"]`（其中 `group` 独立调用 `eng.set_group()` 写入 `kv["moomoo_group_override"]` 并删除旧分组 `watch_state`），记录审计事件并调用 `scheduler.wake()` 尝试触发新周期生效。
4. 点击`"恢复默认"`经 `ConfirmDialog` 二次确认后发送 `{"reset": true}`，删除 `kv["settings_override"]` 及分组覆盖，将内存配置复原至启动基线。**注意**：所有热修改**均不写回 `config.yaml`**，且存在 `app.state.cfg` 未同步刷新缺陷。

---

## 10. 构建、测试、发版、备份、验证、回滚与 Android 自更新流程

```mermaid
flowchart LR
    Dev["本地 release.ps1"] --> FE["1. 前端 Vitest(35) + vue-tsc + vite build -> web/dist"]
    FE --> APK{"携带 -WithApk?"}
    APK -- "是" --> BuildAPK["Android SDK CLI 编译签名 -> folio-x.y.z.apk + latest.json"]
    APK -- "否" --> GitPush["2. git add -A && commit && push (先于后端测试!)"]
    BuildAPK --> GitPush
    GitPush --> Deploy["3. deploy.py 探测直连或 socks5_proxy.py 跳板"]
    Deploy --> LocalTest["4. 本地 pytest(228)"]
    LocalTest --> Backup["5. 远端 tar 代码配置 + sqlite3.backup() 热备份 DB"]
    Backup --> Unpack["6. 在线删 web/dist 并原地解包覆盖 -> compileall -> 远端 pytest"]
    Unpack --> Restart["7. systemctl restart stockpanel + 25s /api/health 探测"]
    Restart --> Verify{"journalctl 3m 无 Traceback + 循环全启动?"}
    Verify -- "通过" --> Done["写 VERSION 并清理 /tmp 补丁"]
    Verify -- "失败" --> Rollback["自动执行 rollback.sh: 仅还原代码与 config.yaml (不回滚 DB)"]
```

- **Android 应用内更新闭环**：`MainActivity` 在 `onCreate`（节流 6 小时）及用户点击设置页`"检查更新"`（先清 WebView 磁盘缓存但不清 Cookie/localStorage）时，请求 `/static/download/latest.json`（因 Caddy 缓存 `/static/*` 7 天，`url` 必须指向带版本号的 `folio-x.y.z.apk`）；当 `version_code` 大于本地 `versionCode` 时弹窗提示，点击`"立即更新"`交由系统浏览器下载安装（不检查 `sha256` 亦不校验域名）。
