> [!NOTE]
> **修复闭环状态（2026-12-21）**：本报告所列 9 项 P1、14 项 P2、11 项 P3 及可执行的 Info 观察项均已在当前工作区完成修复并补齐前后端回归测试，随后通过全量质量门禁（`gofmt` / `go vet` / `go test -race` / ESLint / `check:css` / `typecheck` / Vitest / `build` / Playwright E2E）与 `python scripts/deploy.py deploy` 原子发布上线；线上同步收敛 `app.public_url`、`app.security_contact` 及路径级 Cloudflare BIC 放行规则。下文保留原始审计发现正文作为追溯基线。

# Folio Workstation v4 · 全栈安全审计与端到端测试报告（2026-12-21）

> **审计日期**：2026-12-21（UTC+8）
> **审计角色**：独立安全审计者（Auditor）与全栈测试工程师（Tester）
> **审计目标**：
> - 本地代码仓库：`stock/`（分支 `main`，HEAD `8f57e6a`，领先 `origin/main` 20 个提交；较 2026-12-07 上轮基线 `808b048` 演进 18 个迭代）
> - 线上生产站点：`https://stock.prodigan.me`（实测运行版本 `20261217-213819`，对应 HEAD `8f57e6a`，HK VPS `folio-v3.service`）
> - 本地隔离沙盒：`folio serve --mock`（启用干跑交易与只读 MCP，用于全流程破坏性/护栏/API 契约测试）
> **代码规模**：Go **129 文件 / 61,487 行** · 前端 `web/src` **114 文件 / 58,802 行** · 合计 **120,289 行**（较 12-07 增长 +25.8%）
> **审计纪律**：全程严格执行只读生产巡检与零代码篡改原则，未修改任何生产配置或线上数据，未输出任何生产密钥、令牌或敏感主机凭据；本报告保留 2026-12-07 基线文档 [`docs/AUDIT_REPORT.md`](AUDIT_REPORT.md) 以便纵向对比。

---

## 1. 执行摘要与总体评分

### 1.1 多维度评级总览

| 审计维度 | 评级 | 较 12-07 变化 | 核心结论 |
| :--- | :---: | :---: | :--- |
| **核心架构不变量 (`AGENTS.md`)** | 🟢 优秀 | 持平 | 严格保持纯美股/ETF + 碎股、零期权行情/委托（仅 `/lab` 纯离线 BS 测算）、零新浪、零 `/api/v1/unusual`、红绿涨跌色与系统状态色解耦、Schwab 整股 / IBKR 碎股及默认 HIFO 税批。 |
| **自动化质量门禁与依赖安全** | 🟢 良好 | ⬆️ 显著提升 | ESLint 10（0 警告）、CSS 令牌校验（0 缺失）、`tsc`、`go vet`、`go test -race`（0 竞态）、Vitest **102/102**、全量 `npm audit` **0 漏洞**（含 devDependencies）。但存在 1 项并发调度器测试偶发超时、本机 Playwright 浏览器未安装，以及 Go 跨包总覆盖率停留在 **60.9%**。 |
| **后端安全基线** | 🟢 良好 | ⬆️ 稳步增强 | Argon2id + 防枚举、RFC 6238 TOTP 防重放、AES-256-GCM 静态加密、拨号期抗 DNS 重绑定 SSRF、严格 CSP 单 SHA-256 哈希、8 项只读 MCP/AI 脱敏隔离全部经代码核验。发现 4 项 P2 纵深加固项（未缓存 Session 查库前置、未配 `public_url` 的 `X-Forwarded-Host` 反射、`/tmp` 共享发布 TOCTOU、Cloudflare BIC 1010 兼容性与占位 `security.txt`）。 |
| **前端隐私隔离与 PWA / SWR 稳定性** | 🟠 存在高危回归 | ⬇️ 新引入回归 | 12-15 ~ 12-17 为极致冷启动速度引入的激进缓存与 DOM 裁剪（`2b7a5e3` / `e7ddbd4` / `8f57e6a`）引入 **4 项 P1 高危缺陷**：移动端首页底部惊现错误空态卡（**线上实测复现**）、SW v4.24 劫持 `/llms.txt` 破坏页内按钮（**线上实测复现**）、未清理 `window.__FOLIO_*_PREFETCH__` 跨会话泄露管理员成交明细、跨模式/自然过期/离线缓存清理不完整与 `folio-logos-v1` 忽略 `private`。 |
| **后端账本、行情与交易量化正确性** | 🟡 良好偏中 | ⬇️ 发现深层逻辑缺陷 | 核心交易幂等写前意图（Schema v8）与 SEC Form NPORT-P 流式解析（32MB 上限防 OOM）设计扎实；但深度量化审计新暴露 **4 项 P1 高危数据/账本缺陷**：上海时区快照与美东 `trade_date` 错位丢出入金污染 TWR/Alpha、盘后/夜盘/休市行情源覆盖与粘滞 `pre_price`、IBKR Gateway/MCP `trade_time` 截断畸形破坏税批与 Flex 去重、单账户税损收割漏检跨账户 IRS §1091 洗售。 |
| **线上 Demo 与生产运行健康度** | 🟡 良好偏中 | ➡️ 实测发现体验瑕疵 | HK VPS 资源充裕（磁盘 30% / 内存可用 75%）、TLS 1.3 正常、桌面 9 路由零崩溃零 `NaN`；实测发现 Demo 顶栏大盘脉冲遭真实 Schwab SSE 覆盖导致 **±25% 跳变**（**线上实测复现**）、Demo 日历将 ETF `VOO` 误标为季度 EPS 财报、线上 `security.txt` 为占位邮箱、以及 `Link` CSS 预加载控制台警告。 |

### 1.2 缺陷分级统计总表

| 严重级别 | 数量 | 线上实测复现 | 分布概况 |
| :--- | :---: | :---: | :--- |
| **P0 · 致命（Critical）** | **0** | 0 | 未发现远程未授权 RCE、SQL 注入、存储/反射型 XSS、认证绕过、实盘双单或生产依赖 CVE。 |
| **P1 · 高危（High）** | **9** | **3** | 前端/PWA 4 项（含移动端首页空态卡回归、SW 劫持 `/llms.txt`、`window` 预取跨会话泄露、跨模式/离线/私有 Logo 隔离缺口）；后端逻辑/数据 4 项（时区错位丢出入金、夜盘/盘后行情覆盖、IBKR 成交时间畸形、跨账户洗售漏检）；线上 Demo SSE 脉冲突变 1 项。 |
| **P2 · 中危（Medium）** | **14** | **2** | 后端安全与部署 4 项、后端业务与税务口径 4 项、前端 SWR/K 线/交易/构建/门禁 6 项。 |
| **P3 · 低危（Low）** | **11** | **2** | 安全细节 3 项、运维与 CI/测试 2 项、后端账本/日历 4 项、前端无障碍与文档漂移 2 项。 |
| **Info · 观察建议** | **6** | — | 超大文件架构演进、税务默认预设对齐、SQLite 迁移日志、MCP 协议细节等。 |

---

## 2. 自动化测试、覆盖率与质量门禁实测报告

### 2.1 全量命令执行结果

| 类别 | 检查项与执行命令 | 结果 | 实测指标 / 备注 |
| :--- | :--- | :---: | :--- |
| **后端格式** | `gofmt -l cmd internal` | ✅ 通过 | `GOFMT_OK`（0 个未格式化文件） |
| **后端静态检查** | `go vet ./...` | ✅ 通过 | 退出码 `0` |
| **后端竞态测试** | `go test -race -count=1 ./...` | ✅ 通过 | 全部测试包全绿，**0 个数据竞争**（耗时 `3m06s`） |
| **后端跨包覆盖率** | `go test -count=1 -coverpkg="./..." ./...` | ⚠️ **1 项偶发失败** | 跨包总语句覆盖率 **`60.9%`**（14,901 / 24,476）；`TestSchedulerSpawnWakePanicRecoveryAndCleanStop` 在全包并发负载下超时失败（单独连跑 `-count=10` 10/10 通过，属调度/测试时序脆弱性） |
| **前端 ESLint** | `cd web && npm run lint` | ✅ 通过 | `eslint . --max-warnings=0`（0 error / 0 warning） |
| **前端 CSS 令牌门禁** | `cd web && npm run check:css` | ✅ 通过 | 0 未定义变量（77 个 `:root/@theme` 基础令牌） |
| **前端类型检查** | `cd web && npm run typecheck` | ✅ 通过 | `tsc --noEmit` 0 错误 |
| **前端单测与覆盖率** | `cd web && npm run test:coverage` | ✅ 通过 | **15 个文件 / 102 个用例全绿**（`16.16s`）；Statements **57.02%** · Branches **51.44%** · Functions **46.08%** · Lines **59.79%** |
| **前端依赖安全审计** | `npm audit --omit=dev` & `npm audit` | ✅ 通过 | 生产与开发依赖均 **0 vulnerabilities**（已彻底消除 12-07 的 3 项 vitest CVE） |
| **前端生产构建** | `cd web && npm run build` | ✅ 通过 | 1,804 模块，`14.65s`；生成 `.br`/`.gz` 预压缩产物与 `.vite/manifest.json` |
| **Playwright E2E** | `cd web && npm run test:e2e` | ⚠️ **环境阻塞** | 5/5 失败于本机缺失 `ms-playwright/chromium_headless_shell-1255`（未执行 `npx playwright install`）；本次审计已使用真实受控 Chromium 浏览器针对线上与本地 `--mock` 补齐并扩展全部 E2E 用例实测 |
| **敏感文件与不变量扫描** | `git ls-files` + 全仓正则审计 | ✅ 通过 | 0 敏感文件被 Git 追踪；0 `dangerouslySetInnerHTML`；0 `@ts-ignore`；0 硬编码 Tailwind 涨跌类；0 新浪调用；0 `/api/v1/unusual` 路由 |

