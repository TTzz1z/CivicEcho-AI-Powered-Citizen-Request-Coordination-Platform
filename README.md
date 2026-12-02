# CivicEcho v2 · 倾听助手

CivicEcho（AI-Powered Citizen Request Coordination Platform）是一个面向市民诉求与跨部门协同办理的政务服务平台。市民可通过对话咨询政策、核对并提交工单，坐席完成受理与派发，部门协同办理，管理员跟踪进度与审计记录。

AI 提供带来源引用的政策答复、工单草稿和办件建议（全程 `advisory_only=true`），工单的受理、派发、复核与办结严格由有权限的人员人工确认。

## 业务实例 · 柳溪巷的两轮积水治理

两位居民报告同一处积水。一位关心轮椅能否通行，另一位关心楼栋入口。坐席把两张工单关联到同一事件，部门共享勘查结果，再分别答复两位居民。

第一次清掏后，三天观察期内坡道又积水一次。第二轮调整截水沟坡度、增加防回流挡片，接下来的三天记录为零次复发。管理员从「运营总览」查看全平台专项进度，点击「已结项」，在台账中打开这条记录，即可对照两轮复查、追溯对应事件。以下截图取自本地合成案例。[四角色演示步骤](docs/DEMO.md)

![柳溪巷两轮复查，第一轮记录一次复发，第二轮三天观察期内为零](docs/images/workspace/governance-reviews-desktop.png)

## 关键量化指标

| 维度 | 实测结果 | 详细证据 |
| --- | --- | --- |
| 数据库与迁移 | PostgreSQL 16 + `pgvector` HNSW + `pg_trgm` GIN，Alembic **`0039 (head)`**（无模型漂移） | [数据库设计](docs/database-design.md) |
| 后端回归与静态门禁 | 隔离 PostgreSQL 上 pytest **331 项通过**。Ruff 通过，`alembic check` 无差异 | [后端工作流与验收](docs/BACKEND_WORKFLOW.md) |
| 前端回归 | TypeScript 类型检查通过，Vitest **150 项通过**，本地 Chromium 全量 **81 项通过**。其中默认冒烟 **17 项**，涵盖主办改派、部门统计下钻、政策生效交接和治理专项复查 | [浏览器验收](docs/TEST_READY.md) · [测试说明](docs/TESTING.md) |
| 知识库评测 | 此前的 20 道合成政策题离线回放全部完成，引用正确 **20/20**、平均引用精度 **0.76**、事实关键词覆盖 **6/20**。该批次没有人工忠实度评分。另有 15 题真模型评测和 99 题离线回放记录 | [政策核对包](backend/evaluation/policy_review_20.md) · [历史 RAG 评测](docs/RAG_EVALUATION.md) |
| 容量与准生产演练 | 1,200 工单 / 1,200 分块 1,200 次采样全 200（单并发 p95 **11.5–37.0 ms**）；7 服务隔离生产栈（Caddy + SeaweedFS + ClamAV）HTTPS、`/docs` 404、EICAR 422 拦截及损坏备份拦截恢复全通过 | [容量基线](docs/PERFORMANCE_BASELINE.md) · [生产演练](docs/PRODUCTION_ACCEPTANCE.md) |

## 架构与验收证据导航

| 主题 | 文档入口 |
| --- | --- |
| 产品与架构 | [产品基线](PRODUCT.md) · [工程架构](ENGINEERING.md) · [设计系统](DESIGN_SYSTEM.md) · [数据库设计](docs/database-design.md) |
| 演示与运维部署 | [五分钟演示指南](docs/DEMO.md) · [部署与安全恢复](docs/DEPLOYMENT.md) · [后端说明](backend/README.md) · [前端说明](frontend/README.md) |
| 验收与量化报告 | [最终交付验收总报告](docs/V2_DELIVERY_ACCEPTANCE.md) · [测试门禁](docs/TESTING.md) · [浏览器验收](docs/TEST_READY.md) · [四端界面验收](docs/WORKSPACE_ACCEPTANCE.md) |
| AI、性能与安全 | [RAG 真模型评测](docs/RAG_EVALUATION.md) · [容量与索引基线](docs/PERFORMANCE_BASELINE.md) · [生产等价演练](docs/PRODUCTION_ACCEPTANCE.md) · [依赖与安全验收](docs/security-exceptions.md) |

## 界面预览

![CivicEcho 服务首页](docs/images/workspace/landing-1440.png)

| 市民流式政策咨询（安全 Markdown 渲染） | 管理员可交互运营驾驶舱 |
| --- | --- |
| ![政策问答逐段输出并展示引用来源](docs/images/workspace/citizen-chat-1440.png) | ![运营总览展示工单时限、全平台专项进度和到期复查入口](docs/images/workspace/admin-dashboard-1440.png) |

