# 02 · 页面清单、路由体系与客户端架构

> 本文档完整梳理服务端页面路由、Vue 3 SPA 路由、页面组件树、设计系统、响应式断点、全局快捷键以及原生 Android WebView 壳的页面与交互体系。

---

## 1. 服务端页面与静态路由清单

服务端路由分布于 `schwab_sync/web/routers/pages.py`、`schwab_sync/web/routers/auth.py` 与 `schwab_sync/web/server.py` 静态挂载：

### 1.1 非 API 路由表
| HTTP 方法 & 路径 | 处理器 | 鉴权策略 | 实际行为、重定向与缓存头 |
| :--- | :--- | :--- | :--- |
| `GET /` | `pages.index` | 鉴权或匿名进入 Demo | 中间件先行检测 Mobile UA（手机 UA 含 iPhone/Android 手机，排除 iPad/平板），命中则 `302 -> /me/`。否则读取缓存的 `dist/index.html` 注入 `data-entry="web"` 启动属性并写入 `<noscript>` 降级提示；Demo 返 `no-store`，已登录返 `no-cache, must-revalidate`；缺少 `dist/index.html` 返 `503` 提示页 |
| `GET /me` | `pages.mobile_app_redirect` | 开放（`server.py` 放行） | `302 -> /me/`，保留完整 Query String |
| `GET /me/` | `pages.mobile_app_entry` | 开放（`server.py` 放行） | 返回同一份 `dist/index.html`，注入 `data-entry="app"`（**注意**：若浏览器访问 `/me/index.html` 将直接命中 `StaticFiles` 挂载而**绕过** `data-*` 属性注入） |
| `GET /m` & `GET /m/{rest:path}` | `pages.mobile_legacy` | 开放（`server.py` 放行） | 兼容旧版 uni-app 路径：`302 -> /me` 或 `/me/{rest}` 并保留 Query String |
| `GET /login` | `auth.login_form` | 开放（`OPEN_PATHS`） | 未启用鉴权或已持有效 `panel_session` Cookie（**不检查 Bearer**）则 `302 -> /`；否则渲染服务端 Jinja2 模板 `templates/login.html`（携带经过 `safe_next` 过滤的 `next`），响应头 `no-store` |
| `POST /login` | `auth.login_submit` | 开放（受 `8 次/300s` IP 限流） | 解析 Form 字段（`username`/`user`/`u`、`p`/`password`，`p` 优先）校验，成功下发 `panel_session` Cookie 并 `303 -> safe_next(next)`（内嵌 JS 保留 `location.hash`）。**缺陷**：缺失 `if not auth_mgr.enabled` 守卫，无鉴权模式下提交仍返 `401` |
| `GET /logout` | `auth.logout` | 开放（`OPEN_PATHS`） | 仅删除 `panel_session` Cookie 后 `302 -> /`（通过 GET 触发状态变更，且不吊销已下发 Token） |
| `GET /manifest.webmanifest` | `pages.manifest` | 开放 | 返回 `dist/manifest.webmanifest`（`application/manifest+json`）或 `404` |
| `GET /icon-192.png` / `/icon-512.png` | `pages.icon_192` / `icon_512` | 开放 | 返回 PWA 图标 PNG 或 `404` |
| `GET /favicon.ico` | `pages.favicon` | 开放 | 返回空 `204` |

### 1.2 静态资源挂载与服务端启动注入契约
- **静态挂载（`schwab_sync/web/server.py:210-216`）**：
  - `/static` → `schwab_sync/web/static/`（含 `/static/download/latest.json`、`/static/download/folio-1.1.10.apk`、`/static/download/folio-latest.apk`，**服务端未对其设置显式 `Cache-Control`**，依赖 Caddy 7 天缓存配置）。
  - `/assets` 与 `/me/assets` → `schwab_sync/web/dist/assets/`（HTTP 200 时强制 `Cache-Control: public, max-age=31536000, immutable`）。
  - `/me` → `StaticFiles(directory=DIST_DIR, html=True)`（兜底托管）。
