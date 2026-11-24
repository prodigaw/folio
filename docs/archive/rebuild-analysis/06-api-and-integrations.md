# 06 · API 接口全量清单与第三方服务集成

> 本文档完整盘点 FastAPI 服务端全部 42 个 HTTP 路由、中间件栈、3 套不统一的错误响应格式、全部外部第三方服务（Schwab / Moomoo REST / Moomoo OpenD / Sina）的调用契约与限流机制，以及 Android 客户端桥接协议。

---

## 1. HTTP 中间件栈、错误信封与路由治理概况

### 1.1 中间件执行顺序（`schwab_sync/web/server.py`）
Starlette 按后进先出（LIFO）包裹中间件，实际请求穿过顺序如下：
1. **`CORSMiddleware`**：`allow_origins=["*"]`、`allow_methods=["GET","POST","PUT","DELETE","OPTIONS"]`、`allow_headers=["Authorization","Content-Type"]`、`max_age=600`、`allow_credentials=False`。
2. **`GZipMiddleware`**：响应体 `>= 1024 bytes` 时压缩。
3. **`require_login`**：核心鉴权与路由放行拦截器（Mobile UA 跳转、公开路径放行、Cookie/Bearer 校验、过期 Hint 拦截、Visitor Demo 放行）。
4. **`security_headers`**：注入 `X-Content-Type-Options: nosniff`、`Referrer-Policy: same-origin`、`X-Frame-Options: SAMEORIGIN`、`Permissions-Policy: camera=(), microphone=(), geolocation=()`（**无 `CSP`，无 `HSTS`**）。
5. **`asset_cache_headers`**：为 `/assets/*` 与 `/me/assets/*` 注入 `public, max-age=31536000, immutable`；为 `/api/*` 注入 `no-store`；为 `/me/` HTML 注入 `no-cache`。
- **顺序缺陷**：由于 `require_login` 位于外层，所有由 `require_login` 直接短路返回的 `401 JSON` 与 `302` 重定向响应**完全绕过了 `security_headers` 与 `asset_cache_headers`**。

### 1.2 三套并存的错误响应信封
1. `{"ok": false, "error": "..."}`：用于 `require_login` 401（额外附 `"need_login": true`）、`auth.py`、`portfolio.py`、`insights.py` 及 `pydantic.ValidationError` 处理器（400 会直接把 Pydantic 原始错误切片字符串化返回）。
2. `{"ok": false, "error": "...", "code": "..."}`：仅用于 `trade.py` 的 `TradeError` 异常处理器。
3. `{"detail": "..."}`：FastAPI `HTTPException`（`sync.py`、`system.py`、`trade.py` 503）及 422 `RequestValidationError` 默认格式。

### 1.3 OpenAPI 暴露与未消费历史接口
- `FastAPI(..., docs_url=None, redoc_url=None)` 关闭了文档页面，但**保留了默认 `openapi_url="/openapi.json"`**（已登录或本地无鉴权时可拉取完整接口描述）。
- **前端未消费的 6 个服务端接口**：`GET /api/health`、`GET /api/events`、`GET /api/config`、`POST /api/watchlist/preview`、`POST /api/moomoo/group`、`GET /api/auth/url`（均为早期版本或运维遗留接口）。

---

## 2. 全量 42 个 HTTP 路由规格表

### 2.1 认证与会话路由（`routers/auth.py` — 6 条）
| 方法 & 路径 | 鉴权 | 入参 / Schema | 正常响应 / 副作用 | 错误码 |
| :--- | :--- | :--- | :--- | :--- |
| `GET /login` | 开放 | Query: `next="/"` (`safe_next`) | 无鉴权或有效 Cookie 则 `302 /`；否则渲染 `login.html` (`no-store`) | — |
| `POST /login` | 开放+限流 | Form: `username`/`user`/`u`, `p`/`password`, `next` | 下发 `panel_session` Cookie，`303 -> safe_next(next)`；清失败计数（**缺 `if not auth.enabled` 检查**） | `401`, `429` |
| `GET /logout` | 开放 | — | 删除 Cookie 并 `302 /`（**GET 改变状态，不吊销 Token**） | — |
| `POST /api/auth/login` | 开放+限流 | JSON `ApiLoginRequest`: `username`/`user`, `password`/`p` | 下发 Cookie **且**返回 `{ok:true, auth_on, token, expires_at, user, ttl_days}` | `400`, `401`, `429` |
| `GET /api/auth/me` | 必须登录 | — | `{ok:true, auth_on, user}`（Demo 禁入） | `401` |
| `POST /api/auth/logout` | 开放 | — | 删除 Cookie，返回 `{ok:true}`（不吊销 Token） | — |

