import { useEffect, useRef, useState } from 'react'
import { App, Button, Card, Descriptions, Divider, Form, Input, Space, Tag, Typography } from 'antd'
import { CheckCircleOutlined, ExclamationCircleOutlined, FileTextOutlined, SendOutlined, ThunderboltOutlined } from '@ant-design/icons'
import { useMutation } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { preReview, type PreReviewData } from '../api/intelligence'
import { createTicket } from '../api/tickets'
import { ApiError } from '../api/client'
import { PageHeader } from '../components/PageHeader'
import { loadChatDraft, saveChatDraft } from '../utils/chatStorage'
import '../styles/citizen-polish.css'

const { TextArea } = Input
const REQUEST_TYPES = ['投诉', '建议', '咨询', '求助'] as const
type RequestType = (typeof REQUEST_TYPES)[number]

interface DraftState {
  description: string
  request_type?: string
  location?: string
  occurred_at_text?: string
  target?: string
  contact?: string
}

interface ReviewFields {
  request_type: string
  target: string
  location: string
  occurred_at_text: string
}

function cleanIdentified(value?: string | null): string {
  if (!value) return ''
  const trimmed = value.trim()
  return trimmed === '未提供' ? '' : trimmed
}

export function CitizenPreReview() {
  const { user } = useAuth()
  const { message } = App.useApp()
  const nav = useNavigate()
  const [form] = Form.useForm<DraftState>()
  const [result, setResult] = useState<PreReviewData | null>(null)
  const [review, setReview] = useState<ReviewFields>({
    request_type: '投诉',
    target: '',
    location: '',
    occurred_at_text: '',
  })
  const [normalizedText, setNormalizedText] = useState('')
  const [useNormalized, setUseNormalized] = useState(true)
  const draftKey = `tingting_pre_review_draft_${user?.id}`
  const restoredDraftKey = useRef<string | null>(null)

  const selectedFormType = Form.useWatch('request_type', form)
  const rawDescription = Form.useWatch('description', form) ?? ''

  // Restore draft on mount (TTL + contact stripped)
  useEffect(() => {
    if (restoredDraftKey.current === draftKey) return
    restoredDraftKey.current = draftKey
    const draft = loadChatDraft<DraftState>(draftKey)
    if (draft?.description) {
      form.setFieldsValue(draft)
      message.info('已恢复上次未提交的草稿')
    }
  }, [draftKey, form, message])

  const analyze = useMutation({
    mutationFn: (values: DraftState) => preReview({
      description: values.description,
      request_type: values.request_type || undefined,
      location: values.location || undefined,
      occurred_at_text: values.occurred_at_text || undefined,
      target: values.target || undefined,
      contact: values.contact || undefined,
    }),
    onSuccess: (data) => {
      const values = form.getFieldsValue()
      const matchedType = REQUEST_TYPES.includes(data.identified_type as RequestType)
        ? data.identified_type
        : (values.request_type || data.identified_type || '投诉')
      setResult(data)
      setReview({
        request_type: matchedType,
        target: cleanIdentified(data.identified_target) || values.target?.trim() || '',
        location: cleanIdentified(data.identified_location) || values.location?.trim() || '',
        occurred_at_text: cleanIdentified(data.identified_time) || values.occurred_at_text?.trim() || '',
      })
      setNormalizedText(data.normalized_description)
      setUseNormalized(true)
      message.success('智能预审完成，请核对以下信息')
    },
    onError: e => message.error(e instanceof ApiError ? e.message : '预审分析失败，请稍后重试'),
  })

  const submit = useMutation({
    mutationFn: () => {
      const values = form.getFieldsValue()
      const finalType = review.request_type || result?.identified_type || values.request_type || '投诉'
      const finalLocation = review.location.trim() || values.location?.trim() || ''
      const finalTime = review.occurred_at_text.trim() || values.occurred_at_text?.trim() || undefined
      const finalTarget = review.target.trim() || values.target?.trim() || undefined
      const finalDescription = useNormalized ? normalizedText : (values.description || '')
      return createTicket({
        idempotency_key: `web-pre-review-${user?.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        request_type: finalType,
        description: finalDescription,
        location: finalLocation || '未提供',
        occurred_at_text: finalTime && finalTime !== '未提供' ? finalTime : undefined,
        target: finalTarget && finalTarget !== '未提供' ? finalTarget : undefined,
        contact: values.contact || undefined,
        source: 'web-pre-review',
      })
    },
    onSuccess: (data) => {
      localStorage.removeItem(draftKey)
      message.success(`工单已提交，编号：${data.ticket.ticket_id}`)
      nav(`/citizen/tickets/${data.ticket.ticket_id}`)
    },
    onError: e => message.error(e instanceof ApiError ? e.message : '提交失败，请稍后重试'),
  })

  const saveDraft = () => {
    const values = form.getFieldsValue()
    saveChatDraft(draftKey, values)
    message.success('草稿已保存到本地（联系方式不会长期保存）')
  }

  const updateReview = <K extends keyof ReviewFields>(field: K, value: ReviewFields[K]) => {
    setReview(prev => ({ ...prev, [field]: value }))
  }

  const urgencyColor = (hint: string) => hint.includes('基本生活') ? 'red' : hint.includes('安全') ? 'orange' : 'green'

  const extraMissingFields = result
    ? result.missing_fields.filter(f => !['具体地点', '发生时间', '涉及对象'].includes(f))
    : []

  return <>
    <PageHeader
      title="提交前智能预审"
      description="描述您的诉求，AI 将帮您识别信息、检查完整性、规范表述并推荐受理部门，确认无误后一键提交。"
    />
    <Card
      className="surface"
      title="描述您的诉求"
      extra={<ThunderboltOutlined style={{ color: 'var(--ce-accent)' }} aria-hidden />}
    >
      <Form form={form} layout="vertical" onFinish={v => analyze.mutate(v)}>
        <Form.Item
          name="description"
          label="诉求描述"
          rules={[{ required: true, message: '请描述您遇到的问题' }, { min: 4, message: '至少输入4个字' }]}
        >
          <TextArea
            rows={4}
            placeholder="请详细描述您遇到的问题，例如：幸福路社区3号楼旁的路灯已经坏了三天，晚上出行很不方便…"
            maxLength={5000}
            showCount
          />
        </Form.Item>

        <Form.Item name="request_type" label="诉求类型（可选）">
          <div className="ce-prereview-pill-group" role="radiogroup" aria-label="诉求类型">
            <button
              type="button"
              role="radio"
              aria-checked={!selectedFormType}
              className={`ce-prereview-pill${!selectedFormType ? ' is-active' : ''}`}
              onClick={() => form.setFieldValue('request_type', undefined)}
            >
              自动识别
            </button>
            {REQUEST_TYPES.map(type => {
              const active = selectedFormType === type
              return (
                <button
                  key={type}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`ce-prereview-pill${active ? ' is-active' : ''}`}
                  onClick={() => form.setFieldValue('request_type', type)}
                >
                  {type}
                </button>
              )
            })}
          </div>
        </Form.Item>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '0 16px' }}>
          <Form.Item name="location" label="地点（可选）">
            <Input placeholder="如：幸福路社区3号楼旁" />
          </Form.Item>
          <Form.Item name="occurred_at_text" label="发生时间（可选）">
            <Input placeholder="如：三天前 / 2026年7月16日" />
          </Form.Item>
          <Form.Item name="target" label="涉及对象（可选）">
            <Input placeholder="如：市政路灯 / 物业公司" />
          </Form.Item>
          <Form.Item name="contact" label="联系方式（可选）">
            <Input placeholder="手机号，便于回访" />
          </Form.Item>
        </div>
        <Form.Item style={{ marginBottom: 0 }}>
          <Space>
            <Button type="primary" htmlType="submit" loading={analyze.isPending} icon={<ThunderboltOutlined />}>
              开始智能预审
            </Button>
            <Button onClick={saveDraft}>保存草稿</Button>
          </Space>
        </Form.Item>
      </Form>
    </Card>

    {result && <>
      {/* AI 识别结果：直接可编辑表单控件 */}
      <Card
        className="surface"
        style={{ marginTop: 20 }}
        title={<Space><FileTextOutlined aria-hidden />AI 识别与核对</Space>}
        extra={<span className="ce-cobalt-tag">可直接修改</span>}
      >
        {result.missing_fields.length > 0 ? (
          <div className="ce-prereview-banner is-warn" role="status">
            <ExclamationCircleOutlined aria-hidden />
            <span>
              建议补充 {result.missing_fields.length} 项信息（{result.missing_fields.join('、')}），补充后可加快受理进度。
            </span>
          </div>
        ) : (
          <div className="ce-prereview-banner is-ok" role="status">
            <CheckCircleOutlined aria-hidden />
            <span>信息完整，核对以下内容无误后即可直接提交。</span>
          </div>
        )}

        <div className="ce-prereview-field">
          <span className="ce-prereview-label">诉求类型</span>
          <div className="ce-prereview-pill-group" role="radiogroup" aria-label="核对诉求类型">
            {REQUEST_TYPES.map(type => {
              const active = review.request_type === type
              return (
                <button
                  key={type}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`ce-prereview-pill${active ? ' is-active' : ''}`}
                  onClick={() => updateReview('request_type', type)}
                >
                  {type}
                </button>
              )
            })}
          </div>
        </div>

        <div className="ce-prereview-grid">
          <div className="ce-prereview-field">
            <label htmlFor="prereview-location" className="ce-prereview-label">发生地点</label>
            <Input
              id="prereview-location"
              aria-label="核对发生地点"
              value={review.location}
              onChange={e => updateReview('location', e.target.value)}
              placeholder="如：幸福路社区3号楼旁"
            />
            {result.missing_fields.includes('具体地点') && !review.location.trim() && result.field_tips['具体地点'] && (
              <span className="ce-prereview-missing-tip">{result.field_tips['具体地点']}</span>
            )}
          </div>

          <div className="ce-prereview-field">
            <label htmlFor="prereview-target" className="ce-prereview-label">涉及对象</label>
            <Input
              id="prereview-target"
              aria-label="核对涉及对象"
              value={review.target}
              onChange={e => updateReview('target', e.target.value)}
              placeholder="如：市政路灯 / 物业公司"
            />
            {result.missing_fields.includes('涉及对象') && !review.target.trim() && result.field_tips['涉及对象'] && (
              <span className="ce-prereview-missing-tip">{result.field_tips['涉及对象']}</span>
            )}
          </div>

          <div className="ce-prereview-field">
            <label htmlFor="prereview-time" className="ce-prereview-label">发生时间</label>
            <Input
              id="prereview-time"
              aria-label="核对发生时间"
              value={review.occurred_at_text}
              onChange={e => updateReview('occurred_at_text', e.target.value)}
              placeholder="如：三天前 / 昨晚"
            />
            {result.missing_fields.includes('发生时间') && !review.occurred_at_text.trim() && result.field_tips['发生时间'] && (
              <span className="ce-prereview-missing-tip">{result.field_tips['发生时间']}</span>
            )}
          </div>
        </div>

        {extraMissingFields.length > 0 && (
          <div style={{ marginTop: 12 }}>
            {extraMissingFields.map(field => (
              <div key={field} className="ce-prereview-missing-tip">
                <strong>{field}：</strong>{result.field_tips[field] || '建议在下方描述中补充说明'}
              </div>
            ))}
          </div>
        )}

        <div className="ce-prereview-meta-strip">
          <span className="ce-prereview-meta-item">
            <span className="ce-prereview-meta-key">影响范围</span>
            <span>{result.impact}</span>
          </span>
          <span className="ce-prereview-meta-item">
            <span className="ce-prereview-meta-key">紧急程度参考</span>
            <Tag color={urgencyColor(result.urgency_hint)} style={{ marginInlineEnd: 0 }}>
              {result.urgency_hint}
            </Tag>
          </span>
        </div>
      </Card>

      {/* 规范化诉求 */}
      <Card className="surface" style={{ marginTop: 20 }} title="规范化诉求描述" extra={<Tag>AI 生成</Tag>}>
        <TextArea
          aria-label="规范化诉求描述"
          value={useNormalized ? normalizedText : rawDescription}
          onChange={e => {
            if (useNormalized) {
              setNormalizedText(e.target.value)
            } else {
              form.setFieldValue('description', e.target.value)
            }
          }}
          rows={4}
          style={{ marginBottom: 12 }}
        />
        <div className="ce-prereview-norm-bar">
          <div className="ce-prereview-norm-toggle" role="group" aria-label="诉求描述版本">
            <button
              type="button"
              className={`ce-prereview-toggle-btn${useNormalized ? ' is-active' : ''}`}
              aria-pressed={useNormalized}
              onClick={() => setUseNormalized(true)}
            >
              使用规范版
            </button>
            <button
              type="button"
              className={`ce-prereview-toggle-btn${!useNormalized ? ' is-active' : ''}`}
              aria-pressed={!useNormalized}
              onClick={() => setUseNormalized(false)}
            >
              保留原文
            </button>
          </div>
          <Button loading={analyze.isPending} onClick={() => analyze.mutate(form.getFieldsValue())}>
            重新生成
          </Button>
        </div>
      </Card>

      {/* 办理建议 */}
      {result.recommended_department && (
        <Card className="surface" style={{ marginTop: 20 }} title="办理建议">
          <Descriptions size="small" column={1} items={[
            { key: 'dept', label: '推荐受理部门', children: <span className="ce-cobalt-tag">{result.recommended_department}</span> },
            { key: 'reason', label: '推荐理由', children: result.department_reason },
          ]} />
          <Typography.Text type="secondary" style={{ display: 'block', marginTop: 8 }}>
            最终受理部门由坐席工作人员确认，此建议仅供参考。
          </Typography.Text>
        </Card>
      )}

      {/* 底部操作 */}
      <Divider />
      <Space size="middle">
        <Button onClick={saveDraft}>保存草稿</Button>
        <Button type="primary" size="large" icon={<SendOutlined />} loading={submit.isPending} onClick={() => submit.mutate()}>
          确认提交工单
        </Button>
      </Space>
    </>}
  </>
}
