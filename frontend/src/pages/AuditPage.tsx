import { App, Button, Card, Descriptions, Drawer, Input, Space, Table, Tag } from 'antd'
import { DownloadOutlined } from '@ant-design/icons'
import { useQuery } from '@tanstack/react-query'
import dayjs from 'dayjs'
import { useState } from 'react'
import { Link, useInRouterContext } from 'react-router-dom'
import { exportAuditLogsCsv, getAuditLogs } from '../api/admin'
import { formatApiErrorMessage } from '../api/client'
import { ErrorState } from '../components/ErrorState'
import { PageHeader } from '../components/PageHeader'
import { WorkspaceTableRegion } from '../components/WorkspaceTableRegion'
import type { AuditLog } from '../types'
import { shouldIgnoreRowClick } from '../utils/tableRowClick'

const AUDIT_ACTION_LABELS: Record<string, string> = {
  login: '登录系统',
  logout: '退出登录',
  oidc_login: '统一认证登录',
  change_password: '修改密码',
  register: '市民注册',
  'auth.register': '市民注册',
  bootstrap_admin: '初始化管理员',
  create_user: '创建用户',
  update_user: '更新用户',
  create_department: '创建部门',
  update_department: '更新部门',
  create_category: '创建诉求分类',
  update_category: '更新诉求分类',
  create_ticket: '提交工单',
  accept_ticket: '受理工单',
  reject_ticket: '不予受理',
  assign_ticket: '派发工单',
  batch_assign_tickets: '批量派发工单',
  'tickets.batch_assign': '批量派发工单',
  start_ticket: '开始办理工单',
  process_ticket: '办理工单',
  resolve_ticket: '办结待确认',
  close_ticket: '办结归档',
  reopen_ticket: '重新打开工单',
  confirm_ticket_triage: '确认分诊归类',
  view_sensitive_ticket: '查看敏感工单',
  export_tickets: '导出工单数据',
  export_audit_logs: '导出审计日志',
  request_ticket_supplement: '要求补充材料',
  submit_ticket_supplement: '提交补充材料',
  submit_ticket_feedback: '提交满意度评价',
  update_ticket_contact: '修改联系方式',
  pause_ticket_sla: '暂停时限计时',
  resume_ticket_sla: '恢复时限计时',
  remind_ticket: '工单催办提醒',
  permission_denied: '越权访问拦截',
  seed_demo: '初始化演示数据',
  create_work_order: '创建协同子单',
  assign_work_order: '分派协同子单',
  start_work_order: '开始处理子单',
  return_work_order: '退回协同子单',
  transfer_work_order: '转派协同子单',
  submit_work_order_result: '提交子单结果',
  submit_for_review: '提交坐席复核',
  review_and_resolve: '复核通过并答复',
  return_to_department: '退回部门重办',
  open_assignment_dispute: '发起分派争议',
  resolve_assignment_dispute: '裁决分派争议',
  create_appeal: '提交市民申诉',
  review_appeal: '审核市民申诉',
  complete_appeal: '申诉重办完成',
  record_phone_follow_up: '记录电话回访',
  read_notification: '标记通知已读',
  notification_replay: '重新投递站内通知',
  read_all_notifications: '全部通知已读',
  upload_attachment: '上传工单附件',
  download_attachment: '下载工单附件',
  delete_attachment: '删除工单附件',
  delete_attachment_object: '清理附件存储',
  reject_infected_attachment: '拦截风险附件',
  attachment_scan_failed: '附件扫描异常',
  attachment_permission_denied: '附件访问被拒',
  generate_ai_suggestion: '生成 AI 分诊建议',
  review_ai_suggestion_adoption: '审核 AI 采纳决策',
  review_ai_suggestion_quality: '反馈 AI 建议质量',
  view_ai_hotspots: '查看热点问题聚类',
  ai_case_advice: '生成办件辅助建议',
  ai_advice_review: '审核 AI 办件建议',
  kb_ticket_advice: '检索政策办件建议',
  kb_doc_create: '创建知识库文档',
  kb_doc_new_version: '新建文档版本',
  kb_doc_update_metadata: '编辑文档元数据',
  kb_doc_submit_review: '提交文档审核',
  kb_doc_review: '审核知识库文档',
  kb_doc_direct_publish: '管理员直发文档',
  kb_doc_withdraw: '下线知识库文档',
  kb_doc_restore: '恢复发布知识库文档',
  kb_doc_expire: '标记文档失效',
  kb_doc_reindex: '重建文档索引',
  kb_index_started: '开始索引构建',
  kb_index_activated: '索引构建生效',
  kb_index_failed: '索引构建失败',
  kb_no_answer_resolve: '处理无答案问题',
  kb_eval_case_create: '新建评测用例',
  kb_eval_run: '运行 RAG 评测',
  sync_identity_directory: '同步身份目录',
  sync_external_ticket: '同步外部工单',
  send_sms_template: '发送模板短信',
}

