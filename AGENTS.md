# Folio Workstation v4 · 项目工程与发布手册（Project Rules）

本文件定义本仓库的长期协作规范，所有开发与自动化代理在修改本项目时均须严格遵守。

> **全局基础设施上下文**：完整项目路径、VPS 拓扑、域名/Cloudflare DNS、SSH 连接方式、云平台与 API 凭证及跨项目隔离红线，请先查阅共享文档 `SHARED_INFRA.md`（源文件 `./SHARED_INFRA.md`，硬链接至本项目根目录，已由 `.gitignore` 忽略，严禁提交）。
>
> **个人投资税务与税后收益规则**：评估标的、筛选高股息资产、对比 ETF 或测算投资回报前，请先查阅本地规则文档 `PERSONAL_TAX_RULES.md`（已由 `.gitignore` 忽略，严禁提交），并严格按其中的税后净收益口径、跨市场比价与异常税负预警规则执行。

---

## 1. 自动上线规则（测试通过即部署）

- **网站/前后端功能或界面修改完成，且本地自动化测试与构建全部通过后，立即执行生产部署上线，无需等待用户再次发消息确认。**
- 必须通过的上线前门禁：
  - 前端修改：`cd web && npm run typecheck && npm test && npm run build`
  - 后端修改：`go vet ./... && go test ./...`
- 标准上线命令（从项目根目录执行）：
  ```powershell
  python scripts/deploy.py deploy
  ```
- 若部署后线上健康检查失败，`scripts/deploy.py` 会自动回滚；回滚或异常时需立即向用户汇报具体失败原因，不得跳过测试强行上线。

---

## 2. 仓库与敏感信息边界

- 严禁将 `data/`、`config.yaml`、`*.pem`、`*.key`、`*.db`、`folio.exe`、`build/`、`web/dist/` 提交至 Git。
- 生产配置、密钥与线上数据库备份仅保留在本地 `data/`（已忽略）与香港 VPS 服务器中。
- 修改并验证上线后，建议同步整理并提交干净的 Git commit，保持工作区可追溯。

---

## 3. 核心架构不变量

- **纯美股 + 碎股，零期权行情/交易、零新浪、零 `/api/v1/unusual`**（例外：`/lab` 保留纯离线 Black-Scholes 备兑期权覆盖数学计算器，不接入任何期权行情或期权委托）。
- **语义色彩解耦**：行情涨跌色（`--market-up` / `--market-down`）与系统状态色（`--status-success` / `--status-danger` / `--status-warning`）严格隔离，切换红涨绿跌不得影响系统状态色。
- **多券商委托约束**：Schwab 仅整股，IBKR 支持碎股与按金额下单；默认税务批次口径为 **HIFO**。
