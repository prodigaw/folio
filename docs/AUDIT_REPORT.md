# Folio Workstation v4 · 全面审核与测试报告

> [!NOTE]
> **全量修复与独立重构闭环更新（2026-12-07）**：
> 1. **阶段 1/2 缺陷修复（已上线 `0c3d3af`）**：全部 **3 项 P1 高危缺陷**（`BE-SEC-01`、`BE-DATA-01`、`FE-TRD-01`）、全部核心 **P2 缺陷**（`BE-TRD-01`、`BE-IBKR-01`、`BE-CACHE-01`、`BE-SEC-02`、`BE-SEC-03`、`BE-TAX-01`、`BE-HTTP-01`、`BE-SCHED-01`、`FE-BUG-01`、`FE-CSS-01`、`FE-BUG-02`、`FE-PERF-01`）以及安全/协议/脚本/文档类 **P3 快赢项**均已修复并补齐回归测试。
> 2. **阶段 3/4 独立重构迭代（当日全部完成）**：
>    - **测试依赖升级与覆盖率**：`vitest` 升级至 `5.1.2`（配合 `@vitest/coverage-v8@5.1.2`、`@testing-library/jest-dom@8.0.0`），全量 `npm audit`（含开发依赖）清零至 **0 漏洞**，新增 `npm run test:coverage`。
>    - **静态检查与令牌门禁**：引入 ESLint 10 Flat Config（`web/eslint.config.js`，启用 `react-hooks/exhaustive-deps`、`@typescript-eslint/no-explicit-any` 等规则并零警告通过 `npm run lint`）及自动化 CSS 自定义属性校验脚本 `web/scripts/check-css-vars.mjs`（`npm run check:css`）。
>    - **超大单体文件全面拆解**：拆解后端 `internal/app/quotes/service.go`（4 文件）、`internal/app/insights/service.go`（5 文件）、`internal/adapters/ibkr/mcp.go`（5 文件）；拆解前端 `folio.spec.tsx`（8 个领域单测文件，单测耗时缩减约 60%）以及 `Primitives.tsx`、`ResearchTabPanels.tsx`、`SettingsPage.tsx`、`LabPage.tsx`、`EquityCurveChart.tsx`、`PortfolioPage.tsx`、`KlineChart.tsx`。
>    - **全栈 Playwright E2E 与 CI 集成**：引入 `@playwright/test` 与隔离 `--mock` 后端启动器（`web/scripts/e2e-server.mjs`），实测覆盖驾驶舱/全路由导航/零控制台与 5xx 报错、移动端无横向溢出、Meridian 4 套皮肤持久化、美/A 股涨跌色与系统状态色解耦、K 线画布/指标弹窗以及下单抽屉干跑预检；同步接入 `.github/workflows/ci.yml` 三阶段门禁（`backend`、`frontend`、`e2e`）。

> **审计日期**：2026-12-07
> **目标仓库**：`C:\Users\Prodigan\Desktop\program\stock`（分支 `main`，HEAD `808b048`，领先 `origin/main` 2 个提交）
> **代码规模**：Go 107 文件 / **47,736 行** · 前端 `web/src` 72 文件 / **47,912 行** · 合计 **95,648 行**
> **运行环境**：Go `1.26.4 windows/amd64` · Node.js `v24.16.0` · npm `11.13.0` · Python `3.12`（GCC 可用，已执行 `-race`）
> **审计范围**：全量自动化测试与构建验证、后端架构/安全/并发/SQLite/税务与交易逻辑、前端架构/状态/PWA/CSS 令牌/无障碍/核心不变量、构建部署脚本/CI/CD/文档与 Git 卫生（本次为只读审计，未修改业务源码与线上环境，未读取或输出任何生产密钥）。

---

## 1. 执行摘要与总体评分

| 维度 | 评级 | 核心结论 |
| :--- | :---: | :--- |
| **核心架构不变量** | 🟢 优秀 | 纯美股/ETF + 碎股、零期权行情/委托、零新浪、零 `/api/v1/unusual`、语义色彩解耦、Schwab 整股 / IBKR 碎股约束均严格落地。 |
| **安全基线** | 🟢 良好 | Argon2id + 防枚举常量时间校验、RFC 6238 TOTP 防重放、AES-256-GCM 静态加密、SSRF 拨号期 IP 校验、CSP SHA-256、CSV 公式注入中和、零 `dangerouslySetInnerHTML`。存在 **1 项高危隐私侧信道**（Logo 缓存成员探测）与若干纵深加固项。 |
| **后端正确性与可靠性** | 🟡 良好偏中 | Go `-race` 全绿、WAL 读写分离清晰。发现 IBKR Gateway 分页失败静默截断持仓、改单缺少确认循环、实盘幂等读库容错/落库原子性、`bootstrap` 缓存降级空值与启动 `FullSync` 阻塞 Worker 等问题。 |
| **前端质量与体验** | 🟡 良好偏中 | TypeScript 严格模式零 `as any`、零硬编码 Tailwind 涨跌色、构建分包合理。发现 `OrderTicketDrawer` 加载态篡改碎股/按金额草稿、`SettingsPage` 非响应式缩放 getter、8 处未定义 CSS 变量及高频 WSS Tick 反复触发预加载等问题。 |
| **测试覆盖与工具链** | 🟡 中等 | 后端总跨包覆盖率 **60.7%**（30 个测试文件 / 114 个 `Test*` 函数），前端 **74/74** 用例通过。但 `cmd/folio`、`scheduler` 覆盖率极低，且前端缺少 ESLint、覆盖率统计工具与 Playwright E2E。 |
| **工程可维护性** | 🟠 需改进 | 超大单体文件密集（10 个源码文件 > 1,500 行，最大单测 3,589 行、最大组件 2,956 行）；存在 4 个未生效配置项、版本/文档滞后与未忽略的本地临时目录。 |

### 缺陷分级统计

| 严重级别 | 数量 | 说明 |
| :--- | :---: | :--- |
| **P0 · 致命（Critical）** | **0** | 未发现未授权 RCE、SQL 注入、XSS、认证绕过或生产依赖高危漏洞。 |
| **P1 · 高危（High）** | **3** | 隐私成员探测侧信道、潜在多页持仓误删、碎股/按金额下单草稿静默截断。 |
| **P2 · 中危（Medium）** | **14** | 交易幂等与原子性、IBKR 改单确认、缓存/GZip 协议、税务精度、TLS 范围、响应式 Bug、未定义 CSS 变量、性能与开发依赖 CVE。 |
| **P3 · 低危（Low）** | **17** | 冗余索引、死代码/死配置、输入边界、无障碍标签、PWA 缓存冲突、脚本断言与文档/仓库卫生。 |

> **说明**：`npm audit` 报出的 2 项 `critical` + 1 项 `moderate` 漏洞全部来自开发测试依赖 `vitest` / `tinypool` / `@vitest/mocker`（`npm audit --omit=dev` 生产依赖为 **0 漏洞**，不打入 `web/dist/`），因此按实际风险归类为 **P2（开发依赖安全）**。

---

## 2. 自动化测试与构建验证结果

### 2.1 门禁命令实测清单