更多界面：[桌面登录页](docs/images/workspace/login-desktop.jpg) · [桌面工单草稿](docs/images/workspace/citizen-intake-1440.png) · [移动端草稿](docs/images/workspace/citizen-draft-390.png) · [工单生命周期](docs/images/workspace/citizen-lifecycle-1440.png) · [分栏通知中心](docs/images/workspace/citizen-notifications-1440.png) · [回访与申诉进度](docs/images/workspace/citizen-aftercare-1440.png) · [坐席分诊](docs/images/workspace/agent-triage-1440.png) · [坐席批量派发](docs/images/workspace/agent-batch-1440.png) · [部门队列](docs/images/workspace/department-queue-1440.png) · [部门办理结果](docs/images/workspace/department-result-1440.png) · [部门 PDF 预览](docs/images/workspace/department-pdf-1440.png) · [公文打印归档](docs/images/workspace/ticket-print-960.png) · [审计台账](docs/images/workspace/admin-audit-1440.png)

## 功能与业务流程

| 角色 | 可以做什么 |
| --- | --- |
| 市民 | 自助注册（含联系方式自动回填）与改密、流式政策咨询与安全 Markdown 展示、核对工单草稿、跟踪进度、评价与申诉 |
| 坐席 | 查看 AI 分诊建议、人工采纳后受控快捷受理/派发、待派发防呆批量派发、复核部门结果、导出工单 CSV |
| 部门 | 按状态和时限筛选任务、协同办理、预览 PDF/图片附件、汇总结果并提交复核、打印完整公文归档单 |
| 管理员 | 可交互驾驶舱（点击图表下钻工单、AI 辅助效能摘要）、管理账号和知识库、审计操作并导出 CSV |

工单主流程为 **市民建单 → 坐席受理与派发 → 部门办理 → 坐席复核 → 市民评价**。站内通知基于 PostgreSQL `LISTEN/NOTIFY` + SSE 实时推送（支持一键全部已读与断线轮询保护），工单详情支持全轮次公文打印。演示数据包含18 条基础工单、两位居民参与的柳溪巷积水专项案例及 3 份可预览 PDF/PNG 附件。

## 快速开始

需要 Git、PowerShell 和已启动的 Docker Desktop（Docker Compose v2）。若仅需最新代码而无需拉取早期大体积历史对象，建议使用 `--depth=1` 浅克隆。

```powershell
git clone --depth=1 https://github.com/TTzz1z/CivicEcho-AI-Powered-Citizen-Request-Coordination-Platform.git
cd CivicEcho-AI-Powered-Citizen-Request-Coordination-Platform
Copy-Item .env.example .env
notepad .env
```

在 `.env` 中分别生成并填写 `POSTGRES_PASSWORD`、`JWT_SECRET`、`SERVICE_API_TOKEN` 和 `SEED_PASSWORD`，四个值须互不相同。前两者分别至少 12 和 32 个字符，后两者分别至少 24 和 12 个字符。模板默认使用本地规则，DeepSeek 和 SiliconFlow 密钥均为可选配置。

```powershell
.\scripts\check-demo.ps1 -Start -Build
```

启动后打开 [演示前端](http://localhost:8080) 或 [开发 API 文档](http://localhost:8001/docs)。如修改过端口，以脚本输出为准。

| 角色 | 演示用户名 |
| --- | --- |
| 市民 | `citizen_local` |
| 坐席 | `agent_local` |
| 部门专员（综合受理） | `department_local` |
| 管理员 | `admin_local` |

四个演示账号使用你在本机设置的 `SEED_PASSWORD`。工单演示步骤见 [五分钟演示指南](docs/DEMO.md)。

## 技术栈与部署

- **前端**使用 React 18、TypeScript、Ant Design 6 与按需注册的 ECharts/PDF.js，Nginx 提供页面、安全响应头与 SSE 无缓冲反代。
- **后端**使用 FastAPI 处理工单、权限、受控反代真实 IP 限流与 AI 对话。PostgreSQL 16 保存业务记录与知识索引，`pgvector` 和 `pg_trgm` 支持混合检索，Alembic 管理数据库迁移（当前 `0039`）。
- **异步处理**由 Worker 跟踪办理时限并投递通知。前端通过 PostgreSQL `LISTEN/NOTIFY` 驱动的 SSE 接收实时通知与 AI 增量答复。
- **对象存储与安全**方面，演示环境使用固定摘要的 GHCR MinIO 镜像；生产配置使用 Caddy（自动 HTTPS + HSTS + SSE `flush_interval -1` + `/docs`/`/metrics` 404 拦截）、SeaweedFS 和 ClamAV，强制关闭演示入口和 API 文档。

共同处置、逐单答复、治理复查与本地验收见 [后端工作流](docs/BACKEND_WORKFLOW.md)。运行配置与联合备份恢复步骤见 [部署指南](docs/DEPLOYMENT.md)。自动化门禁由 [GitHub Actions 工作流](.github/workflows/ci.yml) 运行。

## 许可证

项目按 Apache License 2.0 发布。[许可证](LICENSE) · [第三方声明](NOTICE.md) · [v1.0.0 历史发布说明](docs/RELEASE_NOTES_v1.0.0.md)