const AUDIT_OUTCOME_META: Record<string, { label: string; color: string }> = {
  success: { label: '成功', color: 'success' },
  denied: { label: '拒绝', color: 'warning' },
  failed: { label: '失败', color: 'error' },
  failure: { label: '失败', color: 'error' },
}

const RESOURCE_TYPE_LABELS: Record<string, string> = {
  ticket: '工单',
  work_order: '协同子单',
  user: '用户',
  department: '部门',
  category: '诉求分类',
  attachment: '附件',
  appeal: '申诉',
  notification: '通知',
  kb_document: '知识文档',
  notification_outbox: '通知投递记录',
  kb_eval: '知识库评测',
  kb_eval_case: '评测用例',
  kb_no_answer: '无答案记录',
  ai_suggestion: 'AI 建议',
  ai_hotspot: '热点聚类',
  integration: '平台接入',
}

const ACTOR_TYPE_LABELS: Record<string, string> = {
  user: '用户',
  system: '系统',
  anonymous: '匿名访客',
  service: '服务账号',
}

function formatAuditAction(action: string) {
  return AUDIT_ACTION_LABELS[action] || action
}

function formatAuditOutcome(outcome: string) {
  return AUDIT_OUTCOME_META[outcome] || { label: outcome, color: 'default' }
}

function formatActor(row: AuditLog) {
  if (row.actor_name) return row.actor_name
  if (row.actor_user_id) return `用户 #${row.actor_user_id}`
  return ACTOR_TYPE_LABELS[row.actor_type] || row.actor_type
}

