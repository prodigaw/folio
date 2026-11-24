# 01 · 产品需求文档（PRD）：产品定位、核心业务与用户角色权限

> **文档基准**：基于当前仓库代码（`schwab_sync` / `frontend` / `mobile/android-shell` / `scripts` / `tests`）逆向提取，严格以实际运行代码为唯一真实来源（SSOT），不受仓库中已过时文档误导。

---

## 1. 产品定位与演进真相

### 1.1 产品定位
- **产品名称**：**Folio · 个人资产账本 / Schwab ⇄ moomoo 资产驾驶舱**
- **包与标识**：Python 后端包 `schwab-sync`（`pyproject.toml` 声明 `2.0.0`，`schwab_sync/__init__.py` 为 `1.0.0`）；前端 SPA `folio-web`（`2.0.0`）；Android 客户端 `com.example.folio`（已发布 `1.1.10` / `versionCode=12`）。
- **核心价值主张**：面向**单用户跨境美股投资者**的自托管个人资产驾驶舱与轻量化执行终端——
  1. 以 **Charles Schwab（嘉信理财）** 为真实持仓、现金余额与美股现货委托的权威账本来源（支持 Trader API v1 与导出 CSV 双模式）；
  2. 以 **moomoo OpenAPI（REST / OpenD）** 提供全时段行情（盘前/盘中/盘后/夜盘）、K 线、自选股分组自动镜像协同、基本面与深度洞察数据，并以**新浪美股行情**作为延展兜底；
  3. 通过单一 **Vue 3 响应式 SPA** 同时服务桌面浏览器（`/`）、手机浏览器与 Android WebView 壳（`/me/`），并内置面向公开展示的**免登录访客演示沙盒**。

### 1.2 演进真相与“文档 vs 代码”严重漂移对照表
当前仓库经历了从“单文件脚本 + 原生 HTML/JS + uni-app 只读自选同步工具”向“模块化 FastAPI + 统一 Vue 3 SPA + 带风控的嘉信美股现货交易终端 + 访客演示门户”的快速演进，导致现有仓库文档存在严重漂移：