- **HTML 启动参数注入（`pages.py:76-85`）**：
  FastAPI 在响应 `dist/index.html` 时通过正则替换 `<body>` 标签，实时注入以下 `data-*` 属性供前端 `readBootConfig()` 读取：
  - `data-refresh`：`cfg.web.refresh_seconds`（默认 `5`）
  - `data-tz`：`cfg.app.display_timezone`（**缺陷**：读自初始 `app.state.cfg`，热更新后不会变化）
  - `data-demo`：`"1"` 或 `"0"`（由 `auth_mgr.is_demo(request)` 决定）
  - `data-auth`：`"1"` 或 `"0"`（是否启用单用户登录）
  - `data-mock`：`"1"` 或 `"0"`（是否进程级 `--mock` 启动）
  - `data-asset-ver`：构建哈希或时间戳版本号
  - `data-entry`：`"web"`（来自 `/`）或 `"app"`（来自 `/me/`）

---

## 2. 前端 Vue Router 全量路由清单

前端采用 **Hash 路由**（`createWebHashHistory()`，定义于 `frontend/src/router/index.ts`），**未设置全局 `beforeEach` 路由守卫**（登录鉴权由后端 401/302 + `App.vue` 监听 `onUnauthorized` + 组件内 `app.isDemo` 共同完成）。仅注册了 `router.afterEach` 动态更新 `document.title`（总览显示 `Folio · 个人资产账本`，详情页显示 `<SYMBOL> · Folio`）。

> **重要实现特性**：`frontend/src/App.vue:184` 使用 `<component :is="Component" :key="r.path" />`。由于 `:key` 绑定了完整 `r.path`，在 `/insight/xray` 与 `/insight/risk` 之间切换 Tab、或在 `/s/AAPL` 与 `/s/NVDA` 之间用快捷键切股时，**整个页面组件会被彻底卸载重建**（触发 `page-fade` 动画并销毁重建 K 线图实例）。

| 路由 Path | 路由 Name | 参数 / Query | Meta | 视图组件与核心说明 |
| :--- | :--- | :--- | :--- | :--- |
| `/` | — | — | — | 重定向 → `/overview` |
| `/overview` | `overview` | — | `title: "总览"` | `OverviewView.vue`：资产驾驶舱总览 |
| `/positions` | `positions` | Query：`tab` (`positions`\|`orders`)、`q`、`acct`、`type` (`all`\|`equity`\|`etf`\|`fund`)、`pl` (`all`\|`gain`\|`loss`)、`sort` (`mv`\|`day`\|`pl`\|`plpct`\|`weight`\|`symbol`)、`asc` (`1`) | `title: "持仓"` | `PositionsView.vue`：持仓明细与委托订单双 Tab 工作区 |
| `/insight/:tab(xray\|dividend\|calendar\|movers\|risk)?` | `insight` | Param：可选 `tab` | `title: "洞察"` | `InsightView.vue`：5 大组合深度洞察懒加载面板 |
| `/settings` | `settings` | 锚点：`#appearance`、`#display`、`#chart`、`#sync`、`#trading`、`#data`、`#system`、`#account` | `title: "设置"` | `SettingsView.vue`：偏好设置、热更新配置、数据操作与系统状态 |
| `/s/:symbol` | `detail` | Param：`symbol` | `title: "标的详情"` | `DetailView.vue`：单标的 K 线、持仓拆分、基本面与分红详情 |
| `/login` | `login` | — | `title: "登录"`, `hideChrome: true` | `LoginView.vue`：隐藏顶栏/底栏/业务弹窗的 SPA 内置登录页（主要用于 `/me/`） |
| `/holdings` | — | — | — | 历史兼容重定向 → `/positions` |
| `/insights` | — | — | — | 历史兼容重定向 → `/insight` |
| `/:legacySymbol([A-Za-z0-9.\-]{1,12})` | — | `legacySymbol` | — | 历史深链兼容：自动大写，若为 `OVERVIEW/POSITIONS/INSIGHT/SETTINGS/LOGIN` 则跳小写主路由，否则重定向 → `/s/:sym` |
| `/:pathMatch(.*)*` | — | — | — | 兜底重定向 → `/overview` |

---

## 3. 页面级功能与组件拆解