### 2.2 后端 Go 跨包语句覆盖率明细（按升序）

> 全仓总计 **24,476 条语句**，跨包综合覆盖率 **`60.9%`**（14,901/24,476，与 12-07 的 60.7% 基本持平，在代码量 +28.8% 的情况下维持了基线，但薄弱包仍集中于启动入口、调度器、投研与实盘交易）：

| Go 包 | 覆盖语句 / 总语句 | 跨包覆盖率 | 单包自测覆盖率 | 薄弱点说明 |
| :--- | :---: | :---: | :---: | :--- |
| `folio/cmd/folio` | `0 / 405` | **0.0%** | 0.0% | CLI 子命令、优雅停机、`OnQuoteTick` 接线无测试 |
| `folio/internal/app/scheduler` | `33 / 259` | **12.7%*** | 25.1% | *该次跨包运行因 `TestSchedulerSpawnWakePanicRecoveryAndCleanStop` 超时提前退出；各周期 Worker 仍缺覆盖 |
| `folio/internal/app/insights` | `1,093 / 2,773` | **39.4%** | 29.7% | 财报日历分段、Radar 异动与非持仓兜底分支覆盖偏低 |
| `folio/internal/app/trading` | `419 / 935` | **44.8%** | 34.8% | 实盘改单/撤单、`SUBMIT_UNKNOWN` 异常路径需补强 |
| `folio/internal/app/alerts` | `146 / 281` | **52.0%** | 47.0% | 告警规则多通道派发与冷却边界 |
| `folio/internal/adapters/moomoo` | `337 / 606` | **55.6%** | 36.3% | REST 投研与重试分支 |
| `folio/internal/adapters/schwab` | `1,089 / 1,939` | **56.2%** | 41.8% | WSS Streamer 重连与盘后/盘前时段边界 |
| `folio/internal/app/quotes` | `827 / 1,435` | **57.6%** | 44.3% | K 线本地派生与多源容灾缓存边界 |
| `folio/internal/app/sync` | `435 / 749` | **58.1%** | 20.8% | 多券商局部失败与净值快照时区对账 |
| `folio/internal/adapters/ibkr` | `1,161 / 1,892` | **61.4%** | 61.0% | Gateway `trade_time` 解析与 `cashQty` 挂单解析缺回归 |
| `folio/internal/storage/sqlite` | `1,497 / 2,344` | **63.9%** | 35.6% | `legacy_migrator.go`、增量迁移与边界查询 |
| `folio/internal/adapters/sec` | `472 / 733` | **64.4%** | 64.4% | NPORT-P 与 EDGAR 解析扎实 |
| `folio/internal/httpapi` | `2,766 / 4,245` | **65.2%** | 65.2% | 核心 HTTP / MFA / MCP / AI 契约覆盖较全 |
| `folio/internal/app/auth` | `337 / 509` | **66.2%** | 57.8% | 覆盖较好 |
| `folio/internal/app/ledger` | `473 / 682` | **69.4%** | 50.3% | 覆盖较好，缺跨账户洗售与 >1000 条分红回归 |
| `folio/internal/security` | `501 / 677` | **74.0%** | 54.8% | 安全原语与 CSP 哈希均有回归保护 |
| `folio/internal/config` | `223 / 300` | **74.3%** | 71.0% | 良好 |
| `folio/internal/app/demo` | `272 / 354` | **76.8%** | 0.0% | 经由 `httpapi` 覆盖 |
| `folio/internal/domain` | `2,467 / 2,959` | **83.4%** | 56.5% | 核心领域数学与税批引擎覆盖扎实 |
| `folio/internal/app/lab` | `172 / 204` | **84.3%** | 75.5% | 良好 |
| `folio/internal/app/metrics` | `56 / 65` | **86.2%** | 0.0% | 经由 `httpapi` 覆盖 |
| `folio/internal/app/stream` | `76 / 80` | **95.0%** | 91.2% | 优秀 |
| `folio/internal/netx` | `21 / 22` | **95.5%** | 95.5% | 优秀 |
| `folio/internal/broker` | `28 / 28` | **100.0%** | 100.0% | 优秀 |

### 2.3 前端生产包体积变化分析（对比 12-07）

| 关键产物 (`web/dist/assets`) | 2026-12-07 大小 | 2026-12-21 大小 | Gzip | 审计评价 |
| :--- | :---: | :---: | :---: | :--- |
| `index-*.js`（首屏主入口） | `152.24 kB` | **`331.84 kB`** (+118%) | `96.49 kB` | ⚠️ Commit `8f57e6a` 将 `CockpitPage` 急切合入主入口，虽加速驾驶舱直达，但也让 `/login`、`/settings`、`/research/:sym` 首屏强制多下载约 180 kB（+51 kB gzip） |
| `vendor-*.js`（React/Router/Query） | `306.79 kB` | `306.79 kB` | `96.32 kB` | 稳定 |
| `charts-*.js`（`klinecharts` 懒加载） | `243.40 kB` | `243.40 kB` | `63.95 kB` | 正确按需懒加载 |
| `ResearchPage-*.js` | `126.10 kB` | `131.15 kB` | `36.71 kB` | 略增，受 `KlineChart.tsx` 影响 |
| `index-*.css` | `80.30 kB` | `92.55 kB` | `17.21 kB` | 增长 +15.3%，受 Meridian 精修影响 |
| `PortfolioPage-*.js` | `61.96 kB` | `76.82 kB` | `20.62 kB` | 受 SEC NPORT-P X-Ray UI 增长 |

---

## 3. 线上生产环境与交互式浏览器全流程实测结果

### 3.1 线上基础设施与传输层体检（`https://stock.prodigan.me`，只读）

| 检查项 | 实测结果 | 状态 |
| :--- | :--- | :---: |
| **TLS 协议与证书** | `TLSv1.3` (`TLS_AES_256_GCM_SHA384`)；Google Trust Services (`WE1`)，有效期 `2026-12-14` → `2027-02-12`；`alt-svc: h3=":443"` | ✅ 正常 |
| **HTTP → HTTPS 跳转** | `http://stock.prodigan.me/` → `307` 跳转 `https://stock.prodigan.me/` | ✅ 正常 |
| **服务与主机资源** | `folio-v3.service = active`、`stockpanel.service = inactive`、`VERSION = 20261217-213819`；磁盘 `8.7G / 29G (30%)`；内存可用 `2,929 / 3,911 MB (75%)` | ✅ 非常健康 |
| **Caddy 源站隔离** | `/etc/caddy/stock.caddy` 仅放行 Cloudflare IPv4/IPv6 + 回环访问，直连源站 IP 80 端口返回 `403 Forbidden`；`/assets/*` 直出预压缩 `.br`/`.gz` + `immutable` + `HSTS` | ✅ 良好 |
| **核心安全响应头** | `CSP`（单 SHA-256 哈希与 `index.html` 字节精确匹配）、`HSTS (max-age=31536000; includeSubDomains)`、`X-Frame-Options: SAMEORIGIN`、`X-Content-Type-Options: nosniff`、`COOP: same-origin`、`CORP: same-origin`、`Referrer-Policy: same-origin`、`Permissions-Policy`、`X-Robots-Tag: noindex, nofollow` 全覆盖 | ✅ 优秀 |
| **未认证与异常接口契约** | `/api/v1/health` (`200`, 163ms)、`/api/v1/unusual` (`404`)、`/assets/nonexistent-audit.js` (`404 no-store`)、`/api/v1/logo/ZZZAUDITNOTFOUND` (`400`)、`POST /mcp` 无令牌 (`401`)、`GET /api/ai/v1/summary` 无令牌 (`401`)、`POST /api/v1/trade/preview` 匿名 (`401`)、`POST /api/v1/alerts` 匿名 (`401`)、`/static/download/latest.json` (`200`, `CSP: default-src 'none'; sandbox`) | ✅ 全部符合契约 |
| **线上异常实测发现** | ① `/.well-known/security.txt` 返回占位邮箱 `mailto:security@example.com`；② Cloudflare BIC 拦截 `Python-urllib` 返回 `403 error code: 1010`（含 `/mcp` 与 `/api/ai/v1/*`）；③ Cloudflare 边缘托管 `robots.txt`（2.7KB）覆盖仓库 `robots.txt`；④ Chrome 控制台对 `Link: rel=preload` CSS 报 `preloaded ... but not used` 警告 | ⚠️ 需整改 |

