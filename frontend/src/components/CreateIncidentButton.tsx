import { useRef, useState } from 'react'
import { Alert, App, Button, DatePicker, Form, Input, Modal, Select } from 'antd'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import dayjs, { type Dayjs } from 'dayjs'
import { listCategories } from '../api/admin'
import { createIncident, incidentKeys } from '../api/incidents'
type Values = {
  title: string
  location: string
  category_id: number
  occurred_at: Dayjs
  recurrence_of_id?: string
}
const required = [
  { required: true, message: '请填写此项' },
  { min: 2, message: '至少输入 2 个字符' },
]
export function CreateIncidentButton({ base }: { base: string }) {
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  const [form] = Form.useForm<Values>()
  const qc = useQueryClient()
  const nav = useNavigate()
  const { message } = App.useApp()
  const retry = useRef<{ fingerprint: string; key: string } | null>(null)
  const categories = useQuery({ queryKey: ['categories'], queryFn: listCategories, enabled: open })
  const mutation = useMutation({
    mutationFn: (v: Values) => {
      const body = {
        title: v.title,
        location: v.location,
        category_id: v.category_id,
        occurred_at: v.occurred_at.toISOString(),
        recurrence_of_id: v.recurrence_of_id || undefined,
      }
      const fingerprint = JSON.stringify(body)
      if (retry.current?.fingerprint !== fingerprint)
        retry.current = { fingerprint, key: crypto.randomUUID() }
      return createIncident({ ...body, idempotency_key: retry.current.key })
    },
    onSuccess: (data) => {
      message.success('事件已创建')
      setOpen(false)
      void qc.invalidateQueries({ queryKey: incidentKeys.all })
      nav(`${base}/incidents/${data.id}`)
    },
    onError: (e) => setError(e instanceof Error ? e.message : '创建失败'),
  })
  return (
    <>
      <Button
        type="primary"
        onClick={() => {
          retry.current = null
          setError('')
          form.resetFields()
          form.setFieldsValue({ occurred_at: dayjs() })
          setOpen(true)
        }}
      >
        创建事件
      </Button>
      <Modal
        title="创建事件"
        open={open}
        onCancel={() => setOpen(false)}
        onOk={() => form.submit()}
        okText="创建事件"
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
          <Form.Item name="title" label="事件标题" rules={required}>
            <Input maxLength={200} />
          </Form.Item>
          <Form.Item name="location" label="事件地点" rules={required}>
            <Input maxLength={500} />
          </Form.Item>
          <Form.Item name="category_id" label="末级分类" rules={[{ required: true, message: '请选择分类' }]}>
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
          <Form.Item name="occurred_at" label="发生时间" rules={[{ required: true, message: '请选择时间' }]}>
            <DatePicker showTime style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="recurrence_of_id" label="复发来源事件 ID（可选）">
            <Input maxLength={36} />
          </Form.Item>
        </Form>
      </Modal>
    </>
  )
}