### 3.1 总览页（`OverviewView.vue`）
页面加载即触发 `pf.loadCurve()` 与 `insight.loadCalendar(false, true)`。采用 12 列网格布局：
1. **资产主视觉区 `OverviewHero.vue`**：
   - 展示总资产（响应式大字号）、今日盈亏金额（受隐私模式遮罩为 `••••`）与今日涨跌幅 `Delta`、摘要条（持仓市值、现金、浮动盈亏及百分比、预估年股息及股息率、最后同步相对时间）。
   - 内嵌自定义 SVG **`EquityCurveChart.vue`**：支持 `1d` / `1w` / `1m`（默认，持久化在 `localStorage["folio.curveRange"]`）/ `6m` / `1y` 切换与鼠标/触摸拖拽十字准线擦拭（无 SPY/QQQ 基准对比线）。
   - 底部 4 项绩效指标卡：`区间收益`、`最大回撤`、`波动率`、`胜率`。**注**：后端仅对 `6m`/`1y` 返回 `metrics`，因此在默认 `1m` 区间下这 4 项均显示 `—`。
2. **持仓涨跌热力图 `HoldingsHeatmap.vue`**（`col-8`）：
   - 基于 `utils/treemap.ts` 实现 Bruls-Huizing-van Wijk Squarified Treemap 算法；`ResizeObserver` 自适应高度（桌面 `340px`，`<=859px` 为 `260px`）。
   - 取市值前 24 只持仓，第 25 只起聚合成不可点击的 `"其他"` 灰块；涨跌幅色阶在 `|dayPct| ∈ [0%, 3%]` 线性饱和；点击个股跳 `/s/:symbol`。
3. **资产配置分布卡 `AllocationCard.vue`**（`col-4`）：
   - 顶部 3 个统计格：`前五集中度`（客户端累加前 5 大权重）、`账户覆盖`（展示前 2 个账户）、`组合股息率`（含遮罩年股息）。
   - 内嵌自定义 SVG **`AllocationDonut.vue`**：支持切换 `标的`（Top 6 + 其他）/ `类型` / `账户`（按 `lots` 分摊），点击扇区可下钻 `/s/:symbol` 或高亮筛选。
4. **今日异动 `TodayMoversCard.vue`**（`col-6`）：客户端从 `pf.positions` 拆分当日涨幅前 5 与跌幅前 5，点击行跳转标的详情。
5. **近期关注 `UpcomingCard.vue`**（`col-6`）：客户端合并未来 `45 天` 内持仓除息日与前 14 天宏观事件（**未包含财报/拆股/回购事件**），按月日排序截取前 8 条（存在 12 月末与次年 1 月的跨年排序缺陷）。
6. **架构遗留说明**：`components/overview/SyncHealthCard.vue` 虽存放于总览组件目录，但**实际并未挂载在 `OverviewView.vue` 上**，而是嵌入在设置页的 `SystemStatusSection.vue` 中。

### 3.2 持仓与委托页（`PositionsView.vue`）
顶部通过 `TabBar` 切换双工作区：
- **Tab 1 — 持仓明细**：
  - **工具栏**：搜索框（匹配代码、中文/英文名、GICS 行业、细分行业、概念板块）、账户筛选芯片（支持展开多账户 `lots` 归属）、资产类型芯片（`全部`/`股票`/`ETF`/`基金与固收`）、盈亏筛选（`全部`/`盈利`/`亏损`）、列视角切换（`详细` `detail` / `估值` `value` / `分红` `income`）、桌面布局切换（表格/卡片，移动端强制卡片）、以及导表/导入 CSV/新建下单入口。筛选与排序（市值/今日/浮盈/收益率/权重/代码）单向同步至 URL Query（浏览器前进后退时部分参数不反向回填）。
  - **桌面端表格 `PositionsTable.vue`**：吸顶表头（`>=1080px` 生效，`860-1079px` 因 `overflow-x: auto` 吸顶失效）；固定展示 `代码/名称`（含异动黄点、类型徽标、多账户 `{n}户` 展开按钮）、`现价`、`今日`、末尾 `交易` 操作列（Demo 隐藏）；不同视角动态切换其余列（`detail` 5 列可排序；`value` 4 列与 `income` 4 列均**不可排序**）。点击 `{n}户` 展开内联子行展示分账户数量、成本价。
  - **移动端卡片 `PositionCard.vue`**：与桌面端存在**功能缺口**——缺少多账户 `lots` 展开能力、缺少 `value` 视图的 52 周高低区间、缺少 `income` 视图的每股年息，以及权重可视化进度条。
