# Folio Workstation v4 · 项目工程与发布手册（Project Rules）

本文件定义本仓库的长期协作规范，所有开发与自动化代理在修改本项目时均须严格遵守。

> **全局基础设施上下文**：完整项目路径、VPS 拓扑、域名/Cloudflare DNS、SSH 连接方式、云平台与 API 凭证及跨项目隔离红线，请先查阅本地共享文档 `SHARED_INFRA.md`（位于项目根目录，已由 `.gitignore` 忽略，严禁提交）。
>
> **个人投资税务与税后收益规则**：评估标的、筛选高股息资产、对比 ETF 或测算投资回报前，请先查阅本地规则文档 `PERSONAL_TAX_RULES.md`（已由 `.gitignore` 忽略，严禁提交），并严格按其中的税后净收益口径、跨市场比价与异常税负预警规则执行。
>
> **⚠️ 生产部署暂停声明（2026-12-29）**：原生产环境所在的 Azure 香港 VPS（`myVm`，原 IP `57.158.87.198`）已于 **2026-12-29 退役并随整个资源组 `myVm_group` 彻底删除**（公网静态 IP 已释放，不再属于本账户），`https://stock.prodigan.me` 当前不可达。删除前已完成含数据库一致性快照在内的全量备份（存于运维本机本地目录 `HK_export_20261229_090334`，未入任何 Git 仓库）。在新生产服务器就位并配置好本地 `.env.deploy` 与 DNS 之前，**本文件第 1 节的“自动上线”规则暂停执行**。

---

## 1. 生产部署规则（当前暂停自动上线，仅本地质量门禁有效）

- **暂停期规则（2026-12-29 起）**：网站/前后端修改完成且本地门禁全部通过后，**只提交并推送代码与文档，禁止自动执行 `python scripts/deploy.py deploy` / `rollback-prev` / `rollback-legacy`**，也不要试图 SSH 到旧 IP 或通过旧 JP 跳板连接已删除的主机。不要把 JP 代理 VPS 当作 Folio 的默认新生产机（内存仅 1 GiB，主要承担代理服务）。
- **恢复自动上线的前置条件**：用户明确提供/确认新的生产服务器与域名 → 更新本地（已忽略的）`.env.deploy` 中的 `DEPLOY_HOST` / `DEPLOY_PORT` / `DEPLOY_USER` / `DEPLOY_KEY` / `DEPLOY_PUBLIC_URL` 等并实测 SSH 可连 → 完成数据库快照迁移与 OAuth 回调域名/券商白名单核对后，方可恢复“测试通过即部署”流程。
- **历史规则（仅在恢复上线且目标为新生产主机时适用）**：网站/前后端功能或界面修改完成，且本地自动化测试与构建全部通过后，执行生产部署上线。
- 必须通过的上线前门禁：
  - 前端修改：`cd web && npm run typecheck && npm test && npm run build`
  - 后端修改：`go vet ./... && go test ./...`
- 标准上线命令（从项目根目录执行）：
  ```powershell
  python scripts/deploy.py deploy
  ```
- 若部署后线上健康检查失败，`scripts/deploy.py` 会自动回滚；回滚或异常时需立即向用户汇报具体失败原因，不得跳过测试强行上线。（注：`rollback-legacy` 依赖的原 HK `/opt/stockpanel` 旧版回滚目录已随原 VM 删除而不存在。）

---

## 2. 仓库与敏感信息边界

- 严禁将 `data/`、`config.yaml`、`*.pem`、`*.key`、`*.db`、`folio.exe`、`build/`、`web/dist/` 提交至 Git。
- 生产配置与密钥仅保留在本地 `data/`、`.env.deploy` 等已忽略文件以及经确认的新生产服务器中。原香港 VPS 已删除：删除前的 `folio.db` 一致性快照（约 70.16 MB / 464,400 行，`integrity_check=ok`）和 `/opt/folio-v3` 归档保存在运维本机本地的离线备份目录 `HK_export_20261229_090334` 中（**严禁提交到本公开仓库或上传到任何公开位置**）。
- 修改并验证上线后，建议同步整理并提交干净的 Git commit，保持工作区可追溯。

---

## 3. 核心架构不变量

- **纯美股 + 碎股，零期权行情/交易、零新浪、零 `/api/v1/unusual`**（例外：`/lab` 保留纯离线 Black-Scholes 备兑期权覆盖数学计算器，不接入任何期权行情或期权委托）。
- **语义色彩解耦**：行情涨跌色（`--market-up` / `--market-down`）与系统状态色（`--status-success` / `--status-danger` / `--status-warning`）严格隔离，切换红涨绿跌不得影响系统状态色。
- **多券商委托约束**：Schwab 仅整股，IBKR 支持碎股与按金额下单；默认税务批次口径为 **HIFO**。