### 2.2 组合与行情路由（`routers/portfolio.py` — 5 条）
| 方法 & 路径 | 鉴权 | 入参 | Live 模式行为与返回 | Demo 模式差异 |
| :--- | :--- | :--- | :--- | :--- |
| `GET /api/state` | 登录/Demo | Query: `slim=0\|1` | `{portfolio, status, scheduler, server}`；`slim=1` 删 8 个重型 `fund` 键、清空 `lots`、截断 `events[:8]` | 返回 8 模拟持仓 + 实时 `moomoo` 行情；**缺 `status.trading`、ETF `fund.holdings` 变数字、`lots` 恒空** |
| `GET /api/equity-curve` | 登录/Demo | Query: `days=120`, `range?` (`1d\|1w\|1m\|6m\|1y`) | 从 SQLite 查盘中/日快照；`6m`/`1y` 附带 `metrics` | 基于今日市值+固定现金反推历史；**`6m`/`1y` 缺 `range` 键，行缺 `cash`/`total`，忽略 `display_tz`** |
| `GET /api/klines` | 登录/Demo | Query: `symbol` (必选), `ktype=2`, `num=160`(20..370), `extended=0` | 仅 REST 通道可用（否则 `503`）；缓存 20s；返回 `{ok:true, symbol:"US.XXX", ktype, bars:[{t,o,h,l,c,v}]}` | 仅 23 只 `demo_universe()` 查真实 K 线（60s 缓存，**忽略 `extended` 与映射覆盖**），其余生成伪 K 线；返回无前缀代码 |
| `GET /api/xray` | 登录/Demo | — | 调用 `profile.xray()` 计算穿透股票（Top 15）、GICS 行业与未穿透列表（15 个返回键） | 纯静态生成；**`funds` 与 `stocks[].via` 恒为空** |
| `GET /api/export.csv` | 登录/Demo | — | 导出 `folio_positions.csv`（UTF-8 BOM, 16 列, 防公式注入, 正现金附 `CASH` 行, `no-store`） | 文件名 `folio_demo_positions.csv`，基于 Demo 持仓 |

### 2.3 洞察与个股详情路由（`routers/insights.py` — 5 条）
| 方法 & 路径 | 鉴权 | 入参 | Live 模式行为与返回 | Demo 模式差异 |
| :--- | :--- | :--- | :--- | :--- |
| `GET /api/calendar` | 登录/Demo | Query: `days=14`(1..60), `refresh=0` | 聚合财报(7天分段)+除息+拆股+回购+宏观；`refresh=1` 强刷上游并写 KV | 静态 `demo_calendar()`，**忽略 `days` 截断与 `refresh`，含写死 2026Q4 日期** |
| `GET /api/movers` | 登录/Demo | Query: `refresh=0` | 调当前盘外时段 Top 100 榜交集持仓与正反榜首 | 静态 `demo_movers()`，忽略 `refresh` |
| `GET /api/unusual` | 登录/Demo | Query: `refresh=0` | 查前 40 重仓近 7 日技术/资金异动；403 熔断 1h（支持部分错误 `ok:false`） | 静态 `demo_unusual()` |
| `GET /api/symbol/{symbol}` | 登录/Demo | Path: `symbol` (`validate_symbol`); Query: `refresh=0` | 聚合报价+基本面+估值+分析师+做空+资料+资金流（10m 缓存，失败返 `502`） | 23 标的叠加实时报价；**`analyst/short/profile/flow` 恒为 `null`** |
| `POST /api/fundamentals/refresh` | 仅登录 | — | 同步强制全量重刷所有持仓基本面与 ETF 成分（0.6s/只，阻塞等待） | `401` 拒绝 |