- **Tab 2 — 委托订单 `OrdersPanel.vue`**：
  - **访客 Demo 拦截**：匿名演示状态下整体显示护盾图标空状态，禁止查看交易模块。
  - **模式与账户面板**：展示 5 种交易模式徽标、说明文本、`刷新委托`、`新建下单` 按钮，以及多账户购买力网格（可买资金、可用现金、清算价值，均受隐私遮罩）。
  - **订单列表与过滤**：4 状态分段标签（`全部`/`活跃`/`已成交`/`已结束`，其中前端活跃状态集合含 12 种状态而后端只含 9 种）、时间窗下拉（`近 3 天` / `近 14 天`默认 / `近 30 天`）、多账户芯片。桌面端为 8 列表格（含 `模拟` 标识、类型/时段、`priceSummary`、成交/总量、状态提示、改单/撤单）；移动端为叠卡（省略有效期和状态悬浮提示）。
  - **空/错状态缺陷**：`OrdersPanel.vue` 向 `EmptyState` 传递“重试”和“新建下单”按钮时未使用 `#action` 具名插槽，导致两个按钮**在界面上永远不渲染**。

### 3.3 标的详情页（`DetailView.vue`）
- **导航与切股栏**：左上角返回按钮、持仓标的切换器（按市值降序排序，支持 `[` / `]` 键盘快捷切换上下只持仓）、强制刷新按钮（`refresh=1`）。
- **头部概览 `DetailHeader.vue`**：代码、资产徽标、描述、去重标签胶囊（行业/风格/最多 4 个板块）、现价与日涨跌、行情源及报错、买入/卖出快捷按钮（非 Demo 可见，未持有时禁用卖出）、以及 6 宫格统计卡（持仓状态显示数量/成本/市值/浮盈/权重/年股息；未持有显示 PE/股息率/52 周高低/行业/未持有）。
- **当前标的活跃委托条**：若 `trade.activeOrdersForSymbol(sym)` 非空且非 Demo，在 K 线图上方展示精简活跃订单列表，支持直接改单、撤单。
- **交互式 K 线图 `KlineChart.vue` + `useKlineChart.ts`**：
  - 基于 `lightweight-charts` v5（异步按需加载 chunk），支持 `日K`/`周K`/`60分`/`5分` 四周期、主图 `MA5`/`MA20` + 可选 `BOLL(20, 2)` 开关、副图 `无`/`MACD(12,26,9)`/`RSI(14)` 切换、私有持仓成本水平虚线（隐私模式下隐藏）、十字准线实时图例读数与滚轮/捏合缩放。
- **分账户持仓拆分 `DetailLots.vue`**：当 `pos.lots.length > 1` 时渲染，展示各账户股数、成本价及前端计算占比（**注**：本质是分账户拆分，不含建仓日期、长短期税率等税务批次信息）。
- **基本面与研究 `DetailFundamentals.vue`**：
  - 关键指标：前端计算 52 周当前分位进度条 + 昨收/振幅/盘前/盘后/夜盘/总市值/成交量/资产类型（注：后端基本面缺失时不展示）。
  - 估值与分析师：PE 历史分位与板块均值进度条 + 华尔街综合评级、目标均价、潜在涨跌幅（前端计算）、强买/买/持有/卖出 4 色堆叠分布条。
- **分红、筹码与资料 `DetailDividends.vue`**：
  - 分红与派息：展示每股年息、股息率、下次除息日、下次每股分红及近 5 条历史除息派息记录（直接读原始 `fund` 字段，未沿用 `portfolio` Store 的兜底推算逻辑，与列表页存在口径差异）。
  - 资金流、做空与公司资料：做空占比与回补天数、资金流入/流出/净额/主力净额进度条、公司 CEO/成立/上市/员工数/市场信息。
- **错误提示条**：接口允许部分返回（`allowPartial: true`），最多展示 3 条上游局部错误。

