# Folio Workstation v4 · 版本演进与发布验收记录

> 最后更新时间：2026-12-09  
> 工程目录：项目根目录（v3 旧版 Python + Vue 逆向分析基线已归档至 [`docs/archive/rebuild-analysis/`](archive/rebuild-analysis/README.md)）

## 1. Workstation v4 演进里程碑总览

| 阶段 / 日期 | 核心交付内容 | 状态 | 验收门禁与结果 |
| :--- | :--- | :---: | :--- |
| **v4.0 核心重建与首版上线**<br>`2026-11-23` | Go 1.26 + SQLite WAL + React 19 全新架构落地：Schwab + IBKR 双券商适配、HIFO/FIFO/AVG 税务批次引擎、SSE 实时推送、Moomoo -> Schwab 行情容灾、零期权/零新浪/零 `/api/v1/unusual`、中英/拼音容错搜索、生产数据库无损迁移与原子上线 | 已上线 | `go test ./...`、`vitest`、`verify-live.ps1` 与公网验收全绿 |
| **v4.1–4.3 全栈性能、实验室与 MCP**<br>`2026-11-24 ~ 11-25` | P1–P4 全栈升级：WSS 报价 3s `Coalescer` 批量写库、对象池化 GZip、Prometheus 遥测（`/api/v1/metrics`）、SQLite 升至 **Schema v3（25 表）**、云端工作台布局同步、**策略与风控实验室（`/lab`）**、多通道告警（含抗 DNS 重绑定 SSRF 防护）与只读远程 MCP 服务端（`POST /mcp`） | 已上线 | 后端安全/MCP/实验室单测与前端组件安全测试全通过 |
| **v4.4–4.5 Nova 视觉重构与移动端精修**<br>`2026-11-25 ~ 11-26` | Nova 双主题设计系统与顶栏日夜一键切换；移动端驾驶舱流式卡片、持仓组合固定首列 + 横滑 + 自定义列序高密矩阵（含市值与成本价列、表头排序、中文名展示）、`QuickPeekDrawer` Portal 半屏速览、投研底栏交易条；全量持仓热力图（微仓纯色块展示）；1D 净值曲线初始点百分比放大对比与 5 区间（`1D/1W/1M/6M/YTD`）精简 | 已上线 | `npm run typecheck`、`vitest` 23/23、`vite build` 与线上验收通过 |
| **股票 Logo 同源代理与工程规范化整理**<br>`2026-11-26` | 新增 `/api/v1/logo/{symbol}` 同源磁盘缓存代理及纯白透明单色 PNG 自动着色修正；接入跨项目 `SHARED_INFRA.md` 硬链接与本地 `PERSONAL_TAX_RULES.md` 税务规则；开启前端 `noUnusedLocals`/`noUnusedParameters` 严格门禁、清零测试 `act` 警告、补充 `deploy.py` 本地发版包自动轮转并统一全仓文档 | 已上线 | 前后端门禁零警告全绿、`verify-live.ps1` 37 项接口与风控流全通过、生产环境同步部署 |
| **IBKR 远程 MCP、品牌升级与 KLineChart v10 迁移**<br>`2026-11-26` | 集成 IBKR 远程 MCP（OAuth 2.1 + 自动保活）与设置页联调界面；全站接入 Swiss Grid (Scheme E) 品牌图标与版本化 APK 下载防 CDN 缓存；全量迁移 K 线工作台至 **KLineChart v10**（还原 Nova 配色、自定义 ATR/VWAP/成本线/成交锚点、消除移动端双指缩放抖动）；修复 64 位大整数券商订单/流水 ID 精度保真 | 已上线 | 前后端单测与线上健康检查全绿 |
| **非持仓实时投研、实验室精修与全面工程整理**<br>`2026-11-26` | 非持仓个股/ETF 按需实时行情与基本面补全（过期快照自动刷新、Schwab 百万市值归一化、`.NDX` 指数脉冲、搜索即时报价）；策略实验室强化参数校验、总资产口径再平衡、洗售术语统一与期权覆盖完整指标；移动端仅驾驶舱保留顶栏、`/theme-init.js` 反闪屏联动 Android 状态栏、退出登录二次确认、`X-Robots-Tag`/`robots.txt`/缺失资源 `404 no-store` 加固；清理遗留 `lightweight-charts` 依赖与废弃 `indicators.ts`，全仓 `gofmt`、补齐 `.gitattributes`、同步 `deploy.py`/`verify-live.ps1` 与工程文档 | 已上线 | `go vet` / `go test` / `typecheck` / `vitest` 27/27 / `verify-live.ps1` 全绿并原子上线 |
| **交易票据对齐、演示审计修复与 1W 曲线优化**<br>`2026-11-27` | K 线指标弹窗移除周期项并持久化盘前盘后开关；对齐 IBKR MCP 委托协议、状态码与亚美元下单体验；全量修复演示模式在 Lab / 多券商 HIFO / 隐私脱敏 / 布局 / SW v4.9 / `/.well-known/security.txt` 的审计项；净值曲线 `1W` 升级为 30 分钟粒度（`1D` 保持 10 分钟） | 已上线 | 前后端单测与线上健康检查全绿 |
| **TOTP 双因素认证与全面工程整理**<br>`2026-11-27` | 上线 RFC 6238 TOTP MFA + 8 枚一次性恢复码（`auth_mfa` 表，SQLite 升至 **Schema v4 / 26 表**）及 Cloudflare/Caddy 安全头加固；清理 `totp.go` 格式、废弃 `SafeNext` 与 3 处遗留 CSS 规则，同步 `deploy.py`/`verify-live.ps1`/CLI 帮助与全仓工程文档并重编本地可执行文件 | 已上线 | 全量门禁、`verify-live.ps1` 与原子部署验收全绿 |
| **安全审计修复与 K 线引擎重构（Schema v5）**<br>`2026-11-27 ~ 11-28` | 全栈安全、交易、税务批次、券商与 SPA 审计加固（`c768868`）；重构 K 线引擎并新增 `kline_daily_cache` 表（**Schema v5 / 27 表**）、SSE 实时 K 线增量流、NYSE 半日市 13:00 ET 收盘与夜盘时段带、精简双 Tab 指标弹窗与可横向滚动自选快捷条 | 已上线 | 前后端单测与线上健康检查全绿 |
| **Schwab Web OAuth、浅色默认主题与全栈性能优化**<br>`2026-11-28` | 设置页新增 Schwab Web OAuth 2.0 重授权、实时令牌状态与保活（`8393940`）；首次访问默认启用日间浅色主题（`ecbae4f`）；修复基准前视偏差/周末平线与休市平线连续延展（`6d31877`、`988fcad`）；上线 `/api/v1/bootstrap` 内联预取、ETag 304、HTTP `Link` 预加载、Brotli/GZip 预压缩、服务端响应缓存、两段式 K 线、悬停数据预加载与 Hybrid SW v4.12 更新横幅（`02da507`、`aa518b8`） | 已上线 | 全量单测、`tsc`、`vite build` 与线上验收通过 |
| **净值/基准对齐、夜盘 K 线、分红修复与 IBKR Flex / SEC EDGAR / MCP v4.1 升级**<br>`2026-11-29 ~ 12-01` | 1D 净值设为滚动 24h、1W 调整为 1h 粒度并严格对齐活跃交易时段与日线美股交易日基准（`58a176e`、`a4814e7`、`1fedce0`）；融合 moomoo 夜盘分时并默认开启盘前盘后分时、支持分周期缩放比例自动记忆（`94c4c82`、`29b4093`）；修复 Schwab 缺失分红代码解析与 12 月现金流图表（`3179774`）、移除误拦 IPv4 的 `::ffff:0:0/96` SSRF CIDR 并刷新 Logo 缓存键（`9f96261`）；新增 **IBKR Flex Query 历史账单（`flex.go`）**、**SEC EDGAR 原始公告（`edgar.go`）**、**7 项只读 MCP 工具（`4.1.0`）**、**MWR (XIRR) / Sharpe / Sortino 风险收益指标**与命令面板终端快捷语法（`0956feb`） | 已上线 | 前后端全量单测、`tsc` 与 `vite build` 通过 |
| **全面工程规范化整理与发布**<br>`2026-12-01` | 全仓 `gofmt` 格式化（含 `flex.go`）、清理 3 个零调用 Go 函数（`UpdateAuthMFALastStep`、`ComputeRebalance`、`MCPTokenStatus`）与废弃前端资源（`theme-init.js`、4 个零引用 CSS 变量及过时主题注释）；SQLite 元数据升至 **Schema v5 / 27 表**；同步 `verify-live.ps1`（动态端口分配 + `bootstrap`/券商状态校验）及 `README.md` / `ARCHITECTURE.md` / `PROGRESS.md` 文档并重编 `folio.exe` | 已上线 | `gofmt`、`go mod tidy`、全量前后端门禁、`verify-live.ps1` 与原子部署全绿 |
| **IBKR Flex 网页端绑定、组合健康体检 & ETF 费率 X-Ray、通用 CSV 列映射与 MCP v4.2**<br>`2026-12-01` | 新增设置页 **IBKR Flex Query 网页端 AES-256-GCM 加密绑定/在线连通性测试/清除**（`/api/v1/ibkr/flex*`）；升级 `/api/v1/xray` 与持仓页增加 **0–100 组合健康度体检**与 **ETF 费率透视/低费替代建议**；新增**任意美股券商通用 CSV 交互列映射向导**（`csv_mapper.go`、`/api/v1/import/csv/preview`、`/api/v1/import/template`）；只读 MCP 升级至 **`4.2.0`（8 项工具）**，新增 `get_full_portfolio_snapshot` 单次全量不截断持仓快照（`f15fd7e`） | 已上线 | 前后端全量单测、`tsc`、`vite build` 与生产部署通过 |
| **死代码清理、部署链路根因修复与工程文档/验收同步**<br>`2026-12-01` | 清理 5 处零调用死代码（moomoo `CapitalFlowIntraday`/`NewsSearch`/`PostData`、前端 `KlineDateRange`/`usePulseQuery`）；对齐登录页与 MFA 设置卡的 12 位一次性恢复码提示格式（`XXXX-XXXX-XXXX`）；根治 `deploy.py` 多次上传卡死问题（自动检测 Clash/HK 发卡自回环并优先切换 JP 跳板、Windows 进程树 `taskkill /F /T` 防止超时假死、以带进度/限速看门狗/SHA-256 校验与多通道自动故障转移的 SSH 流式上传替代 `scp`、清理遗留 `/tmp` 断包与 `curl --max-time` 防挂起）；补齐 `verify-live.ps1` 对 X-Ray 健康体检/费率、CSV 列映射预览/模板下载及 IBKR Flex 状态字段的端到端验收；全面同步 `README.md`、`ARCHITECTURE.md`、`PROGRESS.md`、`config.example.yaml` 并重编本地 `folio.exe` | 已上线 | `gofmt -s`、`go mod tidy`、前后端全量门禁、`verify-live.ps1` 与默认 `deploy.py deploy` 原子部署全绿 |
| **启动性能深度优化、只读 AI 开放接口生态（Schema v6）与前端视觉统一重构**<br>`2026-12-02` | 优化首屏启动、缓存、组件渲染与 K 线缓存延迟（`789fafe`）；SQLite 升至 **Schema v6（28 表）**新增可吊销 `ai_tokens` 表，上线同源只读 AI REST API（`/api/ai/v1/*`）、零 PII 公开自发现文档（`/llms.txt`、`/api/ai/v1/openapi.json`、`/api/ai/v1/catalog`）与工作台 **`/ai` 接入中心**（密钥生命周期管理、多客户端指南、在线 Playground 与一键 Markdown 快照）；重构前端语义主题令牌（`themeTokens.ts`）、跨页面账户切片引擎（`portfolioScope.ts`）、新增蒙特卡洛扇形图（`MonteCarloFanChart.tsx`）与 K 线十字光标涨跌幅展示；修复 DRIP 复投不冲减现金分红统计、交易白名单跨券商隔离、下单后持仓异步刷新兜底及账户能力显式透传 | 已上线 | `gofmt -s`、`go vet`、`go test`、`npm run typecheck`、`vitest`、`npm run build` 全绿 |
| **Nova Bento 工作台、安全加固、PWA SW v4.15 与 K 线去重（Schema v7）**<br>`2026-12-02 ~ 12-04` | 落地 Nova Bento 布局与最小列宽安全保护（`925f23b`、`f80150e`、`620ca31`），新增 52 周价格区间条、持仓筛选条、组合脉搏卡、Tick 闪烁与暗黑/2K 精修（`8c0dfd2`），修复 SPX 市场广度双侧重复与百分比刻度（`56dabaf`）；全栈安全加固（`cc1b46b`）：加密告警 Webhook、强化 IBKR Flex/WSS/TLS、MFA/CSRF/防缓存投毒与 systemd 沙箱权限收敛；PWA Service Worker 升级至 Network-First + Navigation Preload（`v4.15`，`4ece6d1`、`22a7ed1`）消除发版后旧壳 404 白屏并大幅提升首屏与 K 线渲染速度；跨 Schwab/SQLite/前端 SWR 彻底去重日线/周期 K 线双时间戳（**Schema v7**，`76aee3d`） | 已上线 | 全量 `gofmt`、`go vet`、`go test`、`tsc`、`vitest`、`vite build` 与线上验收全绿 |
| **Meridian 视觉升级与全栈审计缺陷修复（SW v4.19）**<br>`2026-12-07` | 完成全仓只读安全/架构/测试审计（[`docs/AUDIT_REPORT.md`](AUDIT_REPORT.md)）并落地 P1 全部 3 项 + P2/P3 核心修复：消除 Demo Logo 磁盘缓存成员探测侧信道、修复 IBKR 多页持仓错误静默截断与改单二次确认循环、补齐委托幂等读库 fail-closed / `ReplaceTradeOrder` 事务原子性 / 撤单账户锁 / 后台刷新生命周期回收、防止 `bootstrap` 降级响应写入缓存并接入 `singleflight` 与 `Vary: Authorization`、收紧 Schwab `verify_ssl=false` 至仅回环地址、强制告警 Webhook 加密 fail-closed 并移出 `evalMu` 外部 I/O、修正 `lots.go` 闰年自然年长期持有边界/部分窗口手续费按比例分摊与舍入守恒、加固 GZip `q=0`/`Range`/空体协议处理、解耦调度器保活任务启动；修复前端 `OrderTicketDrawer` 加载态截断碎股/按金额草稿与过期倒计时、`TaxHarvestPanel` 不足 1 整股按钮保护、`SettingsPage` 缩放重置响应式订阅、补齐 `--text-faint`/`--accent-border` 令牌与 SW `v4.19` 升级，补充前后端回归测试与 CI `gofmt` 门禁 | 已上线 | `gofmt`、`go vet`、`go test -race`、`tsc`、`vitest`、`vite build` 与 `deploy.py deploy` 全绿 |
| **工程基建升级、超大单体拆解与全栈 E2E**<br>`2026-12-07` | 升级 `vitest` 至 `5.1.2` + `@vitest/coverage-v8` + `@testing-library/jest-dom@8.0.0` 实现全量 `npm audit` **0 漏洞**；引入 ESLint 10 Flat Config（`eslint . --max-warnings=0` 修复 12 项钩子/赋值问题）与 `check:css` 令牌门禁；按领域拆解 3 个后端超大文件（`quotes/service.go`、`insights/service.go`、`ibkr/mcp.go`）与 8 个前端超大文件（`folio.spec.tsx`、`Primitives.tsx`、`ResearchTabPanels.tsx`、`SettingsPage.tsx`、`LabPage.tsx`、`EquityCurveChart.tsx`、`PortfolioPage.tsx`、`KlineChart.tsx`）；建立 `@playwright/test` 全栈真实浏览器 E2E 套件（隔离 `--mock` 后端 + 生产构建产物，覆盖全路由/零报错、移动端无溢出、4 套皮肤持久化、涨跌色与系统状态色解耦、K 线画布及下单预检）并升级 GitHub Actions CI 三阶段流水线 | 已上线 | Go `gofmt`/`vet`/`-race`、前端 `lint`/`check:css`/`typecheck`/`vitest` 78/78/`coverage`/`build`/`npm audit` 0 漏洞、Playwright E2E 5/5 全绿并部署上线 |
| **SEC Form NPORT-P ETF 全穿透、52W 排序与 Meridian 精修**<br>`2026-12-08` | 集成 SEC Form NPORT-P 全量 ETF 底层持仓穿透（`sec/nport.go`）、SEC 注册基金目录识别券商误标 ETF 与衍生品策略基金归类、重写 `PortfolioXRayWidgets`；新增 52W 区间列排序与 PK 对比图清晰度优化；修复 AI Markdown 快照 `*float64` 指针解引用；跨 56 个前端文件精修 Meridian 4 皮肤对比度与组件体验 | 已上线 | 前后端单测与构建全绿 |
| **全仓深度审计 P1/P2 全面修复与税务口径闭环（Schema v8 · SW v4.20）**<br>`2026-12-09` | 全面落地 14 项 P1 与核心 P2 修复：实盘下单 write-ahead `PENDING_SUBMIT` + 部分唯一幂等索引（**Schema v8**）、BUY 改单购买力守卫与并发 mock 成交锁、IBKR `conid` 精确匹配、Flex 独立 TLS 客户端、Flex 在 MCP 单账户模式归并与 `FS/RS` 拆股增量修正、`ListAllBrokerTransactions` 消除 1,000 条税批截断、`domain.IsETFDescription` 词边界修复 `NFLX` 误判 ETF、K 线 `singleflight` 防截断、`RefreshTradingDays` 空指针守卫、SEC NPORT-P 流式 XML 解码/串行限速/`singleflight`/冷却防重试风暴与 `mergeETFHoldings` 防降级、封堵 5 处券商期权读取漏网、`NetCashFlow` 接入与 Owner/Demo `respCache` 分区、统一 `413` 与 MCP 协商；前端修复 K 线切股清空画线、`WorkspaceLayoutContext` 云端布局覆盖写、`FundamentalsPanel` 空数组崩溃与 ETF 默认值、全量接入 `CN_NRA_W8BEN` 税后股息/预警与年度报税汇总 CSV 导出、`TaxHarvestPanel` 税务身份预设（默认 CN 20%）、`index.css` `@layer base` 焦点环与 WCAG AA 对比度修正、清理内联 `style` 失效 hover、SW `v4.20` 5xx 回退缓存壳与登出缓存清理；加固 `deploy.py` / `e2e-server.mjs` / `build.ps1` / `ci.yml` | 待验收 | 全量门禁 + Playwright E2E + 原子上线 |