### 3.2 真实浏览器桌面（`1280×800`）与移动（`390×844`）全路由实测矩阵

| 路由 | 桌面端渲染 / 溢出 / `NaN` / 无障碍 | 移动端（`390×844`）实测 | 实测发现 |
| :--- | :--- | :--- | :--- |
| `/cockpit` | ✅ 0px 溢出 · 0 破图 · 0 `NaN` · 0 无标签控件；首屏 TTFB `199ms` | ❌ **0px 溢出但底部出现错报空态卡** | 发现 **[FE-P1-01]** 移动端底部渲染「驾驶舱」当前没有已启用的组件；发现 **[BE-P3-04]** Demo「最近催化」将 ETF `VOO` 标为 `FY27 Q3 · 预期 EPS 0.89`；发现 **[LIVE-P1-05]** 顶栏 SPX 在 `5,811` 与 `7,301` 间闪跳 |
| `/portfolio` | ✅ 0px 溢出 · 18 图全正常 · 0 `NaN` · 0 无标签按钮/输入 | ✅ 0px 溢出 · 0 `NaN` · 无空态卡 | 持仓矩阵、HIFO 成本、52W 区间、多券商徽章显示清晰 |
| `/research/NVDA` | ✅ 0px 溢出 · 14 层 KLineChart Canvas 正常绘制 (`574×250`) · 十档盘口与 B/S 成交锚点正常 | ✅ 0px 溢出 · Canvas 正常 (`279×250`) | K 线与盘口交互流畅 |
| `/ledger` | ✅ 0px 溢出 · HIFO 默认激活 · CN 20% 利得税参考清晰 | ✅ 0px 溢出 · 0 `NaN` | 实测在 `/ledger` 页面触发了 **[LIVE-P1-05]**，顶栏 SPX 突变为 `7,301.33 0.00%` |
| `/radar` | ✅ 0px 溢出 · 26 只扫描标的与四盘别异动正常 | — | 回到 `/radar` 后顶栏 SPX 又跳回 `5,812.10 -3.07%` |
| `/lab` | ✅ 0px 溢出 · 5 Tab 全可见 · 税损收割默认 CN 20% 与 W-8BEN 合规声明准确 | ✅ 0px 溢出 · 0 `NaN` | 匿名演示下「预检卖出」按钮正确 `disabled` |
| `/ai` | ✅ 0px 溢出 · 只读隔离说明与 8 接口文档完整 | — | **实测点击/导航 `/llms.txt` 复现 [FE-P1-02]**：被 SW v4.24 劫持并重定向至 `/cockpit` |
| `/settings` | ✅ 4 套 Meridian 皮肤（`paper`/`porcelain`/`graphite`/`midnight`）实时切换正常；US↔CN 涨跌色切换时 `--market-up/down` 严格互换且 `--status-success/danger/warning` **100% 不变** | ✅ 0px 溢出 · 0 `NaN` | 核心语义色彩解耦不变量线上验证通过 |
| `/login` | ✅ 0px 溢出 · `method="post"` · `autocomplete="username"/"current-password"` · 表单 `<label>` 完整 | — | 登录与演示入口体验良好 |

### 3.3 本地隔离 `--mock` 交易护栏、CSRF 与只读 MCP 端到端实测

| 测试场景 | 实测结果 | 判定 |
| :--- | :--- | :---: |
| **Schwab 碎股下单拦截** (`1.5 AAPL`) | `HTTP 400 invalid_order`：「当前账户（嘉信 Trader API）仅支持正整数股委托」 | ✅ 通过 |
| **Schwab 按金额下单拦截** (`$500 AAPL`) | `HTTP 400 invalid_order`：「当前账户（嘉信 Trader API）不支持直接按金额下单，请使用按股数整股下单」 | ✅ 通过 |
| **单笔金额风控上限** (`100 VOO > $25,000`) | `HTTP 400 notional_limit_exceeded`：「预估委托金额 $54048.00 超出单笔风控上限 $25000.00」 | ✅ 通过 |
| **分账户禁止做空** (卖空未持有 `TSLA`) | `HTTP 400 insufficient_shares`：「可用 0.0000，禁止做空」 | ✅ 通过 |
| **IBKR 碎股预检 → 干跑下单 → 重放拦截** (`1.25 NVDA`) | 预检 `200` → 提交 `201` → 复用同一 `preview_token` 重放返回 `HTTP 400 invalid_preview_token` | ✅ 通过 |
| **浏览器 `OrderTicketDrawer` 全流程** | 打开抽屉 → 填入 `2` 股 → `1. 执行预检 Preview` → 显示购买力变化 `$33,819.29 → $32,738.09`、预估佣金 `$0.00` 与 `2. 确认提交 买入` | ✅ 通过 |
| **跨站写请求 CSRF 拦截** (`Origin: https://evil.example.com`) | `HTTP 403 csrf_blocked`：「跨站写请求已被安全策略拦截」 | ✅ 通过 |
| **畸形 JSON 与 2MB 超大请求体** | 畸形 JSON 返回 `400 bad_request`；2MB 超大请求体由 `MaxBytesReader` 立即中止连接 | ✅ 通过 |
| **MCP Streamable HTTP (`2025-03-26`)** | `initialize` (`200`)；`tools/list` 精确返回 **8 个只读工具**；`tools/call(get_today_asset_summary)` 成功；非法写工具 `place_order` 拒绝（`isError: true, unknown tool`） | ✅ 通过 |
| **AI REST `/api/ai/v1/*` 全部 8 端点** | `snapshot`/`summary`/`holdings`/`briefing`/`xray`/`research/NVDA`/`tax-lots`/`dividends` 均返回 `HTTP 200 ok=true` | ✅ 通过 |

---

## 4. 核心架构不变量与安全亮点确认

以下关键工程基线经代码与实测**双重确认达标**：

1. **零期权行情/委托、零新浪、零 `/api/v1/unusual`**：所有券商适配器（Schwab `client.go:840,1066`、`transactions.go:142`、`csv_parser.go:363`、`csv_mapper.go:265`；IBKR `client.go:478`、`flex.go:552`、`mcp_portfolio.go:219`、`mcp_orders.go:53`）与搜索均在入口过滤 `OPT`/`FOP`/`FUT`；`/lab` 仅保留离线 Black-Scholes 数学计算器；`settings.go:104-108` 仅清洗历史 `sina` 残值。
2. **密码学与认证护盾**：Argon2id（64 MiB, t=3, p=2）双并发信号量防 OOM + 防用户名枚举常量时间验证；RFC 6238 TOTP SQLite 原子防重放 + 无模偏差 12 位加盐恢复码；密码变更自动吊销全部会话；AES-256-GCM 加密所有券商/Flex/MFA/Webhook 密钥；数据库与主密钥均 `0600`。
3. **纵深 Web 安全防线**：零 `dangerouslySetInnerHTML`/`eval`；所有外部链接经 `safeExternalUrl()`；CSV 前后端均做公式注入转义；SSRF 客户端拨号期二次解析 IP 并禁重定向；`safeResolveUnderDir` 阻断 `..`/反斜杠/点文件（保护 `.vite/manifest.json`）/符号链接逃逸；`/static/download/` 附带 `CSP: default-src 'none'; sandbox`；`systemd` 沙箱启 `NoNewPrivileges`、`ProtectSystem=strict`、`CapabilityBoundingSet=`、`MemoryMax=512M`。
4. **SEC Form NPORT-P 流式防 OOM 与 SQLite v10 读写分离**：`sec/nport.go` 使用流式 `xml.NewDecoder` + 32 MiB 硬上限防内存打爆且天然免疫 XXE；SQLite 4 路 `query_only=ON` 读池与 1 路 `BEGIN IMMEDIATE` 写连接清晰解耦。

---

## 5. 全量审计缺陷清单（按严重程度分级）