### 3.4 洞察中心（`InsightView.vue`）
统一通过 `defineAsyncComponent` 懒加载 5 个子面板，由全局顶栏右上角单一 `"刷新洞察"` 按钮触发全量失效并重载当前 Tab（**注意**：`dividend` Tab 纯粹依赖 `pf.dividendRows`，点击刷新按钮只弹成功 Toast 却不会重新拉取持仓数据）：
1. **穿透 `XrayPanel.vue`**（缓存 5m）：4 项 KPI + 未穿透基金提醒条 + 账户筛选芯片与穿透类型（`all`/`direct`/`via`/`mixed`/`residual`）与排序选择器 + 最多渲染 50 行的底层个股暴露明细 + Top 10 GICS 行业分布 + Top 12 ETF 持仓卡（每卡显示前 5 大成分）。
2. **分红 `DividendPanel.vue`**（前端 100% 派生）：4 项 KPI（含 `月均现金流`）+ 纯 CSS 渲染的 **`DividendBarChart.vue`**（按当前股数回溯过去 12 个月派息估算，均值虚线）+ Top 7 贡献榜 + Top 8 未来除息提醒 + 可搜索全量分红表。
3. **日历 `CalendarPanel.vue`**（缓存 10m）：美国重点宏观日历网格（星级、前值/预期/实际值）+ 未来 14 天按日期分组的公司事件（财报/除息/拆股/回购）。
4. **异动 `MoversPanel.vue`**（榜单 2m / 异动 15m）：4 项 KPI + 4 时段切换器（切换仅影响本地持仓涨跌排行，**未读取 `by_session` 更新榜单**）+ Top 12 持仓时段涨跌 + Top 100 盘外榜单交集 + 市场正反榜首 + 近 7 日 F10 异动与无权限降级提示。
5. **风控 `RiskPanel.vue`**（缓存 5m，写死调用 `"1y"`）：4 项 KPI（收益/回撤/波动/胜率）+ 持仓盈亏贡献榜（切换累计浮盈/今日盈亏，Top 12）+ 当前回撤条/极值日期/月度收益 4 色热力格。

### 3.5 系统设置页（`SettingsView.vue`）
左侧为基于 `IntersectionObserver` 的 Scroll-Spy 锚点目录（`<=1079px` 时隐藏且无移动端替代目录），右侧包含 8 个垂直分区：
1. **外观（`#appearance`）**：主题模式（浅色 / 深色 / 跟随系统）、涨跌配色（美股绿涨红跌 / A 股红涨绿跌）、隐私金额遮罩开关。
2. **显示与列表（`#display`）**：前端自动轮询周期（`5s` / `10s` / `30s` / `60s`）、默认持仓视图（详细/估值/分红）。
3. **K 线默认参数（`#chart`）**：默认周期、默认副图指标、默认开启 BOLL。
4. **同步策略与热配置（`#sync` — `SyncConfigForm.vue`）**：拉取 `GET /api/settings` 渲染 **13 项**热生效参数（Moomoo 分组带现有分组 `<datalist>`、报价源、展示时区、6 项整数边界验证的轮询/防抖间隔、镜像/只增策略、清理范围、新浪兜底开关、自选演练开关）。修改后在底部 Teleport 浮出 `.dirty-bar`（支持保存与放弃更改），并提供需危险确认的`"恢复默认"`按钮。Demo 模式下全表单禁用。
5. **实盘交易与风控状态（`#trading`）**：只读展示当前交易模式、开关状态、单笔限额、预览校验及可交易原因，显式说明修改风控与启停交易必须编辑服务端配置文件。
6. **数据操作（`#data`）**：手动同步持仓 / 刷新行情 / 同步自选 / 强制全量刷新基本面 / 打开 CSV 导入弹窗 / 下载导入模板与导出持仓 CSV。
7. **系统运行态（`#system` — `SystemStatusSection.vue`）**：嵌入 `SyncHealthCard.vue`（4 态健康徽标 + 4 格指标 + 快捷同步 + 可展开运行详情），下方紧接 6 格运行时 KV（与上方存在 4 项重复）及最近 10 条系统事件流水。
8. **账户与客户端（`#account`）**：登录/访客模式切换与退出；当处于 Android WebView 环境（检测到 `window.FolioApp`）时额外显示客户端版本号及`"检查更新"`按钮。

