import { useEffect, useState } from 'react'
import {
  App,
  Alert,
  Button,
  Card,
  Checkbox,
  DatePicker,
  Descriptions,
  Drawer,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Statistic,
  Table,
  Tag,
  Typography,
} from 'antd'
import { PlusOutlined } from '@ant-design/icons'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import dayjs, { type Dayjs } from 'dayjs'
import { useAuth } from '../auth/AuthContext'
import { listCategories, listDepartments, listDepartmentStaff } from '../api/admin'
import { formatApiErrorMessage } from '../api/client'
import {
  createInitiative,
  getInitiative,
  getInitiativeIncidents,
  initiativeAction,
  listInitiatives,
  type Initiative,
  type InitiativeStats,
  type InitiativeWindow,
} from '../api/initiatives'
import { ErrorState } from '../components/ErrorState'
import { PageHeader } from '../components/PageHeader'
import { WorkspaceTableRegion } from '../components/WorkspaceTableRegion'
type CreateValues = {
  title: string
  location: string
  category_id: number
  department_id: number
  owner_user_id: number
  baseline_start: Dayjs
  baseline_end: Dayjs
  review_due_at: Dayjs
}
type Action = 'link' | 'start' | 'implement' | 'review'
type ActionValues = {
  remark: string
  incident_id?: string
  measures?: string
  conclusion?: string
  continue_work?: boolean
}
const statusLabels: Record<Initiative['status'], string> = {
  draft: '草稿',
  active: '进行中',
  awaiting_review: '待复查',
  closed: '已结项',
}
const actionLabels: Record<Action, string> = {
  link: '纳入事件',
  start: '开始专项',
  implement: '登记措施',
  review: '保存复查',
}
const date = (value?: string | null) => (value ? dayjs(value).format('YYYY-MM-DD HH:mm') : '—')
function Stats({ title, stats }: { title: string; stats?: InitiativeStats | null }) {
  return (
    <Card size="small" title={title} style={{ flex: 1, minWidth: 'min(100%, 260px)' }}>
      {stats ? (
        <>
          <Typography.Text type="secondary">
            {date(stats.start)} 至 {date(stats.end)}（结束时间不含）
          </Typography.Text>
          <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', marginTop: 12 }}>
            <Statistic title="申报量" value={stats.reports} />
            <Statistic title="独立事件" value={stats.incidents} />
            <Statistic title="复发事件" value={stats.recurrences} />
          </div>
        </>
      ) : (
        <Typography.Text type="secondary">措施实施后开始观察</Typography.Text>
      )}
    </Card>
  )
}
export function InitiativesPage() {
  const { user } = useAuth()
  const admin = user?.role === 'admin'
  const qc = useQueryClient()
  const { message } = App.useApp()
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<string>()
  const [window, setWindow] = useState<InitiativeWindow>('baseline')
  const [incidentPage, setIncidentPage] = useState(1)
  const [roundNumber, setRoundNumber] = useState<number>()
  const [now, setNow] = useState(() => Date.now())
  const [creating, setCreating] = useState(false)
  const [action, setAction] = useState<Action>()
  const [apiError, setApiError] = useState('')
  const [createForm] = Form.useForm<CreateValues>()
  const [actionForm] = Form.useForm<ActionValues>()
  const departmentId = Form.useWatch('department_id', createForm)
  const list = useQuery({
    queryKey: ['initiatives', page],
    queryFn: () => listInitiatives(page),
    enabled: !!user && (admin || user.role === 'department_staff'),
  })
  const detail = useQuery({
    queryKey: ['initiative', selected],
    queryFn: () => getInitiative(selected!),
    enabled: !!selected,
  })
  const legacyWindowUnavailable = !!detail.data?.legacy_history && detail.data.status === 'closed' &&
    !detail.data.rounds?.length && window !== 'linked'
  const incidents = useQuery({
    queryKey: ['initiative-incidents', selected, window, incidentPage, roundNumber],
    queryFn: () => getInitiativeIncidents(selected!, window, incidentPage, roundNumber),
    enabled: !!selected && !!detail.data && !legacyWindowUnavailable && (window !== 'follow_up' || !!detail.data.implemented_at || !!roundNumber),
  })
  const categories = useQuery({ queryKey: ['categories'], queryFn: listCategories, enabled: creating })
  const departments = useQuery({ queryKey: ['departments'], queryFn: listDepartments, enabled: creating })
  const staff = useQuery({
    queryKey: ['department-staff', departmentId],
    queryFn: () => listDepartmentStaff(departmentId!),
    enabled: creating && !!departmentId,
  })
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['initiatives'] })
    void qc.invalidateQueries({ queryKey: ['initiative', selected] })
    void qc.invalidateQueries({ queryKey: ['initiative-incidents', selected] })
  }
  const create = useMutation({
    mutationFn: (v: CreateValues) =>
      createInitiative({
        ...v,
        baseline_start: v.baseline_start.toISOString(),
        baseline_end: v.baseline_end.toISOString(),
        review_due_at: v.review_due_at.toISOString(),
      }),
    onSuccess: () => {
      message.success('专项已创建')
      setCreating(false)
      createForm.resetFields()
      refresh()
    },
    onError: (e) => setApiError(formatApiErrorMessage(e, '创建失败')),
  })
  const mutate = useMutation({
    mutationFn: (v: ActionValues) =>
      initiativeAction(selected!, action!, { ...v, version: detail.data!.version }),
    onSuccess: () => {
      message.success('操作已保存')
      setAction(undefined)
      actionForm.resetFields()
      refresh()
    },
    onError: (e) => {
      setApiError(formatApiErrorMessage(e, '操作失败'))
      refresh()
    },
  })
  useEffect(() => {
    if (detail.data?.status !== 'awaiting_review') return
    const delay = dayjs(detail.data.review_due_at).valueOf() - Date.now()
    if (delay <= 0) {
      if (now < dayjs(detail.data.review_due_at).valueOf()) setNow(Date.now())
      return
    }
    const timer = globalThis.setTimeout(() => setNow(Date.now()), Math.min(delay + 50, 2147483647))
    return () => globalThis.clearTimeout(timer)
  }, [detail.data?.status, detail.data?.review_due_at, now])
  if (!user || (!admin && user.role !== 'department_staff'))
    return <Alert type="warning" showIcon title="无权查看治理专项" />
  if (list.isError) return <ErrorState error={list.error} retry={() => list.refetch()} />
  const openAction = (next: Action) => {
    actionForm.resetFields()
    setApiError('')
    setAction(next)
  }
  const row = detail.data
  return (
    <>
      <PageHeader
        title="治理专项"
        description="围绕同一地点和分类持续治理，比较实施前后的事件、申报与复发情况。"
        extra={
          admin && (
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => {
                createForm.resetFields()
                setApiError('')
                setCreating(true)
              }}
            >
              新建立项
            </Button>
          )
        }
      />
      <Card className="surface" styles={{ body: { padding: 0 } }}>
        <WorkspaceTableRegion label="治理专项列表">
          <Table
            rowKey="id"
            loading={list.isLoading}
            dataSource={list.data?.items}
            scroll={{ x: 800 }}
            pagination={{
              current: page,
              pageSize: 20,
              total: list.data?.total,
              onChange: setPage,
              showSizeChanger: false,
            }}
            columns={[
              {
                title: '专项名称',
                dataIndex: 'title',
                render: (v: string, r: Initiative) => (
                  <Button
                    type="link"
                    onClick={() => {
                      setSelected(r.id)
                      setRoundNumber(undefined)
                      setWindow('baseline')
                      setIncidentPage(1)
                    }}
                  >
                    {v}
                  </Button>
                ),
              },
              { title: '地点', dataIndex: 'place_key' },
              {
                title: '状态',
                dataIndex: 'status',
                render: (v: Initiative['status']) => (
                  <Tag color={v === 'closed' ? 'default' : 'blue'}>{statusLabels[v] || v}</Tag>
                ),
              },
              { title: '复查时间', dataIndex: 'review_due_at', render: date },
              {
                title: '操作',
                render: (_, r) => (
                  <Button
                    type="link"
                    onClick={() => {
                      setSelected(r.id)
                      setRoundNumber(undefined)
                      setWindow('baseline')
                      setIncidentPage(1)
                    }}
                  >
                    查看详情
                  </Button>
                ),
              },
            ]}
          />
        </WorkspaceTableRegion>
      </Card>
      <Drawer
        title={row?.title || '治理专项详情'}
        open={!!selected}
        onClose={() => { setSelected(undefined); setRoundNumber(undefined); setWindow('baseline'); setIncidentPage(1) }}
        size="large"
        loading={detail.isLoading}
        extra={
          row && (
            <Space wrap>
              {admin && row.status === 'draft' && (
                <Button onClick={() => openAction('start')}>开始专项</Button>
              )}
              {admin && row.status !== 'closed' && (
                <Button onClick={() => openAction('link')}>纳入事件</Button>
              )}
              {row.status === 'active' && (admin || user.id === row.owner_user_id) && (
                <Button type="primary" onClick={() => openAction('implement')}>
                  登记措施
                </Button>
              )}
              {admin && row.status === 'awaiting_review' && (
                <Button
                  type="primary"
                  disabled={dayjs(row.review_due_at).valueOf() > now}
                  onClick={() => openAction('review')}
                >
                  保存复查
                </Button>
              )}
            </Space>
          )
        }
      >
        {detail.isError && <ErrorState error={detail.error} retry={() => detail.refetch()} />}
        {row && (
          <Space direction="vertical" size="large" style={{ width: '100%', overflowWrap: 'anywhere' }}>
            {row.status === 'closed' && row.review_snapshot && (
              <Alert
                type="success"
                showIcon
                title={`复查快照 · ${date(row.review_snapshot.observed_at)}`}
                description="以下统计为复查时保存的快照。"
              />
            )}
            {row.status === 'awaiting_review' && (
              <Alert
                type="info"
                showIcon
                title={`完整观察窗口结束后可复查，当前复查时间：${date(row.review_due_at)}`}
              />
            )}
            <Descriptions
              bordered
              size="small"
              column={{ xs: 1, sm: 2 }}
              items={[
                { key: 'status', label: '状态', children: statusLabels[row.status] },
                { key: 'place', label: '地点', children: row.place_key },
                { key: 'category', label: '分类编号', children: row.category_id },
                { key: 'department', label: '责任部门编号', children: row.department_id },
                { key: 'owner', label: '责任人编号', children: row.owner_user_id },
                { key: 'implemented', label: '措施实施时间', children: date(row.implemented_at) },
                { key: 'measures', label: '治理措施', children: row.measures || '—', span: 2 },
                { key: 'conclusion', label: '复查结论', children: row.conclusion || '—', span: 2 },
              ]}
            />
            <Typography.Text type="secondary">
              {row.aggregate_policy === 'all_matching_incidents' ? '统计范围：同地点、同分类的全部事件。' : '统计范围：本部门当前有权查看的事件。'}
            </Typography.Text>
            {row.legacy_history && <Alert type="info" showIcon title="历史记录" description={
              <Space direction="vertical">
                <span>旧复查未保存轮次和事件成员，不能还原历史明细。</span>
                {row.legacy_review?.conclusion && <span>历史结论：{row.legacy_review.conclusion}</span>}
                {row.legacy_review?.snapshot && <span>历史复查：{date(row.legacy_review.snapshot.observed_at)}，基线事件 {row.legacy_review.snapshot.baseline.incidents}，实施后事件 {row.legacy_review.snapshot.follow_up.incidents}</span>}
              </Space>
            } />}
            {!!row.rounds?.length && (
              <Card size="small" title="治理轮次">
                <Space direction="vertical" style={{ width: '100%' }}>
                  <Select aria-label="选择治理轮次" virtual={false} value={roundNumber ?? 0} style={{ width: '100%' }}
                    onChange={(value: number) => { setRoundNumber(value || undefined); setIncidentPage(1); setWindow('baseline') }}
                    options={[{ value: 0, label: '当前状态' }, ...row.rounds.map((item) => ({ value: item.number, label: `第 ${item.number} 轮 · ${date(item.implemented_at)}` }))]} />
                  {roundNumber && row.rounds.filter((item) => item.number === roundNumber).map((item) => (
                    <div key={item.number}>
                      <p>措施：{item.measures}</p>
                      <p>结论：{item.conclusion || '尚未复查'}</p>
                      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                        <Stats title="基线窗口" stats={item.baseline} />
                        <Stats title="实施后观察窗口" stats={item.follow_up} />
                      </div>
                    </div>
                  ))}
                </Space>
              </Card>
            )}
            {!roundNumber && <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
              <Stats title="基线窗口" stats={row.baseline} />
              <Stats title="实施后观察窗口" stats={row.follow_up} />
            </div>}
            <Card
              size="small"
              title="事件明细"
              extra={
                <Select
                  aria-label="事件明细范围"
                  value={window}
                  style={{ width: 150 }}
                  onChange={(v: InitiativeWindow) => {
                    setWindow(v)
                    setIncidentPage(1)
                  }}
                  options={[
                    { value: 'baseline', label: '基线窗口' },
                    { value: 'follow_up', label: '实施后窗口', disabled: !row.implemented_at && !roundNumber },
                    { value: 'linked', label: row.legacy_history && row.status === 'closed' && !row.rounds?.length ? '当前人工纳入' : '人工纳入' },
                  ]}
                />
              }
            >
              {legacyWindowUnavailable ? (
                <Alert type="info" showIcon title="历史明细不可还原" description="旧复查未保存事件成员；可选择当前人工纳入查看现在的关联。" />
              ) : incidents.isError ? (
                <ErrorState error={incidents.error} retry={() => incidents.refetch()} />
              ) : (
                <Table
                  scroll={{ x: 640 }}
                  size="small"
                  rowKey="id"
                  loading={incidents.isLoading}
                  dataSource={incidents.data?.items}
                  pagination={{
                    current: incidentPage,
                    pageSize: 10,
                    total: incidents.data?.total,
                    onChange: setIncidentPage,
                    showSizeChanger: false,
                  }}
                  columns={[
                    {
                      title: '事件',
                      dataIndex: 'title',
                      render: (v: string, r: { id: string }) =>
                        admin ? <a href={'/admin/incidents/' + encodeURIComponent(r.id)}>{v}</a> : v,
                    },
                    {
                      title: '事件编号',
                      dataIndex: 'id',
                      render: (v: string) => <Typography.Text copyable>{v}</Typography.Text>,
                    },
                    { title: '发生时间', dataIndex: 'occurred_at', render: date },
                    {
                      title: '复发',
                      dataIndex: 'recurrence_of_id',
                      render: (_: string | null, r: { id: string; is_recurrence?: boolean; recurrence_of_id?: string | null }) => (r.is_recurrence || r.recurrence_of_id ? '是' : '否'),
                    },
                  ]}
                />
              )}
            </Card>
          </Space>
        )}
      </Drawer>
      <Modal
        title="新建立项"
        open={creating}
        onCancel={() => setCreating(false)}
        onOk={() => createForm.submit()}
        confirmLoading={create.isPending}
        destroyOnHidden
      >
        {apiError && <Alert type="error" role="alert" title={apiError} showIcon />}
        <Form
          form={createForm}
          layout="vertical"
          scrollToFirstError={{ focus: true }}
          onFinish={(v) => {
            setApiError('')
            create.mutate(v)
          }}
        >
          <Form.Item name="title" label="专项名称" rules={[{ required: true, min: 2, max: 200 }]}>
            <Input />
          </Form.Item>
          <Form.Item name="location" label="地点" rules={[{ required: true, min: 2, max: 500 }]}>
            <Input />
          </Form.Item>
          <Form.Item name="category_id" label="分类" rules={[{ required: true }]}>
            <Select
              showSearch
              optionFilterProp="label"
              options={categories.data
                ?.filter((c) => c.is_active)
                .map((c) => ({ value: c.id, label: c.name }))}
            />
          </Form.Item>
          <Form.Item name="department_id" label="责任部门" rules={[{ required: true }]}>
            <Select
              options={departments.data
                ?.filter((d) => d.is_active)
                .map((d) => ({ value: d.id, label: d.name }))}
              onChange={() => createForm.setFieldValue('owner_user_id', undefined)}
            />
          </Form.Item>
          <Form.Item name="owner_user_id" label="责任人" rules={[{ required: true }]}>
            <Select
              disabled={!departmentId}
              loading={staff.isLoading}
              options={staff.data
                ?.filter((u) => u.is_active)
                .map((u) => ({ value: u.id, label: u.display_name }))}
            />
          </Form.Item>
          <Form.Item name="baseline_start" label="基线开始时间" rules={[{ required: true }]}>
            <DatePicker showTime style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="baseline_end" label="基线结束时间" rules={[{ required: true }]}>
            <DatePicker showTime style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="review_due_at" label="计划复查时间" rules={[{ required: true }]}>
            <DatePicker showTime style={{ width: '100%' }} />
          </Form.Item>
          <Typography.Text type="secondary">
            基线须已结束，跨度不超过 365 天；实际复查时间至少覆盖与基线等长的实施后窗口。
          </Typography.Text>
        </Form>
      </Modal>
      <Modal
        title={action ? actionLabels[action] : ''}
        open={!!action}
        onCancel={() => setAction(undefined)}
        onOk={() => actionForm.submit()}
        confirmLoading={mutate.isPending}
        destroyOnHidden
      >
        {apiError && <Alert type="error" role="alert" title={apiError} showIcon />}
        <Form
          form={actionForm}
          layout="vertical"
          scrollToFirstError={{ focus: true }}
          onFinish={(v) => {
            setApiError('')
            mutate.mutate(v)
          }}
        >
          {action === 'link' && (
            <Form.Item name="incident_id" label="事件编号" rules={[{ required: true }]}>
              <Input />
            </Form.Item>
          )}
          {action === 'implement' && (
            <Form.Item
              name="measures"
              label="治理措施"
              rules={[{ required: true, min: 2, max: 2000, whitespace: true }]}
            >
              <Input.TextArea rows={4} />
            </Form.Item>
          )}
          {action === 'review' && (
            <>
              <Form.Item
                name="conclusion"
                label="复查结论"
                rules={[{ required: true, min: 2, max: 2000, whitespace: true }]}
              >
                <Input.TextArea rows={4} />
              </Form.Item>
              <Form.Item name="continue_work" valuePropName="checked">
                <Checkbox>继续治理（返回进行中）</Checkbox>
              </Form.Item>
            </>
          )}
          <Form.Item
            name="remark"
            label="操作说明"
            rules={[{ required: true, min: 2, max: 2000, whitespace: true }]}
          >
            <Input.TextArea rows={3} />
          </Form.Item>
        </Form>
      </Modal>
    </>
  )
}