| 维度 | 现有文档/文案宣称（已过时或矛盾） | 实际代码实现（当前真实基线） | 证据来源 |
| :--- | :--- | :--- | :--- |
| **交易能力**（关键漂移） | `README.md`、`docs/PROJECT.md`、`docs/MOBILE.md`、`docs/SETUP-SCHWAB.md`、`pyproject.toml`、`config.example.yaml` 注释及 `LoginView.vue` / `manifest.webmanifest` 仍宣称“纯只读、不下单、代码中无交易接口” | **已完整实现嘉信美股现货交易引擎**：支持账户购买力查询、强制预检（`previewOrder`）、下单、改单、撤单、活跃委托管理、演练模式（`dry_run`）与模拟交易（`--mock`），默认配置 `trading.enabled: false` 关闭 | `schwab_sync/services/trading.py`、`schwab_sync/web/routers/trade.py`、`schwab_sync/brokers/schwab.py`、`frontend/src/components/modals/TradeOrderModal.vue` |
| **前端架构** | `README.md`、`PROJECT.md`、`MOBILE.md` 仍描述“零构建原生 `templates/index.html` + `app.js`”与“独立 uni-app 项目 `mobile/src/`”两套前端 | 两套旧前端均已删除（`deploy.py` 甚至主动清理残余目录）；桌面 `/` 与移动 `/me/` 共同挂载同一套 `frontend/` 构建至 `schwab_sync/web/dist/` 的 **Vue 3 + TypeScript + Pinia + Vite SPA** | `schwab_sync/web/routers/pages.py`、`schwab_sync/web/server.py`、`frontend/vite.config.ts` |
| **CSS 与 PWA 技术栈** | `docs/PROJECT.md` 与 `docs/MOBILE.md` 宣称使用 `Tailwind CSS` 与 `Service Worker` | `frontend/package.json` 无 Tailwind（采用自定义 CSS 变量设计系统 `tokens.css` / `base.css`）；`frontend/public/` 无 Service Worker（离线冷缓存仅依赖 `localStorage["folio.snapshot.v2"]`） | `frontend/package.json`、`frontend/src/styles/tokens.css`、`frontend/src/utils/storage.ts` |
| **未登录访问行为** | `docs/DEPLOY-HK.md` 与 `docs/PROJECT.md` 声称未登录一律 `302` 跳 `/login` 或返 `401` | 没有任何认证凭据的访客会自动进入**只读访客演示模式（Demo Overlay）**：允许 `GET` 访问 `/` 与 12 组白名单只读 API，返回 8 持仓示例资产并叠加实时行情 | `schwab_sync/web/server.py`、`schwab_sync/web/security.py`、`schwab_sync/web/demo_service.py` |
| **后端模块与数据库** | `README.md`、`PROJECT.md`、`data/README.md` 描述单体 `store.py`（7–8 表）、单体 `server.py`（31 路由） | `store/` 已拆包为 `db.py` + `repositories.py`，含 **10 张物理表**（`SCHEMA_VERSION = 4`）+ 12+ 个 `kv` 隐式文档实体；`web/` 拆为 **7 个路由模块共 42 个 HTTP 路由** | `schwab_sync/store/db.py`、`schwab_sync/web/routers/*.py` |
| **密码哈希算法** | `DEPLOY-HK.md` 与 `PROJECT.md` 记载使用 64 位 `SHA-256` 摘要 | 已升级为带 128 位随机盐的 **PBKDF2-HMAC-SHA256（600,000 次迭代）**，同时向后兼容旧 64 位 `SHA-256` 格式 | `schwab_sync/passwords.py` |
| **传输链路安全** | `docs/PROJECT.md` §13 宣称“Cloudflare 终结 TLS，回源仅在本机回环” | `docs/DEPLOY-HK.md` §5 实为 Cloudflare **Flexible SSL**，Cloudflare 边缘至香港 Azure VPS 公网回源段走**明文 HTTP `:80`**（因 `:443` 被其它服务占用），登录口令与 Cookie 在回源段明文传输 | `docs/DEPLOY-HK.md`、`scripts/deploy.py` |
| **数据来源与测试数** | 部分描述提及 160–210 测试及旧 CDP 巡检脚本 `web_check.py`/`ui_test.py` | CDP 脚本已删除；实际自动化测试共 **263 项**（后端 `pytest` 228 项 + 前端 `Vitest` 35 项）；行情兜底只用新浪美股，**不存在 `yfinance`** | `tests/*.py`、`frontend/tests/*.spec.ts`、`schwab_sync/services/quotes.py` |

---

## 2. 目标用户与核心业务域

### 2.1 目标用户画像
- **核心所有者（Owner）**：持有 Charles Schwab 美股/ETF 账户（单账户或多子账户），同时习惯使用 moomoo（富途牛牛海外版）看盘、自选追踪与查基本面的单一自然人投资者，具备一定自托管运维能力（或使用香港 VPS + Cloudflare 反代）。
- **访客演示用户（Visitor）**：未登录访问公网站点（如 `https://folio.example.com`）的外部浏览者，用于在不暴露个人真实持仓与账户余额的前提下体验完整 UI、实时行情联动与洞察图表。

### 2.2 七大核心业务域
1. **多源持仓与现金账本（Portfolio & Cash Ledger）**
   - 从 Schwab Trader API 或人工导出的 Schwab CSV 提取多账户持仓（`EQUITY`、`ETF`、`COLLECTIVE_INVESTMENT`、`MUTUAL_FUND`、`FIXED_INCOME`）与现金余额（含负现金/融资借方）。
   - 自动将跨账户同代码持仓按加权平均成本合并汇总（`aggregate_by_symbol`），并在 `lots` 字段中保留逐账户原始数量与成本拆分。
   - 追踪现金变动流水（`cash_history`）与未报价持仓隔离计算口径。
2. **moomoo 自选股分组双向对齐（Watchlist Mirroring）**
   - 将当前持仓代码自动映射至 moomoo 证券代码格式（如 `BRK-B` / `BRK.B` → `US.BRK.B`），与 moomoo 指定自选分组对齐。
   - 通过 `manage_mode`（`mirror` 镜像 / `additive` 只增不删）、`prune_scope`（`ours` 仅清理本系统添加项 / `all` 严格清空非持仓项）与本地 `watch_state.added_by_us` 归属状态机，确保不会误删用户在 moomoo App 中手动加入的自选股。
   - 支持持仓变更后防抖推送（默认 `45s`）、周期性校验校准（默认 `600s`）与演练模式（`sync.dry_run`）。
