import { useEffect, useId, useRef, useState } from 'react'
import { Alert, App, Button, Input } from 'antd'
import { CheckCircleOutlined, FileTextOutlined, SendOutlined, ThunderboltOutlined } from '@ant-design/icons'
import { useMutation } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { preReview } from '../api/intelligence'
import { createTicket } from '../api/tickets'
import { ApiError } from '../api/client'

const { TextArea } = Input
const REQUEST_TYPES = ['投诉', '建议', '咨询', '求助'] as const
const PHONE_RE = /^1[3-9]\d{9}$/

export interface DraftState {
  request_type?: string
  description?: string
  location?: string
  occurred_at_text?: string
  target?: string
  contact?: string
}

interface Props {
  draft: DraftState
  missing: string[]
  onChange: (draft: DraftState) => void
  onSubmitted: (ticketId: string) => void
}

export function TicketDraftPanel({ draft, onChange, onSubmitted }: Props) {
  const { user } = useAuth()
  const { message } = App.useApp()
  const nav = useNavigate()
  const idPrefix = useId()
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  const [normalized, setNormalized] = useState('')
  const [useNormalized, setUseNormalized] = useState(false)
  const [submittedId, setSubmittedId] = useState<string | null>(null)
  const lastSubmission = useRef<{ payload: string; key: string }>()
  const autoFilledPhoneRef = useRef(false)

  useEffect(() => {
    if (autoFilledPhoneRef.current) return
    if (user?.role === 'citizen' && user.phone && !draft.contact) {
      autoFilledPhoneRef.current = true
      onChange({ ...draft, contact: user.phone })
    }
  }, [user?.role, user?.phone, draft, onChange])

  const set = (field: keyof DraftState, value: string) => onChange({ ...draft, [field]: value })
  const markTouched = (field: keyof DraftState) => setTouched(prev => (prev[field] ? prev : { ...prev, [field]: true }))

  // Validation
  const errors: Partial<Record<keyof DraftState, string>> = {}
  if (!draft.request_type) errors.request_type = '请选择诉求类型'
  if (!draft.description || draft.description.trim().length < 4) errors.description = '请填写至少 4 个字的诉求描述'
  if (!draft.location || !draft.location.trim()) errors.location = '请填写发生地点，纯政策咨询可点右上角填“不适用”'
  if (draft.contact && !PHONE_RE.test(draft.contact.trim()) && !draft.contact.includes('@')) {
    errors.contact = '请输入有效的 11 位手机号或邮箱'
  }

  const requiredMissingCount = (['request_type', 'description', 'location'] as const).filter(k => Boolean(errors[k])).length
  const isValid = Object.keys(errors).length === 0

  const normalize = useMutation({
    mutationFn: () => preReview({
      description: draft.description || '',
      request_type: draft.request_type,
      location: draft.location,
      occurred_at_text: draft.occurred_at_text,
      target: draft.target,
      contact: draft.contact,
    }),
    onSuccess: (data) => {
      setNormalized(data.normalized_description)
      setUseNormalized(true)
    },
    onError: e => message.error(e instanceof ApiError ? e.message : '规范化失败'),
  })

  const submit = useMutation({
    mutationFn: () => {
      const fields = {
        request_type: draft.request_type || '投诉',
        description: useNormalized && normalized ? normalized : (draft.description || ''),
        location: draft.location || '未提供',
        occurred_at_text: draft.occurred_at_text || undefined,
        target: draft.target || undefined,
        contact: draft.contact?.trim() || undefined,
        source: 'orchestrator-chat-draft',
      }
      const payload = JSON.stringify(fields)
      if (lastSubmission.current?.payload !== payload) {
        lastSubmission.current = { payload, key: `chat-draft-${crypto.randomUUID()}` }
      }
      return createTicket({ ...fields, idempotency_key: lastSubmission.current.key })
    },
    onSuccess: (data) => {
      setSubmittedId(data.ticket.ticket_id)
      onSubmitted(data.ticket.ticket_id)
      message.success(`工单已提交：${data.ticket.ticket_id}`)
    },
    onError: e => message.error(e instanceof ApiError ? e.message : '提交失败'),
  })

  if (submittedId) {
    return (
      <div className="draft-panel draft-panel-submitted">
        <Alert
          type="success"
          showIcon
          icon={<CheckCircleOutlined />}
          title="工单已提交"
          description={
            <span>
              编号：<b>{submittedId}</b>{' '}
              <Button type="link" size="small" onClick={() => nav(`/citizen/tickets/${submittedId}`)}>
                查看办理进度
              </Button>
            </span>
          }
        />
      </div>
    )
  }

  const descId = `${idPrefix}-desc`
  const locId = `${idPrefix}-loc`
  const timeId = `${idPrefix}-time`
  const targetId = `${idPrefix}-target`
  const contactId = `${idPrefix}-contact`

  return (
    <div className="draft-panel">
      <div className="draft-panel-head">
        <div className="draft-panel-title">
          <FileTextOutlined aria-hidden="true" />
          <span>工单草稿</span>
        </div>
        <span className={`draft-status-pill ${isValid ? 'is-ready' : 'is-pending'}`} role="status">
          <span className={`ce-status-dot ${isValid ? 'tone-ok' : 'tone-warn'}`} aria-hidden="true" />
          <span>
            {isValid
              ? '已就绪 · 可提交'
              : requiredMissingCount > 0
                ? `还差 ${requiredMissingCount} 项必填`
                : '联系方式格式有误'}
          </span>
        </span>
      </div>

      <div className="draft-form-body">
        <div className="draft-field">
          <div className="draft-field-head">
            <span className="draft-field-label">
              诉求类型<span className="draft-required" aria-hidden="true">*</span>
            </span>
          </div>
          <div className="draft-type-group" role="radiogroup" aria-label="诉求类型">
            {REQUEST_TYPES.map(type => {
              const active = draft.request_type === type
              return (
                <button
                  key={type}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`draft-type-btn${active ? ' is-active' : ''}`}
                  onClick={() => {
                    markTouched('request_type')
                    set('request_type', type)
                  }}
                >
                  {type}
                </button>
              )
            })}
          </div>
          {errors.request_type && (
            <div className={`draft-field-msg ${touched.request_type ? 'is-error' : 'is-hint'}`}>
              {errors.request_type}
            </div>
          )}
        </div>

        <div className="draft-field">
          <div className="draft-field-head">
            <label htmlFor={descId} className="draft-field-label">
              诉求描述<span className="draft-required" aria-hidden="true">*</span>
            </label>
          </div>
          <TextArea
            id={descId}
            aria-label="诉求描述"
            value={draft.description ?? ''}
            onChange={e => set('description', e.target.value)}
            onBlur={() => markTouched('description')}
            autoSize={{ minRows: 3, maxRows: 5 }}
            maxLength={500}
            placeholder="请简要描述问题现象、影响及希望解决的事项…"
            status={touched.description && errors.description ? 'error' : undefined}
          />
          {errors.description && (
            <div className={`draft-field-msg ${touched.description ? 'is-error' : 'is-hint'}`}>
              {errors.description}
            </div>
          )}
        </div>

        <div className="draft-field">
          <div className="draft-field-head">
            <label htmlFor={locId} className="draft-field-label">
              发生地点<span className="draft-required" aria-hidden="true">*</span>
            </label>
            {!draft.location?.trim() && (
              <button
                type="button"
                className="draft-quick-btn"
                onClick={() => {
                  markTouched('location')
                  set('location', '不适用')
                }}
              >
                咨询可填：不适用
              </button>
            )}
          </div>
          <Input
            id={locId}
            aria-label="发生地点"
            value={draft.location ?? ''}
            onChange={e => set('location', e.target.value)}
            onBlur={() => markTouched('location')}
            placeholder="如：幸福路社区 3 号楼旁"
            status={touched.location && errors.location ? 'error' : undefined}
          />
          {errors.location && (
            <div className={`draft-field-msg ${touched.location ? 'is-error' : 'is-hint'}`}>
              {errors.location}
            </div>
          )}
        </div>

        <div className="draft-grid-2">
          <div className="draft-field">
            <div className="draft-field-head">
              <label htmlFor={timeId} className="draft-field-label">发生时间</label>
            </div>
            <Input
              id={timeId}
              aria-label="发生时间"
              value={draft.occurred_at_text ?? ''}
              onChange={e => set('occurred_at_text', e.target.value)}
              placeholder="如：近三天 / 昨晚"
            />
          </div>

          <div className="draft-field">
            <div className="draft-field-head">
              <label htmlFor={targetId} className="draft-field-label">涉及对象</label>
            </div>
            <Input
              id={targetId}
              aria-label="涉及对象"
              value={draft.target ?? ''}
              onChange={e => set('target', e.target.value)}
              placeholder="如：市政路灯 / 物业"
            />
          </div>
        </div>

        <div className="draft-field">
          <div className="draft-field-head">
            <label htmlFor={contactId} className="draft-field-label">联系方式</label>
          </div>
          <Input
            id={contactId}
            aria-label="联系方式"
            value={draft.contact ?? ''}
            onChange={e => set('contact', e.target.value)}
            onBlur={() => markTouched('contact')}
            placeholder="手机号或邮箱（选填）"
            status={errors.contact ? 'error' : undefined}
          />
          {errors.contact ? (
            <div className="draft-field-msg is-error">{errors.contact}</div>
          ) : user?.role === 'citizen' ? (
            <div className="draft-field-helper">已绑定市民账号，可留空或修改</div>
          ) : null}
        </div>

        <div className="draft-normalize-box">
          <div className="draft-normalize-head">
            <span className="draft-normalize-title">
              <ThunderboltOutlined aria-hidden="true" />
              <span>AI 规范化描述</span>
            </span>
            <Button
              size="small"
              loading={normalize.isPending}
              disabled={!draft.description?.trim()}
              onClick={() => normalize.mutate()}
            >
              {normalized ? '重新生成' : '生成规范描述'}
            </Button>
          </div>
          {normalized ? (
            <>
              <div className="draft-normalize-preview">{normalized}</div>
              <div className="draft-normalize-toggle" role="group" aria-label="描述版本选择">
                <button
                  type="button"
                  className={`draft-toggle-pill${useNormalized ? ' is-active' : ''}`}
                  aria-pressed={useNormalized}
                  onClick={() => setUseNormalized(true)}
                >
                  使用规范版
                </button>
                <button
                  type="button"
                  className={`draft-toggle-pill${!useNormalized ? ' is-active' : ''}`}
                  aria-pressed={!useNormalized}
                  onClick={() => setUseNormalized(false)}
                >
                  保留原文
                </button>
              </div>
            </>
          ) : (
            <p className="draft-normalize-empty">可选：由 AI 整理为更规范的正式工单文本</p>
          )}
        </div>
      </div>

      <div className="draft-panel-footer">
        <Button
          block
          type="primary"
          size="large"
          icon={<SendOutlined />}
          disabled={!isValid}
          loading={submit.isPending}
          onClick={() => submit.mutate()}
        >
          确认提交工单
        </Button>
        <div className="draft-footer-note">
          {isValid
            ? '必填项已齐备，点击提交后生成正式工单编号'
            : requiredMissingCount > 0
              ? `补全上方 ${requiredMissingCount} 项必填后即可提交`
              : '请修正联系方式格式后再提交'}
        </div>
      </div>
    </div>
  )
}