### 2.4 同步与导入路由（`routers/sync.py` — 6 条）
| 方法 & 路径 | 鉴权 | 入参 / Schema | 行为、副作用与限制 | 错误码 |
| :--- | :--- | :--- | :--- | :--- |
| `POST /api/sync` | 仅登录 | JSON `SyncRequest`: `what` (`full\|positions\|quotes\|watchlist`) | 触发同步持仓/报价/自选对齐或全量同步，更新 diff 缓存 | `400`, `401` |
| `POST /api/watchlist/preview` | 仅登录 | — | 在线拉取 moomoo 分组列表与成员计算差异（前端未调用） | `401` |
| `POST /api/moomoo/group` | 仅登录 | JSON `GroupUpdateRequest`: `group` | 热更新自选分组并清其他组 `watch_state`（**未校验 32 字符上限**；前端未调用） | `400`, `401` |
| `POST /api/import/csv` | 仅登录 | Query: `name?`；Body(`<=3MB`): JSON `{"text"}` 或 `text/csv` | **仅 `CsvSource` 可用**（API/`--mock` 返 `400`）；解析落库并触发同步报价和自选 | `400`, `401`, `413` |
| `GET /api/import/template` | 仅登录 | — | 下载标准 `positions_template.csv` 示例模板 | `401` |
| `GET /api/auth/url` | 仅登录 | — | 构造 Schwab OAuth 授权 URL（**写死 `state="manual"`**；前端未调用） | `400`, `401` |

### 2.5 嘉信现货交易路由（`routers/trade.py` — 7 条，Demo 全禁）
| 方法 & 路径 | 鉴权与门禁 | 入参 / Schema | 行为与副作用 | 错误码 |
| :--- | :--- | :--- | :--- | :--- |
| `GET /api/trade/status` | 仅登录 | — | 返回当前交易开关、模式、限额、是否允许预览、可用性说明 | `401`, `503` |
| `GET /api/trade/accounts` | 仅登录 (**缺 `can_trade` 门禁**) | Query: `refresh=0\|1` | 返回白名单账户 Hash、标签、购买力、现金及分账户持仓（15s 缓存） | `401`, `422`, `502`, `503` |
| `GET /api/trade/orders` | 仅登录 (**缺 `can_trade` 门禁**) | Query: `days=14`(1..60), `status?`, `account_hash?` | 拉取嘉信各账户委托；`dry_run`/`mock` 混入本地模拟单；按提交时间倒序 | `401`, `422`, `502`, `503` |
| `POST /api/trade/preview` | 登录 + `can_trade` | JSON `TradeOrderRequest`: 账户/代码/方向/整数股/类型/限价/止损价/时段/有效期/改单ID | 风控校验 + 必要时即时拉参考价 + 调嘉信 `previewOrder` + 签发 180s 单次 `preview_token` + 记审计日志 | `400`, `401`, `403`, `502`, `503` |
| `POST /api/trade/orders` | 登录 + `can_trade` | JSON `TradeSubmitRequest`: 含 `idempotency_key` + `preview_token` | 校验幂等(600s/并发409) → 消耗预检令牌 → 实盘提交/演练模拟记账 → 清缓存并触发刷持仓 | `400`, `401`, `403`, `409`, `502`, `503` |
| `PUT /api/trade/orders/{order_id}` | 登录 + `can_trade` | Path: `order_id`; Body: `TradeSubmitRequest` | 改单（实盘调 `PUT`；`dry_run` 拦截改真单 `403 dry_run_protected`；模拟单原单标 `REPLACED` 新建新单） | `400`, `401`, `403`, `409`, `502`, `503` |
| `DELETE /api/trade/orders/{order_id}` | 登录 + `can_trade` | Path: `order_id`; Query: `account_hash=""` | 撤单（无幂等键/无预检；`dry_run` 拦截撤真单 `403`） | `400`, `401`, `403`, `404`, `502`, `503` |

