# Folio Workstation v4 · 多券商美股投研与交易终端

面向跨境美股投资者的自托管个人资产驾驶舱、深度个股投研、ETF 穿透分析与多层风控现货委托终端（纯正股 + 碎股，零期权、零非美标的）。

采用 **Go 1.26 + 规范化 22 表 SQLite (WAL, Schema v2) + React 19 + TypeScript + Vite 6 + Tailwind CSS v4 + TanStack Query v5 + Lightweight Charts v5** 构建，严格遵循 Clean / Hexagonal Architecture。

---

## 核心特性

1. **多券商持仓、流水与保证金账本**
   - 原生支持 **Charles Schwab Trader API v1**（含导出 CSV 双模式）与 **Interactive Brokers (IBKR) Client Portal Web API**。
   - 物理存储严格按券商与账户隔离，支持 60 天分段交易流水同步、保证金健康快照与多账户加权合并视图。
2. **HIFO 税务批次与分红现金流**
   - 默认采用 **HIFO（最高成本优先）** 税务批次匹配引擎，支持与 **FIFO / AVG** 实时切换对照，并在卖出预检时展示拟扣减批次与预计已实现盈亏。
   - 严格区分已真实到账股息与未来 45 天预计除息。
3. **全时段实时行情、SSE 推送与基准归因**
   - 行情采用 `moomoo OpenAPI REST -> Schwab Market Data API` 容灾链，配合 Schwab Streamer WSS 与 `/api/v1/stream` SSE 实时推送报价、成交与同步事件。
   - 10 分钟盘中 + 日终双粒度净值快照，内置报价覆盖率护盾（默认 `<80%` 防假回撤毛刺），支持 `SPY` / `QQQ` 基准 Alpha 对照与多区间绩效指标（TWR / 最大回撤 / 波动率 / 胜率）。
4. **五大高密工作台与深度投研**
   - 驾驶舱 / 持仓组合 / 个股投研 / 账本与分红 / 市场雷达 5 大工作台，支持模块化拖拽布局与自定义组件工作室。
   - `lightweight-charts` v5 四周期交互 K 线（`MA5/MA20/BOLL/MACD/RSI`、历史买卖点标记与 HIFO 成本线）、ETF X-Ray 穿透、财报与宏观日历、全站中英/拼音模糊检索。
5. **按券商粒度约束的多层风控交易**
   - 默认关闭（`trading.enabled: false`），支持 `mock` / `disabled` / `unavailable` / `dry_run` / `live` 五模式。
   - Schwab 账户严格执行整股约束并内嵌整股计算器；IBKR 账户支持 `0.0001+` 碎股与 `cashQty` 按金额下单。
   - 内置单笔金额上限（默认 `$25,000`）、分账户防做空、购买力校验、180s 单次预检令牌与 600s 参数指纹幂等锁。
6. **高安全单用户会话与全功能访客演示模式**
   - Argon2id 密码哈希（兼容 PBKDF2 与旧 SHA-256）、服务端可吊销 `sessions` 表、`HttpOnly; SameSite=Lax` Cookie、CSRF Origin 校验、CSP 安全头、8 次/300s 抗伪造 IP 限流。
   - 匿名无凭据访客自动进入双券商只读演示模式（与实盘 100% 同构）；过期凭据严格返回 `401` 不降级。

---

## 目录结构

```text
.
├── cmd/folio/                # Go 服务与 CLI 入口
├── internal/
│   ├── adapters/             # 外部券商与行情适配层（schwab / ibkr / moomoo）
│   ├── app/                  # 应用服务（auth / demo / insights / ledger / quotes / scheduler / stream / sync / trading）
│   ├── broker/               # 多券商统一抽象与注册表
│   ├── config/               # 配置加载与运行时热更新设置
│   ├── domain/               # 核心领域模型、HIFO 税务批次、绩效分析、X-Ray、模糊检索
│   ├── httpapi/              # REST API、SSE 网关、中间件与集成测试
│   ├── security/             # Argon2id、AES-256-GCM、CSRF、限流
│   └── storage/sqlite/       # 22 表 Schema v2 与仓储实现
├── web/                      # React 19 + TypeScript + Vite 6 前端 SPA
├── scripts/                  # 本地构建、实时验收与生产部署脚本
├── docs/                     # 架构文档、发布记录与历史逆向分析归档
└── config.example.yaml       # 配置文件模板
```

---

## 快速启动

### 1. 一键构建（前端检查与打包 + 后端测试与编译）

```powershell
.\scripts\build.ps1
```

### 2. 启动模拟沙盒模式（零配置体验完整双券商与模拟交易）

```powershell
.\folio.exe serve --mock
```

浏览器打开：`http://127.0.0.1:8787`

### 3. 生产部署与回滚（香港 VPS）

```powershell
# 只读巡检服务器状态
python scripts/deploy.py inspect

# 自动测试 → 交叉编译 Linux 静态二进制 → 热备数据库 → 原子升级与验收（失败自动回滚）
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

# 嘉信 OAuth 2.0 授权（本地 HTTPS 回调或 --manual 手动粘贴）
.\folio.exe auth --config config.yaml

# 手动触发同步（full | positions | quotes | watchlist）
.\folio.exe sync --config config.yaml --what full

# 导入嘉信持仓 CSV
.\folio.exe import-csv positions.csv --config config.yaml

# 导出 moomoo 自选股代码清单
.\folio.exe export-watchlist --config config.yaml

# 运行环境与令牌健康诊断
.\folio.exe doctor --config config.yaml
```

---

## 工程文档与项目规范

- 项目开发与自动上线规范：[AGENTS.md](AGENTS.md)（**规则：修改网站在测试与构建通过后立即执行 `python scripts/deploy.py deploy` 上线，无需等待确认**）
- 全局基础设施与运维共享手册：`SHARED_INFRA.md`（本地 NTFS 硬链接至 `..\SHARED_INFRA.md`，已由 `.gitignore` 忽略，严禁提交至 Git）
- 架构与数据库设计：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- 版本演进与验收记录：[docs/PROGRESS.md](docs/PROGRESS.md)
- 历史旧版逆向分析归档：[docs/archive/rebuild-analysis/README.md](docs/archive/rebuild-analysis/README.md)