### 3.6 登录双轨页对比
| 维度 | 桌面 SSR 登录页（`schwab_sync/web/templates/login.html`） | 移动 / WebView SPA 登录页（`frontend/src/views/LoginView.vue`） |
| :--- | :--- | :--- |
| **触发来源** | `entry="web"`（桌面浏览器访问 `/` 点登录或 401 重定向） | `entry="app"`（`/me/` 及 Android 壳进入 `#/login`） |
| **视觉体系** | **旧版 Folio 2.0 青绿主题**（`#0f766e`、`#0c1f1d`、`PRIVATE PORTFOLIO`、`资产驾驶舱`） | **新版 Folio 3.0 Ledger 主题**（Warm Paper / Obsidian Ink、`PRIVATE LEDGER`、`个人资产账本`） |
| **提交与凭据** | 原生表单 `POST /login`，仅写 `HttpOnly` Cookie 后 `303` 跳转并保留 Hash | 调用 `POST /api/auth/login`，写 Cookie 同时将 Token 存入 `localStorage` 作为 Bearer |
| **访客入口** | **缺失**，过期 Cookie 用户若点页面回到 `/` 会落入 `/ <-> /login` 死循环 | 提供显著`"以访客演示模式浏览"`按钮 |
| **主题脚本** | 将 `folio.theme === "system"` 误判成浅色 | 与全局 `tokens.css` 完美一致 |
| **过时文案** | 仍宣称“仅作为只读展示” | 仍宣称“只读接入，不产生任何交易” |

### 3.7 全局导航壳、快捷键与 5 大全局浮层
- **导航壳**：桌面端顶栏 `AppTopNav.vue`（56px 高，品牌标识 + 4 主导航 + `⌘K` 搜索框 + 市场状态胶囊 + 隐私开关 + 同步按钮 + 主题切换 + 登录/模式徽标）；移动端顶栏紧凑化 + 底部固定 `MobileDock.vue`（4 入口：总览 / 持仓 / 洞察 / 设置；进入详情页时高亮持仓）。
- **5 大全局浮层**：
  1. `TradeOrderModal.vue`（1,154 行）：两步式下单与改单向导（Step 1 参数录入与估算风控 → Step 2 180s 预检回执与确认提交）。
  2. `ImportCsvModal.vue`：支持文件选择、拖拽上传与直接文本粘贴，带模板下载与 1.1s 成功后自动关闭。
  3. `CommandPalette.vue`：顶部对齐命令面板，支持检索`持仓标的`、`页面导航`、`快捷操作`三大分组，但因强制截断至 14 条导致**空搜索时快捷操作分组被完全挤出视野**。
  4. `ConfirmDialog.vue`：Promise 驱动的全局二次确认框（用于撤单、恢复默认设置）。
  5. `ToastHost.vue`：最多同时堆叠 3 条，3.4 秒自动消失。
- **全量键盘快捷键表**：
  - `Cmd/Ctrl + K`：任意时刻唤起/关闭命令面板
  - `/`：非输入态且无浮层时唤起命令面板
  - `g` → `o` / `p` / `i` / `s`（800ms 和弦）：分别直达总览 / 持仓 / 洞察 / 设置
  - `[` / `]`：在详情页内切换上一只 / 下一只持仓（按市值降序）
  - `Esc`：关闭最顶层弹框；`Tab` / `Shift+Tab`：弹框内焦点锁定环绕
  - `↑` / `↓` / `Enter`：命令面板内上下选择与执行

---

## 4. 设计系统、响应式断点与 Android 壳客户端清单

### 4.1 Folio 3.0 Ledger 设计系统（`styles/tokens.css`, `styles/base.css`, `components/ui/*`）
- **双色主题**：Light（Warm Paper，`--bg: #f6f6f3`、`--surface: #ffffff`、`--accent: #2f54eb`）与 Dark（Obsidian Ink，`--bg: #0b0c0e`、`--surface: #131418`、`--accent: #7c96ff`）。采用无阴影极简扁平卡片（`--shadow-card: none`）搭配细边框，仅浮层使用投影。
- **涨跌色彩系统缺陷**：`html[data-updown="cn"]` 通过直接互换 `--up` 与 `--down` 变量实现“红涨绿跌”，但由于组件库**未将市场涨跌色与系统状态色解耦**，开启 A 股配色会导致所有错误提示、危险确认弹窗与实盘下单按钮变绿，而健康状态与成功横幅变红。
- **字体与层级**：`Inter + PingFang SC/微软雅黑` 与 `JetBrains Mono` 等宽数字（`tabular-nums`）；Z-index 层级：`--z-sticky: 30`、`--z-nav: 40`、`--z-dock: 50`、`dirty-bar: 60(硬编码)`、`--z-modal: 90`、`--z-toast: 120`。
- **18 个原子 UI 组件（`components/ui/`）**：`AppIcon`（41 个 SVG 图标）、`BaseButton`（5 变体 4 尺寸）、`BaseInput`、`BaseSelect`（透明原生 select 覆盖）、`BaseModal`（栈管理 + 滚动锁 + 移动抽屉）、`ConfirmDialog`、`Panel`、`Stat`、`Delta`、`StatusBadge`（8 色调）、`SegmentedControl` & `TabBar`（完整 WAI-ARIA 键盘支持）、`FilterChip`、`FormSwitch`、`ProgressBar`、`SkeletonBlock`、`EmptyState`、`BrandMark`。

