# 20 题政策来源与人工核对包

本包复用 `golden.json` 的现有题目，依据 `app/seed.py` 中 `KB_DOCUMENTS` 的合成演示文档，不代表真实政策。三份来源均为 Markdown，没有页码；以下定位为明确条款。运行前应核实隔离库中已发布文档与种子内容一致。时效或内容变化后应重新核对。

| 题目 ID | 核对问题 | 来源及定位 | 人工核对要点 |
|---|---|---|---|
| lighting-1 | 主干路修复时限 | 城市道路照明管理办法，第五条（一） | 48 小时内；原文未明确修复时限的起算点 |
| lighting-2 | 次干路修复时限 | 同上，第五条（二） | 72 小时内 |
| lighting-3 | 支路修复时限 | 同上，第五条（三） | 5 个工作日内 |
| lighting-4 | 现场勘查时限 | 同上，第五条首段 | 接报或发现故障后 24 小时内 |
| lighting-5 | 小区内部照明维护责任 | 同上，第四条 | 物业服务企业负责 |
| lighting-6 | 报修热线 | 同上，第七条（一） | 12345；原文还列有其他报修渠道 |
| lighting-7 | 办理反馈时限 | 同上，第八条 | 接到报修后 2 个工作日内反馈 |
| lighting-8 | 不能按期修复如何处理 | 同上，第六条、第八条 | 客观原因须报告、公告，并向报修人说明原因及预计时间 |
| transport-1 | 行李重量 | 城市公共交通乘车守则，第四条（一） | 不超过 20 公斤 |
| transport-2 | 行李体积 | 同上，第四条（一） | 不超过 0.125 立方米 |
| transport-3 | 行李长度 | 同上，第四条（二） | 不超过 1.8 米 |
| transport-4 | 每人行李件数 | 同上，第四条（三） | 不超过 2 件 |
| transport-5 | 公交投诉答复时限 | 同上，第五条 | 交通运输主管部门 5 个工作日内答复 |
| transport-6 | 导盲犬能否乘车 | 同上，第三条（六） | 携犬限制中导盲犬除外 |
| property-1 | 物业费最长预收期限 | 物业服务收费管理办法，第六条 | 按月收取，预收不超过 6 个月 |
| property-3 | 物业收费是否公示 | 同上，第五条 | 显著位置公示服务内容、标准和收费标准 |
| property-4 | 收费投诉答复时限 | 同上，第九条 | 住建主管部门 7 个工作日内答复，可按需调解 |
| property-5 | 普通住宅前期物业定价 | 同上，第四条（一） | 政府指导价，注意普通住宅及前期条件 |
| property-6 | 业主大会成立后定价 | 同上，第四条（二） | 市场调节价 |
| property-7 | 未按合同提供服务的权利 | 同上，第八条 | 可依法拒付相应部分，不能扩大为全部拒付 |

来源键分别为 `kb_policy_lighting`、`kb_policy_transport`、`kb_policy_housing_fee`；各文档原文位于上述 `KB_DOCUMENTS` 元组的 `raw_content`。答案应结合完整条款，尤其核对条件、起算点、时限单位与例外，不能仅凭关键词命中认定正确。

## 离线运行与人工复核

仅使用已迁移、已种入演示知识库的隔离 PostgreSQL；以下从 `backend` 目录执行。脚本会加载 golden 案例并写入评测记录，不要指向主演示库。`--offline` 不调用远程模型或向量服务。运行输出及人工标注放在任务临时目录。

```powershell
$resultDir = New-Item -ItemType Directory -Force -Path 'D:\Temp\Codex\CivicEcho-Policy-Review'
python -m scripts.rag_evaluate --offline --corpus golden --case-ids "lighting-1,lighting-2,lighting-3,lighting-4,lighting-5,lighting-6,lighting-7,lighting-8,transport-1,transport-2,transport-3,transport-4,transport-5,transport-6,property-1,property-3,property-4,property-5,property-6,property-7" --output (Join-Path $resultDir.FullName 'policy-review-output.json')
```

对报告中每个角色的每题，人工记录审核人、日期、案例 ID、角色、答案、`answer_sha256`、引用来源与条款、每一可核实主张、是否被来源支持、遗漏条件或例外及备注。未审核项保持空白；无可评主张时不填忠实度分数。检索命中和事实关键词只是自动信号，不代替人工判断。

`--faithfulness-labels` 接受 JSON 数组，每条结构为 `{"case_id":"题目ID","answer_sha256":"报告中的64位哈希","claims":[{"text":"审核的主张","supported":true}]}`；此结构是字段示例，不是已完成的标注。每题 ID 只能有一条标注，空主张、重复、错误或过期哈希不会计分。此 20 题均为市民角色；CLI 会按案例配置的角色重新生成答案后应用标签，以案例 ID 而非角色区分标注。复跑答案变化会使标签失效，需核对输出中的有效和过期计数并重新审核。不要捏造人工分数。
