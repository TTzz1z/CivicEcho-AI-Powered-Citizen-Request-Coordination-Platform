import { useRef, useState } from 'react'
import {
  Alert,
  App,
  Button,
  Card,
  Descriptions,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Tag,
  Typography,
} from 'antd'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from 'react-router-dom'
import { listDepartments } from '../api/admin'
import {
  confirmIncident,
  dispatchIncident,
  getIncident,
  incidentKeys,
  incidentTaskAction,
  reopenIncident,
  type IncidentTask,
} from '../api/incidents'
import { ApiError } from '../api/client'
import { ticketKeys } from '../api/tickets'
import { useAuth } from '../auth/AuthContext'
import { ErrorState } from '../components/ErrorState'
import { WorkspaceLoading } from '../components/WorkspaceState'
import { PageHeader } from '../components/PageHeader'
import { incidentStatus } from './IncidentListPage'

type Mode = 'dispatch' | 'replace' | 'submit' | 'return' | 'confirm' | 'reopen'
type Values = {
  primary_department_id: number
  support_department_ids?: number[]
  instructions: string
  remark: string
  result_summary: string
  result_measures: string
  result_outcome: string
  public_content: string
  internal_note?: string
  public_facts: string
}
const titles: Record<Mode, string> = {
  dispatch: '派发事件',
  replace: '补派退回任务',
  submit: '提交共同处置',
  return: '退回任务',
  confirm: '签认共同结果',
  reopen: '重新开启事件',
}
const required = [
  { required: true, message: '请填写此项' },
  { min: 2, message: '至少输入 2 个字符' },
]
export function IncidentDetailPage() {
  const { incidentId = '' } = useParams()
  const { user } = useAuth()
  const qc = useQueryClient()
  const { message } = App.useApp()
  const [mode, setMode] = useState<Mode | null>(null)
  const [task, setTask] = useState<IncidentTask | null>(null)
  const [error, setError] = useState('')
  const [form] = Form.useForm<Values>()
  const retry = useRef<{ fingerprint: string; key: string } | null>(null)
  const query = useQuery({
    queryKey: incidentKeys.detail(incidentId),
    queryFn: () => getIncident(incidentId),
  })
  const coordinator = user?.role === 'agent' || user?.role === 'admin'
  const departments = useQuery({ queryKey: ['departments'], queryFn: listDepartments, enabled: coordinator })
  const mutation = useMutation({
    mutationFn: async (v: Values) => {
      const incident = query.data!
      if (mode === 'dispatch' || mode === 'replace') {
        const body = {
          version: incident.version,
          primary_department_id: v.primary_department_id,
          support_department_ids: mode === 'replace' ? [] : v.support_department_ids || [],
          instructions: v.instructions,
          replace_task_id: mode === 'replace' ? task?.id : undefined,
        }
        const fingerprint = JSON.stringify(body)
        if (retry.current?.fingerprint !== fingerprint)
          retry.current = { fingerprint, key: crypto.randomUUID() }
        return dispatchIncident(incidentId, { ...body, idempotency_key: retry.current.key })
      }
      if (mode === 'submit' || mode === 'return')
        return incidentTaskAction(incidentId, task!.id, mode, {
          version: task!.version,
          remark: v.remark,
          result_summary: v.result_summary,
          result_measures: v.result_measures,
          result_outcome: v.result_outcome,
          public_content: v.public_content,
          internal_note: v.internal_note,
        })
      if (mode === 'confirm')
        return confirmIncident(incidentId, {
          version: incident.version,
          remark: v.remark,
          public_facts: v.public_facts,
        })
      return reopenIncident(incidentId, { version: incident.version, remark: v.remark })
    },
    onSuccess: () => {
      message.success('操作已完成')
      setMode(null)
      void qc.invalidateQueries({ queryKey: incidentKeys.all })
      void qc.invalidateQueries({ queryKey: ticketKeys.all })
    },
    onError: (e) => {
      setError(e instanceof Error ? e.message : '操作失败')
      if (e instanceof ApiError && e.status === 409) void qc.invalidateQueries({ queryKey: incidentKeys.all })
    },
  })
  if (query.isLoading) return <WorkspaceLoading label="正在加载公共事件" />
  if (query.isError || !query.data) return <ErrorState error={query.error} retry={() => query.refetch()} />
  const data = query.data
  const base = user?.role === 'department_staff' ? '/department' : `/${user?.role}`
  const open = (next: Mode, selected?: IncidentTask) => {
    retry.current = null
    setError('')
    setTask(selected || null)
    form.resetFields()
    if (next === 'submit') form.setFieldsValue({ result_outcome: 'resolved' })
    if (next === 'confirm')
      form.setFieldsValue({
        public_facts:
          data.tasks.find((t) => t.type === 'primary' && t.status === 'submitted')?.public_content || '',
      })
    setMode(next)
  }
  const deptOptions =
    departments.data?.filter((d) => d.is_active).map((d) => ({ value: d.id, label: d.name })) || []
  return (
    <>
      <PageHeader
        eyebrow="共同处置"
        title={data.title}
        description={`${data.location} · 第 ${data.round_number} 轮`}
        extra={
          <Space>
            <Link to={`${base}/incidents`}>返回公共事件</Link>
            <Tag>{incidentStatus[data.status]}</Tag>
          </Space>
        }
      />
      <Card
        title="事件信息"
        className="surface detail-card"
        extra={
          <Space wrap>
            {coordinator && data.status === 'awaiting_dispatch' && (
              <Button type="primary" onClick={() => open('dispatch')}>
                派发事件
              </Button>
            )}
            {coordinator && data.status === 'awaiting_review' && (
              <Button type="primary" onClick={() => open('confirm')}>
                签认共同结果
              </Button>
            )}
            {coordinator && data.status === 'resolved' && (
              <Button onClick={() => open('reopen')}>重新开启事件</Button>
            )}
          </Space>
        }
      >
        <Descriptions
          column={{ xs: 1, sm: 2 }}
          items={[
            { key: 'id', label: '事件 ID', children: <Typography.Text copyable>{data.id}</Typography.Text> },
            { key: 'location', label: '地点', children: data.location },
            { key: 'time', label: '发生时间', children: new Date(data.occurred_at).toLocaleString() },
            { key: 'round', label: '当前轮次', children: data.round_number },
            { key: 'recurrence', label: '复发来源', children: data.recurrence_of_id || '无' },
          ]}
        />
        {data.result && (
          <Alert
            showIcon
            type="success"
            title={`已签认共同事实 · 版本 ${data.result.version}`}
            description={data.result.public_facts}
          />
        )}
      </Card>
      <Card title="共同处置任务" className="surface detail-card incident-task-list" style={{ marginTop: 20 }}>
        {data.tasks.length === 0 ? (
          <Typography.Text type="secondary">暂无任务</Typography.Text>
        ) : (
          data.tasks.map((t) => (
            <Card
              key={t.id}
              size="small"
              className="incident-task-card"
              style={{ marginBottom: 12 }}
              title={`${t.type === 'primary' ? '主办' : '协办'} · ${departments.data?.find((d) => d.id === t.department_id)?.name || (t.type === 'primary' ? '主办部门' : '协办部门')}`}
              extra={
                <Space wrap>
                  <Tag>
                    {(
                      {
                        pending: '待办理',
                        processing: '办理中',
                        submitted: '已提交',
                        returned: '已退回',
                        transferred: '已补派',
                        cancelled: '已取消',
                      } as Record<string, string>
                    )[t.status] || t.status}
                  </Tag>
                  {(user?.role === 'admin' ||
                    (user?.role === 'department_staff' &&
                      user.department_id === t.department_id &&
                      (t.assignee_user_id == null || t.assignee_user_id === user.id))) &&
                    data.status === 'processing' &&
                    ['pending', 'processing'].includes(t.status) && (
                      <>
                        <Button onClick={() => open('return', t)}>退回任务</Button>
                        <Button type="primary" onClick={() => open('submit', t)}>
                          提交共同处置
                        </Button>
                      </>
                    )}
                  {coordinator && t.status === 'returned' && data.status === 'processing' && (
                    <Button onClick={() => open('replace', t)}>补派退回任务</Button>
                  )}
                </Space>
              }
            >
              <p>办理要求：{data.result && t.instructions === data.result.public_facts ? '与已签认事实相同' : t.instructions}</p>
              {t.result_summary && <p>结果摘要：{t.result_summary}</p>}
              {t.result_measures && <p>处理措施：{t.result_measures}</p>}
              {t.public_content && <p>可公开事实：{data.result && t.public_content === data.result.public_facts ? '与已签认事实相同' : t.public_content}</p>}
              {t.return_reason && <Alert type="warning" title="退回原因" description={t.return_reason} />}
            </Card>
          ))
        )}
      </Card>
      {coordinator && (
        <Card title="关联工单" className="surface detail-card" style={{ marginTop: 20 }}>
          {data.ticket_ids?.length
            ? data.ticket_ids.map((id) => (
                <p key={id}>
                  <Link to={`${base}/tickets/${id}`}>{id}</Link>
                </p>
              ))
            : '暂无关联工单。请在工单详情核对候选并关联。'}
        </Card>
      )}
      {coordinator && !!data.result_history?.length && (
        <Card title="历史共同结果" className="surface detail-card" style={{ marginTop: 20 }}>
          {data.result_history.map((r) => (
            <p key={r.version}>
              第 {r.round} 轮 · 版本 {r.version}：{data.result && r.public_facts === data.result.public_facts && r.version !== data.result.version ? '与当前签认事实相同' : r.public_facts}
            </p>
          ))}
        </Card>
      )}
      <Modal
        title={mode ? titles[mode] : ''}
        open={!!mode}
        onCancel={() => setMode(null)}
        onOk={() => form.submit()}
        okText={mode ? titles[mode] : ''}
        cancelText="取消"
        confirmLoading={mutation.isPending}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          onFinish={(v) => mutation.mutate(v)}
          scrollToFirstError={{ focus: true }}
        >
          {error && <Alert role="alert" type="error" title={error} style={{ marginBottom: 16 }} />}
          {(mode === 'dispatch' || mode === 'replace') && (
            <>
              <Form.Item
                name="primary_department_id"
                label={mode === 'replace' ? '补派部门' : '主办部门'}
                rules={[{ required: true, message: '请选择部门' }]}
              >
                <Select virtual={false} options={deptOptions} />
              </Form.Item>
              {mode === 'dispatch' && (
                <Form.Item name="support_department_ids" label="协办部门">
                  <Select mode="multiple" virtual={false} options={deptOptions} />
                </Form.Item>
              )}
              <Form.Item name="instructions" label="办理要求" rules={required}>
                <Input.TextArea rows={3} maxLength={2000} />
              </Form.Item>
            </>
          )}
          {mode === 'submit' && (
            <>
              <Form.Item name="result_summary" label="结果摘要" rules={required}>
                <Input.TextArea rows={2} maxLength={500} />
              </Form.Item>
              <Form.Item name="result_measures" label="处理措施" rules={required}>
                <Input.TextArea rows={3} maxLength={5000} />
              </Form.Item>
              <Form.Item name="result_outcome" label="解决情况" rules={[{ required: true }]}>
                <Select
                  options={[
                    { value: 'resolved', label: '已解决' },
                    { value: 'partially_resolved', label: '部分解决' },
                    { value: 'unresolved', label: '暂未解决' },
                  ]}
                />
              </Form.Item>
              <Form.Item name="public_content" label="可公开共同事实" rules={required}>
                <Input.TextArea rows={3} maxLength={5000} />
              </Form.Item>
              <Form.Item name="internal_note" label="内部备注">
                <Input.TextArea rows={2} />
              </Form.Item>
            </>
          )}
          {mode === 'confirm' && (
            <>
              <Alert
                type="info"
                showIcon
                title="共同事实须与主办提交的公开内容一致。"
                style={{ marginBottom: 16 }}
              />
              <Form.Item name="public_facts" label="签认共同事实" rules={required}>
                <Input.TextArea rows={4} maxLength={5000} />
              </Form.Item>
            </>
          )}
          {mode !== 'dispatch' && mode !== 'replace' && (
            <Form.Item name="remark" label={mode === 'return' ? '退回原因' : '操作备注'} rules={required}>
              <Input.TextArea rows={3} maxLength={2000} />
            </Form.Item>
          )}
        </Form>
      </Modal>
    </>
  )
}
