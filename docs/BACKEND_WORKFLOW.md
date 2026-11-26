# CivicEcho 后端工作流与本地验收

本工作流面向一个辖区内的多个责任部门。以一次现场积水故障为例，坐席可把两张诉求关联到一个事件，部门一次勘查和处置。对外答复、个人材料、服务承诺、评价和申诉分别挂在原工单上。所有业务决策均由授权人员确认。

## 数据与权限

| 对象 | 责任与可见范围 |
| --- | --- |
| 工单与办理轮次 | 每张工单保留自己的受理和办理期限、答复及申诉。市民只能查看本人记录。申诉获批建立新轮次，既往公开答复可追溯。 |
| 事件和关联 | 坐席和管理员确认关联。部门账号只看本部门事件任务以及共同处置结果。共同事件不会开放其他居民的工单或附件。 |
| 共同事实与个体核实 | 主办通过任务结果签认可公开事实，坐席确认该结果版本。涉及个体影响或损失时，创建单独核实任务，待部门提交后再发布本单答复。 |
| 政策依据 | 现有 RAG 引用返回文档版本、摘录及可用页码。源文件下载复用知识库权限判定。 |
| 治理专项 | 管理员立项，责任部门负责人登记措施。管理员在完整观察窗口结束后复查。申报量、独立事件量和复发量分别统计。 |

## 接口和前端交接

所有接口使用既有的成功与错误信封。采用已登录账号的 Bearer 授权。现有应用的开发 OpenAPI 文档可核对请求字段与错误结构。

| 场景 | 接口与响应 |
| --- | --- |
| 申诉与回访 | `GET /api/v1/aftercare/summary` 返回 `appeals_by_status`、`follow_ups_by_status` 两张计数表。状态缺失时按 0 显示。原分页接口支持 `status=approved,reprocessing` 等逗号分隔的多个值，`total` 是同筛选下的总数。摘要按角色权限计算。 |
| 期限 | 管理员通过 `POST /api/v1/sla/calendars` 发布规则版本。连续模式只需 `{"mode":"continuous"}`。工作日模式的 `weekly` 使用周一为 0 到周日为 6，值是按升序排列的分钟对，例如 `{"0":[[540,720],[780,1020]]}`。`overrides` 接收 ISO 日期，值为空数组表示休息，设置时段表示例外工作日。新登记及正式受理分别记录当时使用的日历。 |
| 期限解释 | 工单详情的 `rounds` 包含已记录轮次、日历版本及期限，工作人员还可查看当前 `sla_pauses`。老工单快照标记 `legacy`，保留当时的截止时间。台账与导出支持 `sla_state=completed_late`。驾驶舱在 `sla_history` 单独返回暂停与历史逾期计数。部门超时率以有期限的在办工单为分母，暂停单不计入在办超时。 |
| 事件候选 | `GET /api/v1/incidents/candidates?ticket_id=…` 按确切分类、规范化地点及前后七天返回候选。返回匹配理由及 `advisory_only=true`。候选由坐席核对后才能转为关联。 |
| 事件协作 | `POST /api/v1/incidents` 创建；`/{id}/link` 和 `/{id}/unlink` 传事件及工单版本与理由；`/{id}/dispatch` 一次指定主协办。已有独立任务的工单须明确传 `transfer_independent=true` 才能结束原任务并转入事件。创建、派发使用调用者生成的 `idempotency_key`。相同内容可安全重放，键被用于其他内容时返回 `409`。 |
| 共同结果 | `/{id}/tasks/{task_id}/submit` 提交签认事实，`/return` 退回并留下理由。坐席在原派发入口传 `replace_task_id` 补派退回的任务。任务全部就绪后，`/{id}/confirm` 签认与主办提交一致的公示内容。若原处置需重新完成，使用 `/{id}/reopen` 开启事件新轮。已恢复后再度故障时，新建事件并填写 `recurrence_of_id`。 |
| 逐单答复 | `POST /api/v1/incidents/{id}/tickets/{ticket_id}/prepare-reply` 传 `ticket_version`、`result_version`。存在个体差异时同时传 `verification_department_id` 和 `verification_reason`。部门在原工单任务接口提交核实结果。坐席重新准备，随后调用 `POST /api/v1/tickets/{id}/review-resolve` 发布独立答复。共同结果版本变更时，旧草稿提交会被拦截。 |
| 治理复查 | `/api/v1/initiatives` 管理专项。`/{id}/link` 记录人工纳入的事件，`/start` 开始，`/implement` 登记措施。以实施时间开始计算与基线等长的复查窗口。`/review` 保存结论与统计快照。`/{id}/incidents?window=baseline` 或 `follow_up` 查看统计明细，`linked` 查看人工纳入的案例。 |
| 页级 OCR | PDF 解析元数据中的 `ocr_required_pages` 标记疑似缺文本的页。管理人员用 `POST /api/v1/kb/documents/{id}/ocr-review` 补录经确认的文本，例如 `{"pages":{"2":"经核对的原文"},"blank_pages":[3]}`。尚待核对的 PDF 草稿在发布前补录或确认空白。OCR 引擎可在隔离环境离线运行。 |
| 政策预览 | 引用支持 `page_start`、`page_end`、`document_version` 和 `preview_url`。`preview_url` 是需授权下载的源文件地址。前端下载后可将页码交给 PDF 查看器。页码不可用时仍可展示摘录。 |

