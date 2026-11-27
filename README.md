# Folio Workstation v4 · 多券商美股投研与交易终端

面向跨境美股投资者的自托管个人资产驾驶舱、深度个股投研、ETF 穿透分析、策略风控实验室与多层风控现货委托终端（**纯美股正股 + 碎股，零期权交易、零新浪行情、零 `/api/v1/unusual`**）。

采用 **Go 1.26 + 规范化 26 表 SQLite (WAL, Schema v4) + React 19 + TypeScript (Strict) + Vite 6 + Tailwind CSS v4 + TanStack Query v5 + KLineChart v10** 构建，严格遵循 Clean / Hexagonal Architecture。

---

## 核心特性

1. **多券商持仓、流水与保证金账本**
   - 原生支持 **Charles Schwab Trader API v1**（含导出 CSV 双模式与 64 位大整数订单/流水 ID 精确保真）与 **Interactive Brokers (IBKR)** 双接入模式（官方远程 **MCP OAuth 2.1 + 自动续期保活**免本地网关，兼容多币种碎股持仓同步与 MCP 整股委托协议；以及本地 **Client Portal Web API Gateway**）。
   - 物理存储严格按券商与账户隔离，支持 60 天分段交易流水同步、保证金健康快照与多账户加权合并视图。
2. **HIFO 税务批次与分红现金流**
   - 默认采用 **HIFO（最高成本优先）** 税务批次匹配引擎，支持与 **FIFO / AVG** 实时切换对照，并在卖出预检时展示拟扣减批次与预计已实现盈亏。
   - 严格区分已真实到账股息与未来 45 天预计除息。
3. **全时段实时行情、3 秒合并写库、SSE 推送与非持仓按需投研**
   - 行情采用 `moomoo OpenAPI REST -> Schwab Market Data API` 容灾链，配合 Schwab Streamer WSS、3 秒异步批量写库合并器（`Coalescer`）与 `/api/v1/stream` SSE 实时推送报价、成交、告警与同步事件；大盘脉冲条聚合 `$SPX` / `.NDX` / `$VIX` 指数点位。
   - 非持仓个股与 ETF 支持按需实时行情与基本面补全（按交易时段自适应 TTL、自动替换过期快照价、自动识别 ETF 并加载十大重仓、搜索结果即时附带实时报价与涨跌幅）。
   - 10 分钟盘中 + 30 分钟近周 + 日终多粒度净值快照（1D 保持 10 分钟分辨率，1W 采用 30 分钟聚合，含 1D 初始锚定百分比对比视图与 `<80%` 报价覆盖率防毛刺护盾），支持 `SPY` / `QQQ` 基准 Alpha 对照与 `1D / 1W / 1M / 6M / YTD` 区间绩效归因。
4. **Nova 双主题工作台、KLineChart v10 看盘与移动端专项适配**
   - 涵盖 **驾驶舱 / 持仓组合 / 个股投研 / 账本与分红 / 市场雷达** 5 大可拖拽 12 列网格工作台（支持云端布局同步与自定义组件工作室）及独立 **策略与风控实验室（`/lab`）**（HIFO 税损收割与 IRS §1091 30 天洗售扫描、总资产口径跨券商智能再平衡、极端行情压测与蒙特卡洛、多通道实时告警、组合诊断简报、零金额脱敏业绩名片与 Black-Scholes 期权覆盖测算）。
   - 个股投研集成 **KLineChart v10** 交互 K 线工作台（日/周/月/季/年/5分、自定义 ATR/VWAP 指标、均价/HIFO 成本线、分析师目标价、历史成交锚点、画线工具与移动端抗抖动缩放）。
   - 采用 Swiss Grid (Scheme E) 品牌视觉与 `/theme-init.js` 反闪屏主题同步（联动浏览器 `theme-color` 与 Android 壳 `setSystemBars`）；行情涨跌色（`--market-up` / `--market-down`）与系统状态色（`--status-*`）严格解耦；内置同源磁盘缓存股票 Logo 代理（`/api/v1/logo/{symbol}`，自动修正纯白透明单色图标可读性）。
   - 移动端专项适配：仅驾驶舱保留顶栏（其余页面释放纵向空间并保留 `safe-top` 护垫）、固定首列 + 横滑扩展 + 自定义列序的高密持仓矩阵、Portal 半屏速览抽屉（`QuickPeekDrawer`）与个股底栏快捷交易条。
5. **按券商粒度约束的多层风控交易**
   - 默认关闭（`trading.enabled: false`），支持 `mock` / `disabled` / `unavailable` / `dry_run` / `live` 五模式。
   - Schwab 账户严格执行整股约束并内嵌整股计算器；IBKR Gateway 账户支持 `0.0001+` 碎股与 `cashQty` 按金额下单（含亚美元精准委托票据体验），IBKR 远程 MCP 模式支持整股委托协议与 4xx 业务拒单状态码透传。
   - 内置单笔金额上限（默认 `$25,000`）、分账户防做空、购买力校验、180s 单次预检令牌与 600s 参数指纹幂等锁。