| 检查项 | 执行命令 | 结果 | 关键指标 / 耗时 |
| :--- | :--- | :---: | :--- |
| Go 代码格式 | `gofmt -l cmd internal` | ✅ 通过 | 0 个未格式化文件 |
| Go 静态检查 | `go vet ./...` | ✅ 通过 | 退出码 `0` |
| Go 单元测试（单包覆盖） | `go test -cover -count=1 ./...` | ✅ 通过 | 16 个含测试包全绿（总耗时 `1m49s`） |
| Go 竞态检测 | `go test -race -count=1 ./...` | ✅ 通过 | **0 个数据竞争**（总耗时 `2m08s`） |
| Go 跨包总覆盖率 | `go test -coverpkg=./... ./...` | ✅ 通过 | **总语句覆盖率 `60.7%`**（总耗时 `1m18s`） |
| Go 二进制编译（临时产物） | `go build -trimpath -o $env:TEMP\folio_audit_test.exe ./cmd/folio` | ✅ 通过 | `23,552,000` 字节（~22.46 MiB） |
| 前端类型检查 | `cd web; npm run typecheck` | ✅ 通过 | `tsc --noEmit` 0 错误 |
| 前端单元测试 | `cd web; npm test` | ✅ 通过 | **6 个文件 / 74 个测试全绿**（`17.96s`） |
| 前端生产构建 | `cd web; npm run build` | ✅ 通过 | 1,771 模块，`9.89s`，已生成 `.gz`/`.br` |
| 前端生产依赖审计 | `cd web; npm audit --omit=dev` | ✅ 通过 | **0 vulnerabilities** |
| 前端全量依赖审计 | `cd web; npm audit --json` | ⚠️ 失败（`1`） | 3 项（2 critical + 1 moderate，均属 `vitest`） |
| Python 脚本语法检查 | `python -m py_compile scripts/*.py` | ✅ 通过 | 3 个脚本语法无误 |
| CSP 内联脚本哈希核验 | Python 比对 `web/index.html`、`web/dist/index.html` 与 `csrf.go` | ✅ 激活匹配 | 激活哈希匹配，但存在 **5 个历史废弃哈希** |
| CSS 自定义属性一致性 | Python 比对 `web/src` 全部 `var(--*)` 与 `index.css` | ⚠️ 发现缺失 | **2 个未定义变量（共 8 处引用）** |
| Git 敏感文件追踪检查 | `git ls-files` 正则匹配 `data/`、`config.yaml`、`*.key` 等 | ✅ 通过 | 0 个敏感文件被 Git 追踪 |

### 2.2 后端 Go 测试覆盖率明细

> 30 个 `*_test.go` 文件，共 114 个顶层 `func Test*` 函数。**总跨包语句覆盖率 `60.7%`**；以下按跨包函数平均覆盖率升序展示薄弱包：

| Go 包 | 独立 `*_test.go` | 函数数 | 跨包函数均值 | 0% 覆盖函数数 | 风险评估 |
| :--- | :---: | :---: | :---: | :---: | :--- |
| `folio/cmd/folio` | 无 | 14 | **0.0%** | 14 | CLI 子命令、优雅停机与启动 wiring 无自动化测试 |
| `folio/internal/app/scheduler` | 无 | 22 | **8.2%** | 20 | 14 个后台 Worker 调度、重启唤醒、停机排空几乎未测 |
| `folio/internal/app/insights` | 有 | 76 | **44.6%** | 22 | 投研聚合、搜索远程回退与行情 TTL 分支较多未测 |
| `folio/internal/adapters/moomoo` | 有 | 49 | **44.7%** | 21 | REST 投研与自选同步错误/重试分支覆盖不足 |
| `folio/internal/app/trading` | 有 | 29 | **53.9%** | 6 | 实盘改单/撤单与极端容错分支需补强 |
| `folio/internal/app/alerts` | 有 | 18 | **54.2%** | 6 | Webhook 加密/脱敏与多规则并发评估需补强 |
| `folio/internal/adapters/sec` | 有 | 6 | 54.9% | 0 | 核心路径已覆盖 |
| `folio/internal/app/quotes` | 有 | 42 | 59.5% | 9 | K 线拼接与多源容灾部分分支未覆盖 |
| `folio/internal/adapters/ibkr` | 有 | 93 | 61.4% | 13 | Gateway 分页失败/改单确认等边界未测 |
| `folio/internal/adapters/schwab` | 有 | 96 | 61.8% | 24 | WSS Streamer 重连与本地 OAuth 服务未测 |
| `folio/internal/broker` | 无 | 4 | 62.7% | 0 | 经由 `httpapi`/`trading` 间接覆盖 |
| `folio/internal/app/sync` | 无 | 30 | 63.9% | 8 | 建议补充独立 `engine_test.go` 测多券商局部失败隔离 |
| `folio/internal/app/auth` | 无 | 25 | 65.2% | 5 | 建议补充独立单测覆盖 KDF 并发信号量与 MFA 挑战淘汰 |
| `folio/internal/httpapi` | 有 | 234 | 65.2% | 39 | HTTP 契约较全，部分异常路径待补 |
| `folio/internal/app/metrics` | 无 | 9 | 70.2% | 2 | 经由 `httpapi` 间接覆盖 |
| `folio/internal/storage/sqlite` | 有 | 121 | 70.4% | 20 | `legacy_migrator.go` 与部分仓储边界未测 |
| `folio/internal/app/lab` | 无 | 9 | 75.0% | 0 | 经由 `lab_test.go` 间接覆盖（LLM 调用分支未测） |
| `folio/internal/app/demo` | 无 | 25 | 78.2% | 4 | 经由 `httpapi` 间接覆盖 |
| `folio/internal/domain` | 有 | 103 | 81.5% | 5 | 核心领域逻辑覆盖扎实 |
| `folio/internal/security` | 有 | 58 | 81.8% | 0 | 安全原语与 CSP 哈希均有回归验证 |
| `folio/internal/app/ledger` | 有 | 28 | 84.3% | 0 | 账本逻辑覆盖扎实 |
| `folio/internal/config` | 有 | 21 | 88.8% | 0 | 热配置校验覆盖扎实 |
| `folio/internal/app/stream` | 有 | 10 | 94.5% | 0 | SSE 隔离与关闭覆盖完善 |

### 2.3 前端测试与构建产物概况

- **Vitest 用例分布**：共 6 个测试文件 / **74 个用例**，高度集中于单体文件 `web/src/test/folio.spec.tsx`（3,589 行 / 56 个用例），其余 5 个专项文件（`unification` 7、`klineCache` 5、`aiConnect` 2、`klineCrosshairPct` 2、`klineZoom` 2）合计 18 个用例。未安装 `@vitest/coverage-v8`，无法量化行/分支覆盖率。
- **关键构建产物（`web/dist/assets`）**：
  - `vendor-*.js`：`306.79 kB`（gzip `96.32 kB`）
  - `charts-*.js`（`klinecharts` 懒加载）：`243.40 kB`（gzip `63.95 kB`）
  - `index-*.js`（主入口）：`152.24 kB`（gzip `45.54 kB`）
  - `ResearchPage-*.js`：`126.10 kB`（gzip `34.90 kB`）— 偏大，受 `KlineChart.tsx`（2,956 行）影响
  - `CockpitPage-*.js`：`81.38 kB`（gzip `20.87 kB`）
  - `index-*.css`：`80.30 kB`（gzip `15.18 kB`）
  - `SettingsPage-*.js`：`65.18 kB` · `PortfolioPage-*.js`：`61.96 kB` · `LabPage-*.js`：`54.05 kB` · `ResearchTabPanels-*.js`：`50.39 kB` · `icons-*.js`：`46.82 kB`

---

## 3. 核心架构不变量与亮点确认

以下为本次审计中**确认达标**的关键设计与亮点（避免误改或重复投入）：

1. **零违规资产与接口边界**：全仓确认无新浪行情接口、无 `/api/v1/unusual` 路由（返回 `404`，且有单测与脚本回归）、无期权行情/委托接口（仅 `/lab` 保留纯离线 Black-Scholes 计算器）。
2. **语义色彩严格解耦**：`web/src/styles/index.css:330-344` 中 `data-updown="cn"` 仅交换 `--market-up*`/`--market-down*`，完全不触碰 `--status-*`；全仓 `web/src` **0 处**硬编码 Tailwind 涨跌/状态色类（如 `text-red-*`、`bg-emerald-*`）。
3. **高水准安全原语**：
   - `internal/security/password.go`：Argon2id（64 MiB, t=3, p=2）+ `argonSem` 并发上限防 OOM + 预计算 `dummyHash` 防用户名枚举；
   - `internal/security/ssrf.go`：Webhook 客户端拨号期二次解析 IP 拦截私有/环回/CGNAT/IMDS 网段并禁用重定向；
   - `internal/security/totp.go`：RFC 6238 TOTP 防重放步长（SQLite 原子更新）+ 32 字符无模偏差（`256 % 32 == 0`）12 位加盐恢复码；
   - `internal/security/security_test.go:330`：已有自动化单测校验 `web/index.html` 内联脚本 SHA-256 哈希；
   - `internal/domain/csv_export.go:12-28`：所有文本列均做 Excel/WPS CSV 公式注入转义（含前导空白/换行）；
   - `internal/app/stream/hub.go:64-70` & `handlers_workstation.go:85`：SSE 广播在 Hub 与 Handler 层双重隔离 Demo 与 Owner 事件；
   - 生产 Go 代码中 **0 处**无上限 `io.ReadAll`；前端 **0 处** `dangerouslySetInnerHTML`、`eval`、`@ts-ignore`、`: any` / `as any`。