### 5.1 P1 · 高危缺陷（9 项）

#### [FE-P1-01] 移动端首页 DOM 裁剪导致底部渲染错误空态卡（线上已复现 · 全量手机/Android 受影响）
- **位置**：[`CockpitPage.tsx:213,1326-1334,1403-1406`](../web/src/pages/CockpitPage.tsx#L1326-L1334)、[`WorkspaceGrid.tsx:125,255-272`](../web/src/components/workspace/WorkspaceGrid.tsx#L255-L272)
- **成因与实测证据**：Commit `8f57e6a` 在移动端（`< 768px`）传入 `filterWidget`，在默认 `overview` Tab 仅保留 `widget.type.startsWith('custom_')`。4 套内置布局预设均无 `custom_*` 组件，导致 `WorkspaceGrid` 过滤后 `widgets.length === 0`，直接落入空态分支，在所有移动用户首页核心持仓下方渲染巨型卡片 **「驾驶舱」当前没有已启用的组件**（带「+ 添加组件」与「恢复默认布局」按钮，且点击恢复默认后仍无法消失）。单测未拦截是因为 jsdom 默认宽度 `1024px`。
- **修复建议**：`WorkspaceGrid.tsx:255` 仅在 `allWidgets.length === 0`（或显式未由 `headerSlot` 承接内容）时展示空态卡片，当 `allWidgets.length > 0 && widgets.length === 0` 时返回 `null`；补充 `innerWidth = 390` 的 Vitest 与 Playwright 移动端断言。

#### [FE-P1-02] Service Worker 导航 SWR 劫持 `/llms.txt` 等非 HTML 路由，破坏 `/ai` 页内「查看 llms.txt」按钮（线上已复现）
- **位置**：[`web/public/sw.js:186-258`](../web/public/sw.js#L186-L258)、[`AiConnectPage.tsx:360-365`](../web/src/pages/AiConnectPage.tsx#L360-L365)
- **成因与实测证据**：`sw.js` 仅豁免 `/api/`、`/assets/`、`/mcp`、`/static/download/` 与 `ICON_PATHS`，其余所有 `req.mode === 'navigate'` 直接返回缓存的 `/index.html`。线上激活 `folio-shell-v4.24` 后访问 `https://stock.prodigan.me/llms.txt`（即 `/ai` 页点击「查看 llms.txt」），浏览器加载 SPA HTML 并由 React Router 重定向回 `/cockpit`；直接访问 `/robots.txt`、`/.well-known/security.txt`、`/manifest.webmanifest` 同理失效。
- **修复建议**：在 `sw.js:186` 的直通列表增加 `/llms.txt`、`/robots.txt`、`/manifest.webmanifest`、`/sw.js` 与 `/.well-known/` 前缀，或仅对白名单 SPA 路由前缀启用 HTML 壳拦截。

#### [FE-P1-03] `window.__FOLIO_*_PREFETCH__` 未在登出/切模式时清除且无 TTL，导致同标签页跨会话泄露管理员真实成交与税批
- **位置**：[`web/index.html:39`](../web/index.html#L39)、[`client.ts:216-231,275-290,355-370,396-411`](../web/src/api/client.ts#L396-L411)、[`App.tsx:225-237`](../web/src/App.tsx#L225-L237)、[`ResearchPage.tsx:182,287`](../web/src/pages/ResearchPage.tsx#L287)
- **成因**：管理员冷加载 `/research/<SYM>?tab=news`（或 `fundamentals`/`company`）时，`index.html` 内联脚本忽略 `?tab=`，直接携 Cookie 预取 `/api/v1/research/<SYM>/executions`（含真实买卖成交、股数、成本、券商账户与 HIFO 税批）存入 `window.__FOLIO_EXEC_PREFETCH__`。因当前 Tab 未消费该 Promise，且 SPA 登出/过期/切换 Demo 均未删除 `window.__FOLIO_*_PREFETCH__`，后续同标签页访客进入 `/research/<SYM>` 时 `api.researchExecutions` 直接消费并渲染管理员私有成交数据；反向（Demo → 管理员）亦会污染管理员视图。
- **修复建议**：在 `client.ts` 新增 `clearBootPrefetches()` 并在 `clearCachedState()`、`clearClientSessionArtifacts()`、`completeLogin()` 及进入 Demo 时调用；为内联预取增加 `ts: Date.now()`（超过 15 秒自动作废），同步更新 `internal/security/csrf.go:26` CSP SHA-256 哈希；非行情/持仓 Tab 跳过 `/executions` 预取。

#### [FE-P1-04] 跨模式/自然 Cookie 过期/离线占位快照隔离缺口（SW 私有 Logo 缓存 + 本地布局笔记残留 + 未鉴权离线展示 + `accountScope` 归零）
- **位置**：[`web/public/sw.js:164-179`](../web/public/sw.js#L164-L179)、[`App.tsx:143-155,243-275`](../web/src/App.tsx#L143-L155)、[`useAppQueries.ts:415-455`](../web/src/hooks/useAppQueries.ts#L415-L455)、[`PreferencesContext.tsx:614`](../web/src/context/PreferencesContext.tsx#L614)、[`LoginPage.tsx:41-55`](../web/src/pages/LoginPage.tsx#L41-L55)
- **成因**：
  1. 后端 `handlers_logo.go:572-575` 对管理员非目录私有标的返回 `Cache-Control: private` + `Vary: Cookie`，但 `sw.js:176` 不检查响应头直接写入 `folio-logos-v1` 并 Cache-First 命中；
  2. 管理员 Cookie 自然过期（自动落入 `demo`）或处于 `anonymous` 模式时，未执行 `clearClientSessionArtifacts()`，导致 `folio.workspace.layout.v1`（含私有自定义备忘录/财务目标/自选）、K 线画线、`folio-logos-v1` 及 `folio.accountScope` 残留（`accountScope` 跨模式还会导致组合过滤为 `$0.00`）；
  3. `App.tsx:144-146` 无条件将 `bootIsPlaceholder === true` 的未鉴权快照赋给 `lastBootRef`，若设备离线/断网，即使服务端已吊销会话，仍可无限期查看最长 24 小时缓存的真实资产。
- **修复建议**：`sw.js` 拒绝缓存含 `private`/`no-store` 或 `Vary: Cookie` 的 Logo 响应；`clearCachedState()` 同步删除 `folio-logos-v1`；`App.tsx` 在 `anonymous`/`expired` 及冷启落入 `demo` 且存在管理员键时执行全量清理；`completeLogin()` 重置 `accountScope='ALL'`；`App.tsx:144` 仅在 `!bootIsPlaceholder` 时更新 `lastBootRef`。

#### [BE-P1-01] `DisplayTimezone`（`Asia/Shanghai`）与美股券商 `trade_date`（`America/New_York`）错位导致出入金静默漏计，污染 TWR / MWR / Alpha
- **位置**：[`sync/engine.go:970-974,994-1019`](../internal/app/sync/engine.go#L970-L974)、[`repo_ledger.go:202-240`](../internal/storage/sqlite/repo_ledger.go#L202-L240)、[`config.go:142`](../internal/config/config.go#L142)
- **成因**：默认 `DisplayTimezone` 为 `Asia/Shanghai`（UTC+8）。`recordCoverageGuardedSnapshot` 以北京日期 `dayStr` 查询 `SumExternalCashFlowSince(ctx, dayStr)`，但 `SumExternalCashFlowSince` 优先取 Schwab / IBKR Flex 记录的**美东交易日** `trade_date` 做 `rowDay != day` 精确字符串匹配。在美股下半场及盘后（北京时间次日 `00:00–09:00`），快照日期已进入 `D+1` 而出入金 `trade_date` 为 `D`，导致 `net_cash_flow` 恒为 `0`，出入金引发的净值变化被错误计入投资收益率。
- **修复建议**：将 `DEPOSIT`/`WITHDRAWAL` 的 `tx_time` 转换至与 `equity_snapshots.day` 相同的时区（或统一以美东交易日/相邻快照 UTC 时间区间归集外部现金流），并补充跨午夜入金 TWR 回归测试。

#### [BE-P1-02] 盘后/夜盘/休市行情源冲突与陈旧价覆盖（Commit `b2497d3` 副作用 + `schwab-wss` 覆盖夜盘 + Radar 粘滞 `pre_price`）
- **位置**：[`schwab/marketdata.go:55-76,206-214`](../internal/adapters/schwab/marketdata.go#L55-L76)、[`quotes/service.go:186-213`](../internal/app/quotes/service.go#L186-L213)、[`cmd/folio/main.go:164-175`](../cmd/folio/main.go#L164-L175)、[`repo_market.go:27-35`](../internal/storage/sqlite/repo_market.go#L27-L35)、[`radar.go:549-555`](../internal/app/insights/radar.go#L549-L555)
- **成因**：
  1. `classifyExtendedSession` 未校验 `extTradeTime >= regularMarketTradeTime`，低流动性标的昨日盘后残价在新版 `PickSessionPrice`（`b2497d3`）下会覆盖今日 16:00 收盘价；
  2. `main.go:164-175` 的 `OnQuoteTick` 在 `overnight`/`closed`/`holiday` 未过滤 Schwab `LEVELONE_EQUITIES`，WSS 快照/重连直接用常规收盘价覆盖 SQLite 中 Moomoo 的夜盘/盘后 `last_price`，导致净值曲线出现锯齿断崖；
  3. `UpsertQuotes` 使用 `COALESCE(excluded.pre_price, quotes.pre_price)` 使早盘盘前价全天粘滞，而 `buildSPXQuoteSupplement`（`radar.go:549-555`）无条件优先 `q.PrePrice`，导致盘中/盘后异动补充使用早盘过时价。
- **修复建议**：在 `marketdata.go` 丢弃早于 `regularMarketTradeTime` 或早于当日的扩展时段报价；`main.go` 在非盘前/盘中/盘后时段跳过 `schwab-wss` 写库；`radar.go:549` 改用 `q.LastPrice` 或按当前时段经 `PickSessionPrice` 取值。

#### [BE-P1-03] IBKR Gateway / MCP `trade_time` 截断前 10 位生成畸形 `TradeDate`（`YYYYMMDD-H`），破坏 HIFO 税批与 Flex 去重
- **位置**：[`ibkr/client.go:693-700`](../internal/adapters/ibkr/client.go#L693-L700)、[`ibkr/mcp_portfolio.go:354-361`](../internal/adapters/ibkr/mcp_portfolio.go#L354-L361)、[`domain/lots.go:708-741`](../internal/domain/lots.go#L708-L741)
- **成因**：IBKR Gateway `/iserver/account/trades` 返回的 `trade_time` 格式为 `"20260415-14:32:10"`。适配器直接截取 `txTime[:10]` 得到 `"20260415-1"`；下游 `domain.parseTxTime` 未支持 `"20060102-15:04:05"`，解析退化为零时间 `time.Time{}`。这导致：① `ComputeTaxLots` 时间排序错乱且 `HoldingDays = 0`；② `mergeIBKRTransactions` 基于 `TradeDate` 的去重签名（`"20260415-1"` vs Flex `"2026-04-15"`）失效，**产生重复成交流水**；③ K 线成交锚点 `ts = 0` 消失；④ SQL 字符串日期筛选出错。
- **修复建议**：在 `internal/adapters/ibkr/` 统一编写 `parseIBKRTradeTime(tradeTime, tradeTimeR)` 输出规范 RFC3339 UTC `TxTime` 与美东 `YYYY-MM-DD` `TradeDate`；同时在 `domain.parseTxTime` 补充 `"20060102-15:04:05"` 兼容历史已入库数据。

#### [BE-P1-04] 策略实验室分账户筛选破坏跨账户 IRS §1091 洗售检测（及 T-30 边界少算 1 天）
- **位置**：[`lab/service.go:108-117`](../internal/app/lab/service.go#L108-L117)、[`ledger/service.go:336-360`](../internal/app/ledger/service.go#L336-L360)、[`domain/lab.go:170-187`](../internal/domain/lab.go#L170-L187)
- **成因**：按单一账户查看 `/api/v1/lab/tax-harvest?account=...` 时，`OpenLotsAndRecentTxs` 将 `accountFilter` 同时传入流水查询，导致仅检查该账户内的近期买单/DRIP，漏报“Schwab 亏损卖出 + IBKR 近 30 天买入/DRIP 同一标的”的跨账户洗售风险；同时 `domain/lab.go:181` 以 UTC 时刻 `tt.After(now.AddDate(0,0,-30))` 判断，使日期型流水在第 30 个日历日漏判。
- **修复建议**：`OpenLotsAndRecentTxs` 始终拉取**全账户**近期买单/DRIP 用于洗售扫描，仅对返回的 `openLots` 应用 `accountFilter`；洗售窗口改按 `America/New_York` 日历日 `>= todayET.AddDate(0,0,-30)` 判定。

#### [LIVE-P1-05] 线上 Demo 顶栏大盘脉冲遭真实 Schwab SSE 覆盖，出现 ±25% 剧烈闪跳（线上已复现）
- **位置**：[`stream/hub.go:75-81`](../internal/app/stream/hub.go#L75-L81)、[`quotes_pulse.go:190`](../internal/app/quotes/quotes_pulse.go#L190)、[`handlers_workstation.go:47-53,100`](../internal/httpapi/handlers_workstation.go#L47-L53)
- **成因与实测证据**：线上访客访问 `/api/v1/benchmarks/pulse` 获取的是仿真脉冲（`$SPX=5,811.30 (-3.08%)`、`.NDX=21,509.79 (+1.90%)`、`$VIX=15.66`），但后台周期任务 `RefreshBenchmarks` 刷新真实 Schwab 行情（`$SPX=7,301.33 (0.00%)`、`.NDX=27,826.76`、`$VIX=17.39`，且携带 `"source": "schwab"`）后调用 `hub.Broadcast("pulse", pulse)` → `BroadcastPublic`，直接推送至 Demo SSE 客户端。线上浏览 `/cockpit` → `/ledger` → `/radar` → 移动端 `/cockpit` 过程中多次亲眼复现 SPX 在 `5,811` 与 `7,301` 之间反复跳变 ±25%，并暴露服务端实时行情源。
- **修复建议**：二选一保持前后端口径完全一致：① Demo 模式下 `/api/v1/benchmarks/pulse` 也直接返回经脱敏（隐藏 `source`）的公共大盘真实脉冲（指数本身无个人隐私）；或 ② `hub.Broadcast("pulse", ...)` 仅发给 Owner，Demo SSE 仅推仿真脉冲。推荐方案 ①（实时大盘更真实且零跳变，仅需对 Demo 剥离 `source` 字段）。

---

### 5.2 P2 · 中危缺陷（14 项）

#### 后端安全、运维与线上边缘配置（4 项）

| 编号 | 位置 | 缺陷描述 | 影响 | 修复建议 |
| :--- | :--- | :--- | :--- | :--- |
| **SEC-P2-01** | [`middleware.go:56-75,167-197,269-290`](../internal/httpapi/middleware.go#L167-L197)<br>[`auth/service.go:147-180`](../internal/app/auth/service.go#L147-L180) | `identityMiddleware` 位于 `demoRateLimitMiddleware` 外层，且 `isPublicNoIdentityPath` 未排除 `/mcp`、`/api/ai/v1/*`、`/api/v1/auth/login`、`/api/v1/auth/mfa/verify`；`lookupActiveSession` 仅缓存正命中，未命中直接查 SQLite。 | 未认证攻击者可携带随机 Cookie 高频请求免限流路径（`/api/v1/health`、`/api/v1/logo/NVDA`、`/cockpit`）打满 4 路只读连接池；每次合法 `/mcp` 与 `/api/ai/v1/*` 也多一次必败 `sessions` 查库。 | 将上述 4 类路径加入 `isPublicNoIdentityPath`；在单用户 `auth.Service` 维护内存活跃会话集（创建/吊销时同步）或短 TTL 负缓存，将无效 Token 查库降至 0。 |
| **SEC-P2-02** | [`handlers_ai.go:200-239`](../internal/httpapi/handlers_ai.go#L200-L239)<br>[`handlers_ibkr.go:240-250`](../internal/httpapi/handlers_ibkr.go#L240-L250)<br>[`middleware.go:239-242`](../internal/httpapi/middleware.go#L239-L242)<br>[`deploy.py:611-623`](../scripts/deploy.py#L611-L623) | 当 `app.public_url` 未配置时（`deploy.py` 首次生成配置未写入 `public_url`），`deriveRequestBaseURL` 与 `deriveIBKRCallbackURL` 信任 `X-Forwarded-Host`，且 `/llms.txt`/`openapi.json`/`catalog` 仅设 `Vary: Host` 缺 `Vary: X-Forwarded-Host`。 | 若反代透传客户端 `X-Forwarded-Host`，可投毒 OpenAPI `servers[0].url` 与 `/llms.txt` 端点地址诱导 AI 凭据外泄，或篡改 IBKR 动态注册回调地址（默认 Caddy v2 覆盖该头提供部分缓解）。 | `deploy.py` 自动写入 `app.public_url`；启动时若开鉴权且 `public_url` 为空输出强告警；非回环 IBKR OAuth 强制配置 `public_url` 或 `oauth_redirect_uri`；补齐 `Vary: X-Forwarded-Host`。 |
| **SEC-P2-03** | [`scripts/deploy.py:217-227,554-575`](../scripts/deploy.py#L554-L575) | 生产发布包上传至全局可写的可预测路径 `/tmp/folio-v4-{tag}.tgz`（未设 `umask 077`），在 SSH 会话 1 校验 `sha256sum` 后，SSH 会话 2 直接 `tar xzf` 并 `chmod +x` 执行二进制，未做解压前二次哈希校验。 | 同机低权限账号可通过预建 `/tmp` 占位文件阻塞发版，或在跨会话窗口产生 TOCTOU 风险。 | 改为暂存至 `0700` 私有目录 `/opt/folio-v3/.staging/`，并在 `setup_script` `tar xzf` 之前再次执行 `sha256sum -c`。 |
| **OPS-P2-04** | **线上生产实测**（Cloudflare 边缘与生产 `config.yaml`） | ① Cloudflare Browser Integrity Check 对 `Python-urllib` 默认 UA 在 `/mcp`、`/api/ai/v1/*`、`/llms.txt`、`/.well-known/security.txt` 全部返回 `403 error code: 1010`；② 线上 `/.well-known/security.txt` 输出占位邮箱 `mailto:security@example.com`（生产未配 `app.security_contact`）；③ Cloudflare 托管 `robots.txt` 在边缘注入 2.7KB 协议内容覆盖仓库 `web/public/robots.txt`。 | Python 标准库/部分轻量化 AI 脚本直连生产 `/mcp` 或 `/api/ai/v1/*` 会意外遭遇 403；`security.txt` 不符合 RFC 9116 有效联系方式要求。 | 在 Cloudflare WAF 为 `stock.prodigan.me` 的 `/mcp`、`/api/ai/v1/*`、`/llms.txt`、`/.well-known/security.txt` 添加跳过 BIC 的精确规则（保留速率限制）；在生产 `config.yaml` 配置真实 `app.security_contact`；按需核查 Cloudflare AI Labyrinth / Managed `robots.txt` 设置。 |

#### 后端业务逻辑、交易风控与数据一致性（4 项）

| 编号 | 位置 | 缺陷描述 | 影响 | 修复建议 |
| :--- | :--- | :--- | :--- | :--- |
| **BE-P2-01** | [`scheduler.go:400-408`](../internal/app/scheduler/scheduler.go#L400-L408)<br>[`insights/service.go:324,339,602`](../internal/app/insights/service.go#L602)<br>[`sync/engine.go:144-149`](../internal/app/sync/engine.go#L144-L149) | `scheduler.runFundamentals` 检查 `res["updated"].(int)`，但 `RefreshFundamentals` 实际返回 `"count"` 导致 `InvalidateFundamentals()` 永不触发；且 `InvalidateFundamentals()` 仅递增 `quoteVersion`，未同步失效依赖 `fundamentals` 的 `/dividends`（`LedgerVersion`）与 `/calendar`（`PositionVersion`）。 | 定时刷新后的 SEC NPORT-P 穿透、行业权重、股息率与财报日历需等待缓存 TTL 过期才生效。 | 修正键名为 `res["count"]`；增加独立 `fundamentalsVersion` 纳入 `/dividends` 与 `/calendar` 缓存键。 |
| **BE-P2-02** | [`trading/service.go:445-525,1245-1368,1495-1507`](../internal/app/trading/service.go#L1245-L1368)<br>[`repo_orders.go:178-198`](../internal/storage/sqlite/repo_orders.go#L178-L198)<br>[`ibkr/client.go:760-797`](../internal/adapters/ibkr/client.go#L760-L797) | ① 活跃挂单风控查询受 60 天 / 200 行前置截断（Schwab GTC 最长 180 天），且 `dry_run` 忽略 SQLite 查库错误；② IBKR Gateway `ListOrders` 未解析 `cashQty`/`stopPrice`，在途按金额挂单被计为 0 股 / `$0`；③ 实盘替换 `AWAITING_MANUAL_REVIEW` 买单重复扣减 `prevNotional` 放宽购买力校验；④ Mock `refreshAccountForSubmit` 走共享 `acctSF` 且 `acctCache` 缺代际版本号。 | 超过 60 天 GTC 挂单或 IBKR 在途金额单可能绕过风控占资/防做空校验；并发刷新下 Mock 账户缓存可能回写旧余额。 | 新增无天数/行数上限的 `ListActiveTradeOrders` 并对 `dry_run` 错 fail-closed；Schwab 活跃单查 180 天；补全 IBKR `cashQty` 解析；跳过 `AWAITING_MANUAL_REVIEW` 的 BP 抵扣；为 `acctCache` 加 `acctCacheGen` 且提交时绕过 `acctSF`。 |
| **BE-P2-03** | [`quotes_klines.go:480-558`](../internal/app/quotes/quotes_klines.go#L480-L558) | ① 本地派生周/月/季/年 K 线读取日线 RAM 缓存时未校验 `source == "schwab"`（若之前降级缓存了 Moomoo 370 根日线，将派生出仅 ~1.5 年的残缺年线）；② 将过期 RAM/72h 旧 SQLite 派生结果按 `time.Now()` 写入缓存标为“新鲜”，且后台刷新 `ktype=2` 后不淘汰已派生键。 | 偶发 Schwab 抖动会导致长周期 K 线截断，且开/收盘后长周期 K 线在 TTL 内卡死于陈旧收盘价。 | 要求 `dHit.source == "schwab"`；用 `putKlineCacheAt(..., baseFetchedAt)` 保留真实时效；后台 `ktype=2` 刷新成功后淘汰同标的衍生周期缓存键。 |
| **BE-P2-04** | [`ibkr/flex.go:752-753`](../internal/adapters/ibkr/flex.go#L752-L753)<br>[`ledger/service.go:496-509,567-578,650-698`](../internal/app/ledger/service.go#L650-L698) | 对比 `PERSONAL_TAX_RULES.md`：① IBKR Flex `"Other Fees"`（含 ADR 托管费）映射为 `JOURNAL/BROKER_FEE`，未进入 `DividendsReport` 的 `adrFeeTotal` 扣减；② MLP/K-1 标的（`EPD`/`ET`/`MPLX` 等）在 `foreignWHTRate` 落入默认 `10%+10%=20%`，未按 37% ECI 核算且未触发高税负预警；③ `DividendsReport` 硬编码 `Limit: 1000` 截断历史分红累计。 | 高估 IBKR ADR 与 MLP/K-1 税后净股息收益率（MLP 偏差 17 个百分点），长周期累计分红超 1,000 笔后静默丢失。 | 识别 Flex ADR/Custody 描述归类为 `TAX/ADR_FEE`；为 `divK1Syms` 返回 `0.37` 预扣率触发高税预警（`CNTopUpRate=0%`）；移除 `Limit: 1000` 改用无上限分红查询。 |

#### 前端稳定性、图表精度、交易体验与工程门禁（6 项）

| 编号 | 位置 | 缺陷描述 | 影响 | 修复建议 |
| :--- | :--- | :--- | :--- | :--- |
| **FE-P2-01** | [`main.tsx:41-52`](../web/src/main.tsx#L41-L52)<br>[`web/public/sw.js:126-148,224-258`](../web/public/sw.js#L224-L258) | ① `vite:preloadError` 未清 `folio-shell-*` 即 `reload()`，Cache-First SW 再次返回旧 HTML 且被 15 秒冷却抑制；② 服务端仅保留 1 个历史版本 `/assets/*`，跨 ≥2 个版本回归的用户缓存的旧 `index.html` 加载 `index-OLD.js` 404 时，`vite:preloadError` 永不触发，永久卡死在静态骨架屏（`正在打开…`）。 | 跨版本回归的 PWA / Android 用户可能陷入白屏或永久骨架屏死锁。 | `reload()` 前清除 `folio-shell-*` 缓存；在入口增加静态骨架屏超时/模块脚本加载失败守卫，联网时清缓存单次自愈刷新；考虑 `deploy.py` 保留近 30 天（不限仅上 1 版）哈希资产。 |
| **FE-P2-02** | [`klineCache.ts:127-166,471-480`](../web/src/utils/klineCache.ts#L127-L166)<br>[`KlineChart.tsx:879-915,965-987`](../web/src/components/charts/KlineChart.tsx#L965-L987) | ① 切换 `年K`/`季K`/`月K`/`60m` 时，首帧仅含 2–7 根本地派生占位柱，令 `applyViewport()` 将 `barSpace` 撑至上限 `36px`；随后真实历史数据到达被误判为 `isHistoryBackfill`，永久锁死 `barSpace=36` 极致放大；② `60m` 桶时间戳取整点（`09:00 ET`）而非后端 `09:30 ET`，导致加载完成后坐标跳变 30 分钟；③ `writeCachedKlines` 因 `bars.length < existing.bars.length` 丢弃 QuickPeek 返回的更新尾段。 | 长周期/60m 切图后缩放异常放大、时间轴跳变，且短窗更新无法刷新尾柱。 | 向 `KlineChart` 透传 `isPlaceholderData`，`placeholder → real` 转换重新执行 `applyViewport()`；`klineCache.ts` 保留首根实际时间戳并校验 `o/h/l`；新尾段按时间戳合并而非直接丢弃。 |
| **FE-P2-03** | [`web/index.html:39`](../web/index.html#L39)<br>[`client.ts:216-231,275-290,355-370,396-411`](../web/src/api/client.ts#L216-L231) | ① 内联 Boot 预取将所有非 2xx（`401`/`429`/`5xx`）与网络异常静默转为 `null`，导致 `client.ts` 立即发出完全相同的二次重复请求（故障/限流时放大 2× 流量与超时）；② `await pre.p` 忽略传入的 `AbortSignal`；③ `km[kr]` 未做 `hasOwnProperty` 校验。 | 宕机/限流雪崩放大，快速切股无法取消挂起预取。 | 内联预取保留 `{ ok, status, body }` 结果避免立即重发；`client.ts` 将 `pre.p` 与 `signal` 竞速取消；`km` 查表使用 `Object.prototype.hasOwnProperty.call`。 |
| **FE-P2-04** | [`OrderTicketDrawer.tsx:167-180`](../web/src/components/drawers/OrderTicketDrawer.tsx#L167-L180) | 从支持碎股账户切到 Schwab 等整股账户，或输入 `< 1` 的小数（如 `0.5`）时，`Math.max(1, Math.floor(qNum))` 将 `0.5` 静默**向上取整为 `1` 整股**。 | 放大用户意图下单数量（高价股或卖出 `< 1` 股碎股时风险显著）。 | 当 `qNum < 1` 且不支持碎股时清空输入或阻断预检并明确提示“须 ≥ 1 股整数”，绝不自动向上取整。 |
| **FE-P2-05** | [`web/scripts/check-css-vars.mjs:16-51`](../web/scripts/check-css-vars.mjs#L16-L51) | 正则匹配 `:root` 时会误收 `@media (max-width: 767px) { :root { ... } }` 内部令牌；且未在 CI 中校验 `data-updown="cn"` 禁改 `--status-*`、零硬编码 Tailwind 涨跌色类以及 TS 内 `getPropertyValue('--*')`。 | 未来改动可能在 CI 绿灯下破坏语义色彩解耦或引入桌面端缺失变量。 | 提取基础 `:root` 前剥离 `@media` 块，并把 `data-updown="cn"` 隔离校验、Tailwind 涨跌类禁用与 `getPropertyValue` 纳入该脚本。 |
| **FE-P2-06** | [`web/vite.config.ts`](../web/vite.config.ts)、[`router.go:880,1084`](../internal/httpapi/router.go#L880)（**线上控制台复现**） | ① Commit `8f57e6a` 将驾驶舱急切并入主入口，使 `index-*.js` 从 `152 kB` 暴涨至 `331.84 kB`（与 `vendor` 合计首屏 `638.63 kB` / gzip `192.81 kB`），非驾驶舱落地页被迫下载驾驶舱图表代码；② 线上实测 Chrome 控制台反复报 `The resource .../assets/index-CrKw3M3S.css was preloaded using link preload but not used within a few seconds`。 | 非驾驶舱首访体积偏重；HTTP `Link: rel=preload` 与 SW/HTML 预加载存在凭证模式或重复预加载失配。 | 核查 `router.go:880` 的 `Link` 预加载头与 `web/dist/index.html` `<link rel="stylesheet" crossorigin>` 及 SW 缓存头交互（去除冗余 CSS HTTP `Link` preload 或显式 `crossorigin=anonymous` 验证消警）；按需评估将驾驶舱重型图表组件保持独立异步分包。 |

---

### 5.3 P3 · 低危缺陷与细节改进（11 项）

1. **`[SEC-P3-01]` 敏感财务接口磁盘缓存与直访 `/index.html` 缺 `Cache-Control`**：`resp_cache.go:258,274` 与 `envelope.go:63` 对税批、流水、分红、X-Ray、税损收割下发 `Cache-Control: private, no-cache`，允许共享终端浏览器在磁盘缓存明文财务 JSON；直接请求 `GET /index.html` 命中 `resolveStaticAsset`（`router.go:1098-1107`）跳过 `getSPAIndexSnapshot`，既无 `Cache-Control` 也无 `Link` 头。建议对高敏账本端点改用 `no-store`，并让 `/index.html` 走统一 `getSPAIndexSnapshot`。
2. **`[SEC-P3-02]` 旧版无盐静态前缀 SHA-256 密码哈希静默兼容**：`internal/security/password.go:83-85` 与 `deploy.py:678` 仍兼容无盐 SHA-256 且无启动告警；建议在 `cmd/folio/main.go` 检测到非 `$argon2id$` 哈希时打印明显 `slog.Warn` 并推动升级。
3. **`[SEC-P3-03]` Demo 模式零星配置元数据泄露**：`insights/fundamentals.go:294` 在分流 Demo 前调用 `moomoo.ToMoomoo` 暴露管理员 `moomoo.symbol_overrides`；`handlers_mcp.go:905,978` 与 `insights/movers.go:220` 在 Demo 下读取真实 `DisplayTimezone`（与 `session`/`state` 脱敏不一致）。
4. **`[OPS-P3-04]` CI/CD、回滚脚本与本地 E2E 环境细节**：`.github/workflows/ci.yml` 各 Action 未按 40 位 Commit SHA 固定且后端缺少 `govulncheck ./...`；`deploy.py:766,928` 回滚复制 `folio.db` 未包裹 `umask 077`；`folio-v3.service` 与 SSH 部署账号共用同一用户（虽已有 systemd 强沙箱，但独立 nologin 服务账号更优）；本机升级 Playwright `1.65.2` 后未预装 `chromium_headless_shell-1255` 导致本地 `npm run test:e2e` 无法直接运行。
5. **`[BE-P3-01]` `AccountDetails` 现金映射未过滤非 USD 币种**：`sync/engine.go:367-370` 未像 `deriveCashSummary`（265 行）那样限定 `USD`，多币种 IBKR 账户会覆盖美元余额导致分账户现金/购买力与汇总口径偏离。
6. **`[BE-P3-02]` `termLabelFor` 长期持有 1 年边界按 UTC 跨日**：`domain/lots.go:749-767` 使用 UTC 年月日而非美东 `TradeDate`，美股盘后成交在满 1 年周年边界存在 1 天偏差。
7. **`[BE-P3-03]` TWR / 基准对齐缺少 `adjEnd > 0` 防护**：`domain/analytics.go:548,838,897` 未像 `computeMonthlyReturns:990` 检查 `adjEnd > 0`，当资金流水同步快于余额同步出现 `cf >= Total` 时会导致复利曲线翻转。
8. **`[BE-P3-04]` Demo 日历将指数 ETF `VOO` 误标为季度 EPS 财报（线上已复现）**：`insights/calendar.go:420-445` 将 `plan[0]`（`"earnings" / FY27 Q3 · 盘后 · 预期 EPS 0.89`）盲目配给按市值排第一的 `picks[0]`（即 ETF `VOO`），线上驾驶舱「最近催化」直接展示 `VOO` 季度 EPS 预期。应跳过 ETF 仅将 `earnings`/`buyback` 分配给正股，将 `exdiv` 分配给 ETF/分红股。
9. **`[TEST-P3-05]` `TestSchedulerSpawnWakePanicRecoveryAndCleanStop` 并发负载偶发超时与低覆盖盲区**：全包并行跑 `-coverpkg` 时在 `scheduler_test.go:60` 超时失败（单跑 10/10 通过），建议用确定性通道握手替代 `time.Sleep(10ms)` 轮询并补齐 `cmd/folio`、`scheduler`、`insights`、`trading` 单测。
10. **`[FE-P3-01]` 持仓行嵌套交互控件（WCAG 4.1.2）与移动端顶栏微瑕**：`PortfolioMobileMatrix.tsx:392-455` 在 `<div role="button">` 内嵌套 `PK` `<button>`，`PortfolioDesktopHoldingsCard.tsx:464-485` 在可聚焦 `<tr>` 内嵌操作按钮，影响屏幕阅读器语义；390px 移动端顶部脉冲条最右侧 `VIX恐慌` 略裁切，且滚动时吸顶 Tab 边缘与顶栏有轻微重叠感。
11. **`[FE-P3-02]` `KlineChart` 全屏缺滚动锁/模态注册与工程文档漂移**：`KlineChart.tsx:1094-1127,1428-1435` 全屏未接入 `overlayCore` 滚动锁与 `role="dialog" aria-modal="true"`，存在背景滚动穿透与全局快捷键误触发；`README.md`、`docs/ARCHITECTURE.md`、`docs/PROGRESS.md` 仍停留在 `SW v4.21` / `2026-12-15`（未记录 `2b7a5e3`、`e7ddbd4`、`8f57e6a` 与 `SW v4.24`）；本地 `folio.exe` 构建滞后于 HEAD，`main` 分支领先 `origin/main` 20 个提交未推送。

---

### 5.4 Info · 架构演进与工程观察（6 项）

- **`[INFO-01]` 超大单文件重新膨胀（15 个文件 > 1,280 行）**：虽在 12-07 拆解过一轮，随新功能与性能迭代，以下文件已再度超过 1,280 行，且本次发现的 P1/P2 回归高度集中于此：
  - 后端：`trading/service.go` (1,932)、`domain/lab.go` (1,483)、`sync/engine.go` (1,446)、`schwab/client.go` (1,359)、`httpapi/handlers_ai.go` (1,319)、`httpapi/handlers_mcp.go` (1,300)、`insights/research.go` (1,294)
  - 前端：`CockpitPage.tsx` (1,721)、`ResearchPage.tsx` (1,626)、`KlineChart.tsx` (1,596)、`WorkspaceLayoutContext.tsx` (1,548)、`AiConnectPage.tsx` (1,401)、`LedgerPage.tsx` (1,338)、`types/api.ts` (1,318)、`EquityCurveChart.tsx` (1,285)
- **`[INFO-02]` 后端税损收割默认税率与 CN NRA 规则对齐**：`handlers_lab.go:116-123` 与 `lab/service.go:183`（`Briefing`）仍默认美税 `35%/15%`（而前端 `TaxHarvestPanel` 已默认 CN 20%），建议后端支持配置化默认税率以令诊断简报与前端面板一致。
- **`[INFO-03]` SQLite Schema v10 迁移健壮性与 `QueryEquityCurve` 跨年时区**：`db.go:230-231` 执行 `VACUUM` 时吞掉错误且仍写 `user_version=10`（建议打 `slog.Warn` 并校验 `PRAGMA auto_vacuum`）；`repo_snapshots.go:211-235` 的 `ytd` 起点使用 UTC，元旦 00:00–08:00 CST 与 `DisplayTimezone` 差 1 天。
- **`[INFO-04]` MCP/AI 状态码差异与 `Origin` 纵深防护**：未启用 AI 密钥时 `/mcp` 与 `/api/ai/v1/*` 返回 `404`、启用后无令牌返回 `401`（符合 OpenAPI 契约）；可按 MCP Streamable HTTP 2025-03-26 建议，在 `Origin` 存在时校验其合法性以纵深防御本机 DNS 重绑定。
- **`[INFO-05]` 登录全局账号锁定权衡**：`auth/service.go:371-382` 的 `accountLimiter`（24 次/600s）有效阻止分布式撞库且不泄露用户名，代价是 3 个恶意 IP 即可触发 10 分钟管理员短暂锁定。
- **`[INFO-06]` CLI `folio auth --manual` 回调 `state` 校验**：`cmd/folio/main.go:545-561` 可参照 `handlers_schwab.go` 补齐对粘贴回调 URL 中 `state` 参数的比对校验。

---

## 6. 分阶段整改路线图

```mermaid
flowchart LR
    P1["阶段 1 · 止血热修<br/>(立即 · 1天)<br/>线上复现缺陷 + 跨会话隔离"] --> P2["阶段 2 · 账本与行情精度<br/>(本周 · 2–3天)<br/>时区/夜盘/IBKR/洗售/税率"]
    P2 --> P3["阶段 3 · 缓存与安全纵深<br/>(下周 · 3–5天)<br/>SW/K线缩放/限流/部署/CF"]
    P3 --> P4["阶段 4 · 架构治理与测试<br/>(持续演进)<br/>拆大文件/提覆盖/无障碍/文档"]
```

### 阶段 1 · 立即修复（线上可见故障 & 高危隔离）
1. 修复 **[FE-P1-01]**：`WorkspaceGrid.tsx:255` 在 `allWidgets.length > 0 && widgets.length === 0` 时不渲染空态卡片，立即消除全量移动/Android 用户首页错报卡片，并补齐 390px 回归单测。
2. 修复 **[FE-P1-02]**：`web/public/sw.js` 绕过 `/llms.txt`、`/robots.txt`、`/.well-known/`、`/manifest.webmanifest`、`/sw.js`，恢复 `/ai` 页「查看 llms.txt」按钮并升级 SW 版本号至 `v4.25`。
3. 修复 **[FE-P1-03]** + **[FE-P1-04]**：新增 `clearBootPrefetches()` 与 15s TTL、`sw.js` 拒存 `private`/`Vary: Cookie` Logo、`App.tsx` 在 `anonymous`/`expired`/冷启 `demo` 完整清理本地存储与 `accountScope`、禁止 `bootIsPlaceholder` 晋升 `lastBootRef`（同步更新 `csrf.go` CSP 哈希）。
4. 修复 **[LIVE-P1-05]** + **[BE-P3-04]**：统一 Demo 大盘脉冲（HTTP 与 SSE 一致且剥离 `source`）消除 ±25% 闪跳；修正 `mockCalendar` 不再把 `VOO` 标为 EPS 财报。

### 阶段 2 · 量化账本、行情连续性与交易风控精度
1. 修复 **[BE-P1-01]**：统一 `recordCoverageGuardedSnapshot` 与 `SumExternalCashFlowSince` 时区基准，消除美股午盘/盘后出入金漏计。
2. 修复 **[BE-P1-02]**：Schwab 扩展时段时间戳新鲜度校验、非盘前/盘中/盘后屏蔽 `schwab-wss` 落库、修复 `radar.go` 粘滞 `pre_price`。
3. 修复 **[BE-P1-03]**：规范解析 IBKR Gateway / MCP `trade_time` 与 `TradeDate`，修复税批排序与 Flex 去重。
4. 修复 **[BE-P1-04]** + **[BE-P2-04]**：洗售扫描强制全账户 + 美东自然日 T-30 边界；补齐 IBKR Flex ADR 托管费归类、MLP/K-1 37% ECI 预扣率与移除分红 `Limit: 1000`。
5. 修复 **[BE-P2-02]** + **[FE-P2-04]**：无截断活跃挂单查询、IBKR `cashQty` 解析、`AWAITING_MANUAL_REVIEW` BP 修正、Mock `acctCacheGen`；前端 `OrderTicketDrawer` 禁止 `< 1` 碎股向上取整为 1 股。

### 阶段 3 · 性能缓存稳定性、安全纵深与生产运维
1. 修复 **[FE-P2-01]** + **[FE-P2-02]** + **[FE-P2-03]** + **[BE-P2-01]** + **[BE-P2-03]**：SW 跨版本防死锁自愈、K 线占位→真实数据解除 `barSpace=36` 锁与 `60m` 对齐、Boot 预取防双发与可取消、修复 `scheduler.runFundamentals` 缓存失效键与后端 K 线衍生源校验。
2. 修复 **[SEC-P2-01]** + **[SEC-P2-02]** + **[SEC-P2-03]** + **[OPS-P2-04]**：`isPublicNoIdentityPath` 与活跃会话内存集、`deploy.py` 写入 `public_url` 与 `0700` 暂存目录+二次哈希校验；生产 `config.yaml` 配置真实 `security_contact` 并在 Cloudflare 为 `/mcp` 与 `/api/ai/v1/*` 配置 BIC 放行规则；排查 **[FE-P2-06]** `Link` CSS 预加载控制台警告。

### 阶段 4 · 测试覆盖、无障碍与文档同步
1. 修复 **[TEST-P3-05]**（消除 `scheduler_test.go` 并发竞态脆弱性，本机补齐 `npx playwright install chromium`），补齐 `cmd/folio`、`scheduler`、`insights`、`trading` 单测，推动后端跨包覆盖率突破 **70%+**。
2. 强化 **[FE-P2-05]**（`check-css-vars.mjs` 纳入语义色彩隔离与 Tailwind 涨跌类断言）、修复 **[FE-P3-01]** / **[FE-P3-02]** 无障碍与全屏叠加层，并同步 `README.md`、`docs/ARCHITECTURE.md`、`docs/PROGRESS.md` 至 `SW v4.24+` 与最新性能架构。