### 4.2 响应式断点表
| 断点条件 | 布局与交互变化 |
| :--- | :--- |
| `<= 1120px` | 顶栏 `⌘K` 搜索框最小宽度收缩为 `150px` |
| `<= 1080px` / `<= 1079px` | 12 列网格降级为单列全宽；设置页隐藏左侧吸顶锚点目录；持仓表格解除桌面吸顶优化 |
| `<= 900px` | 标的详情头部左右双栏堆叠为单栏 |
| **`<= 859px`（端形态切换核心断点）** | 隐藏桌面顶栏控件，切换紧凑型移动顶栏与底部 64px `MobileDock`；持仓页与委托页通过 JS 强制切为卡片视图；Toast 与设置脏态条自动上移避让底栏；热力图高度由 340px 缩至 260px |
| `<= 840px` | SPA 登录页双栏介绍/表单卡合并为单栏 |
| `<= 820px` | 6 列块合并为整行，4 宫格 KPI 转为 2×2 布局 |
| `<= 720px` | K 线主副图高度比例由 `3:1` 调整为 `2.6:1` |
| `<= 640px` | `BaseModal`（除 `align="top"`）自动变形为顶部圆角 `90dvh` 底部抽屉并增加拖拽提示条；K 线高度由 330px 缩为 270px；分红柱状图隐藏柱顶数值标签 |
| `<= 520px` / `<= 480px` | 交易弹框双列表单单列化；移动顶栏市场状态胶囊隐藏文字仅保留状态圆点 |

### 4.3 Android WebView 壳客户端架构（`mobile/android-shell/`）
- **极简无依赖构建**：纯 Java 单 Activity（`com.example.folio.MainActivity`，433 行），通过 PowerShell `build.ps1` 直接串联 Android SDK CLI（`aapt2` → `javac --release 11` → `d8` → `zipalign` → `apksigner`）打包，**不使用 Gradle 与 AndroidX**，APK 体积仅 `21.3 KB`（`minSdk 23`, `targetSdk 33`）。
- **在线壳定位**：APK 内无任何本地 HTML/JS 资源，直接加载 `https://folio.example.com/me/`（无切换服务器地址功能）；Web 端发版冷重启即生效，无需频繁重打 APK。
- **WebSettings 与状态管理**：启用 JS、DOM Storage（支撑 `localStorage` Bearer 令牌与快照缓存）、Database、ContentAccess；禁用缩放、`AllowFileAccess(false)`、禁止混合内容（`MIXED_CONTENT_NEVER_ALLOW`）及明文流量（`usesCleartextTraffic="false"`）。刻意不在 `onCreate` 恢复 `WebView` 历史状态以免卡在旧版 H5（但 `onSaveInstanceState` 仍存在无效写入）。
- **核心原生桥接与集成**：
  1. `window.FolioApp`：暴露 `versionName()`、`versionCode()`、`checkUpdate()`（清缓存但不清 Cookie/localStorage 后强制查更新）。
  2. CSV 上传：`WebChromeClient.onShowFileChooser` + `onActivityResult` 拉起系统文件选择器支持选传 CSV。
  3. 文件导出：`DownloadListener` 拒绝 `blob:`（因此前端主动绕过），改用系统 `DownloadManager` 携带 Cookie 与 UA 写入 Downloads（但在 Android 6–9 API 23–28 上因未声明 `WRITE_EXTERNAL_STORAGE` 权限会抛异常并外跳无 Cookie 的系统浏览器，导致误下 Demo 数据）。
  4. 应用内自更新：每 6 小时自动（或手动触发）请求 `https://folio.example.com/static/download/latest.json`，比对 `version_code` 后弹窗展示更新日志，点击后跳转系统浏览器下载带版本号的 APK 链接。
  5. 视觉与容错缺口：无下拉刷新；无断网/SSL 兜底页；切换浅色模式时顶部状态栏/导航栏仍锁死深色 `#081412`；未处理弹窗内按返回键只关闭弹窗而非回退路由。