---

## 2. 生产运行与运维基线（香港 VPS）

- **公网访问架构**：Cloudflare Edge -> Caddy 反向代理 -> 本机回环 `127.0.0.1:8787`（具体目标主机与公网域名通过本地 `.env.deploy` 配置）
- **服务单元**：`folio-v3.service`（`active`，旧版 `stockpanel.service` 保持 `disabled` 仅作应急回滚，严禁并跑以免冲突单次 Schwab `refresh_token`）
- **部署拓扑**：`/opt/folio-v3/current -> /opt/folio-v3/releases/<YYYYMMDD-HHMMSS>`
- **自动备份与留存**：
  - 每次执行 `python scripts/deploy.py deploy` 自动热备线上 SQLite 至 `/opt/folio-v3/backups/folio-db-pre-<tag>.db`（`chmod 600`），健康检查失败自动原子切回上一版；
  - 远端自动保留最近 **5** 个版本目录与最近 **10** 份数据库热备份；本地 `build/` 自动保留最近 **3** 个 `.tgz` 发布包。
- **常用运维命令**：
  - 状态检查：`python scripts/deploy.py status`
  - 只读巡检：`python scripts/deploy.py inspect`
  - 标准发布：`python scripts/deploy.py deploy`
  - 一键回滚：`python scripts/deploy.py rollback-prev`

---

## 3. 核心架构不变量核查清单

- [x] **纯美股正股 + 碎股，零期权委托、零新浪行情、零 `/api/v1/unusual`（返回 `404`）**
- [x] **多券商粒度风控**：Schwab 严格整股校验 + IBKR 开放 `0.0001+` 碎股与 `cashQty` 按金额委托；默认税务批次口径为 **HIFO**
- [x] **语义色彩严格解耦**：行情涨跌色（`--market-up` / `--market-down`）与系统状态色（`--status-success` / `--status-danger` / `--status-warning`）互不干扰
- [x] **无登录访客演示 100% 同构且与管理员状态严格隔离**：匿名访客进入双券商只读沙盒，过期会话严格返回 `401` 不降级泄露缓存