3. **全时段实时行情与净值曲线追踪（Multi-Session Quotes & Equity Curve）**
   - 根据美东交易日历与交易时段（`pre` 盘前 / `regular` 盘中 / `post` 盘后 / `overnight` 夜盘 / `closed` / `holiday`）动态调整轮询频率与选价策略。
   - 以 Moomoo REST（400 只/批，含 32 项估值与延展盘数据）或本地 OpenD（200 只/批）为主数据源，新浪美股行情（40 只/批、60s 冷却）为兜底，并在入库时利用 `COALESCE` 保留既有深度字段。
   - 定时落库 10 分钟粒度盘中资产快照（保留 40 天）与日终快照（保留 450 天），提供 `1d` / `1w` / `1m` / `6m` / `1y` 净值曲线及收益、最大回撤、水下时间线、年化波动率、胜率、月度热力图。
4. **标的深度看盘与 K 线分析（Symbol Detail & Technicals）**
   - 基于 `lightweight-charts` v5 渲染日 K、周 K、60 分、5 分四周期交互式 K 线图，前端实时计算叠加 `MA5`、`MA20`、`BOLL(20, 2)`、`MACD(12, 26, 9)`、`RSI(14)` 与私有持仓成本价参考线。
   - 聚合展示 52 周位置条、盘前/盘后/夜盘报价、PE 估值历史分位与板块对比、华尔街分析师评级分布与目标价空间、做空比例与回补天数、主力资金流向及公司基本资料（需 moomoo REST 通道）。
5. **组合深度洞察与 ETF 底层穿透（Portfolio Insights & X-Ray）**
   - **ETF X-Ray**：读取持仓 ETF 的前十大持仓与行业分布，按持有市值及分账户 `lots` 比例穿透还原底层个股真实暴露，识别“直接持有 + ETF 间接持有”的重叠标的（`mixed`），输出 GICS 11 大行业分布与未披露残差项（`residual`）。
   - **分红现金流**：统计 TTM 每股分红、组合加权股息率、未来 45 天除息预告及过去 12 个月分红现金流估算。
   - **事件日历、榜单与异动**：聚合未来 14 天持仓财报（自动按 7 天分段抓取）、除息、拆股、股票回购与美国重点宏观经济数据（≥2 星）；盘前/盘后/夜盘涨跌 Top 100 与持仓交集；近 7 日技术面与资金面异动扫描。
6. **嘉信美股现货交易与多层风控（Guarded Schwab Spot Trading）**
   - 独立封装于 `TradingService`，默认完全关闭（`trading.enabled: false`），支持 `mock` / `disabled` / `unavailable` / `dry_run` / `live` 五种运行模式。
   - 强制执行：账户白名单校验、正整数股数（`1..1,000,000`）、单腿美股限制、盘前盘后仅限限价日单规则、单笔委托金额上限（默认 `` `USD 25,000` ``）、禁止卖空持仓校验、买单购买力 `105%` 预检、两步式下单（绑定订单 SHA-256 指纹且有效期 `180s` 的单次 `preview_token`）、`600s` 幂等键防重放与并发锁，以及演练模式下模拟账本隔离与真实委托保护。
7. **多端访问与自托管运维（Multi-Platform & Operations）**
   - 单一 SPA 配合服务器 UA 识别分流桌面 `/` 与移动 `/me/`；内置 `⌘K` / `/` 命令面板、隐私金额遮罩、浅色/深色/跟随系统主题、美股绿涨红跌 / A 股红涨绿跌色彩切换、UTF-8 BOM 防注入 CSV 导出。
   - 提供精简原生 Android WebView 壳（~21.3 KB，零 Gradle 构建），支持 JS 桥接版本检查、6 小时节流应用内更新提示、原生文件选择器上传 CSV 与原生下载管理器导出。
   - 配套 Python CLI（`init` / `auth` / `doctor` / `sync` / `run` / `import-csv` / `export-watchlist` / `hash-password`）及 SSH/SCP 自动备份、健康验证与双层回滚脚本。

---