设置 `INCIDENT_CREATION_ENABLED=false` 并重启后端后可以暂停新建事件，已有事件可继续办理。冻结旧镜像之前应核对迁移记录，已有业务历史会阻止破坏性降级。

当前页面仍可使用原有接口。接入工作包括用服务端摘要替换申诉页首批数据计数、展示事件差异核实流程，以及将政策引用送入现有 PDF 预览。

## 本地演练与验收

1. 按演示指南启动本地服务。验收使用独立 Compose 项目名、数据库、对象存储和四个空闲端口。种子账号配置与主环境分别管理。
2. 在仓库根目录运行 `python backend/scripts/incident_demo.py --base-url http://127.0.0.1:18091`。从环境变量 `CIVICECHO_DEMO_PASSWORD` 读取隔离演示口令。脚本创建合成事件与两位居民的不同答复，并输出事件、任务数量和工单编号。重复演练使用不同的记录标识。
3. 运行隔离 PostgreSQL 上的 `tests/test_z_backend_refactor.py`。覆盖页外待审、暂停对账、调休日历、共同处置、个体核实、申诉重办、复发、角色隔离和 PDF 页复核。
4. 在已种入 99 道题的隔离库中，从 `backend` 运行 `python -m scripts.rag_evaluate --offline --corpus all --stream --output <临时目录>/candidate.json`。同样参数生成基线，随后使用 `python -m scripts.rag_evaluate --compare <基线文件> <候选文件> --output <对比文件>`。只有相同数据集、运行模式和角色题目集合可比较。有人工标注时使用 `--faithfulness-labels` 供答案哈希绑定。流式指标测本地首段及完整耗时。
5. 联合备份使用已有 `scripts/backup.ps1`，空目标恢复用 `scripts/restore.ps1`。停止源应用和 Worker 后生成快照。恢复后比对原工单轮次、事件结果与两种对象的 SHA-256。要清空演练环境时，按独立项目重新创建数据库和存储卷。

演练基础见 [本地演示](DEMO.md)。迁移、备份权限和部署参数见 [部署指南](DEPLOYMENT.md)。


## 本地实测记录

- 隔离 PostgreSQL 上 pytest 299 项通过，CI 的 Ruff 静态规则通过，Alembic 无模型漂移。前端 TypeScript 类型检查、126 项 Vitest 与 73 项 Chromium 用例通过。
- 隔离恢复演练从 42 张工单的联合快照恢复到空 PostgreSQL 与 MinIO，脚本用时 9.54 秒，校验 3 个附件和 1 个政策原文对象，缺失或哈希不符为 0。启动恢复后的 API，再核对共同事件、两份独立答复、办理轮次及原文 SHA-256。
- 在上述恢复后的隔离环境，分别向事件详情、售后摘要和工单台账发送 40 次授权请求，每次最多 4 个并发。HTTP p95 分别为 49.2、46.0、51.6 ms。这是小样本本地基线。
- Worker 停止后写入 4 条面向市民的样本通知与 1 条面向其他角色的对照。重启后持原游标续取，1.81 秒内收到 4 条，重复与越权均为 0。
- 99 道合成题进行两次零付费离线流式回放，均无执行异常。两轮首段 p95 为 68 与 66 ms，完整响应 p95 为 69 与 66 ms。逐主张忠实度仍以人工标注为准。
- 中文 OCR 对照使用两页合成 PDF。文本层只提取到第 1 页 62 个字符，第 2 页正确进入待复核。离线 Tesseract 简体中文模型识别了第 2 页的两行合成材料，经接口补录后核对原始 PDF 内容。此样本用于验证流程。
