import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Alert, App, Button, Empty, Form, Input, Modal, Pagination, Radio, Segmented, Select, Space, Spin, Timeline } from 'antd'
import {
  ArrowRightOutlined,
  CheckCircleFilled,
  CloseCircleFilled,
  ClockCircleOutlined,
  FileProtectOutlined,
  InfoCircleOutlined,
  PhoneOutlined,
  RedoOutlined,
} from '@ant-design/icons'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import dayjs from 'dayjs'
import { aftercareKeys, createAppeal, getAftercareSummary, listAppeals, listFollowUps, recordPhoneFollowUp, reviewAppeal } from '../api/aftercare'
import { ApiError } from '../api/client'
import { listTickets, ticketKeys } from '../api/tickets'
import { useAuth } from '../auth/AuthContext'
import type { Appeal, FollowUpTask } from '../types'
import { PageHeader } from '../components/PageHeader'
import { ErrorState } from '../components/ErrorState'

type AppealFilter = 'all' | 'submitted' | 'reprocessing' | 'completed' | 'rejected' | 'finished'

const pageSize = 20
const appealFilters: Record<AppealFilter, string | undefined> = {
  all: undefined,
  submitted: 'submitted',
  reprocessing: 'approved,reprocessing',
  completed: 'completed',
  rejected: 'rejected',
  finished: 'completed,rejected',
}

const appealLabels: Record<string, string> = {
  submitted: '待审核',
  approved: '审核通过',
  rejected: '已驳回',
  reprocessing: '重新办理中',
  completed: '申诉处理完成',
}

const appealTones: Record<string, 'warn' | 'ok' | 'err' | 'flow'> = {
  submitted: 'warn',
  approved: 'ok',
  rejected: 'err',
  reprocessing: 'flow',
  completed: 'ok',
}

const taskLabels: Record<string, string> = {
  pending: '待回访',
  in_progress: '继续回访',
  completed: '已完成',
  cancelled: '已取消',
}

const taskTones: Record<string, 'warn' | 'flow' | 'ok' | 'muted'> = {
  pending: 'warn',
  in_progress: 'flow',
  completed: 'ok',
  cancelled: 'muted',
}

const contactLabels: Record<string, string> = {
  reached: '已接通',
  no_answer: '无人接听',
  wrong_number: '号码有误',
}

const outcomeLabels: Record<string, string> = {
  confirmed: '确认办结',
  needs_followup: '继续回访',
  appeal_requested: '市民拟申诉',
}

const STEP_LABELS = ['提交申诉', '审核受理', '重新办理', '办结闭环'] as const

function roleRoutePrefix(role?: string) {
  return role === 'department_staff' ? 'department' : (role || 'citizen')
}

function getStepState(status: string, stepIndex: number): 'done' | 'active' | 'error' | 'pending' {
  if (status === 'rejected') {
    if (stepIndex === 0) return 'done'
    if (stepIndex === 1) return 'error'
    return 'pending'
  }
  if (status === 'completed') return 'done'
  if (status === 'reprocessing' || status === 'approved') {
    if (stepIndex < 2) return 'done'
    if (stepIndex === 2) return 'active'
    return 'pending'
  }
  // submitted
  if (stepIndex === 0) return 'done'
  if (stepIndex === 1) return 'active'
  return 'pending'
}