## 3. 系统运行模式矩阵

系统的实际行为由以下四个正交维度共同决定：

| 维度 | 模式值 | 配置/触发方式 | 核心行为差异 |
| :--- | :--- | :--- | :--- |
| **1. 鉴权维度** | `Local No-Auth` | `web.auth_user` 或 `web.auth_password_sha256` 任一为空 | 跳过登录校验，所有人视为已登录所有者（`/api/auth/me` 返回 `user="local"`）；适合纯本机 `127.0.0.1` 运行 |
| | `Authenticated Owner` | 已配口令且携带有效 `panel_session` Cookie 或 `Bearer` Token | 拥有系统全部读写、配置热更新及（受开关控制的）交易权限 |
| | `Visitor Demo` | 已配口令 + 请求**既无** Cookie **也无** `Authorization` 头 | 仅放行 `GET /`、11 条只读演示 API 及 `/api/symbol/{sym}`；返回 8 只模拟持仓并叠加线上真实 moomoo 行情与 K 线；全部写操作返回 `401` |
| | `Expired Hint` | 已配口令 + 携带失效/伪造 Cookie 或 `Authorization` 头 | 不降级为演示模式！API 立即返回 `401`（`登录已过期`），`/` 页面 `302` 跳转 `/login`（`/me/` SPA 外壳除外） |
| **2. 进程与数据源维度** | `Live - Schwab API` | 默认（无 `--mock`），`schwab.enabled=true` & `schwab.mode=api` | 从嘉信 Trader API 自动轮询持仓、现金与成交；允许开启交易；禁止 Web/CLI 导入 CSV |
| | `Live - Schwab CSV` | `schwab.mode=csv` 或 `schwab.enabled=false` | 从上传/导入的 CSV 快照持久化持仓与现金（`kv["csv_positions"]` / `kv["csv_cash"]`）；支持 Web 粘贴或上传 CSV；不可交易 |
| | `Process --mock` | 启动命令加 `--mock`（`create_app(cfg, mock=True)`） | 数据目录强制切换至 `<data_dir>/mock/state.db`；使用 `MockSource`（8 持仓）；禁用真实 moomoo（`moomoo=None`）；生成正弦模拟行情与模拟 K 线；交易进入 `mock` 模式（开放 `MOCK-*` 模拟成交） |
| **3. 行情与洞察通道** | `Moomoo REST` | `moomoo.enabled=true` & `moomoo.channel=rest` | **全功能形态**：400 股/批全字段报价、K 线、32 项深度基本面、ETF 穿透、14 天财报/宏观日历、4 时段榜单、7 日异动、动态交易日历 |
| | `Moomoo OpenD` | `moomoo.enabled=true` & `moomoo.channel=opend` | **受限形态**：支持基础报价（200 股/批，无 `extra`）和自选股同步；`ProfileService`、`InsightService` 与 `/api/klines` 全部不可用（返回 `503` 或降级） |
| | `Disabled / Sina` | `moomoo.enabled=false` 或 `quotes.provider=sina` | 仅依赖新浪美股延迟行情（仅限纯字母美股代码，每 60s 全局冷却），无自选同步与深度数据 |
| **4. 交易引擎维度** | `mock` | 进程 `--mock` 启动 | `can_trade=true`，生成 `MOCK-*` 委托与成交（数据存 SQLite `kv["trade_mock_orders"]`） |
| | `disabled` | `trading.enabled=false`（默认） | `can_trade=false`，拒绝所有预检/下单/改单/撤单（`403 trading_disabled`），**但允许查询账户与订单** |
| | `unavailable` | `trading.enabled=true`，但非 Schwab API 模式 | `can_trade=false`，`SchwabClient` 为空无法交易 |
| | `dry_run` | `trading.enabled=true` & `trading.dry_run=true` | `can_trade=true`，**预检调用真实嘉信 API**，但下单落本地 `DRY-*` 模拟单；禁止改/撤真实 `REAL-*` 委托（`403 dry_run_protected`） |
| | `live` | `trading.enabled=true` & `trading.dry_run=false` & API 就绪 | `can_trade=true`，直连嘉信 `POST/PUT/DELETE` 执行真实实盘交易 |

---

## 4. 用户角色、认证机制与权限边界

