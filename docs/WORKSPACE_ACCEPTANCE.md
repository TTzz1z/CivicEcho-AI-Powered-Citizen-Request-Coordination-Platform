# CivicEcho v2 四端界面验收

运营总览截图于 2026-12-02 从隔离演示栈采集，当时有 20 张工单和 1 项已结项专项。其余角色的截图沿用 2026-11-26 的 18 条演示数据。桌面主视口为 1440 CSS px，窄屏为 390 CSS px，设备像素比为 2。

| 角色 | v2 验收内容 | 截图 |
| --- | --- | --- |
| 市民 | 流式政策引用、可编辑草稿、工单生命周期、分栏通知中心、回访申诉进度与打印 | [政策咨询](images/workspace/citizen-chat-1440.png) · [桌面草稿](images/workspace/citizen-intake-1440.png) · [移动草稿](images/workspace/citizen-draft-390.png) · [生命周期](images/workspace/citizen-lifecycle-1440.png) · [通知中心](images/workspace/citizen-notifications-1440.png) · [回访申诉](images/workspace/citizen-aftercare-1440.png) |
| 坐席 | 待受理与已受理队列、分诊建议、人工审核、批量派发与工单 CSV | [桌面分诊](images/workspace/agent-triage-1440.png) · [移动分诊](images/workspace/agent-triage-390.png) · [批量派发](images/workspace/agent-batch-1440.png) |
| 部门 | 办理队列、协同结果、公文打印和真实 PDF 预览 | [桌面队列](images/workspace/department-queue-1440.png) · [移动队列](images/workspace/department-queue-390.png) · [办理结果](images/workspace/department-result-1440.png) · [PDF](images/workspace/department-pdf-1440.png) · [打印](images/workspace/ticket-print-960.png) |
| 管理 | 全平台专项治理、到期复查、14 天登记趋势、SLA、审计台账和 CSV 导出 | [桌面看板](images/workspace/admin-dashboard-1440.png) · [移动看板](images/workspace/admin-dashboard-390.png) · [审计](images/workspace/admin-audit-1440.png) |

浏览器套件另外用合成长标题、长文号和长文件名验证 390px、320px 视口。宽表在区域内部滚动，工单详情与浮层按可用宽度断行。坐席选单、通知抽屉、打印媒体和生产隐藏演示入口均有专项断言。 [浏览器测试及执行记录](TEST_READY.md)

样式规则、状态标签和焦点交互见 [设计系统](../DESIGN_SYSTEM.md)。
