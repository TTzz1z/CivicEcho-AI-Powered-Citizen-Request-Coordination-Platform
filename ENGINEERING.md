# CivicEcho v2 工程实施基线

> Alembic head **`0039`**。四端使用 React 18.3、TypeScript、Vite 和 Ant Design 6。

## 系统架构图

```mermaid
flowchart LR
    U["市民/坐席/部门/管理员"] --> F["Frontend\nReact + Nginx"]
    F -->|"JWT / REST / SSE"| B["Backend\nFastAPI + Orchestrator"]
    B --> P[("PostgreSQL 16\npgvector + pg_trgm")]
    B --> M[("S3 兼容存储\n演示 MinIO / 生产 SeaweedFS")]
    B -.->|"OpenAI 兼容"| AI["DeepSeek"]
    B -.->|"Embedding"| EMB["SiliconFlow"]
    W["Worker"] --> P
    B -.->|"生产"| CV["ClamAV"]
    CADDY["Caddy"] -.-> F
```

开发 Compose 运行 `frontend`、`backend`、`postgres`、`minio`、`worker`。对话由 FastAPI Orchestrator 统一处理。旧 Rasa、Action Server 和 Duckling 已退役，其跟踪表由迁移 `0032` 清理。

生产覆盖配置增加 Caddy、ClamAV 和 SeaweedFS，公开入口由 Caddy 统一提供。详见 [部署指南](docs/DEPLOYMENT.md)。

## 数据库核心表

| 表 | 用途 |
|---|---|
| `tickets` | 主单；`status` + `collaboration_status` + `version` |
| `work_orders` | 部门任务；submit/summary **不**直接 resolved |
| `kb_documents` / `kb_chunks` | 知识库与向量 |
| `ai_suggestions` | 建议原文；`review_decision` ∈ helpful/not_helpful/**adopted**/adopted_with_edits/rejected |
| `ai_usage_logs` | capability 审计；`estimated_cost_rmb` **估算** |
| `audit_logs` / `notifications` / `appeals` / `follow_up_tasks` | 审计、通知、申诉、回访 |

`0032` 同时引入余弦距离 HNSW、`pg_trgm` GIN 和工单、通知组合索引；`0033` 增加 `users.phone`、`LOWER(username)` 大小写不敏感唯一索引并修正 `kb_eval_runs.answer_faithful` 空值语义。详见 [数据库设计](docs/database-design.md) 和 [容量基线](docs/PERFORMANCE_BASELINE.md)。

## 四端前端实施

- `WorkspaceLayout` 依据服务端登录用户渲染导航。所有工作区继续使用现有路由守卫，后端 `AuthorizationPolicy` 是权限真相源。登出、收到跨标签页登出事件及身份切换时清空 TanStack Query 客户端缓存。
- `styles/tokens.css`、`styles/theme.ts` 管理 CSS Token 和 Ant Design 配置。页面通过 `PageHeader`、`WorkspaceState`、`WorkspaceTableRegion` 复用标题、加载、空状态、错误重试与表格交互。[设计系统](DESIGN_SYSTEM.md)
- 登录使用独立的 `login.css` 限制表单和摄影尺寸。坐席分诊、运营看板按内容容器宽度适配，后台宽表格在局部滚动。分诊标签只控制可见面板；受理、派发、复核和办结沿用工单详情的操作。
- 阶段一坐席的 `AgentTriagePage` 使用工单列表与详情读取事实，调用单独的建议生成与审核接口。历史与本地选择按账号、工单和建议编号隔离。审核请求只提交建议 ID、决策、备注或人工修订，办理动作继续用工单详情命名接口与版本号。
- 阶段二市民的 `ChatPage` 与 `TicketDraftPanel` 继续处理会话、可编辑草稿和人工确认。相同草稿内容在同一个确认组件内重试时共用幂等键。进度条读取 `TicketStatus`，现有工单详情继续处理公开答复、评价和申诉。
- 阶段三部门的 `DepartmentQueueTabs` 将状态／SLA 转为已有的 URL 参数与列表过滤。默认范围交由服务端判定，保留协办与复核带来的工单可见性。`WorkOrderPanel` 仍执行原有的任务操作、汇总和复核。
- 阶段四管理端的 `/api/v1/admin/dashboard` 增量返回 `intake_trend`、`trend_timezone`，指标带 `has_samples`。服务仅向管理员返回聚合，数据库先用 `created_at` 的半开区间过滤，再按本地日期分组，应用填充区间内没有登记的日期。已有指标与分页逻辑继续共用原接口。
- 本地 Vite 的可选环境变量 `CIVICECHO_API_PROXY` 指向独立测试后端，默认仍访问本机 8001。该配置由开发服务读取，不进入浏览器包。
- `AppErrorBoundary` 提供渲染异常恢复入口。工作区、图表和 PDF 任务按需加载。生产构建通过 `VITE_DEMO_MODE=false` 移除演示入口和快捷账号。