4. **多券商与账本一致性**：`domain/analytics.go:329` 与 `useLiveStream.ts:138` 持仓权重分母口径一致（均基于证券总市值 `totalMV`）；`useAppQueries.ts:166` 与 `web/index.html:22` 首屏基准预取口径一致（默认 `SPY`）；会话 Cookie 采用 `HttpOnly` + `SameSite=Lax` + HTTPS 下 `Secure`，兼容 OAuth 顶层回调。

---

## 4. 项目缺陷清单（按严重程度分级）

### 4.1 P1 · 高危缺陷（3 项）

#### [BE-SEC-01] `/api/v1/logo/{symbol}` 存在磁盘缓存成员探测（Membership Oracle）且无演示限流
- **位置**：[handlers_logo.go:352-359](file:///C:/Users/Prodigan/Desktop/program/stock/internal/httpapi/handlers_logo.go#L352-L359)、[handlers_logo.go:458-473](file:///C:/Users/Prodigan/Desktop/program/stock/internal/httpapi/handlers_logo.go#L458-L473)、[middleware.go:171](file:///C:/Users/Prodigan/Desktop/program/stock/internal/httpapi/middleware.go#L171)
- **现象与成因**：
  1. `handleLogo` 对 Demo 访客设置 `allowUpstream = demoSvc.SymbolAllowedInDemo(sym) || domain.IsKnownCatalogSymbol(sym)`，意图阻止访客查询非演示/非内置目录标的。
  2. 但 `resolveLogo` **在判断 `if !allowUpstream`（第 357 行）之前，先执行了 `readCachedLogo(cacheDir, sym)`（第 354 行）**。一旦管理员持有或查看过某冷门美股（不在 `USCatalog` 中），该图标就会被缓存在 `data/logos/<SYM>.png`，此后**未登录 Demo 访客请求该标的返回 `HTTP 200`**，而请求管理员未持有/未查过的冷门标的返回 `HTTP 404`。
  3. 同时，`middleware.go:171` 将 `/api/v1/logo/` 显式豁免于 `demoRateLimitMiddleware`，而 `logoProxy.missLimiter` 仅在 `allowUpstream == true` 时触发，导致攻击者可**零限速高频枚举**管理员持仓或研究过的冷门标的。
- **影响**：公网开启 `public_demo: true` 时泄露管理员非热门持仓/投研隐私。
- **修复建议**：
  - 在 `handleLogo` 中，当 `id.IsDemo && !allowUpstream` 时**直接返回 `404`**（禁止读取共享磁盘缓存 `data/logos/`）；
  - 或对 Demo 模式 `/api/v1/logo/` 单独接入温和限流（或在 `handleLogo` 入口统一计数），同时补充 `handlers_logo_test.go` 回归用例。

#### [BE-DATA-01] IBKR Gateway 持仓分页第 2 页起失败时静默 `break`，可能导致误删本地持仓
- **位置**：[client.go:336-352](file:///C:/Users/Prodigan/Desktop/program/stock/internal/adapters/ibkr/client.go#L336-L352)
- **现象与成因**：`FetchPortfolio`（Gateway 模式）循环拉取 `/portfolio/{id}/positions/{page}`（最多 20 页）。当 `page == 0` 发生 HTTP 或 JSON 解码错误时正确返回 `error` 保护本地状态；但当 **`page >= 1` 失败时直接 `break` 并返回 `err == nil`**。
- **影响**：若 IBKR Gateway 账户持仓超过单页上限且第 2 页起遭遇短暂超时/抖动，上游同步引擎会收到不完整持仓列表，误将后续页持仓当作已清仓并从 SQLite 删除，引发净值曲线假暴跌与自选误清理。
- **修复建议**：对 `page >= 1` 的非空页请求/解码失败同样返回 `error`（仅在明确返回空数组 `[]` 时正常 `break`），并为第 2 页失败补充单元测试。

#### [FE-TRD-01] `OrderTicketDrawer` 在交易账户加载完成前静默篡改碎股与按金额下单草稿
- **位置**：[OrderTicketDrawer.tsx:129-147](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/components/drawers/OrderTicketDrawer.tsx#L129-L147)
- **现象与成因**：抽屉首次打开时 `useTradeAccountsQuery(open)` 处于加载态（`accounts = []`），此时 `selectedAcct` 为 `undefined`，`allowFractional` 与 `allowDollars` 均为 `false`。第 137 行的 `useEffect` **未判断 `if (!selectedAcct) return;`**，会立即把从 Lab 再平衡或 `TaxHarvestPanel` 传入的 `order_mode: 'DOLLARS'` 改回 `'SHARES'`，并把碎股数量（如 `2.4567`）截断为整数（`2`）。即使 100ms 后 IBKR 账户加载完成，原始草稿参数已被永久覆盖。
- **影响**：IBKR 碎股卖出 / 按金额买入的快捷联动工单静默改变委托模式与数量，存在**误下单数量偏差**风险。
- **修复建议**：在 `OrderTicketDrawer.tsx:137` 的 `useEffect` 顶部增加 `if (!selectedAcct) return;`（同时确认 `acctsLoading` 结束），并补充 Vitest 异步账户加载回归测试。

---

### 4.2 P2 · 中危缺陷（14 项）

#### 后端（8 项）

| 编号 | 模块与位置 | 缺陷描述 | 影响 | 修复建议 |
| :--- | :--- | :--- | :--- | :--- |
| **BE-TRD-01** | [trading/service.go:596,710-723,748-802,821-878](file:///C:/Users/Prodigan/Desktop/program/stock/internal/app/trading/service.go#L596) | ① 第 596 行 `FindOrderByIdempotencyKey` 忽略读库错误（`_`），DB 故障时未 fail-closed；② 第 710 行实盘 `PlaceOrder` 成功后 `SaveTradeOrder` 失败仅记录日志，无 write-ahead `PENDING_SUBMIT` 意图记录；③ 第 748–802 行 mock/dry_run 改单标记旧单 `REPLACED` 与写入新单分属两次独立事务；④ 第 714 行下单后异步刷新使用未受 `WaitGroup`/shutdown context 追踪的 `go func()` + `context.Background()`；⑤ `CancelOrder` 未获取 `accountLock`。 | 极端故障下存在重复下实盘单、改单半状态残留、停机时与 `store.Close()` 竞态的风险。 | 读幂等键遇错直接 fail-closed 返回 500；实盘提交前落 `PENDING_SUBMIT` 意图记录（配合非空部分唯一索引）；改单两步合入单事务；注入停机追踪器；撤单复用 `accountLock`。 |
| **BE-IBKR-01** | [ibkr/client.go:460-526,798-817](file:///C:/Users/Prodigan/Desktop/program/stock/internal/adapters/ibkr/client.go#L798-L817) | ① Gateway 模式 `ReplaceOrder` 缺少 `PlaceOrder`（762–794 行）中的二次风控确认 `reply` 处理循环，若 IBKR 返回 `[{"id":...,"message":...}]` 无 `order_id`，会静默返回 `orderID, nil` 假成功；② `fetchTransactionsGateway`（471–524 行）未过滤 `assetClass`/`secType`，非美股/期权/外汇成交可能被误标为 `EQUITY`。 | 改单表面成功实际滞留券商待确认；流水可能混入非正股记录污染税批。 | 复用 `PlaceOrder` 的 reply 确认/428 拒绝逻辑；在 `fetchTransactionsGateway` 中按 `STK`/`ETF` 过滤资产类型，且对 `size` 取 `math.Abs`。 |
| **BE-CACHE-01** | [handlers_core.go:128-149](file:///C:/Users/Prodigan/Desktop/program/stock/internal/httpapi/handlers_core.go#L128-L149)、[resp_cache.go:152,165-274](file:///C:/Users/Prodigan/Desktop/program/stock/internal/httpapi/resp_cache.go#L165-L274)、[envelope.go:71](file:///C:/Users/Prodigan/Desktop/program/stock/internal/httpapi/envelope.go#L71) | ① `handleBootstrap` 在 `stateErr != nil`（或 layout/curve 查询失败）时仍向 `writeServerCachedNoStoreEndpoint` 返回 `err = nil`，将包含 `null` 的降级结果缓存长达 30 秒；② `responseCache` 冷缓存未做 `singleflight` 去重（项目已引入 `golang.org/x/sync`）；③ `writeCachedJSONResponse` 与 `WriteOKCacheable` 仅设 `Vary: Cookie`，遗漏 `Vary: Authorization`。 | 瞬时 DB 错误会被放大为最长 30 秒全站首屏空态；并发冷请求引发缓存击穿；Bearer 客户端在代理层缺少 `Vary` 维度。 | `bootstrap` 出现部分子任务失败时跳过写入 `respCache`；接入 `singleflight.Group`；补充 `Vary: Authorization`。 |
| **BE-SEC-02** | [schwab/client.go:206](file:///C:/Users/Prodigan/Desktop/program/stock/internal/adapters/schwab/client.go#L206)、[schwab/streamer.go:153](file:///C:/Users/Prodigan/Desktop/program/stock/internal/adapters/schwab/streamer.go#L153) | Schwab HTTP 与 WSS 客户端直接设置 `InsecureSkipVerify: !scfg.VerifySSL`，未像 IBKR（`ibkr/client.go:147-152`）那样限制仅回环地址允许跳过证书校验，且关闭时无安全告警日志。 | 配置误设 `verify_ssl: false` 时，向 `api.schwabapi.com` 发送 OAuth Token 与交易指令将暴露于中间人攻击（默认 `true`）。 | 限制仅 `127.0.0.1`/`localhost`/`::1` 允许禁用 TLS 校验，或在非回环场景拒绝启动/输出强警告。 |
| **BE-SEC-03** | [handlers_core.go:376,395-396](file:///C:/Users/Prodigan/Desktop/program/stock/internal/httpapi/handlers_core.go#L376)、[alerts/service.go:71-75,253,289-296](file:///C:/Users/Prodigan/Desktop/program/stock/internal/app/alerts/service.go#L71-L75)、[router.go:174](file:///C:/Users/Prodigan/Desktop/program/stock/internal/httpapi/router.go#L174) | ① `buildSessionPayload` 已对访客隐藏真实 `display_tz`/`refresh_seconds`，但 `buildStatePayload` 在 Demo 分支直接回传 `cfg.App.DisplayTimezone` 与 `cfg.Web.RefreshSeconds`；② `alerts.Service.encryptWebhookURL` 在 `s.keys == nil` 时静默明文落库（`router.go:174` 兜底构造未挂 `KeyRing`）；③ `Evaluate` 持有 `evalMu` 期间同步发送外网 Webhook（最长 `8s × 规则数`）。 | 轻微配置泄露；测试/嵌入式构造易明文存 Webhook 密钥；慢 Webhook 阻塞整个告警巡检与手动触发接口。 | Demo `buildStatePayload` 使用固定默认值；`s.keys == nil` 保存非 `in_app` 规则时报错拒绝；在解锁 `evalMu` 后并发/有界超时派发 Webhook。 |
| **BE-TAX-01** | [domain/lots.go:348-353,381-386,421,676-688](file:///C:/Users/Prodigan/Desktop/program/stock/internal/domain/lots.go#L348-L386) | ① `shortTermPL`/`longTermPL` 按未舍入 `decimal` 累加，而 `totalRealized` 按单笔 `Q2` 舍入后累加，多笔后 `ShortTermPL + LongTermPL` 可能与 `TotalRealizedPL` 差几美分；② 卖出仅部分匹配历史买单窗口时，`proceeds` 已按 `matchedQty/qty` 分摊，但 `RealizedTrade.Fees` 仍记录全额未分摊手续费；③ `calcHoldingDays` 用 `Hours()/24 > 365` 判定长期资本利得，闰年或盘中跨时刻与 IRS “超过 1 个自然年”存在 1 天偏差；④ `avg` 模式未显式按 `openDate` 排序。 | 账本汇总出现美分级尾差、部分覆盖卖出手续费偏大、跨闰年边界长短期税务分类偏差。 | 统一汇总舍入时机；部分匹配时同步按比例分摊 `Fees`；用 `openDate.AddDate(1, 0, 0).Before(closeDate)` 判定 `LONG`。 |
| **BE-HTTP-01** | [middleware.go:315-345,370-394](file:///C:/Users/Prodigan/Desktop/program/stock/internal/httpapi/middleware.go#L315-L345) | ① `gzipMiddleware` 未跳过带 `Range` 头的请求，可能压缩 `206 Partial Content` 并删除 `Content-Length`，破坏字节范围语义；② 若 Handler 调用 `WriteHeader(200)` 后写入 0 字节，仍发出 `Content-Encoding: gzip` 但未输出 gzip 魔数头尾；③ 仅 `strings.Contains(..., "gzip")`，未处理大小写与 `gzip;q=0`。 | 断点续传下载损坏；空 `200` 响应在严格 HTTP 客户端报 gzip 解码错误。 | 当 `r.Header.Get("Range") != ""` 或 `q=0` 时旁路 gzip；延迟至首次 `Write` 再设置 `Content-Encoding: gzip`（或在 `Close` 时对空 body 妥善处理）。 |
| **BE-SCHED-01** | [scheduler.go:114-216](file:///C:/Users/Prodigan/Desktop/program/stock/internal/app/scheduler/scheduler.go#L114-L216)、[sync/engine.go:319-344](file:///C:/Users/Prodigan/Desktop/program/stock/internal/app/sync/engine.go#L319-L344) | `Scheduler.Start` 在单一 warmup goroutine 中同步执行无总超时限制的 `FullSync(ctx, "startup")`，**全部完成后**才 `spawn` 14 个周期 Worker（含 `oauth_keepalive`、`ibkr_tickle`、`quotes`、`alerts_eval`）。 | 启动时若某单一上游接口（如 Flex/Moomoo）超时重试，全部保活与行情任务将持续未启动。 | 为启动 `FullSync` 包裹有界超时（如 60s），并将 `oauth_keepalive`/`ibkr_tickle` 等关键保活 Worker 独立于 `FullSync` 立即启动。 |

#### 前端（4 项）

| 编号 | 模块与位置 | 缺陷描述 | 影响 | 修复建议 |
| :--- | :--- | :--- | :--- | :--- |
| **FE-BUG-01** | [SettingsPage.tsx:103,468-473](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/pages/SettingsPage.tsx#L103)、[PreferencesContext.tsx:868-908](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/context/PreferencesContext.tsx#L868-L908) | `SettingsPage` 从 `usePreferences()` 解构 `klineZoomScales`，但该属性是 `PreferencesContext` 内通过 JS `get` 访问 `klineZoomScalesRef.current` 的**非响应式 getter**（未列入 `useMemo` 依赖）。对比 `ChartIndicatorModal.tsx:155` 与 `KlineChart.tsx:667` 均正确使用了 `useKlineZoom()`。 | 在设置页点击「重置缩放 (N)」后，按钮不会立即消失或更新计数，直到其他无关状态触发页面重渲染。 | `SettingsPage` 改用 `useKlineZoom()` 获取 `klineZoomScales` 与 `resetKlineZoomScales`；并从 `PreferencesContextValue` 中移除非响应式 getter 以防后续误用。 |
| **FE-CSS-01** | [DataTable.tsx:137,228](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/components/ui/DataTable.tsx#L228)、[CompareSymbolsDrawer.tsx:601,639,670,689](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/components/portfolio/CompareSymbolsDrawer.tsx#L601)、[InlineTrendVisuals.tsx:217](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/components/portfolio/InlineTrendVisuals.tsx#L217)、[ResearchPage.tsx:966](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/pages/ResearchPage.tsx#L966) | 全仓存在 **8 处引用未定义 CSS 变量**：`--text-faint`（7 处）与 `--accent-border`（1 处）在 `web/src/styles/index.css` 中均无定义。按 CSS 规范触发 IACVT（计算值无效）。 | 7 处弱化提示/分隔符文字回退为 `inherit`（正文高对比色，破坏层级）；`DataTable` 活跃列选择按钮 `border: 1px solid var(--accent-border)` 失效导致边框丢失/抖动。 | 在 `index.css` 全部 4 套皮肤中正式定义 `--text-faint` 与 `--accent-border`（或统一替换为 `--text-muted` 与 `var(--accent)`/`color-mix`），并在测试中加入 CSS 变量一致性校验。 |
| **FE-BUG-02** | [OrderTicketDrawer.tsx:107-117,364-368](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/components/drawers/OrderTicketDrawer.tsx#L107-L117)、[TaxHarvestPanel.tsx:300,409](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/components/tax/TaxHarvestPanel.tsx#L300) | ① 订单预检 180 秒倒计时硬编码 `setPreviewSecsLeft(180)` + `setInterval` 递减 1，未使用 `preview.expires_at` 墙钟差值；② 在 `SymbolSearchInput` 选中新标的清空 `price` 时未重置 `autofilledPriceRef.current = false`；③ `TaxHarvestPanel` 在不支持碎股的券商上用 `Math.max(1, Math.floor(c.quantity))` 构造卖出数量。 | ① 移动端/后台标签页休眠后倒计时偏慢，误导用户提交已过期预检；② 限价单切换标的后不再自动填现价；③ 持有 `< 1` 股 DRIP 碎股批次（如 `0.3452` 股）时点击「预检卖出」会**向上取整为 `1` 整股**（超出该批次股数）。 | 倒计时改为 `Math.max(0, Math.ceil((Date.parse(preview.expires_at) - Date.now()) / 1000))` 并监听 `visibilitychange`；选股时重置 `autofilledPriceRef.current = false`；对 `< 1` 股且不支持碎股的批次禁用快捷整股卖出或给出明确提示。 |
| **FE-PERF-01** | [App.tsx:128-174](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/App.tsx#L128-L174)、[CompareSymbolsDrawer.tsx:66,286-294,314,640](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/components/portfolio/CompareSymbolsDrawer.tsx#L286-L294) | ① `App.tsx` 闲时预加载 `useEffect` 将完整 `state` 对象列入依赖，盘中每 120ms 合并一次 SSE 行情都会生成新 `state` 引用，反复取消并重建 `requestIdleCallback`；② `CompareSymbolsDrawer` 的 `useMemo` 依赖 `useQueries` 返回的数组（每次渲染均为新引用），导致鼠标移动 `setHoverIdx` 每帧全量重算归一化曲线；③ `beta` 渲染仅判 `!== null && !== undefined` 未判 `Number.isFinite`，若上游为非数字字符串会渲染 `β NaN`。 | 盘中高频行情产生多余调度开销；多标的 PK 抽屉悬停存在无效 CPU 重算与 `β NaN` 显示隐患。 | `App.tsx` 依赖收敛为 `hasState = Boolean(state)`、`topHoldingSym` 与 `canTrade` 等原始值；`CompareSymbolsDrawer` 基于 `klineQueries.map(q => q.dataUpdatedAt).join(',')` 稳定依赖，并用 `Number.isFinite` 校验 `beta`/`pe`/`divYield`。 |

#### 工程与依赖（2 项）

| 编号 | 模块与位置 | 缺陷描述 | 影响 | 修复建议 |
| :--- | :--- | :--- | :--- | :--- |
| **OPS-DEP-01** | [web/package.json:37](file:///C:/Users/Prodigan/Desktop/program/stock/web/package.json#L37) | `npm audit` 报告 `vitest@3.2.7` 及其传递依赖 `tinypool`、`@vitest/mocker` 存在 3 项漏洞（2 critical + 1 moderate）：`GHSA-5gmw-xhrv-c9v3`、`GHSA-85c8-ppgw-ccpr`、`GHSA-82fw-gwwq-j7x9`、`GHSA-qxg6-89mg-rqv8`。此外 `vite`（6.4.6 → 8.4.1）、`lucide-react`（0.487 → 1.88）、`jsdom`（26 → 31）等依赖落后较多大版本。 | **仅影响本地/CI 测试环境**（`npm audit --omit=dev` 生产依赖 0 漏洞），但在共享 CI 或不可信仓库上运行测试存在供应链风险。 | 计划性升级 `vitest` 至 `5.1.2+`（同步评估 `vite` / `@vitejs/plugin-react` / `jsdom` 兼容性），升级后跑通全量 Vitest 与构建。 |
| **OPS-ARCH-01** | 全仓（见 §5.1 大文件清单）与 [web/package.json](file:///C:/Users/Prodigan/Desktop/program/stock/web/package.json) | ① 10 个核心源码文件超过 1,500 行（`folio.spec.tsx` 3,589 行、`KlineChart.tsx` 2,956 行、`PortfolioPage.tsx` 2,529 行、`quotes/service.go` 2,022 行、`insights/service.go` 1,953 行等）；② 前端**完全未配置 ESLint / Prettier**，尽管 `KlineChart.tsx` 内写有 7 条 `// eslint-disable-next-line react-hooks/exhaustive-deps` 注释，实际没有任何工具校验 Hook 依赖；③ 未安装 `@vitest/coverage-v8`。 | 代码审查、增量重构与并发协作成本陡增；Hook 闭包陈旧 Bug 缺乏静态拦网；前端测试覆盖率黑盒化。 | 分阶段拆分超大组件与 Go Service；引入 ESLint 9（`react-hooks` + `typescript-eslint`）与 `@vitest/coverage-v8`，并接入 CI。 |

---

### 4.3 P3 · 低危缺陷与细节改进（17 项）

#### 后端（9 项）

- **BE-LOW-01 · 历史残留 CSP 哈希**（[csrf.go:27](file:///C:/Users/Prodigan/Desktop/program/stock/internal/security/csrf.go#L27)）：`script-src` 中累计保留了 6 个 `sha256-` 哈希，仅 `pUTlctyUjB/Oywb7J/d9RbjAlKe5o1yib3cB7uTJ168=` 对应当前 `web/index.html`（和 `web/dist/index.html`），其余 5 个为已废弃的历史脚本哈希，应清理收紧攻击面。
- **BE-LOW-02 · 限流器边界与重复解析**（[ratelimit.go:139,189,325-330](file:///C:/Users/Prodigan/Desktop/program/stock/internal/security/ratelimit.go#L325-L330)、[handlers_ai.go:54,89-94](file:///C:/Users/Prodigan/Desktop/program/stock/internal/httpapi/handlers_ai.go#L89-L94)）：`LoginRateLimiter.Allow` 在 `len(list) == 0` 时直接返回 `true`，未检查 `l.inflight[key] >= l.maxFailures`；`IsSecureRequest`/`IsTrustedProxy` 每次 HTTP 请求都重复调用 `parseTrustedProxies` 解析 CIDR；`authorizeReadOnlyAI` 使用 `Allow` + `RecordFailure` 而非原子 `TryBeginAttempt`，且 `aiTokenLastTouch` map 永不删除已吊销 Token ID。
- **BE-LOW-03 · SQLite 冗余索引与启动全表扫描**（[schema.sql:393](file:///C:/Users/Prodigan/Desktop/program/stock/internal/storage/sqlite/schema.sql#L393)、[db.go:48-55,174-176](file:///C:/Users/Prodigan/Desktop/program/stock/internal/storage/sqlite/db.go#L174-L176)、[repo_system.go:354-356,498,562](file:///C:/Users/Prodigan/Desktop/program/stock/internal/storage/sqlite/repo_system.go#L354-L356)）：
  - `idx_kline_daily_cache_sym_ts` 完全重复 `PRIMARY KEY(symbol, bar_ts)`，增加全库最大表的写入与磁盘开销；
  - `migrateScientificBrokerIDs()` 每次启动无条件执行 `LIKE '%e+%'` 扫描 `broker_transactions`（应纳入 schema 版本门控）；
  - `db.go:48-55` 拼接 `file:%s?...` 未对路径中的 `?`/`#`/`%` 做 URI 转义；
  - `AddSystemEvent` 每次写入都执行 `DELETE ... WHERE id NOT IN (SELECT id ... LIMIT 2000)`，可改为周期清理或每 N 次触发；
  - `hydrateAITokenStatus` / `CountActiveAITokens` 在 `expires_at` 非空但格式非法时 fail-open 视为未过期（应 fail-closed）。
- **BE-LOW-04 · Schwab CLI OAuth 工具细节**（[oauth_server.go:53-76,109-119](file:///C:/Users/Prodigan/Desktop/program/stock/internal/adapters/schwab/oauth_server.go#L109-L119)）：重复回调命中 `cbPath` 时向容量 1 的 `codeCh`/`errCh` 阻塞写入（应改用非阻塞 `select`）；`ExtractCodeFromManualInput` 对不含 `code=` 参数的完整 URL 会回退返回整串 URL，导致上游把 URL 当作授权码提交。
- **BE-LOW-05 · SEC EDGAR User-Agent 占位邮箱**（[edgar.go:23](file:///C:/Users/Prodigan/Desktop/program/stock/internal/adapters/sec/edgar.go#L23)）：硬编码 `contact@example.com`，未联动 `config.App.SecurityContact`，存在违反 SEC Fair Access 政策被 403 限流的风险。
- **BE-LOW-06 · Lab 服务重复计算与响应体上限**（[lab/service.go:171-175,400](file:///C:/Users/Prodigan/Desktop/program/stock/internal/app/lab/service.go#L171-L175)、[handlers_lab.go:119-190,234-245](file:///C:/Users/Prodigan/Desktop/program/stock/internal/httpapi/handlers_lab.go#L119-L190)）：`Briefing()` 重复调用两次 `portfolioAndMargins`；第 400 行 `json.NewDecoder(resp.Body)` 为全仓唯一未包裹 `io.LimitReader` 的外部响应解码；`handleLab*` 未对 `account` 做长度截断、`ExtraCash` 无上限、Demo 压测接口未接入 `respCache`。
- **BE-LOW-07 · HTTP 边界校验一致性**：
  - [envelope.go:106-112](file:///C:/Users/Prodigan/Desktop/program/stock/internal/httpapi/envelope.go#L106-L112)：触发 `http.MaxBytesReader` 时未识别 `*http.MaxBytesError`，返回 `400` 而非 `413`；
  - [handlers_trade_settings.go:34-49](file:///C:/Users/Prodigan/Desktop/program/stock/internal/httpapi/handlers_trade_settings.go#L34-L49)：`handleTradeOrders` 返回未截断的 `days` 字段，而服务层 `ListOrders` 已截断为 `60`；
  - [handlers_workstation.go:220](file:///C:/Users/Prodigan/Desktop/program/stock/internal/httpapi/handlers_workstation.go#L220) & [ledger/service.go:39-42](file:///C:/Users/Prodigan/Desktop/program/stock/internal/app/ledger/service.go#L39-L42)：`SyncTransactions` 的 `days` 参数缺少上限；
  - [handlers_core.go:954](file:///C:/Users/Prodigan/Desktop/program/stock/internal/httpapi/handlers_core.go#L954)：CSV 导入 `filename` 未做 `filepath.Base` 与长度限制；
  - [handlers_schwab.go:191-198](file:///C:/Users/Prodigan/Desktop/program/stock/internal/httpapi/handlers_schwab.go#L191-L198)：`error`/`error_description` 未复用 `sanitizeOAuthErrorParam`；
  - [handlers_logo.go:408](file:///C:/Users/Prodigan/Desktop/program/stock/internal/httpapi/handlers_logo.go#L408)：上游抓取使用 `context.Background()` 而非 `s.bgCtx`，停机时无法立即取消。
- **BE-LOW-08 · 死配置、默认值不一致与死代码**：
  - 4 个配置项解析后在业务代码中 **0 处读取**：`app.log_level`（[config.go:32](file:///C:/Users/Prodigan/Desktop/program/stock/internal/config/config.go#L32)，未接入 `slog.SetDefault`）、`app.market_timezone`（`config.go:34`）、`ibkr.poll_seconds_market`（`config.go:70`）、`ibkr.poll_seconds_offhours`（`config.go:71`，调度器统一读取 `Schwab.PollSeconds*`）；
  - [config.example.yaml:23](file:///C:/Users/Prodigan/Desktop/program/stock/config.example.yaml#L23) 写 `scope: "api"`，而 [config.go:151](file:///C:/Users/Prodigan/Desktop/program/stock/internal/config/config.go#L151) 默认值为 `"readonly"`；
  - [handlers_logo.go:175](file:///C:/Users/Prodigan/Desktop/program/stock/internal/httpapi/handlers_logo.go#L175) 导出函数 `PurgeExpiredLogos` 零调用（`scheduler.go:473-489` 重复实现了相同目录清理循环）；
  - [scheduler.go:404](file:///C:/Users/Prodigan/Desktop/program/stock/internal/app/scheduler/scheduler.go#L404) 后台预热 `RadarFeed` 传入持仓列表 `syms`，而 [handlers_workstation.go:406-414](file:///C:/Users/Prodigan/Desktop/program/stock/internal/httpapi/handlers_workstation.go#L406-L414) 传入 `moomoo` 自选池列表。
- **BE-LOW-09 · 服务版本号漂移与 MCP 协议协商**（[handlers_core.go:68,394,431](file:///C:/Users/Prodigan/Desktop/program/stock/internal/httpapi/handlers_core.go#L68)、[handlers_ai.go:548,581](file:///C:/Users/Prodigan/Desktop/program/stock/internal/httpapi/handlers_ai.go#L548)、[handlers_mcp.go:181-197](file:///C:/Users/Prodigan/Desktop/program/stock/internal/httpapi/handlers_mcp.go#L181-L197)）：核心 API 与 `web/package.json` 报告 `4.0.0`，AI/MCP 报告 `4.2.0`（建议抽单一版本常量或构建 `-ldflags` 注入）；MCP `initialize` 无条件回显任意格式合法的 `protocolVersion`，建议按支持列表协商。

#### 前端（6 项）

- **FE-LOW-01 · 交易工单无障碍标签缺失**（[OrderTicketDrawer.tsx:509,573,610,768,788](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/components/drawers/OrderTicketDrawer.tsx#L509)）：数量、预算换算、金额、限价、止损价共 5 个 `<input>` 缺少 `id`/`htmlFor` 绑定或 `aria-label`。
- **FE-LOW-02 · `localStorage` 偏好校验与 `CurveRange` 类型失配**（[PreferencesContext.tsx:504,521,527,528,531,533,577](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/context/PreferencesContext.tsx#L504)、[web/index.html:22](file:///C:/Users/Prodigan/Desktop/program/stock/web/index.html#L22)、[api.ts:333](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/types/api.ts#L333)）：`theme`/`updown`/`tableView`/`posLayout`/`benchmark`/`ledgerMethod` 读取 `localStorage` 时直接类型断言未做白名单校验；`CurveRange` 类型与后端支持 `'all'`，但 `PreferencesContext` 与 `web/index.html` 白名单均遗漏 `'all'`；25+ K 线与页面偏好耦合在单一全局 Context。
- **FE-LOW-03 · SSE 增量重算字段与缓存细节**（[useLiveStream.ts:64-155,202](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/hooks/useLiveStream.ts#L64-L155)、[useAppQueries.ts:70](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/hooks/useAppQueries.ts#L70)）：实时 Tick 合并未同步更新 `priced_count`/`coverage_ratio`/`top5_concentration`/`portfolio_yield` 与 `lot.unrealized_pl`；`['pulse']` queryKey 未像 `state` 一样按 `demo`/`live` 隔离；`useAppQueries.ts:70` 注释写 `3-minute snapshot`，实际常量为 10/15 分钟。
- **FE-LOW-04 · PWA Manifest 颜色与 SW 缓存策略冲突**（[manifest.webmanifest:11-12](file:///C:/Users/Prodigan/Desktop/program/stock/web/public/manifest.webmanifest#L11-L12)、[sw.js:25,136-156,172](file:///C:/Users/Prodigan/Desktop/program/stock/web/public/sw.js#L25)）：Manifest `background_color`/`theme_color` 仍为旧主题 `#f4f5f7`（与 Meridian 暖纸色 `#f7f6f2` 不一致，启动有色差闪烁）；`sw.js` 对 `manifest.webmanifest` 采用 Cache-First，与后端 `middleware.go:244` 的 `no-store` 策略冲突；退出登录未清理 `folio-logos-v1` 图标缓存。
- **FE-LOW-05 · Canvas 配色未适配 Porcelain / Midnight 皮肤**（[themeTokens.ts:179-181,223-225](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/utils/themeTokens.ts#L179-L181)）：`crosshairBadgeBg`、`gridColor`、`axisBorderColor`、`sepColor` 硬编码为暖色 Paper/Graphite 值，未从 `--surface-hover`/`--border` 动态读取。
- **FE-LOW-06 · 交互边缘、清理与死代码**：
  - [DailyPnlAttributionCard.tsx:55](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/components/workspace/DailyPnlAttributionCard.tsx#L55)：休市无日内变动时点击「今日归因」静默停留在「累计浮盈」，建议置灰并附提示；
  - [TaxHarvestPanel.tsx:55-61](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/components/tax/TaxHarvestPanel.tsx#L55-L61)：税率输入每次按键立即触发 API 请求，缺少 250–300ms 防抖；
  - [CompareSymbolsDrawer.tsx:116](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/components/portfolio/CompareSymbolsDrawer.tsx#L116) vs [App.tsx:540](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/App.tsx#L540)：移动端底部浮条位置重叠；
  - [App.tsx:206-215](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/App.tsx#L206-L215)：`registerSessionExpiredHandler` 缺少 `useEffect` unmount 清理；
  - [App.tsx:335](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/App.tsx#L335)：当 `/bootstrap` 与 `/auth/session` 同时失败（后端宕机）时渲染空工作台而非明确错误重试页；
  - [client.ts:78-149](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/api/client.ts#L78-L149)：`const maxAttempts = 1` 使 `for` 循环及两处 GET 重试分支成为不可达死代码；
  - [QuickPeekDrawer.tsx:502](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/components/drawers/QuickPeekDrawer.tsx#L502)：`rel="noreferrer"`（其余 6 处均为 `rel="noopener noreferrer"`，建议统一）。

#### 运维、脚本与仓库卫生（2 项）

- **OPS-LOW-01 · 部署与辅助脚本加固**（[deploy.py:250,441,473,480-481,699-750,806](file:///C:/Users/Prodigan/Desktop/program/stock/scripts/deploy.py#L699-L750)、[socks5_dial.py:46,57](file:///C:/Users/Prodigan/Desktop/program/stock/scripts/socks5_dial.py#L56-L57)）：
  - 本地与公网验收（699–750 行）仅打印 stdout（`check=False`），未对 `PUB_COCKPIT == 200`、`PUB_HEALTH == 200`、`PUB_UNUSUAL == 404` 做非零退出断言；
  - 远程 shell/Python 字符串插值未使用 `shlex.quote()`；
  - 第 480 行 SQLite 热备份先创建文件再 `chmod 600`（应先执行 `umask 077` 消除权限窗口）；
  - `npm run build` 已内含 `tsc --noEmit`，在 CI、`build.ps1`、`deploy.py` 中重复执行了两次类型检查；
  - `deploy.py:806` 暴露 `--skip-tests`，若未先手动 `npm run build` 可能误发布陈旧 `web/dist/`；
  - `socks5_dial.py` 未校验 `len(sys.argv) >= 3` 及域名 UTF-8 长度 `<= 255`（超长会抛 `ValueError`）。
- **OPS-LOW-02 · CI/CD 缺口、文档漂移与工作区卫生**：
  - [.github/workflows/ci.yml](file:///C:/Users/Prodigan/Desktop/program/stock/.github/workflows/ci.yml) 缺少 `gofmt -l` 检查、依赖安全检查（`govulncheck` / `npm audit --omit=dev`）、ESLint 及 Linux 版 E2E Mock 冒烟测试；Node 版本跨环境不一致（CI `22` vs 本机 `24.16` vs `README.md` `20+`）；
  - [schema.sql:1](file:///C:/Users/Prodigan/Desktop/program/stock/internal/storage/sqlite/schema.sql#L1) 注释仍为 `Schema (v6)`（实际 `CurrentSchemaVersion = 7`）；
  - [docs/ARCHITECTURE.md:13](file:///C:/Users/Prodigan/Desktop/program/stock/docs/ARCHITECTURE.md#L13) 仍写 `Nova Bento 日夜双主题` 与 `Service Worker v4.15`（实际已升级为 **Meridian 4 套皮肤**与 **`SW v4.18`**）；
  - [docs/PROGRESS.md](file:///C:/Users/Prodigan/Desktop/program/stock/docs/PROGRESS.md) 记录止步于 `2026-12-04`（缺少 Scheme E 图标、Meridian Phase 1/2 里程碑）；
  - 根目录 `folio.exe`（已 gitignore）构建时间为 `2026-12-01 17:57`，已滞后于最新代码（运行 `verify-live.ps1` 前需重编）；
  - 未追踪目录 `.workbuddy/` 与 `preview/`（93 KB HTML）未加入 `.gitignore`，存在 `git add .` 误提交风险；`main` 分支领先 `origin/main` 2 个提交未推送。

---

## 5. 代码结构热点与依赖清单

### 5.1 Top 12 超大源码文件（重构优先候选）

| 行数 | 文件 | 建议拆分方向 |
| ---: | :--- | :--- |
| 3,589 | [web/src/test/folio.spec.tsx](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/test/folio.spec.tsx) | 按领域拆分为 `portfolio.spec.tsx`、`research.spec.tsx`、`lab.spec.tsx`、`mfa.spec.tsx`、`workspace.spec.tsx`、`meridian.spec.tsx` |
| 2,956 | [web/src/components/charts/KlineChart.tsx](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/components/charts/KlineChart.tsx) | 抽离 `useKlineChartInstance`、`useKlineOverlays`、`KlineToolbar`、`KlineWatchStrip` 与缩放持久化 Hook |
| 2,529 | [web/src/pages/PortfolioPage.tsx](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/pages/PortfolioPage.tsx) | 拆分桌面/移动持仓表格、X-Ray 面板、委托记录 Tab、筛选工具栏 |
| 2,022 | [internal/app/quotes/service.go](file:///C:/Users/Prodigan/Desktop/program/stock/internal/app/quotes/service.go) | 拆为 `quotes_live.go`、`quotes_pulse.go`、`quotes_klines.go`、`quotes_synthetic.go` |
| 1,953 | [internal/app/insights/service.go](file:///C:/Users/Prodigan/Desktop/program/stock/internal/app/insights/service.go) | 拆为 `fundamentals.go`、`movers.go`、`calendar.go`、`watchlist.go` |
| 1,851 | [web/src/pages/LabPage.tsx](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/pages/LabPage.tsx) | 参照 `TaxHarvestPanel`，将再平衡、压测、期权覆盖、简报、告警各自独立组件化 |
| 1,816 | [web/src/components/charts/EquityCurveChart.tsx](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/components/charts/EquityCurveChart.tsx) | 抽离坐标计算/基准对齐纯函数与 SVG/Tooltip 子组件 |
| 1,739 | [web/src/pages/SettingsPage.tsx](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/pages/SettingsPage.tsx) | 拆为 `SettingsBrokersSection`、`SettingsRuntimeSection`、`SettingsTelemetrySection` |
| 1,622 | [web/src/components/research/ResearchTabPanels.tsx](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/components/research/ResearchTabPanels.tsx) | 按财报、筹码、信号、新闻公告、成交复盘拆分 5 个文件 |
| 1,563 | [web/src/components/ui/Primitives.tsx](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/components/ui/Primitives.tsx) | 拆为 `Button`/`Badge`、`Card`/`StatTile`、`Modal`/`Drawer`、`SelectPopover`/`SegmentedControl` |
| 1,480 | [internal/adapters/ibkr/mcp.go](file:///C:/Users/Prodigan/Desktop/program/stock/internal/adapters/ibkr/mcp.go) | 拆为 `mcp_oauth.go`、`mcp_rpc.go`、`mcp_portfolio.go`、`mcp_orders.go` |
| 1,419 | [web/src/pages/CockpitPage.tsx](file:///C:/Users/Prodigan/Desktop/program/stock/web/src/pages/CockpitPage.tsx) | 抽离移动端流式驾驶舱与 KPI 卡片组 |

### 5.2 前端可升级依赖摘要（`npm outdated`）

| 包名 | 当前安装 | 最新版本 | 类型 | 备注 |
| :--- | :---: | :---: | :---: | :--- |
| `vitest` | `3.2.7` | `5.1.2` | dev | **修复 3 项 audit 公告**（大版本） |
| `vite` | `6.4.6` | `8.4.1` | dev | 随 `vitest` 升级联动评估 |
| `@vitejs/plugin-react` | `4.7.0` | `6.3.1` | dev | 随 `vite` 升级联动 |
| `jsdom` | `26.1.0` | `31.0.1` | dev | 测试 DOM 环境 |
| `@testing-library/jest-dom` | `6.9.1` | `8.0.0` | dev | 断言库 |
| `typescript` | `5.9.3` | `7.0.2` | dev | 大版本谨慎评估 |
| `lucide-react` | `0.487.0` | `1.88.0` | prod | 图标库大版本 |
| `@tanstack/react-query` | `5.108.3` | `5.108.6` | prod | 补丁版本，安全可升 |
| `react-router-dom` | `7.18.6` | `7.18.7` | prod | 补丁版本，安全可升 |

---

## 6. 改进方向与分阶段落地路线图

```mermaid
flowchart LR
    S1["阶段 1 · 立即修复<br/>(1–2 天)<br/>P1 全部 + 高收益 P2"] --> S2["阶段 2 · 稳定性与精度<br/>(3–5 天)<br/>交易/税务/缓存/调度"]
    S2 --> S3["阶段 3 · 工程质量基建<br/>(1–2 周)<br/>Lint/覆盖率/CI/依赖升级"]
    S3 --> S4["阶段 4 · 架构解耦<br/>(持续演进)<br/>拆分超大单体 + E2E"]
```

### 阶段 1 · 立即修复（高风险 & 低成本高收益）
1. 修复 **[BE-SEC-01]**：`handleLogo` 在 `id.IsDemo && !allowUpstream` 时短路返回 `404`（禁止读盘），补齐回归单测。
2. 修复 **[BE-DATA-01]**：`ibkr/client.go` 持仓分页 `page >= 1` 出错返回错误而非 `break`。
3. 修复 **[FE-TRD-01]** + **[FE-BUG-02]**：`OrderTicketDrawer` 增加 `if (!selectedAcct) return;`、改用 `preview.expires_at` 墙钟倒计时、选股重置 `autofilledPriceRef`；修复 `TaxHarvestPanel` `< 1` 股 DRIP 批次向上取整。
4. 修复 **[FE-BUG-01]**：`SettingsPage` 改用 `useKlineZoom()` 读取 `klineZoomScales`。
5. 修复 **[FE-CSS-01]**：在 `web/src/styles/index.css` 4 套皮肤中补全 `--text-faint` 与 `--accent-border`（同步修复 `manifest.webmanifest` `#f7f6f2`）。
6. 修复 **[BE-SEC-03]** Demo `display_tz`/`refresh_seconds` 脱敏与 `alerts.Service` 缺 `KeyRing` 时拒绝明文落库；清理 `csrf.go` 5 个历史废弃 CSP 哈希。

### 阶段 2 · 后端可靠性、性能与账本精度
1. **交易与券商加固**：修复 **[BE-TRD-01]**（幂等读错 fail-closed、实盘 `PENDING_SUBMIT` 意图记录、改单单事务、停机追踪器、撤单加锁）与 **[BE-IBKR-01]**（Gateway `ReplaceOrder` 确认循环、流水过滤 `assetClass`）。
2. **缓存与 HTTP 协议**：修复 **[BE-CACHE-01]**（`bootstrap` 降级不入缓存、`respCache` 引入 `singleflight`、补 `Vary: Authorization`）与 **[BE-HTTP-01]**（GZip 旁路 `Range` 请求与空 `200`、处理 `q=0`）。
3. **调度与告警异步化**：为启动 `FullSync` 增加超时并独立先启保活 Worker（**[BE-SCHED-01]**）；告警 Webhook 派发移出 `evalMu` 锁外执行。
4. **税务与 SQLite 优化**：修正 **[BE-TAX-01]** 舍入尾差、部分匹配手续费分摊与自然年 `LONG` 判定；移除 `idx_kline_daily_cache_sym_ts` 冗余索引，将 `migrateScientificBrokerIDs()` 纳入版本门控，优化 `system_events` 裁剪频率。
5. **前端性能与无障碍**：修复 **[FE-PERF-01]**（`App.tsx` 依赖收敛、`CompareSymbolsDrawer` 稳定 `useMemo` 与 `Number.isFinite` 保护）及 **[FE-LOW-01]** 交易工单 5 处 `<input>` 无障碍标签。

### 阶段 3 · 测试补齐、CI 强化与依赖治理
1. **补齐后端测试盲区**：新增 `internal/app/scheduler/scheduler_test.go`、`internal/app/sync/engine_test.go`、`internal/app/auth/service_test.go` 与 `cmd/folio` 关键子命令测试，将总覆盖率从 **60.7%** 提升至 **75%+**。
2. **完善前端工具链**：引入 ESLint 9（启用 `react-hooks/exhaustive-deps`、`@typescript-eslint`）与 `@vitest/coverage-v8`；新增自动化 CSS 变量引用检查脚本防止再次出现未定义令牌。
3. **强化 CI 与部署门禁**：在 `.github/workflows/ci.yml` 增加 `gofmt -l`、`govulncheck`、`npm audit --omit=dev`、ESLint 及 `--mock` 冒烟测试；移除重复 `tsc --noEmit`；在 `scripts/deploy.py` 中对本地/公网验收状态码做强制断言、`umask 077` 备份与 `shlex.quote`。
4. **升级测试依赖**：升级 `vitest` 至 `5.1.2+`（同步评估 `vite`/`jsdom`）消除 3 项 devDependency CVE。

### 阶段 4 · 中长期架构演进
1. **拆分超大单体文件**：优先拆解 `folio.spec.tsx`、`KlineChart.tsx`、`PortfolioPage.tsx`、`LabPage.tsx` 与后端 `quotes/service.go`、`insights/service.go`，控制单文件在 400–800 行内。
2. **细分前端 Context**：将 `PreferencesContext` 中 K 线技术指标偏好（`KlinePreferencesContext`）与主题/全局壳层偏好彻底拆分，移除 ref getter 模式，兼容 React Compiler。
3. **清理死配置与统一元数据**：接线或移除 `app.log_level`、`app.market_timezone`、`ibkr.poll_seconds_*`；统一 `4.0.0`/`4.2.0` 版本号为单一 `-ldflags` 常量；同步 `docs/ARCHITECTURE.md`、`docs/PROGRESS.md`、`schema.sql` 注释；将 `.workbuddy/` 与 `preview/` 纳入 `.gitignore` 或清理，重编本地 `folio.exe` 并推送 `main`。
