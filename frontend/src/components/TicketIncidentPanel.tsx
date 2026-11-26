import { useRef, useState } from 'react'
import { Alert, App, Button, Card, DatePicker, Form, Input, Modal, Select, Space, Switch, Tag } from 'antd'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import dayjs, { type Dayjs } from 'dayjs'
import { Link } from 'react-router-dom'
import { aftercareKeys } from '../api/aftercare'
import { listCategories, listDepartments } from '../api/admin'
import {
  createIncident,
  getIncident,
  incidentCandidates,
  incidentKeys,
  linkIncident,
  prepareIncidentReply,
  type IncidentCandidate,
} from '../api/incidents'
import { ApiError } from '../api/client'
import { ticketKeys } from '../api/tickets'
import type { TicketDetail, User } from '../types'

type Mode = 'create' | 'link' | 'unlink' | 'prepare' | 'verify'
type Values = {
  title: string
  location: string
  category_id: number
  occurred_at: Dayjs
  recurrence_of_id?: string
  reason: string
  transfer_independent?: boolean
  verification_department_id: number
  verification_reason: string
}
const titles: Record<Mode, string> = {
  create: '创建事件',
  link: '关联工单',
  unlink: '解除关联',
  prepare: '准备逐单答复',
  verify: '发起个体差异核实',
}
const required = [
  { required: true, message: '请填写此项' },
  { min: 2, message: '至少输入 2 个字符' },
]
export function TicketIncidentPanel({ ticket, user }: { ticket: TicketDetail; user: User }) {
  const qc = useQueryClient()
  const { message } = App.useApp()
  const [mode, setMode] = useState<Mode | null>(null)
  const [candidate, setCandidate] = useState<IncidentCandidate | null>(null)
  const [error, setError] = useState('')
  const [form] = Form.useForm<Values>()
  const createRetry = useRef<{ fingerprint: string; key: string } | null>(null)
  const [manualId, setManualId] = useState('')
  const [lookupError, setLookupError] = useState('')
  const coordinator = ['agent', 'admin'].includes(user.role)
  const incident = ticket.incident
  const eligible = ['accepted', 'assigned', 'processing'].includes(ticket.status)
  const candidates = useQuery({
    queryKey: incidentKeys.candidates(ticket.ticket_id),
    queryFn: () => incidentCandidates(ticket.ticket_id),
    enabled: coordinator && eligible && !incident,
  })
  const departments = useQuery({
    queryKey: ['departments'],
    queryFn: listDepartments,
    enabled: coordinator && mode === 'verify',
  })
  const categories = useQuery({
    queryKey: ['categories'],
    queryFn: listCategories,
    enabled: coordinator && mode === 'create',
  })
  const lookup = useMutation({
    mutationFn: getIncident,
    onSuccess: (data) => {
      setLookupError('')
      setCandidate({ ...data, matches: [], advisory_only: true })
      setError('')
      form.resetFields()
      setMode('link')
    },
    onError: (e) => setLookupError(e instanceof Error ? e.message : '事件查询失败'),
  })
  const mutation = useMutation({
    mutationFn: async (v: Values) => {
      if (mode === 'create') {
        const body = {
          title: v.title,
          location: v.location,
          category_id: v.category_id,
          occurred_at: v.occurred_at.toISOString(),
          recurrence_of_id: v.recurrence_of_id || undefined,
        }
        const fingerprint = JSON.stringify(body)
        if (createRetry.current?.fingerprint !== fingerprint)
          createRetry.current = { fingerprint, key: crypto.randomUUID() }
        return createIncident({ ...body, idempotency_key: createRetry.current.key })
      }
      if (mode === 'link')
        return linkIncident(candidate!.id, {
          version: candidate!.version,
          ticket_version: ticket.version,
          ticket_id: ticket.ticket_id,
          reason: v.reason,
          transfer_independent: v.transfer_independent,
        })
      if (mode === 'unlink')
        return linkIncident(
          incident!.id!,
          {
            version: incident!.version!,
            ticket_version: ticket.version,
            ticket_id: ticket.ticket_id,
            reason: v.reason,
          },
          true,
        )
      return prepareIncidentReply(incident!.id!, ticket.ticket_id, {
        ticket_version: ticket.version,
        result_version: incident!.result_version!,
        verification_department_id: mode === 'verify' ? v.verification_department_id : undefined,
        verification_reason: mode === 'verify' ? v.verification_reason : undefined,
      })
    },
    onSuccess: (result) => {
      if (mode === 'create' && result && typeof result === 'object' && 'id' in result) {
        setCandidate({ ...result, matches: [], advisory_only: true } as unknown as IncidentCandidate)
        form.resetFields()
        setMode('link')
        message.success('事件已创建，请填写关联理由')
      } else {
        message.success('操作已完成')
        setMode(null)
      }
      void qc.invalidateQueries({ queryKey: ticketKeys.all })
      void qc.invalidateQueries({ queryKey: incidentKeys.all })
      void qc.invalidateQueries({ queryKey: aftercareKeys.all })
    },
    onError: (e) => {
      setError(e instanceof Error ? e.message : '操作失败')
      if (e instanceof ApiError && e.status === 409) {
        void qc.invalidateQueries({ queryKey: ticketKeys.all })
        void qc.invalidateQueries({ queryKey: incidentKeys.all })
        void qc.invalidateQueries({ queryKey: aftercareKeys.all })
      }
    },
  })
  const open = (next: Mode, selected?: IncidentCandidate) => {
    setCandidate(selected || null)
    setError('')
    form.resetFields()
    if (next === 'create') {
      createRetry.current = null
      form.setFieldsValue({
        location: ticket.location,
        category_id: ticket.category_id || undefined,
        occurred_at: dayjs(ticket.occurred_at_start || ticket.created_at),
      })
    }
    setMode(next)
  }
  if (!coordinator && !incident) return null
  const path = user.role === 'admin' ? '/admin' : '/agent'
  return (
    <Card title="公共事件" className="surface detail-card" style={{ marginTop: 20 }}>
      {incident ? (
        <>
          <p>
            共同处置状态：
            <Tag>
              {(
                {
                  awaiting_dispatch: '待派发',
                  processing: '办理中',
                  awaiting_review: '待签认',
                  resolved: '已签认',
                } as Record<string, string>
              )[incident.status] || incident.status}
            </Tag>
          </p>
          {coordinator && incident.id && (
            <>
              <p>
                <Link to={`${path}/incidents/${incident.id}`}>{incident.title || '查看事件详情'}</Link>
              </p>
              <Space wrap>
                {eligible && <Button onClick={() => open('unlink')}>解除关联</Button>}
                {eligible && incident.status === 'resolved' && incident.result_version && (
                  <>
                    <Button type="primary" onClick={() => open('prepare')}>
                      准备逐单答复
                    </Button>
                    <Button onClick={() => open('verify')}>发起个体差异核实</Button>
                  </>
                )}
              </Space>
              <p>准备后请在部门协同任务中审核并发布本单答复；个体核实任务提交后需重新准备。</p>
            </>
          )}
        </>
      ) : coordinator && eligible ? (
        <>
          <Alert type="info" showIcon title="候选仅供人工核对，关联前请确认分类、地点和时间。" />
          <Space wrap style={{ marginTop: 12 }}>
            <Button onClick={() => open('create')}>创建事件</Button>
          </Space>
          {candidates.isLoading && <p>正在查找候选事件…</p>}
          {candidates.isError && (
            <Alert
              type="error"
              title="候选事件加载失败"
              action={<Button onClick={() => void candidates.refetch()}>重试</Button>}
            />
          )}{' '}
          {!candidates.isLoading && !candidates.isError && !candidates.data?.length && (
            <p>暂无匹配候选事件</p>
          )}
          <Space.Compact style={{ display: 'flex', marginTop: 12 }}>
            <Input
              aria-label="事件 ID"
              placeholder="输入事件 ID 手动查找"
              maxLength={36}
              value={manualId}
              onChange={(e) => setManualId(e.target.value)}
            />
            <Button
              loading={lookup.isPending}
              disabled={!manualId.trim()}
              onClick={() => lookup.mutate(manualId.trim())}
            >
              查找事件
            </Button>
          </Space.Compact>
          {lookupError && <Alert role="alert" type="error" title={lookupError} />}{' '}
          {candidates.data?.map((c) => (
            <Card
              key={c.id}
              size="small"
              style={{ marginTop: 12 }}
              title={c.title}
              extra={<Button onClick={() => open('link', c)}>关联工单</Button>}
            >
              <p>
                {c.location} · {dayjs(c.occurred_at).format('YYYY-MM-DD HH:mm')}
              </p>
              <span>匹配理由：分类相同、地点规范化后相同、发生时间相近（七日内）</span>
            </Card>
          ))}
        </>
      ) : (
        <span>暂无关联事件</span>
      )}
      <Modal
        open={!!mode}
        title={mode ? titles[mode] : ''}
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
          {mode === 'create' && (
            <>
              <Form.Item name="title" label="事件标题" rules={required}>
                <Input maxLength={200} />
              </Form.Item>
              <Form.Item name="location" label="事件地点" rules={required}>
                <Input maxLength={500} />
              </Form.Item>
              <Form.Item
                name="category_id"
                label="末级分类"
                rules={[{ required: true, message: '请选择分类' }]}
              >
                <Select
                  showSearch
                  optionFilterProp="label"
                  options={categories.data
                    ?.filter(
                      (c) =>
                        c.is_active &&
                        !categories.data?.some((child) => child.parent_id === c.id && child.is_active),
                    )
                    .map((c) => ({ value: c.id, label: c.name }))}
                />
              </Form.Item>
              <Form.Item
                name="occurred_at"
                label="发生时间"
                rules={[{ required: true, message: '请选择时间' }]}
              >
                <DatePicker showTime style={{ width: '100%' }} />
              </Form.Item>
              <Form.Item name="recurrence_of_id" label="复发来源事件 ID（可选）">
                <Input />
              </Form.Item>
            </>
          )}
          {mode === 'link' && candidate && (
            <Alert
              type="info"
              showIcon
              title={candidate.title}
              description={candidate.location}
              style={{ marginBottom: 16 }}
            />
          )}
          {(mode === 'link' || mode === 'unlink') && (
            <>
              <Form.Item name="reason" label={mode === 'link' ? '关联理由' : '解除理由'} rules={required}>
                <Input.TextArea rows={3} maxLength={2000} />
              </Form.Item>
              {mode === 'link' && (
                <Form.Item
                  name="transfer_independent"
                  label="结束该工单已有独立任务并转入事件"
                  valuePropName="checked"
                >
                  <Switch />
                </Form.Item>
              )}
            </>
          )}
          {mode === 'verify' && (
            <>
              <Form.Item
                name="verification_department_id"
                label="核实部门"
                rules={[{ required: true, message: '请选择部门' }]}
              >
                <Select
                  virtual={false}
                  options={departments.data
                    ?.filter((d) => d.is_active)
                    .map((d) => ({ value: d.id, label: d.name }))}
                />
              </Form.Item>
              <Form.Item name="verification_reason" label="个体差异及核实要求" rules={required}>
                <Input.TextArea rows={3} maxLength={2000} />
              </Form.Item>
            </>
          )}
          {mode === 'prepare' && (
            <Alert
              type="info"
              showIcon
              title="系统会以已签认共同事实生成本单草稿。请审核并补充个体差异后再发布。"
            />
          )}
        </Form>
      </Modal>
    </Card>
  )
}