export function AftercarePage() {
  const { user } = useAuth()
  const { message } = App.useApp()
  const qc = useQueryClient()

  const [appealOpen, setAppealOpen] = useState(false)
  const [reviewing, setReviewing] = useState<Appeal | null>(null)
  const [calling, setCalling] = useState<FollowUpTask | null>(null)
  const [appealStatus, setAppealStatus] = useState<AppealFilter>('all')
  const [appealPage, setAppealPage] = useState(1)
  const [taskPage, setTaskPage] = useState(1)
  const [pendingOnly, setPendingOnly] = useState(false)
  const [selectedAppealId, setSelectedAppealId] = useState<string | null>(null)
  const [params] = useSearchParams()
  const [appealForm] = Form.useForm()
  const [reviewForm] = Form.useForm()
  const [callForm] = Form.useForm()

  useEffect(() => {
    const ticket = params.get('ticket')?.trim().toUpperCase()
    if (user?.role === 'citizen' && ticket && /^QT\d{16}$/.test(ticket)) {
      setAppealOpen(true)
      appealForm.setFieldsValue({ ticket_id: ticket })
    }
  }, [params, user?.role, appealForm])

  const canCall = user?.role === 'agent' || user?.role === 'admin'
  const dissatisfied = useQuery({
    queryKey: ['tickets', 'dissatisfied-followup', user?.id],
    queryFn: () => listTickets({ work_queue: 'dissatisfied_followup', page: 1, page_size: 20 }),
    enabled: canCall,
  })
  const canReview = user?.role === 'admin'
  const prefix = roleRoutePrefix(user?.role)

  const appealStatusParam = appealFilters[appealStatus]
  const followUpStatusParam = pendingOnly ? 'pending,in_progress' : undefined
  const summary = useQuery({
    queryKey: aftercareKeys.summary(user?.id),
    queryFn: ({ signal }) => getAftercareSummary(signal),
    enabled: Boolean(user),
  })
  const appeals = useQuery({
    queryKey: aftercareKeys.appeals(user?.id, appealPage, appealStatusParam),
    queryFn: ({ signal }) => listAppeals(appealStatusParam, appealPage, pageSize, signal),
    enabled: Boolean(user),
  })
  const tasks = useQuery({
    queryKey: aftercareKeys.followups(user?.id, taskPage, followUpStatusParam),
    queryFn: ({ signal }) => listFollowUps(followUpStatusParam, taskPage, pageSize, signal),
    enabled: canCall,
  })

  function filterAppeals(status: AppealFilter) {
    setAppealStatus(status)
    setAppealPage(1)
    setSelectedAppealId(null)
  }

  function filterFollowUps(onlyPending: boolean) {
    setPendingOnly(onlyPending)
    setTaskPage(1)
  }

  const appealPages = appeals.data ? Math.max(1, Math.ceil(appeals.data.total / pageSize)) : undefined
  const followUpPages = tasks.data ? Math.max(1, Math.ceil(tasks.data.total / pageSize)) : undefined
  useEffect(() => {
    if (appealPages !== undefined) setAppealPage(page => Math.min(page, appealPages))
  }, [appealPages])
  useEffect(() => {
    if (followUpPages !== undefined) setTaskPage(page => Math.min(page, followUpPages))
  }, [followUpPages])

  const createMutation = useMutation({
    mutationFn: (values: { ticket_id: string; reason: string; desired_resolution: string }) =>
      createAppeal(values.ticket_id.trim(), values),
    onSuccess: () => {
      message.success('申诉已提交，将进入审核')
      setAppealOpen(false)
      appealForm.resetFields()
      filterAppeals('all')
      void qc.invalidateQueries({ queryKey: aftercareKeys.all })
      void qc.invalidateQueries({ queryKey: ticketKeys.all })
    },
    onError: e => message.error(e instanceof ApiError ? e.message : '提交申诉失败'),
  })

  const reviewMutation = useMutation({
    mutationFn: (values: { decision: 'approved' | 'rejected'; review_comment: string; reprocess_instructions?: string }) =>
      reviewAppeal(reviewing!.id, values),
    onSuccess: () => {
      message.success('申诉审核已完成')
      setReviewing(null)
      reviewForm.resetFields()
      void qc.invalidateQueries({ queryKey: aftercareKeys.all })
      void qc.invalidateQueries({ queryKey: ticketKeys.all })
    },
    onError: e => message.error(e instanceof ApiError ? e.message : '审核提交失败'),
  })

  const callMutation = useMutation({
    mutationFn: (values: { contact_result: string; satisfaction?: string; outcome: string; notes: string }) =>
      recordPhoneFollowUp(calling!, values),
    onSuccess: () => {
      message.success('电话回访记录已保存')
      setCalling(null)
      callForm.resetFields()
      void qc.invalidateQueries({ queryKey: aftercareKeys.all })
      void qc.invalidateQueries({ queryKey: ticketKeys.all })
    },
    onError: e => message.error(e instanceof ApiError ? e.message : '回访记录保存失败'),
  })

  const visibleAppeals = appeals.data?.items ?? []
  const allTasks = tasks.data?.items ?? []
  const appealCounts = summary.data?.appeals_by_status ?? {}
  const followUpCounts = summary.data?.follow_ups_by_status ?? {}
  const counts = {
    totalAppeals: Object.values(appealCounts).reduce((total, count) => total + count, 0),
    submitted: appealCounts.submitted ?? 0,
    reprocessing: (appealCounts.approved ?? 0) + (appealCounts.reprocessing ?? 0),
    finished: (appealCounts.completed ?? 0) + (appealCounts.rejected ?? 0),
    pendingFollowUps: (followUpCounts.pending ?? 0) + (followUpCounts.in_progress ?? 0),
  }
  const selectedAppeal = visibleAppeals.find(a => a.id === selectedAppealId) ?? visibleAppeals[0] ?? null

  const segmentedValue = appealStatus === 'finished' ? 'all' : appealStatus

  const kpiCards = canCall
    ? [
        {
          key: 'followups',
          label: '待回访任务',
          value: counts.pendingFollowUps,
          tone: 'warn' as const,
          active: pendingOnly,
          onClick: () => {
            filterFollowUps(!pendingOnly)
            document.getElementById('follow-up-heading')?.scrollIntoView({ block: 'start' })
          },
        },
        {
          key: 'submitted',
          label: '申诉待审核',
          value: counts.submitted,
          tone: 'warn' as const,
          active: appealStatus === 'submitted',
          onClick: () => filterAppeals('submitted'),
        },
        {
          key: 'reprocessing',
          label: '重新办理中',
          value: counts.reprocessing,
          tone: 'flow' as const,
          active: appealStatus === 'reprocessing',
          onClick: () => filterAppeals('reprocessing'),
        },
        {
          key: 'all',
          label: '全部申诉',
          value: counts.totalAppeals,
          tone: 'ink' as const,
          active: appealStatus === 'all',
          onClick: () => filterAppeals('all'),
        },
      ]
    : [
        {
          key: 'all',
          label: '全部申诉',
          value: counts.totalAppeals,
          tone: 'ink' as const,
          active: appealStatus === 'all',
          onClick: () => filterAppeals('all'),
        },
        {
          key: 'submitted',
          label: '待审核',
          value: counts.submitted,
          tone: 'warn' as const,
          active: appealStatus === 'submitted',
          onClick: () => filterAppeals('submitted'),
        },
        {
          key: 'reprocessing',
          label: '重新办理中',
          value: counts.reprocessing,
          tone: 'flow' as const,
          active: appealStatus === 'reprocessing',
          onClick: () => filterAppeals('reprocessing'),
        },
        {
          key: 'finished',
          label: '已办结与驳回',
          value: counts.finished,
          tone: 'ok' as const,
          active: appealStatus === 'finished',
          onClick: () => filterAppeals('finished'),
        },
      ]

  return (
    <div className="aftercare-page">
      <PageHeader
        title="回访与申诉"
        description={user?.role === 'citizen' ? '提交正式申诉并跟踪审核、重新办理和处理结果。' : '跟踪回访任务、申诉审核与重新办理闭环。'}
        extra={
          user?.role === 'citizen' ? (
            <Button type="primary" icon={<FileProtectOutlined />} onClick={() => setAppealOpen(true)}>
              提交申诉
            </Button>
          ) : undefined
        }
      />

      {summary.isError && <ErrorState error={summary.error} retry={() => { void summary.refetch() }} />}
      <section className="aftercare-kpi-strip" aria-label="实时状态统计" aria-busy={summary.isPending}>
        {kpiCards.map(card => (
          <button
            key={card.key}
            type="button"
            className={`surface aftercare-kpi-card tone-${card.tone}${card.active ? ' is-active' : ''}`}
            aria-pressed={card.active}
            onClick={card.onClick}
          >
            <span className="aftercare-kpi-label">{card.label}</span>
            <strong className="aftercare-kpi-value">{summary.data ? card.value : '—'}</strong>
          </button>
        ))}
      </section>

      <div className="aftercare-rule-bar" role="note" aria-label="业务规则提示">
        <InfoCircleOutlined aria-hidden="true" />
        <span>2 次/工单 · 办结后 15 天申诉期限 · 48 小时自动回访 · 同工单限 1 个处理中申诉</span>
      </div>

      {canCall && (
        <section className="aftercare-section" aria-labelledby="dissatisfied-heading">
          <div className="aftercare-section-head">
            <div>
              <h2 id="dissatisfied-heading" className="aftercare-section-title">不满意待回访</h2>
              <p className="aftercare-section-desc">最新评价是不满意、且没有待审申诉。申诉驳回后仍留在这里，直到记下电话回访。</p>
            </div>
            <Link to={`${user?.role === 'admin' ? '/admin' : '/agent'}/tickets?work_queue=dissatisfied_followup`}>在工单台查看</Link>
          </div>
          {dissatisfied.isError ? <ErrorState error={dissatisfied.error} retry={() => { void dissatisfied.refetch() }} />
            : dissatisfied.isLoading ? <div className="surface aftercare-loading"><Spin /></div>
            : dissatisfied.data?.items.length ? (
              <div className="follow-up-grid">
                {dissatisfied.data.items.map(ticket => (
                  <article key={ticket.ticket_id} className="surface follow-up-card">
                    <Link to={`${user?.role === 'admin' ? '/admin' : '/agent'}/tickets/${ticket.ticket_id}`}>{ticket.ticket_id}</Link>
                    <p>{ticket.description}</p>
                    <p>{ticket.appeal_count > 0 ? '申诉已有结论，仍待回访' : '尚未申诉，请先电话回访'}</p>
                  </article>
                ))}
              </div>
            ) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前没有不满意待回访的工单" />}
        </section>
      )}

      {canCall && (
        <section className="aftercare-section" aria-labelledby="follow-up-heading">
          <div className="aftercare-section-head">
            <div>
              <h2 id="follow-up-heading" className="aftercare-section-title">自动回访任务</h2>
              <p className="aftercare-section-desc">坐席记录电话触达；确认满意可直接办结，未接通则保留继续回访。</p>
            </div>
            <span className="aftercare-count-pill">
              <PhoneOutlined aria-hidden="true" />
              <span>{tasks.data?.total ?? '—'} 个任务</span>
            </span>
          </div>

          {pendingOnly && <Button onClick={() => filterFollowUps(false)}>显示全部回访</Button>}
          {tasks.isError ? (
            <ErrorState error={tasks.error} retry={() => { void tasks.refetch() }} />
          ) : tasks.isLoading ? (
            <div className="surface aftercare-loading"><Spin /></div>
          ) : allTasks.length ? (
            <div className="follow-up-grid">
              {allTasks.map(task => {
                const isClosed = task.status === 'completed' || task.status === 'cancelled'
                const isOverdue = !isClosed && dayjs(task.due_at).isBefore(dayjs())
                const tone = taskTones[task.status] || 'muted'
                return (
                  <article key={task.id} className={`surface follow-up-card status-${task.status}`}>
                    <div className="follow-up-card-head">
                      <div className="follow-up-card-id">
                        <Link className="follow-up-ticket-link" to={`/${prefix}/tickets/${task.ticket_id}`}>
                          {task.ticket_id}
                        </Link>
                        <span className="aftercare-round-chip">第 {task.handling_round} 轮</span>
                      </div>
                      <span className={`ce-status-pill aftercare-pill tone-${tone}`}>
                        <span className="ce-status-dot" aria-hidden="true" />
                        <span>{taskLabels[task.status] || task.status}</span>
                      </span>
                    </div>

                    <div className="follow-up-meta-row">
                      <span className={`follow-up-due${isOverdue ? ' is-overdue' : ''}`}>
                        <ClockCircleOutlined aria-hidden="true" />
                        <span>{isOverdue ? '已超期 · ' : '截止 '}{dayjs(task.due_at).format('MM-DD HH:mm')}</span>
                      </span>
                      <span className="follow-up-records-count">已记录 {task.records.length} 次</span>
                    </div>

                    {task.records.length > 0 && (
                      <Timeline
                        className="follow-up-history"
                        items={task.records.slice(0, 3).map(record => ({
                          children: (
                            <div className="follow-up-record-item">
                              <strong>{contactLabels[record.contact_result] || record.contact_result} · {outcomeLabels[record.outcome] || record.outcome}</strong>
                              <p>{record.notes}</p>
                            </div>
                          ),
                        }))}
                      />
                    )}

                    <div className="follow-up-card-foot">
                      <Button
                        block
                        type={task.status === 'pending' ? 'primary' : 'default'}
                        icon={<PhoneOutlined />}
                        disabled={isClosed}
                        onClick={() => setCalling(task)}
                      >
                        记录电话回访
                      </Button>
                    </div>
                  </article>
                )
              })}
            </div>
          ) : (
            <div className="surface aftercare-empty">
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={pendingOnly ? '暂无待回访任务' : '暂无回访任务（工单处理完成后 48 小时内自动生成）'}
              />
            </div>
          )}
          {tasks.data && tasks.data.total > pageSize && (
            <Pagination aria-label="回访任务分页" size="small" current={taskPage} pageSize={pageSize}
              total={tasks.data.total} onChange={setTaskPage} showSizeChanger={false} />
          )}
        </section>
      )}

      <section className="aftercare-section" aria-labelledby="appeal-heading">
        <div className="aftercare-section-head">
          <div>
            <h2 id="appeal-heading" className="aftercare-section-title">市民申诉</h2>
            <p className="aftercare-section-desc">全程追踪申请、审核受理、重新办理与办结闭环。</p>
          </div>
          <span className="aftercare-count-pill">
            <RedoOutlined aria-hidden="true" />
            <span>{appeals.data?.total ?? '—'} 条申诉</span>
          </span>
        </div>

        <div className="appeal-toolbar surface">
          <Segmented
            name="appeal-status-segmented"
            aria-label="按申诉状态筛选"
            value={segmentedValue}
            options={[
              { label: '全部', value: 'all' },
              { label: '待审核', value: 'submitted' },
              { label: '重新办理中', value: 'reprocessing' },
              { label: '申诉处理完成', value: 'completed' },
              { label: '已驳回', value: 'rejected' },
            ]}
            onChange={v => filterAppeals(v as AppealFilter)}
          />
          {appealStatus === 'finished' && (
            <button type="button" className="appeal-filter-reset" onClick={() => filterAppeals('all')}>
              当前筛选：已办结与驳回 ×
            </button>
          )}
        </div>

        {appeals.isError ? (
          <ErrorState error={appeals.error} retry={() => { void appeals.refetch() }} />
        ) : (
          <div className="appeal-split-layout">
            <div className="appeal-feed surface">
              {appeals.isLoading ? (
                <div className="aftercare-loading"><Spin /></div>
              ) : visibleAppeals.length === 0 ? (
                <div className="aftercare-empty">
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={appealStatus === 'all' ? '暂无申诉记录' : '当前状态下暂无申诉案件'}
                  />
                </div>
              ) : (
                <div role="listbox" aria-label="申诉案件列表" className="appeal-listbox">
                  {visibleAppeals.map(item => {
                    const isSelected = selectedAppeal?.id === item.id
                    const tone = appealTones[item.status] || 'flow'
                    return (
                      <div
                        key={item.id}
                        role="option"
                        tabIndex={0}
                        aria-selected={isSelected}
                        className={`appeal-row${isSelected ? ' is-selected' : ''}`}
                        onClick={() => setSelectedAppealId(item.id)}
                        onKeyDown={e => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            setSelectedAppealId(item.id)
                          }
                        }}
                      >
                        <div className="appeal-row-top">
                          <div className="appeal-row-id-wrap">
                            <span className="appeal-row-no">{item.appeal_no}</span>
                            <span className="aftercare-round-chip">第 {item.sequence} 次</span>
                          </div>
                          <span className={`ce-status-pill aftercare-pill tone-${tone}`}>
                            <span className="ce-status-dot" aria-hidden="true" />
                            <span>{appealLabels[item.status] || item.status}</span>
                          </span>
                        </div>
                        <p className="appeal-row-preview">{item.reason}</p>
                        <div className="appeal-row-foot">
                          <span className="appeal-row-ticket">{item.ticket_id}</span>
                          <time className="appeal-row-time" dateTime={item.created_at}>
                            {dayjs(item.created_at).format('YYYY-MM-DD')}
                          </time>
                        </div>

                        <div className="appeal-row-mobile-extra">
                          {item.result_summary && (
                            <div className="appeal-mobile-result">结果：{item.result_summary}</div>
                          )}
                          <div className="appeal-row-mobile-actions">
                            <Link
                              className="workspace-action-link"
                              to={`/${prefix}/tickets/${item.ticket_id}`}
                              onClick={e => e.stopPropagation()}
                            >
                              查看工单
                            </Link>
                            {canReview && item.status === 'submitted' && (
                              <Button
                                size="small"
                                type="primary"
                                onClick={e => {
                                  e.stopPropagation()
                                  setReviewing(item)
                                }}
                              >
                                审核申诉
                              </Button>
                            )}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            <aside className="appeal-detail surface" aria-label="申诉案件详情">
                {selectedAppeal ? (
                  <>
                    <div className="appeal-detail-head">
                      <div className="appeal-detail-id-block">
                        <div className="appeal-detail-title-row">
                          <h3 className="appeal-detail-no">{selectedAppeal.appeal_no}</h3>
                          <span className="aftercare-round-chip">第 {selectedAppeal.sequence} 次申诉</span>
                          <span className={`ce-status-pill aftercare-pill tone-${appealTones[selectedAppeal.status] || 'flow'}`}>
                            <span className="ce-status-dot" aria-hidden="true" />
                            <span>{appealLabels[selectedAppeal.status] || selectedAppeal.status}</span>
                          </span>
                        </div>
                        <div className="appeal-detail-sub">
                          <span>关联工单：<code>{selectedAppeal.ticket_id}</code></span>
                          <span>提交于 {dayjs(selectedAppeal.created_at).format('YYYY-MM-DD HH:mm')}</span>
                        </div>
                      </div>
                      <Space wrap>
                        <Link to={`/${prefix}/tickets/${selectedAppeal.ticket_id}`}>
                          <Button icon={<ArrowRightOutlined />} iconPlacement="end">
                            前往关联工单
                          </Button>
                        </Link>
                        {canReview && selectedAppeal.status === 'submitted' && (
                          <Button type="primary" onClick={() => setReviewing(selectedAppeal)}>
                            审核申诉
                          </Button>
                        )}
                      </Space>
                    </div>

                    <ol className="appeal-stepper" aria-label="申诉办理进度">
                      {STEP_LABELS.map((label, idx) => {
                        const state = getStepState(selectedAppeal.status, idx)
                        const displayLabel = selectedAppeal.status === 'rejected' && idx === 1 ? '审核驳回' : label
                        return (
                          <li key={label} className={`appeal-step is-${state}`}>
                            <span className="appeal-step-node" aria-hidden="true">
                              {state === 'done' ? (
                                <CheckCircleFilled />
                              ) : state === 'error' ? (
                                <CloseCircleFilled />
                              ) : (
                                <span>{idx + 1}</span>
                              )}
                            </span>
                            <span className="appeal-step-label">{displayLabel}</span>
                          </li>
                        )
                      })}
                    </ol>

                    <div className="appeal-detail-sections">
                      <div className="appeal-info-block">
                        <div className="appeal-info-label">申诉理由</div>
                        <p className="appeal-info-text">{selectedAppeal.reason}</p>
                      </div>

                      <div className="appeal-info-block">
                        <div className="appeal-info-label">期望处理</div>
                        <p className="appeal-info-text">{selectedAppeal.desired_resolution}</p>
                      </div>

                      {selectedAppeal.review_comment && (
                        <div className={`appeal-info-block is-review ${selectedAppeal.status === 'rejected' ? 'is-rejected' : 'is-approved'}`}>
                          <div className="appeal-info-label">
                            {selectedAppeal.status === 'rejected' ? '审核意见（已驳回）' : '审核意见（已通过）'}
                          </div>
                          <p className="appeal-info-text">{selectedAppeal.review_comment}</p>
                        </div>
                      )}

                      {selectedAppeal.result_summary && (
                        <div className="appeal-info-block is-result">
                          <div className="appeal-info-label">重新办理结果</div>
                          <p className="appeal-info-text">{selectedAppeal.result_summary}</p>
                        </div>
                      )}
                    </div>

                    <div className="appeal-detail-foot">
                      <span>提交时间：{dayjs(selectedAppeal.created_at).format('YYYY-MM-DD HH:mm')}</span>
                      <span>最后更新：{dayjs(selectedAppeal.updated_at).format('YYYY-MM-DD HH:mm')}</span>
                    </div>
                  </>
                ) : (
                  <div className="aftercare-empty">
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无选中的申诉案件" />
                  </div>
                )}
            </aside>
          </div>
        )}
        {appeals.data && appeals.data.total > pageSize && (
          <Pagination aria-label="申诉记录分页" size="small" current={appealPage} pageSize={pageSize}
            total={appeals.data.total} showSizeChanger={false} onChange={page => {
              setAppealPage(page)
              setSelectedAppealId(null)
            }} />
        )}
      </section>

      <Modal
        title="提交市民申诉"
        open={appealOpen}
        onCancel={() => setAppealOpen(false)}
        onOk={() => appealForm.submit()}
        okText="确认提交"
        confirmLoading={createMutation.isPending}
        width={560}
        destroyOnHidden
      >
        <Form form={appealForm} layout="vertical" scrollToFirstError={{ focus: true }} onFinish={values => createMutation.mutate(values)}>
          <Alert
            type="warning"
            showIcon
            title="同一工单最多申诉 2 次；请在处理完成或办结后 15 天内提交。"
            style={{ marginBottom: 14 }}
          />
          <Form.Item
            name="ticket_id"
            label="工单编号"
            rules={[
              { required: true, message: '请输入工单编号' },
              { pattern: /^QT\d{16}$/, message: '请输入有效工单编号' },
            ]}
          >
            <Input placeholder="QT2026071400000001" />
          </Form.Item>
          <Form.Item
            name="reason"
            label="申诉理由"
            rules={[{ required: true, min: 10, message: '请至少填写 10 个字' }]}
          >
            <Input.TextArea rows={4} />
          </Form.Item>
          <Form.Item
            name="desired_resolution"
            label="期望处理方式"
            rules={[{ required: true, min: 4, message: '请说明期望处理方式' }]}
          >
            <Input.TextArea rows={3} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="申诉审核"
        open={!!reviewing}
        onCancel={() => setReviewing(null)}
        onOk={() => reviewForm.submit()}
        okText="提交审核"
        confirmLoading={reviewMutation.isPending}
        width={560}
        destroyOnHidden
      >
        <Form
          form={reviewForm}
          layout="vertical" scrollToFirstError={{ focus: true }}
          initialValues={{ decision: 'approved' }}
          onFinish={values => reviewMutation.mutate(values)}
        >
          <Form.Item name="decision" label="审核决定" rules={[{ required: true }]}>
            <Radio.Group>
              <Radio value="approved">审核通过并重新办理</Radio>
              <Radio value="rejected">驳回申诉</Radio>
            </Radio.Group>
          </Form.Item>
          <Form.Item
            name="review_comment"
            label="审核意见"
            rules={[{ required: true, min: 4, message: '请填写审核意见' }]}
          >
            <Input.TextArea rows={3} />
          </Form.Item>
          <Form.Item noStyle shouldUpdate={(a, b) => a.decision !== b.decision}>
            {({ getFieldValue }) =>
              getFieldValue('decision') === 'approved' ? (
                <Form.Item
                  name="reprocess_instructions"
                  label="重新办理要求"
                  rules={[{ required: true, min: 4, message: '请填写重新办理要求' }]}
                >
                  <Input.TextArea rows={3} />
                </Form.Item>
              ) : null
            }
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="记录电话回访"
        open={!!calling}
        onCancel={() => setCalling(null)}
        onOk={() => callForm.submit()}
        okText="保存记录"
        confirmLoading={callMutation.isPending}
        width={560}
        destroyOnHidden
      >
        <Form
          form={callForm}
          layout="vertical" scrollToFirstError={{ focus: true }}
          initialValues={{ contact_result: 'reached', outcome: 'confirmed', satisfaction: 'satisfied' }}
          onFinish={values => callMutation.mutate(values)}
        >
          <Form.Item name="contact_result" label="联系结果" rules={[{ required: true }]}>
            <Select
              id="call-contact-result"
              options={[
                { value: 'reached', label: '已接通' },
                { value: 'no_answer', label: '无人接听' },
                { value: 'wrong_number', label: '号码有误' },
              ]}
            />
          </Form.Item>
          <Form.Item name="satisfaction" label="满意度">
            <Select
              id="call-satisfaction"
              allowClear
              options={[
                { value: 'satisfied', label: '满意' },
                { value: 'mostly_satisfied', label: '基本满意' },
                { value: 'dissatisfied', label: '不满意' },
              ]}
            />
          </Form.Item>
          <Form.Item name="outcome" label="回访结论" rules={[{ required: true }]}>
            <Select
              id="call-outcome"
              options={[
                { value: 'confirmed', label: '确认结果并办结' },
                { value: 'needs_followup', label: '需要继续回访' },
                { value: 'appeal_requested', label: '市民表示将申诉' },
              ]}
            />
          </Form.Item>
          <Form.Item
            name="notes"
            label="回访记录"
            rules={[{ required: true, min: 4, message: '请填写完整回访记录' }]}
          >
            <Input.TextArea rows={4} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}