按以上四个阶段依次做视觉检查、实际接口交互和回归。可复跑用例、执行结果和边界见 [四端验收报告](docs/WORKSPACE_ACCEPTANCE.md)。

## API 主链

```
POST /api/v1/auth/login
POST /api/v1/auth/register | /change-password
POST /api/v1/tickets
POST /api/v1/tickets/{id}/accept | /assign | /process | /note
POST /api/v1/tickets/batch-assign           → 按单校验版本和权限，返回成功与失败明细
GET  /api/v1/tickets/export | /api/v1/admin/audit-logs/export
POST /api/v1/tickets/{id}/work-orders/{wo_id}/submit
POST /api/v1/tickets/{id}/summary          → awaiting_review（主单仍 processing）
POST /api/v1/tickets/{id}/review-resolve   → resolved
POST /api/v1/tickets/{id}/feedback         → satisfied→closed / dissatisfied→保持 resolved
POST /api/v1/tickets/{id}/close            → closed（admin）
POST /api/v1/tickets/{id}/appeals          → submitted（主单不变）
POST /api/v1/appeals/{id}/review           → 批准→processing
POST /api/v1/ai/tickets/{id}/analyze       → triage_assistant | handling_assistant
```

`GET /api/v1/notifications/stream` 需要用户令牌，提供通知、未读数、断点续传与心跳。工作区断线后退避重连，期间使用轮询。`POST /api/v1/orchestrator/chat/stream` 和 `POST /api/v1/kb/query/stream` 输出 `meta`、`delta`、`done` 或 `error`，保留同步端点。Nginx 关闭这三条 SSE 路径的代理缓冲。

## request_id

`X-Request-ID` → ContextVar → 日志 / `audit_logs` / `ai_usage_logs` / 响应头。

## AI 调用链

```
Orchestrator：规则 → Guard →（可选）LLM → route
  policy_rag / service_guide / ticket_intake / ticket_progress / …

角色工作台：
  triage_assistant（坐席，pending|accepted）
  handling_assistant（部门，assigned|processing + 本部门）
```

| capability | 用途 |
|---|---|
| `triage_assistant` | 分诊与派发建议 |
| `handling_assistant` | 办件核查与文书建议 |
| `ticket_advice` | 工单详情侧栏兼容入口 |
| `policy_rag` / `service_guide` / `ticket_draft` / … | Orchestrator / RAG / 草稿 |
| `embedding_*` | 索引与查询 |

- Prompt：`llm_client.PROMPTS[...]`；Schema：`ai_schemas.py`；规则回退：`AiService._triage_bundle/_handling_bundle`。
- 输入脱敏后才调用模型。提示词注入和越权意图由规则与服务权限校验防护，AI 回包强制 `advisory_only=true`。人工采纳与质量反馈写入各自的审计动作。
- 坐席禁止生成 `document_draft`（须走 handling）。

## 降级

| 触发 | degrade_reason |
|---|---|
| 无 Key / LLM 失败 | `llm_unavailable` / `llm_call_failed` |
| Embedding 失败 | `embedding_fallback` |
| 预算 | `budget_exceeded` |
| 限流 | `rate_limited` |

实现：`orchestrator_guard.py`、`AiUsageRecorder`。

## 安全与权限

- `AuthorizationPolicy`：agent 可 `review_resolve`；department 可 `process`/`note`，**不可** resolve。
- KB `PUBLIC` / `DEPARTMENT` / `INTERNAL` 可见性过滤后再检索。
- 改密递增 `token_version` 并轮换访问令牌。自助注册只能创建市民账号。注册、匿名建单、上传、AI 和导出受独立限流保护。CSV 使用 UTF-8 BOM 并中和公式开头。
- 生产启动校验密钥、CORS 和 ClamAV 配置。Caddy 对 `/docs`、`/redoc`、`/openapi.json` 和 `/metrics` 返回 404。SeaweedFS 使用私有网络，HTTPS 在 Caddy 终止。
- `/metrics`：`MONITORING_TOKEN` 或 admin JWT（`require_metrics_access`）。
- 开发后端宿主机端口默认绑定 `127.0.0.1`。生产后端只对 Compose 网络开放。

## 测试与 CI

默认门禁：单元/集成/构建 + Playwright **Smoke** +（main）docker-integration / production-compose。
**不是**全量三浏览器 E2E（`e2e-full` 仅手动）。

命令、「未验证」约定与 CI jobs 摘要：[docs/TESTING.md](docs/TESTING.md)；工作流定义见 `.github/workflows/ci.yml`。

## 工程约束与取舍

- Schema 只走 Alembic；禁止推倒重建业务表。
- AI 始终 advisory_only。
- 不引入 K8s、独立向量库、Kafka 等重型组件作为本仓库交付前提。
- 文档只陈述已验证行为；未跑测试写「未验证」；成本写估算。
- 单机 Compose 优先可复现演示，而非微服务化拆分。

## 完成定义

阶段关闭须含：改动说明、验证命令与真实退出码、未验证项、剩余风险。不得将降级路径当作「真实 LLM 通过」证据。