### 4.1 角色模型与单用户约束
本系统为**严格的纯单用户系统**：
- 数据库中**不存在 `users`、`roles` 或 `permissions` 表**。
- 仅通过 `config.yaml`（`web.auth_user` + `web.auth_password_sha256`）或环境变量（`WEB_AUTH_USER` + `WEB_AUTH_PASSWORD_SHA256`）定义**唯一的所有者账号**。
- 不支持多租户、多用户注册、RBAC 角色分配、二次验证（2FA/MFA），也不支持通过 Web 界面修改登录密码（改密必须通过 CLI `python -m schwab_sync hash-password` 生成摘要后修改配置文件并重启服务）。

逻辑上可划分为五种访问身份状态：
1. **匿名访客（Visitor / Demo）**：公网已启用鉴权下，无登录态且无认证提示的只读体验者。
2. **过期凭据访客（Expired Hint）**：携带无效或过期 Cookie / Bearer 头的访问者（被拦截要求重新认证）。
3. **只读所有者（Authenticated Read-Only Owner）**：已通过鉴权登录，但服务器 `trading.enabled=false` 或处于 CSV 模式。
4. **实盘/演练交易所有者（Authenticated Trading Owner）**：已通过鉴权登录，且服务器处于 `mock`、`dry_run` 或 `live` 可交易状态。
5. **本地免密操作员（Local Unrestricted User）**：`web.auth_user` / `web.auth_password_sha256` 未配置时，等同于拥有全部权限的本地所有者。

### 4.2 认证、会话与防爆破实现细节
- **口令验证（`schwab_sync/passwords.py`、`schwab_sync/web/security.py`）**：
  - 用户名比对：去除首尾空白转小写后使用常量时间 `hmac.compare_digest`。
  - 主哈希格式：`pbkdf2_sha256$<iterations>$<salt_hex>$<dk_hex>`（默认 128-bit 随机盐、`600,000` 次 PBKDF2-HMAC-SHA256；校验要求 `iterations >= 1000`）。
  - 兼容旧格式：使用静态盐 `schwab-sync` 计算 `sha256(f"schwab-sync:{password}").hexdigest()`。
  - **隐蔽规则**：若精确密码比对失败且 `password.strip() != password`，系统会剥离首尾空格后再运行一次 `check_password`（即若用户名命中，一次错误提交最多消耗 `1,200,000` 次同步 PBKDF2）。
- **无状态会话令牌（`schwab_sync/web/auth.py`）**：
  - 签名密钥：`<data_dir>/session.key`（首次启动随机生成 32 字节 Hex，POSIX `0o600` 原子写入；写入失败则回退到进程内存临时密钥）。
  - 令牌结构：`"{exp_unix}.{username}.{hmac_sha256_hex[:40]}"`（160 位截断 HMAC）。
  - 固定有效期：`max(1, auth_ttl_days)` 天，默认 **30 天**，**无滑动续期、无 Refresh 机制、无服务端 Session 表、无注销吊销表**。
  - 凭证双通道：
    - 桌面 Web 端通过 SSR `POST /login` 或 API 登录获取 `HttpOnly; SameSite=Lax; Path=/`（当 `X-Forwarded-Proto` 或 URL scheme 为 `https` 时加 `Secure`）的 `panel_session` Cookie；
    - 移动 SPA `/me/` 通过 `POST /api/auth/login` 除获取上述 Cookie 外，还将同款令牌写入 `localStorage["folio.token"]` 并随请求发送 `Authorization: Bearer <token>`。
- **防爆破限流（`schwab_sync/web/security.py`）**：
  - 基于 `client_ip_key(request)`（信任所有回环及 RFC1918 私网代理发来的 `CF-Connecting-IP` 或 `X-Forwarded-For` 首 IP）做内存滑动窗口限流。
  - **阈值**：每 IP 在 `300s` 内累计 **8 次失败**即触发 HTTP `429`，登录成功清除该 IP 计数；内存映射上限 `1024` 个 IP。

### 4.3 全量权限矩阵

