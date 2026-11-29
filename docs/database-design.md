# 数据库设计（现行）

技术基线为 PostgreSQL 16、pgvector、pg_trgm、SQLAlchemy 2.0 和 Alembic。

当前 Alembic head 为 **`0039`**。

近期相关迁移：

| Revision | 内容 |
|---|---|
| `0023` | `ticket_advice` 与 `adopted|adopted_with_edits|rejected` 审核决策 |
| `0024` | `ai_suggestions.suggestion_type` 增加 `triage_assistant` / `handling_assistant` |
| `0025` | 城市管理等市政叶子分类幂等 upsert（演示归口覆盖） |
| `0026`–`0030` | 模型共享配额、RAG 元数据、通知 trace、未发布答复隔离和知识索引租约 |
| `0031` | 账号 `token_version` 支持 JWT 失效 |
| `0032` | pg_trgm、向量 HNSW 和关键词 GIN、工单与通知组合索引、退役表清理 |
| `0033` | `users.phone`、`LOWER(username)` 大小写不敏感唯一索引与 `kb_eval_runs.answer_faithful` 空值语义修正 |
| `0034` | 工单办理轮次、暂停快照与服务时段日历版本 |
| `0035` | 共同处置事件、工单关联、结果版本与命令幂等记录 |
| `0036` | 治理专项、人工关联与复查指标快照 |
| `0037` | 部门任务时限与每事件轮次最多一个现行主办的约束 |
| `0038` | 逐单核实任务归属与部门可见范围 |
| `0039` | 治理专项分轮保存措施、复查结论与事件成员，单独归档旧版复查汇总 |

运行 `alembic current` 与 `alembic heads` 核对 `0038 (head)`。

## 核心表

| 表 | 用途 | 关键字段 / 约束 |
|---|---|---|
| `departments` | 部门主数据 | `code`（含 `general-intake` 综合受理）、`name`、`is_active` |
| `users` | 账号 | `role` ∈ citizen/agent/department_staff/admin；Argon2 `password_hash` |
| `tickets` | 诉求主表 | `ticket_id`、`status`、`version` 乐观锁、`idempotency_key`、`assigned_department_id`、`collaboration_status`、SLA 截止 |
| `ticket_status_history` | 业务处理留痕 | `operation_type`、`previous_status`/`current_status`、`visibility` |
| `work_orders` / `work_order_history` | 部门任务 | `task_type`（primary/support/review）、`status`、`version`；与父票同事务创建/启动 |
| `ticket_rounds` / `sla_calendars` | 工单轮次与日历规则版本 | 保留登记、受理、暂停、结算与结束时间对应的规则和期限 |
| `incidents` / `incident_links` / `incident_results` | 共同处置事件 | 事件结果按版本签认。部门任务可属于工单或事件，独立核实任务留在原工单 |
| `initiatives` / `initiative_incidents` | 治理专项 | 记录实施时间、等长对照窗口与复查统计快照 |
| `ticket_feedbacks` | 市民评价 | `rating`、`result`（含 `dissatisfied_recorded`）；满意才闭环 `closed` |
| `appeals` | 申诉 | `status` submitted → 管理员审核；**批准后**主单才回 `processing` |
| `kb_documents` | 知识库文档 | `status`、`visibility`、`active_index_batch`、`replaces_doc_id`、`issuing_authority` |
| `kb_chunks` | 分块 + 向量 | `embedding`、`embedding_model`、`embedding_dimension`、`embedding_fallback`、`index_batch_id` |
| `ai_suggestions` | AI 建议证据链 | `suggestion_type` 含 `triage_assistant`/`handling_assistant`/`ticket_advice`；`review_decision` |
| `ai_usage_logs` | AI 用量审计 | `capability`、`provider`、`total_tokens`、`estimated_cost_rmb`（估算）、`degrade_reason` |
| `audit_logs` | 业务审计 | actor、action、resource、`request_id`、details |
| `notifications` / `notification_outbox` | 通知与可靠投递 | 幂等键；worker 重试 |
| `follow_up_tasks` | 电话回访 | `handling_round`、`due_at`、`status` |
| `ticket_attachments` | 附件元数据 | S3 对象键、摘要与扫描状态 |
| `login_attempts` | 登录限流 | 共享 DB 限流 |
| `kb_eval_cases` / `kb_eval_runs` | 知识评测案例与历史 | 数据集标注、供应方、引用、耗时与指标 |

工单主表保留当前 `accept_due_at` 和 `resolve_due_at` 供列表与导出使用。办理轮次保存历史期限和日历快照。共同处置及逐单答复的接口见 [后端工作流](BACKEND_WORKFLOW.md)。

## Ticket 与 WorkOrder 关系

```text
tickets (主单 status)
  └── work_orders[] (部门任务)
        primary / support / review
        pending → processing → submitted
                              └── 全部 submitted → collaboration_status=awaiting_summary
        主办 summary → collaboration_status=awaiting_review
                       （主单仍为 processing）
        坐席 review-resolve → 主单 resolved，collaboration_status=completed
```

要点（与 `work_order_service.py` 一致）：

- 部门 **submit / summary 不会**把主单直接设为 `resolved`。
- 坐席 **`review-resolve`** 才将主单设为 `resolved`。
- 市民 feedback 满意或管理员 `close` → `closed`。
- 申诉：`create_appeal` 不改主单状态；`review_appeal` 批准后主单 → `processing`。

## 发布与索引（KB）

1. 新版本写入 staging `index_batch_id`；
2. `index_status=ready` 后切换 `active_index_batch` 并 `PUBLISHED`；
3. 再将旧 `replaces_doc_id` 标 `WITHDRAWN`；
4. 失败时旧版保持可检索；
5. `FOR UPDATE` 防止并发 building。

向量检索使用余弦距离, HNSW 索引为 `ix_kb_chunks_embedding_hnsw`。关键词预筛使用支持 `ILIKE` 的 `ix_kb_chunks_content_trgm`，之后对有限候选做应用层排序。查询计划由数据量、可见范围和数据库代价参数共同决定。 [实测执行计划](PERFORMANCE_BASELINE.md)

## 并发

- 工单更新：`WHERE version=:expected`，冲突 `409 VERSION_CONFLICT`。
- Embedding 检索仅 `embedding_fallback='none'` 且 model/dimension 匹配。

## 迁移验证

```powershell
docker compose exec -T backend alembic upgrade head
docker compose exec -T backend alembic check
```

已在独立空库执行 `alembic upgrade head` 和 `alembic check`，无待生成结构变更。另用 `0033` 的隔离库验证历史期限与进行中的暂停在升级后保留。主演示库升级后仍有原来的 18 张工单，按工单编号排列的受理与办理截止时间校验值一致。
