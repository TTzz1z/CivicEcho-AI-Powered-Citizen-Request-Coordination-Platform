# CivicEcho v2 · 倾听助手

**AI-Powered Citizen Request Coordination Platform**

CivicEcho 是一个面向市民诉求的政务服务平台。市民可以查询政策、提交诉求并追踪结果。坐席和部门在同一张工单上完成受理、派发、协同办理和复核。

同一处问题被多位居民报告时，坐席可以将工单关联到同一个公共事件。部门共享现场处置结果，居民各自收到针对本次诉求的答复。AI 提供政策引用、工单草稿和办理建议，受理、派发、复核与办结均由有权限的人员确认（`advisory_only=true`）。

[快速开始](#快速开始) · [四角色演示](docs/DEMO.md) · [部署指南](docs/DEPLOYMENT.md) · [CI 状态](https://github.com/TTzz1z/CivicEcho-AI-Powered-Citizen-Request-Coordination-Platform/actions/workflows/ci.yml)

## 界面预览

**市民服务首页**连接政策咨询、诉求登记与进度查询。以下截图均来自 CivicEcho 当前版本和合成演示数据。

![CivicEcho 服务首页，展示服务入口和工单办理阶段](docs/images/workspace/landing-1440.png)

**政策咨询**逐步显示答复和来源，市民可以继续核对引用的办事指南。

![市民工作台查询路灯报修所需材料，答复标注办事指南出处](docs/images/workspace/citizen-policy-1440.png)

**运营总览**汇总待汇总、待复核、退回、补件、待回访与待审申诉，管理员可点击进入相应清单。

![管理员运营总览，展示待办交接、办理时限与专项治理进度](docs/images/workspace/admin-dashboard-1440.png)

更多界面可单独查看。[登录入口](docs/images/workspace/login-desktop.jpg) · [市民通知](docs/images/workspace/citizen-notifications-1440.png) · [坐席分诊](docs/images/workspace/agent-triage-1440.png) · [批量派发](docs/images/workspace/agent-batch-1440.png) · [部门办件队列](docs/images/workspace/department-queue-1440.png) · [附件 PDF 预览](docs/images/workspace/department-pdf-1440.png)

## 一张工单怎么走

**市民登记 → 坐席受理与派发 → 部门办理并汇总 → 坐席复核 → 市民确认与评价**

| 角色 | 工作台里的主要操作 |
| --- | --- |
| 市民 | 查政策、核对提交草稿、补充材料、查进度、提交评价或申诉 |
| 坐席 | 查看分诊建议、单笔或批量派发、处理退回、复核答复、导出工单 |
| 部门 | 按队列和时限查找任务、主协办分工、查看附件、提交并汇总办理结果 |
| 管理员 | 从总览进入待办清单、审核申诉、跟踪治理复查、管理知识库与查看审计 |

**以柳溪巷雨后积水为例。** 两张居民工单关联到同一事件，部门共用现场勘查结果，分别回答坡道通行和楼栋入口问题。第一轮清掏后复发一次，第二轮调整截水沟并加装防回流挡片后，三天观察期内记录为零次复发。两轮数据及关联事件可从专项台账追溯。[查看复查对照截图](docs/images/workspace/governance-reviews-desktop.png) · [按角色走一遍案例](docs/DEMO.md)

## 快速开始

安装 Git 和 Docker Desktop。启动 Docker Desktop 后，在 PowerShell 中克隆仓库并打开配置文件。

```powershell
git clone --depth=1 https://github.com/TTzz1z/CivicEcho-AI-Powered-Citizen-Request-Coordination-Platform.git
cd CivicEcho-AI-Powered-Citizen-Request-Coordination-Platform
Copy-Item .env.example .env
notepad .env
```

在本机 `.env` 中分别设置四个互不相同的随机值。`POSTGRES_PASSWORD` 和 `SEED_PASSWORD` 至少 12 字符，`JWT_SECRET` 至少 32 字符，`SERVICE_API_TOKEN` 至少 24 字符。默认演示使用本地规则和关键词检索，DeepSeek 和 SiliconFlow 密钥可选。

首次启动时运行以下命令初始化演示数据。

```powershell
.\scripts\check-demo.ps1 -Start -Build
```

打开 [演示前端](http://localhost:8080) 或 [开发 API 文档](http://localhost:8001/docs)。本机改过端口时以脚本输出为准。

| 角色 | 演示用户名 |
| --- | --- |
| 市民 | `citizen_local` |
| 坐席 | `agent_local` |
| 部门专员 · 综合受理 | `department_local` |
| 管理员 | `admin_local` |

首次初始化的账号口令取自本机 `SEED_PASSWORD`。已有演示库只更新应用时，可运行 `docker compose up -d --build --wait`。

## 技术架构

- **界面与业务 API**由 React、TypeScript、Ant Design 和 FastAPI 提供。后端校验角色权限、部门范围及工单版本。
- **业务与知识数据**存储在 PostgreSQL 16，Alembic 管理迁移，`pgvector` 与 `pg_trgm` 支持知识检索。Worker 扫描工作日历时限并投递站内通知，浏览器通过 SSE 接收通知和咨询增量。
- **运行环境**使用 Docker Compose。演示环境以 MinIO 存储附件，生产配置提供 Caddy、SeaweedFS 和 ClamAV。部署参数、备份和恢复步骤见 [部署指南](docs/DEPLOYMENT.md)。

[工程架构](ENGINEERING.md) · [数据库设计](docs/database-design.md) · [测试说明](docs/TESTING.md) · [GitHub Actions 工作流](.github/workflows/ci.yml)

## 许可证

[Apache License 2.0](LICENSE) · [第三方声明](NOTICE.md)