export function AuditPage() {
  const { message } = App.useApp()
  const inRouter = useInRouterContext()
  const [page, setPage] = useState(1)
  const [action, setAction] = useState('')
  const [searchValue, setSearchValue] = useState('')
  const [selected, setSelected] = useState<AuditLog>()
  const [exporting, setExporting] = useState(false)
  const query = useQuery({ queryKey: ['admin', 'audit', page, action], queryFn: () => getAuditLogs(page, 20, action) })
  const handleExport = async () => {
    if (exporting) return
    setExporting(true)
    try {
      await exportAuditLogsCsv({ action: action || undefined })
      message.success('审计日志 CSV 已开始下载')
    } catch (err) {
      message.error(formatApiErrorMessage(err, '审计日志导出失败，请稍后重试'))
    } finally {
      setExporting(false)
    }
  }
  const renderResource = (row: AuditLog) => {
    if (!row.resource_type) return '—'
    const typeLabel = RESOURCE_TYPE_LABELS[row.resource_type] || row.resource_type
    if (row.resource_type === 'ticket' && row.resource_id) {
      const target = `/admin/tickets/${encodeURIComponent(row.resource_id)}`
      return (
        <span className="kb-table-nowrap">
          <span>{typeLabel} / </span>
          {inRouter ? (
            <Link className="ticket-link workspace-reference" to={target}>{row.resource_id}</Link>
          ) : (
            <a className="ticket-link workspace-reference" href={target}>{row.resource_id}</a>
          )}
        </span>
      )
    }
    return `${typeLabel} / ${row.resource_id || '—'}`
  }
  if (query.isError) return <ErrorState error={query.error} retry={() => query.refetch()} />
  return <>
    <PageHeader
      title="审计日志"
      description="按操作名称检索审计记录，查看涉及资源、执行结果和请求编号。"
      extra={
        <Space wrap>
          <Input.Search
            className="audit-search"
            aria-label="按动作精确查询"
            allowClear
            placeholder="按动作精确查询（如 login / logout）"
            value={searchValue}
            onChange={e => {
              const next = e.target.value
              setSearchValue(next)
              if (!next.trim() && action) {
                setAction('')
                setPage(1)
              }
            }}
            onSearch={v => {
              setAction(v.trim())
              setPage(1)
            }}
          />
          {action && <Button onClick={() => { setSearchValue(''); setAction(''); setPage(1) }}>重置</Button>}
          <Button icon={<DownloadOutlined />} loading={exporting} disabled={exporting} onClick={() => void handleExport()}>导出 CSV</Button>
        </Space>
      }
    />
    <Card className="surface" styles={{ body: { padding: 0 } }}>
      <WorkspaceTableRegion label="审计记录">
        <Table
          size="small"
          rowKey="id"
          rowClassName="ce-row-clickable"
          loading={query.isLoading}
          dataSource={query.data?.items}
          locale={{ emptyText: '暂无匹配的审计记录' }}
          scroll={{ x: 640 }}
          onRow={(record) => ({
            onClick: (event) => {
              if (shouldIgnoreRowClick(event)) return
              setSelected(record)
            },
          })}
          columns={[
            { title: '时间', dataIndex: 'created_at', width: 168, render: v => <span className="kb-table-mono">{dayjs(v).format('YYYY-MM-DD HH:mm:ss')}</span> },
            {
              title: '动作',
              dataIndex: 'action',
              width: 196,
              ellipsis: true,
              render: (v: string) => {
                const label = formatAuditAction(v)
                return (
                  <span title={v}>
                    {label}
                    {label !== v && <span className="sr-only" aria-hidden="true">{v}</span>}
                  </span>
                )
              },
            },
            { title: '操作者', dataIndex: 'actor_user_id', responsive: ['md'], width: 112, render: (_, r) => formatActor(r) },
            { title: '资源', responsive: ['md'], ellipsis: true, render: (_, r) => renderResource(r) },
            {
              title: '结果',
              dataIndex: 'outcome',
              width: 84,
              render: (v: string) => {
                const meta = formatAuditOutcome(v)
                return <Tag color={meta.color} title={v}>{meta.label}</Tag>
              },
            },
            { title: '详情', width: 88, render: (_, row) => <Button type="link" size="small" aria-label={`查看记录 ${row.id}`} onClick={() => setSelected(row)}>查看记录</Button> },
          ]}
          pagination={{ current: page, pageSize: 20, total: query.data?.total, onChange: setPage, showTotal: t => `共 ${t} 条` }}
        />
      </WorkspaceTableRegion>
    </Card>
    <Drawer title="审计记录详情" open={!!selected} onClose={() => setSelected(undefined)} size="min(480px, 100vw)">
      {selected && <>
        <Descriptions size="small" column={1} bordered items={[
          {
            key: 'action',
            label: '动作',
            children: (
              <span>
                {formatAuditAction(selected.action)}
                {formatAuditAction(selected.action) !== selected.action && (
                  <span className="audit-action-code">{selected.action}</span>
                )}
              </span>
            ),
          },
          { key: 'actor', label: '操作者', children: selected.actor_user_id ? `${formatActor(selected)}（用户 #${selected.actor_user_id}）` : formatActor(selected) },
          { key: 'resource', label: '涉及资源', children: renderResource(selected) },
          {
            key: 'outcome',
            label: '执行结果',
            children: (
              <Tag color={formatAuditOutcome(selected.outcome).color} title={selected.outcome}>
                {formatAuditOutcome(selected.outcome).label}
              </Tag>
            ),
          },
          { key: 'request', label: '请求编号', children: <span className="workspace-reference">{selected.request_id || '—'}</span> },
          { key: 'time', label: '发生时间', children: dayjs(selected.created_at).format('YYYY-MM-DD HH:mm:ss') },
        ]} />
        <pre className="audit-detail" style={{ marginTop: 14 }}>{selected.details || '暂无附加详情'}</pre>
      </>}
    </Drawer>
  </>
}