6. **高安全单用户会话、TOTP MFA、只读远程 MCP 与访客演示模式**
   - Argon2id 密码哈希（兼容 PBKDF2 与旧 SHA-256）、**TOTP 双因素认证（RFC 6238，设置页二维码绑定、AES-256-GCM 加密密钥、防重放步长校验与 8 枚一次性恢复码）**、服务端可吊销 `sessions` 表、`HttpOnly; SameSite=Lax` Cookie、退出登录二次确认、CSRF Origin 校验、CSP / HSTS / COOP / CORP / `X-Robots-Tag: noindex, nofollow` / `robots.txt` / RFC 9116 `/.well-known/security.txt`、缺失静态资源严格 `404 no-store`、抗 DNS 重绑定 SSRF 防护与 Cloudflare `CF-Connecting-IP` 防伪造源 IP 分级限流。
   - 内置只读 Streamable HTTP MCP 端点（`POST /mcp`，独立高熵 Bearer Token 鉴权），供外部 AI 助手安全读取实时资产、持仓明细、X-Ray 穿透与每日简报。
   - 匿名无凭据访客自动进入双券商只读演示模式（与实盘 100% 同构）；过期凭据严格返回 `401` 不降级。

---

## 目录结构

```text
.
├── cmd/folio/                # Go 服务与 CLI 入口
├── internal/
│   ├── adapters/             # 外部券商与行情适配层（schwab / ibkr / moomoo）
│   ├── app/                  # 应用服务（alerts / auth / demo / insights / lab / ledger / metrics / quotes / scheduler / stream / sync / trading）
│   ├── broker/               # 多券商统一抽象与注册表
│   ├── config/               # 配置加载、环境变量覆盖与运行时热更新设置
│   ├── domain/               # 核心领域模型、HIFO 税务批次、绩效归因、策略实验室、X-Ray、中英/拼音模糊检索
│   ├── httpapi/              # REST API、SSE 网关、Logo 缓存代理、只读 MCP 端点、安全中间件与集成测试
│   ├── security/             # Argon2id、AES-256-GCM、CSRF、SSRF 防护、分级限流
│   └── storage/sqlite/       # 26 表 Schema v4（读写连接分离 + WAL）与仓储实现
├── web/                      # React 19 + TypeScript + Vite 6 + Tailwind v4 + KLineChart v10 前端 SPA（含 Hybrid SW v4.9）
├── scripts/                  # 本地构建（build.ps1）、实时端到端验收（verify-live.ps1）与原子生产部署（deploy.py，支持直连/SOCKS5/JP 跳板）
├── docs/                     # 架构设计（ARCHITECTURE.md）、演进记录（PROGRESS.md）与旧版逆向归档（archive/）
└── config.example.yaml       # 配置文件模板
```

---

## 快速启动与验收

### 1. 一键构建（前端类型检查 / 测试 / 打包 + 后端静态检查 / 测试 / 编译）

```powershell
.\scripts\build.ps1
```

### 2. 启动模拟沙盒模式与端到端实时验收

```powershell
# 启动零配置双券商模拟沙盒（浏览器访问 http://127.0.0.1:8787）
.\folio.exe serve --mock

# 运行全套 API v4 + 多券商风控委托自动化实时验收
powershell -ExecutionPolicy Bypass -File .\scripts\verify-live.ps1
```

### 3. 生产部署与回滚（香港 VPS）

```powershell
# 只读巡检服务器状态
python scripts/deploy.py inspect

# 自动门禁测试 → 交叉编译 Linux 静态二进制 → 热备数据库 → 原子升级与公网验收（失败自动回滚）
python scripts/deploy.py deploy

# 查看线上服务状态与日志
python scripts/deploy.py status

# 回滚至上一个可用版本
python scripts/deploy.py rollback-prev
```

### 4. CLI 常用命令

```powershell
# 启动服务（指定配置文件）
.\folio.exe serve --config config.yaml

# 生成 Argon2id 管理员口令哈希（写入 config.yaml 的 web.auth_password_hash）
.\folio.exe hash-password "你的强密码"

# 嘉信 / 盈透 OAuth 授权（Schwab 支持本地回调或 --manual；IBKR 支持 --broker ibkr 与 --import-token）
.\folio.exe auth --config config.yaml
.\folio.exe auth --config config.yaml --broker ibkr

# 手动触发同步（full | positions | quotes | watchlist | transactions | benchmarks）
.\folio.exe sync --config config.yaml --what full

# 导入嘉信持仓 CSV
.\folio.exe import-csv positions.csv --config config.yaml

# 导出 moomoo 自选股代码清单
.\folio.exe export-watchlist --config config.yaml

# 从旧版数据库只读无损迁移（可选导入加密 Schwab 令牌）
.\folio.exe migrate-legacy old-state.db --config config.yaml --tokens schwab_tokens.json

# 运行环境与令牌健康诊断
.\folio.exe doctor --config config.yaml
```

---

## 工程文档与项目规范

- 项目开发与自动上线规范：[AGENTS.md](AGENTS.md)（**规则：前后端功能或界面修改在测试与构建通过后立即执行 `python scripts/deploy.py deploy` 上线，无需等待确认**）
- 全局基础设施与运维共享手册：`SHARED_INFRA.md`（本地 NTFS 硬链接至 `..\SHARED_INFRA.md`，已由 `.gitignore` 忽略，严禁提交至 Git）
- 个人投资税务与税后收益口径：`PERSONAL_TAX_RULES.md`（仅本地保留，已由 `.gitignore` 忽略，严禁提交至 Git）
- 架构与数据库设计：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- 版本演进与发布记录：[docs/PROGRESS.md](docs/PROGRESS.md)
- 旧版系统逆向分析归档：[docs/archive/rebuild-analysis/README.md](docs/archive/rebuild-analysis/README.md)
