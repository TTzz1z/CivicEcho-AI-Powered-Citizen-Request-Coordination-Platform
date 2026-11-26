# CivicEcho v2 生产等价演练

2026-11-26，在 Docker Desktop 中使用独立项目 `civicecho-v2-prod-drill`、临时凭据和独立数据卷。Compose 叠加 `docker-compose.yml` 和 `docker-compose.prod.yml`，临时覆盖文件仅将 Caddy 映射到本机 `127.0.0.1:18080` 和 `127.0.0.1:18443`。TLS 客户端显式信任演练专用的 Caddy 根证书，并校验证书主机名 `localhost`。

## 验收记录

| 项目 | 实测结果 |
| --- | --- |
| Compose 启动 | Caddy、Nginx 前端、FastAPI、Worker、PostgreSQL、SeaweedFS、ClamAV 共 7 个服务健康。仅 Caddy 暴露本机端口，MinIO 未启动。 |
| 网络与入口 | HTTP 返回 `308`，HTTPS 首页、登录入口及 `/healthz` 返回 `200`。HTTPS 匿名访问 `/docs`、`/docs/`、`/redoc`、`/openapi.json`、`/metrics` 返回 `404`。 |
| 构建与数据库 | 生产 Compose 固定 `VITE_DEMO_MODE=false`。镜像内 HTML 入口脚本为 172,038 字节。`alembic current` 返回 `0032 (head)`。 |
| 运营策略 | 自助注册和市民建单各返回 `201`。设置 `ALLOW_CITIZEN_SELF_REGISTER=false` 后，注册返回 `403 REGISTRATION_DISABLED`。容器读取到演练配置 `REGISTER_RATE_LIMIT_ATTEMPTS=2`。 |
| 对象存储与扫描 | SeaweedFS `4.55`。官方 ClamAV `1.5.5` 加载日常签名库 `28194`。安全附件上传返回 `201`、`clean`、`clamd`，鉴权下载返回 `200`，44 字节内容及 SHA-256 一致。 |
| 标准扫描验收 | 从内存发送 EICAR 标准测试样本，附件端点返回 `422 MALWARE_DETECTED`，附件列表仍只有已通过扫描的文件。 |
| 联合备份 | 停止 Backend 与 Worker 后运行 `scripts/backup.ps1`，退出 `0`，生成 PostgreSQL dump（126,242 字节）、对象 ZIP（471 字节）和 SHA-256 清单。对象归档核验通过 1 件。 |
| 损坏备份拦截 | 将演练 dump 第一个字节翻转后运行 `scripts/restore.ps1 -Force`，退出 `1` 并报告 `Backup checksum failed for postgres.dump.`。恢复该字节后复核原 SHA-256。 |
| 空卷恢复 | 删除演练源卷，创建新的 PostgreSQL、SeaweedFS 数据卷。`scripts/restore.ps1 -Force` 退出 `0`。恢复验证确认 1 条工单及其流转、审计记录，1 件对象可读且摘要一致，缺失与不匹配均为 0。 |
| 恢复后 HTTPS 复验 | `docker compose up -d --build --wait` 退出 `0`。7 个服务健康，市民登录、查看恢复工单、重新下载附件均返回 `200`，下载 SHA-256 与备份前一致。 |
| 资源清理 | `docker compose down -v --remove-orphans` 退出 `0`，按项目标签核对容器、卷、网络各剩 0 个。已清理 3 个演练构建镜像和临时目录。 |

## 演练修复

- Caddy 显式拦截 API 调试路径。修复前生产 FastAPI 已关闭文档，外层 SPA 回退仍会在 `/docs` 返回 `200`。
- Caddy 健康探针改用 `127.0.0.1:2019`。容器内 BusyBox `wget` 将 `localhost` 解析到 IPv6 回环地址，而演练镜像的管理接口实际监听 IPv4。
- Compose 将自助注册开关和各项写入与导出限流参数传给 Backend，使环境文件里的运营配置生效。

本次使用本地 CA 验证加密连接与证书信任链。公网域名及 ACME 签发属于目标部署环境的独立验收项。