### 2.6 系统与配置路由（`routers/system.py` — 5 条）
| 方法 & 路径 | 鉴权 | 入参 / Schema | Live 模式行为与返回 | Demo / 缺陷说明 |
| :--- | :--- | :--- | :--- | :--- |
| `GET /api/health` | **完全开放** | — | `{ok:true, mode, scheduler, stats}` | **无 Demo 隔离，向未登录访客泄露真实持仓数/自选数/调度运行态** |
| `GET /api/events` | 登录/Demo | Query: `limit=50`(1..200) | 读取 SQLite `events` 表最近日志（前端未调用） | Demo 返回合成示例事件 |
| `GET /api/config` | 登录/Demo | — | 返回脱敏配置 `public_dict()`（前端未调用） | **Bug：读取启动前 `app.state.cfg`，不反映热更新** |
| `GET /api/settings` | 登录/Demo | — | 返回 13 项热设置值、基线默认值、边界限制、下拉选项与时区 | Demo 返回静态脱敏配置 |
| `POST /api/settings` | 仅登录 | JSON `SettingsUpdateRequest` (`extra="allow"`): `reset=false`, `values?` | 二阶段校验 → 更新 `eng.cfg` → 写 `kv["settings_override"]` → 换组清 `watch_state` → `scheduler.wake()` | `401` 拒绝 Demo；不改 `config.yaml`；不刷新 `app.state.cfg` |

> 注：外加第 2.1 节列出的 8 条 `pages.py` 服务端页面与静态路由（`/`、`/me`、`/me/`、`/m`、`/m/{rest}`、`/manifest.webmanifest`、`/icon-192.png`、`/icon-512.png`、`/favicon.ico` 计 9 个路径装饰器对应 8 组处理器，与前 6 个路由文件合计 **42 个 HTTP 路由**）。

---

## 3. 外部第三方服务集成全景