| 能力 / 资源类别 | 匿名访客 (`is_demo=True`) | 过期凭据 (`has_auth_hint=True`) | 已登录所有者（`trading.enabled=False`） | 已登录所有者（`trading.enabled=True`） | 本地免鉴权（`auth.enabled=False`） |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **开放资产与登录接口** (`/login`, `/logout`, `/api/auth/login`, `/api/auth/logout`, `/me/`, `/static/*`, `/assets/*`, `/manifest.webmanifest`) | 允许 | 允许 | 允许 | 允许 | 允许 |
| **系统健康状态** (`GET /api/health`) | **允许（实际泄露实时统计）** | **允许（实际泄露实时统计）** | 允许 | 允许 | 允许 |
| **身份查询** (`GET /api/auth/me`) | 拒绝 (`401`) | 拒绝 (`401`) | 允许 | 允许 | 允许（返回 `local`） |
| **资产、曲线、K线、X-Ray、洞察、导出演示版** (`GET` 白名单 12 组接口) | 允许（返回 Demo 数据 + 23 标的实时报价） | 拒绝 (`401` / 302 `/login`) | 允许（返回真实账户数据） | 允许（返回真实账户数据） | 允许（返回真实账户数据） |
| **手动同步、刷新基本面、CSV 导入、导出模板、OAuth 授权地址、热设置保存/重置** | 拒绝 (`401`) | 拒绝 (`401`) | 允许（CSV 导入受 `mode=csv` 限制） | 允许（CSV 导入受 `mode=csv` 限制） | 允许 |
| **交易状态查询** (`GET /api/trade/status`) | 拒绝 (`401`) | 拒绝 (`401`) | 允许 | 允许 | 允许 |
| **交易账户余额与历史委托读取** (`GET /api/trade/accounts`, `GET /api/trade/orders`) | 拒绝 (`401`) | 拒绝 (`401`) | **允许（隐蔽越权：未检查 `trading.enabled`）** | 允许 | **允许（未检查 `trading.enabled`）** |
| **委托预检、下单、改单、撤单** (`POST /preview`, `POST/PUT/DELETE /orders`) | 拒绝 (`401`) | 拒绝 (`401`) | 拒绝 (`403 trading_disabled`) | 允许（`mock`/`dry_run`/`live` 按模式执行） | 受 `trading.enabled` 控制 |
| **开启实盘开关 / 修改账号白名单 / 修改单笔限额 / 修改登录口令 / Schwab AppKey** | 不可（需改服务器 `config.yaml` 或环境变量重启） | 不可 | 不可 | 不可 | 不可 |

---

## 5. 非功能性需求与外部硬约束

1. **高精度数值约束**：全部金额、股数、成本、盈亏、现金均以 `Decimal` 运算并在 SQLite 中以 `TEXT` 字符串持久化，禁止二进制浮点计算金额误差（`models.py`）。
2. **外部券商硬约束**：
   - **Charles Schwab**：无账户/持仓 WebSocket 推送，仅支持轮询（上限 120 req/min，代码限流在 `110 req/60s`）；`refresh_token` **单次使用且 7 天滚动过期**（后台每 3 小时保活续期）；开发者平台审核周期长且对国际账户有限制，生产环境目前运行在 `mode: csv`。
   - **moomoo OpenAPI REST**：非标并发限流返回 HTTP `439` / `ret=-12009`，要求 `0.55s–1.0s` 节流与退避；财报日历单次跨度不得超过 `7 天`（超限返 `ret=-3`）；生产未订阅 F10 异动包会返回 `403` / `-12006`；无 IP 白名单的 AppKey 每 30 天过期（且中国内地直连 `webapi.moomoo.com` TLS 握手失败）；无法通过 API 创建自选分组，必须先在 App 内手动创建。
3. **部署资源与网络拓扑约束**：
   - 香港 Azure VPS 资源极度受限（2 vCPU / ~1 GB 内存 + swap，因此移除占 104MB 内存与 972MB 磁盘的 OpenD 改用 REST）。
   - VPS 的 `:443` 端口被其它服务占用，Caddy 被迫监听 `http://folio.example.com:80` 并关闭 Auto-HTTPS，依赖 Cloudflare Flexible 回源。
   - **币种局限**：系统在 `Position.currency` 字段记录了币种（CSV 导入硬编码为 `USD`），但全系统**没有任何外汇汇率表或汇率换算逻辑**，所有市值与总资产直接数值相加。