| 第三方服务 | 协议与端点基础路径 | 认证与签名方式 | 限流 / 节流 / 重试策略 | 缓存 / 降级与硬约束 |
| :--- | :--- | :--- | :--- | :--- |
| **Charles Schwab Trader API v1** (`brokers/schwab.py`) | HTTPS `https://api.schwabapi.com` (`httpx`, TLS 可配, 支持代理, 25s/12s 超时)<br>**11 个上游端点**：`/v1/oauth/authorize`、`/v1/oauth/token`、`/trader/v1/accounts?fields=positions`、`/accounts/accountNumbers`、`/orders`、`/accounts/{h}/orders`、`/accounts/{h}/orders/{id}`、`.../previewOrder`、`POST .../orders`、`PUT .../orders/{id}`、`DELETE .../orders/{id}` | OAuth 2.0 Auth Code（**无 PKCE**）；Token 接口走 HTTP Basic (`client_id:client_secret`)；业务接口走 `Bearer` | 全局 `RateLimiter(110/60s)` 滑动窗口；GET/HEAD/OPTIONS 重试最多 3 次（指数退避 max 8s）；429 解析 `Retry-After`（`0.5–30s`）；写请求仅允许 `attempt==0` 遇 401 刷新 1 次 Token 后重试 | Access 30m / Refresh 7d 单次旋转；订单查询硬限 `max_results=100` 无翻页；支持全系统退化至 `mode=csv` |
| **Moomoo OpenAPI REST** (`brokers/moomoo_rest.py`, `profile.py`, `insight.py`) | HTTPS `https://webapi.moomoo.com`（非本地强制 HTTPS，连接池 12/6，25s/10s 超时）<br>**18+ 上游端点**：`user-security-group`、`user-security`、`modify-user-security`、`snapshot`、`history-kline`、`trading-days`、`earnings-calendar`、`economic-calendar/list`、`rank/us-{pre-market,after-hours,overnight}`、`unusual/{technical,capital}`、`corporate-actions/{dividends,splits,buybacks}`、`owner-plate`、`etf/{top-holdings,investment-distribution,style-box}`、`valuation/detail`、`research/analyst-consensus`、`short/interest`、`company/profile`、`capital-distribution` | AppKey ID + **Ed25519 私钥签名**。签名体 `"{ts_ms}\n{METHOD}\n{path}\n{query}\n{sha256_hex(body)}"`，携带 `X-Api-Key`、`X-Timestamp`、`X-Nonce`（未参与签名）、`Authorization`（Base64 签名） | 写自选股批大小 200 间隔 1s；洞察间隔 0.55s；基本面间隔 0.6s(+0.4s)；网络失败退避 `1.2*n`s，HTTP `429/439/502/503/504` 退避 `2.5*n`s，`ret=-11` 退避 `2.0*n`s（不重试 500） | 快照 400/批，K 线 20s 缓存，静态基本面 12h，拆股回购 7d，详情 10m；**无白名单 Key 30 天过期；内地直连 TLS 失败；403/-12006 熔断 1h；财报跨度限 7 天** |
| **Moomoo OpenD / 桌面客户端 TCP** (`brokers/moomoo_api.py`) | 本地 TCP (`127.0.0.1:11112` 行情 + `11111` 自选分组) via `moomoo-api` SDK | 配置 `app_key` 时通过改写全局 `SysConfig.TOKEN` 连桌面客户端，否则直连 OpenD | 行情 200/批；自选股 100/批、强制 **3.2s** 节流（10 次/30s 上限）；2.5s TCP 预检失败冷却 **15s** | 仅支持报价与自选股；**缺失所有 K 线、基本面、ETF 穿透与洞察能力** |
| **新浪美股行情** (`services/quotes.py`) | HTTPS `https://hq.sinajs.cn/list=gb_{sym}`（`Referer: https://finance.sina.com.cn`，12s/8s 超时，GBK 编码） | 无认证 | **全局 60s 冷却**；单批 40 只，单次总数硬上限 **80 只** | 仅匹配 `^[A-Z]{1,6}$`（不支持 `BRK.B`/港股）；入库靠 `COALESCE` 不擦除历史深度字段 |

---

## 4. 基础设施链路与客户端集成协议

### 4.1 生产网络拓扑与 `socks5_proxy.py` 澄清
- **线上链路**：`浏览器/Android → Cloudflare (Flexible SSL) → [公网明文 HTTP :80] → Caddy (反向代理 / gzip / 7天缓存 /static/*) → 127.0.0.1:8787 Uvicorn (stockpanel.service)`。
- **`scripts/socks5_proxy.py` 真实用途**：代码层面没有任何业务或券商适配器调用它。它仅作为开发机本地运行 `deploy.py` 时连接香港 VPS SSH（`203.0.113.10:22`）的 Windows 兼容型 `SOCKS5 ProxyCommand` 跳板脚本（默认连接本机 `127.0.0.1:7897`）。

### 4.2 Android 壳桥接与自更新元数据契约
- **JS Bridge (`window.FolioApp`)**：
  - `versionName(): string` — 返回当前壳版本名（如 `"1.1.10"`）。
  - `versionCode(): number` — 返回当前壳整型版本号（如 `12`）。
  - `checkUpdate(): void` — 清空 WebView 磁盘缓存（保留 Cookie 与 `localStorage`）并立即向 `/static/download/latest.json` 发起更新检查。
- **更新元数据 Schema（`schwab_sync/web/static/download/latest.json`）**：
  ```json
  {
    "version_name": "1.1.10",
    "version_code": 12,
    "url": "https://folio.example.com/static/download/folio-1.1.10.apk",
    "size": 21283,
    "sha256": "...",
    "notes": "...",
    "published_at": "..."
  }
  ```
  > 注：客户端当前**并未校验 `sha256` 字段与 `url` 域名的合法性**，直接将 `url` 交由系统浏览器打开。
