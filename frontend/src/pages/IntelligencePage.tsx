import { useMemo, useState } from 'react'
import {
  Alert, App, Button, Card, Descriptions, Drawer, Empty, Form, Input, List, Pagination, Space, Tabs, Tag, Tooltip, Typography,
} from 'antd'
import {
  ArrowRightOutlined, BulbOutlined, CloudSyncOutlined, HistoryOutlined, InboxOutlined, SafetyCertificateOutlined, SearchOutlined, ThunderboltOutlined,
} from '@ant-design/icons'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import dayjs from 'dayjs'
import { Link, useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import {
  analyzeTicket, listHotspots, listIntegrationStatuses, listSuggestions, reviewSuggestion,
  syncDirectory, syncExternalTicket,
} from '../api/intelligence'
import { getTicket, listTickets, ticketKeys } from '../api/tickets'
import type { AiSuggestion, AiSuggestionType, Hotspot, IntegrationStatus, TicketDetail, TicketFilters } from '../types'
import { ApiError } from '../api/client'
import { AiCaseAssistant } from '../components/AiCaseAssistant'
import { AiSourceStatus } from '../components/AiSourceStatus'
import { ErrorState } from '../components/ErrorState'
import { PageHeader } from '../components/PageHeader'
import { SlaStatus } from '../components/SlaStatus'
import { TicketStatusTag } from '../components/TicketStatusTag'
import { SuggestionRisk, TriageSuggestion } from '../components/TriageSuggestion'
import { WorkspaceEmpty, WorkspaceError, WorkspaceLoading } from '../components/WorkspaceState'
import { shouldIgnoreRowClick } from '../utils/tableRowClick'
import { CitizenPreReview } from './CitizenPreReview'
import { AgentTriagePage } from './AgentTriagePage'
import '../styles/ai-workbench-polish.css'

const TRIAGE_TYPES: AiSuggestionType[] = ['triage_assistant']
const HANDLING_TYPES: AiSuggestionType[] = ['handling_assistant']
const DEPT_PAGE_SIZE = 8
const TICKET_ID_PATTERN = /^QT[A-Z0-9_-]{6,}$/i

type DeptQueueTab = 'all' | 'assigned' | 'processing' | 'waiting_agent'

const INTEGRATION_META: Record<string, { name: string; desc: string }> = {
  oidc: { name: '统一身份认证（OIDC）', desc: '单点登录与政务身份鉴权' },
  directory: { name: '组织人员同步', desc: '部门架构与工作人员目录同步' },
  work_order: { name: '政务工单同步', desc: '外部工单平台双向流转对接' },
  sms: { name: '短信通知网关', desc: '受理回执与催办短信下发' },
  map: { name: '电子地图地理编码', desc: '诉求地址解析与坐标定位' },
  division: { name: '行政区划目录', desc: '省市区街道标准编码核验' },
  logging: { name: '集中日志采集', desc: '审计与运行日志集中汇聚' },
  monitoring: { name: '监控指标与告警回调', desc: '指标采集与事件 Webhook 通知' },
}

const INTEGRATION_MODE_LABELS: Record<string, string> = {
  OIDC: '标准 OIDC 协议',
  'HTTP API': 'HTTP 接口接入',
  'JSON/HTTP': 'JSON / HTTP 推送',
  'scrape/webhook': '指标采集 / Webhook 回调',
  disabled: '未启用外部平台',
}

const HISTORY_TYPE_LABELS: Partial<Record<AiSuggestion['suggestion_type'], string>> = {
  handling_assistant: '办件文书建议',
  ticket_advice: '办件建议',
  document_draft: '文书草稿',
  triage_assistant: '分诊建议',
  assignment: '派发建议',
  summary: '诉求摘要',
  completeness: '完整性检查',
  risk: '风险提示',
  similarity: '相似诉求',
}

function asStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String).filter(Boolean) : []
}

function looksLikeTicketId(value: string): boolean {
  return TICKET_ID_PATTERN.test(value.trim())
}

function HotspotList({
  items,
  loading,
  error,
  retry,
  ticketBase,
}: {
  items: Hotspot[] | undefined
  loading: boolean
  error: unknown
  retry: () => void
  ticketBase: string
}) {
  if (error) return <ErrorState error={error} retry={retry} />
  return (
    <List
      loading={loading}
      dataSource={items}
      locale={{ emptyText: <Empty description="当前可见范围内尚未形成热点聚类" /> }}
      renderItem={(item) => (
        <List.Item>
          <List.Item.Meta
            title={(
              <Space wrap size={6}>
                <span>{item.label}</span>
                <Tag color="blue">{item.count} 件</Tag>
                {item.urgent_count > 0 && <Tag color="red">紧急 {item.urgent_count}</Tag>}
              </Space>
            )}
            description={(
              <div className="hotspot-sample-links">
                <span className="hotspot-sample-label">样本工单：</span>
                {item.sample_ticket_ids.length > 0 ? item.sample_ticket_ids.map((tid) => (
                  <Link key={tid} className="workspace-reference hotspot-ticket-link" to={`${ticketBase}/${encodeURIComponent(tid)}`}>
                    {tid}
                  </Link>
                )) : <span>暂无样本</span>}
              </div>
            )}
          />
        </List.Item>
      )}
    />
  )
}

function HandlingBody({ item }: { item: AiSuggestion }) {
  const value = item.result || {}
  const summary = (value.case_summary || {}) as Record<string, unknown>
  const factsOk = Boolean(value.facts_sufficient)
  const verificationList = asStringList(value.verification_checklist)
  const handlingPlan = asStringList(value.handling_plan)
  const riskWarnings = asStringList(value.risk_warnings)
  const policyRefs = asStringList(value.policy_references)
  const collabList = asStringList(value.collaboration_suggestions)
  const evidenceList = asStringList(value.evidence_checklist)
  const missingFacts = asStringList(value.missing_handling_facts)
  const knownFacts = asStringList(summary.known_facts)
  const replyText = String(value.reply_draft || value.reply_template || '')

  return (
    <div className="dept-handling-content">
      {(Boolean(summary.description) || Boolean(summary.assigned_department) || knownFacts.length > 0) && (
        <Descriptions size="small" column={{ xs: 1, sm: 2 }} items={[
          { key: 'dept', label: '责任部门', children: String(summary.assigned_department || '—') },
          { key: 'cat', label: '诉求分类', children: String(summary.classification || '—') },
          { key: 'known', label: '已知事实', span: 2, children: knownFacts.join('；') || '尚无办理事实' },
        ]} />
      )}

      <div className="dept-handling-section">
        <h4>现场核查清单</h4>
        {verificationList.length > 0 ? (
          <ul className="dept-handling-list">
            {verificationList.map((row, idx) => <li key={idx}>{row}</li>)}
          </ul>
        ) : <Typography.Text type="secondary">暂无核查项</Typography.Text>}
      </div>

      <div className="dept-handling-section">
        <h4>办理方案</h4>
        {handlingPlan.length > 0 ? (
          <ol className="dept-handling-list">
            {handlingPlan.map((row, idx) => <li key={idx}>{row}</li>)}
          </ol>
        ) : <Typography.Text type="secondary">暂无方案</Typography.Text>}
      </div>

      {riskWarnings.length > 0 && (
        <Alert type="warning" showIcon title="风险提示" description={riskWarnings.join('；')} />
      )}

      <Descriptions size="small" column={1} items={[
        { key: 'p', label: '政策依据', children: policyRefs.join('；') || '—' },
        { key: 'co', label: '协同建议', children: collabList.join('；') || '—' },
        { key: 'e', label: '证据清单', children: evidenceList.join('、') || '—' },
        { key: 'm', label: '缺失办理事实', children: missingFacts.join('、') || '无' },
      ]} />

      {factsOk && replyText ? (
        <div className="dept-handling-draft">
          <div className="dept-handling-draft-head">
            <span>回复文书草稿（含已填事实，仍需人工复核）</span>
            <Tag color="green">已含办理事实</Tag>
          </div>
          <Typography.Paragraph copyable style={{ marginBottom: 0, whiteSpace: 'pre-wrap' }}>
            {replyText}
          </Typography.Paragraph>
        </div>
      ) : (
        <Alert type="info" showIcon title="尚未形成可对外答复" description="请先补齐上面的办理事实。这里不提供可以复制到公开答复的正文。" />
      )}
    </div>
  )
}

function LegacyBody({ item, ticketBase }: { item: AiSuggestion; ticketBase: string }) {
  const value = item.result
  if (item.suggestion_type === 'summary') {
    return <Typography.Paragraph copyable>{String(value.summary || '')}</Typography.Paragraph>
  }
  if (item.suggestion_type === 'completeness') {
    return (
      <Descriptions size="small" column={1} items={[
        { key: 'state', label: '结论', children: value.complete ? '信息完整' : '建议补充信息' },
        { key: 'missing', label: '缺失项', children: asStringList(value.missing_fields).join('、') || '无' },
      ]} />
    )
  }
  if (item.suggestion_type === 'risk') {
    return <Alert showIcon type={value.level === 'urgent' ? 'error' : 'warning'} title={String(value.recommendation || '')} />
  }
  if (item.suggestion_type === 'assignment') {
    return (
      <List
        size="small"
        dataSource={(value.recommended_departments as { department_name: string }[] || [])}
        renderItem={(row) => <List.Item>{row.department_name}</List.Item>}
      />
    )
  }
  if (item.suggestion_type === 'similarity') {
    const matches = (value.matches as { ticket_id: string; score: number }[] || [])
    return (
      <List
        size="small"
        dataSource={matches}
        locale={{ emptyText: '未发现明显相似诉求' }}
        renderItem={(row) => (
          <List.Item>
            <Space>
              <Link className="workspace-reference hotspot-ticket-link" to={`${ticketBase}/${encodeURIComponent(row.ticket_id)}`}>
                {row.ticket_id}
              </Link>
              <Tooltip title="基于诉求文本重合度估算，不是模型自评。">
                <Tag>相似匹配度 {Math.round(row.score * 100)}%</Tag>
              </Tooltip>
            </Space>
          </List.Item>
        )}
      />
    )
  }
  return <pre className="ai-json-result">{JSON.stringify(value, null, 2)}</pre>
}

export function IntelligencePage() {
  const { user } = useAuth()
  if (user?.role === 'citizen') return <CitizenPreReview />
  if (user?.role === 'agent') return <AgentTriagePage />
  if (user?.role === 'department_staff') return <DepartmentHandlingWorkbench />
  return <AdminIntelligenceWorkbench />
}

/* ==================== Department Mode: Dual-Column AI Workbench ==================== */

function DeptTicketFacts({ ticket }: { ticket: TicketDetail }) {
  return (
    <div className="dept-facts-summary">
      <div className="triage-original">
        <span>市民原始诉求</span>
        <p>{ticket.description || '未填写'}</p>
      </div>
      <div className="dept-facts-grid">
        <div className="dept-fact-cell">
          <span className="dept-fact-label">诉求类型</span>
          <span className="dept-fact-value">{ticket.request_type || '未填写'}</span>
        </div>
        <div className="dept-fact-cell">
          <span className="dept-fact-label">当前分类</span>
          <span className="dept-fact-value">{ticket.category_path || ticket.category_name || '未确认'}</span>
        </div>
        <div className="dept-fact-cell">
          <span className="dept-fact-label">发生地点</span>
          <span className="dept-fact-value">{ticket.location || '未填写'}</span>
        </div>
        <div className="dept-fact-cell">
          <span className="dept-fact-label">责任部门 / 承办人</span>
          <span className="dept-fact-value">
            {[ticket.department_name, ticket.assignee_name].filter(Boolean).join(' · ') || '待认领'}
          </span>
        </div>
        <div className="dept-fact-cell">
          <span className="dept-fact-label">发生时间</span>
          <span className="dept-fact-value">{ticket.occurred_at_text || '未填写'}</span>
        </div>
        <div className="dept-fact-cell">
          <span className="dept-fact-label">当前 SLA</span>
          <span className="dept-fact-value">
            <SlaStatus state={ticket.sla_state} remainingSeconds={ticket.remaining_seconds} />
          </span>
        </div>
      </div>
    </div>
  )
}

function DepartmentHandlingWorkbench() {
  const { user } = useAuth()
  const { message } = App.useApp()
  const [params] = useSearchParams()
  const initialTicketParam = params.get('ticket')?.trim().toUpperCase() || undefined
  const [queueTab, setQueueTab] = useState<DeptQueueTab>('all')
  const [searchInput, setSearchInput] = useState(initialTicketParam ?? '')
  const [keyword, setKeyword] = useState('')
  const [page, setPage] = useState(1)
  const [selectedId, setSelectedId] = useState<string | undefined>(initialTicketParam)
  const [suggestionsByTicket, setSuggestionsByTicket] = useState<Record<string, AiSuggestion[]>>({})
  const [activeSuggestionByTicket, setActiveSuggestionByTicket] = useState<Record<string, string>>({})
  const [historyOpen, setHistoryOpen] = useState(false)
  const [hotspotsOpen, setHotspotsOpen] = useState(false)

  const filters: TicketFilters = {
    my_department: true,
    status: queueTab === 'all' || queueTab === 'waiting_agent' ? undefined : queueTab,
    handling_only: queueTab !== 'waiting_agent',
    exclude_awaiting_review: queueTab !== 'waiting_agent',
    work_queue: queueTab === 'waiting_agent' ? 'awaiting_review' : undefined,
    keyword: keyword || undefined,
    page,
    page_size: DEPT_PAGE_SIZE,
    sort: 'updated_at',
    order: 'desc',
  }

  const queue = useQuery({
    queryKey: [...ticketKeys.list(filters), 'dept-ai', user?.id],
    queryFn: () => listTickets(filters),
  })

  const typedTicketId = looksLikeTicketId(searchInput) ? searchInput.trim().toUpperCase() : undefined
  const activeTicketId = selectedId ?? typedTicketId ?? queue.data?.items[0]?.ticket_id

  const detail = useQuery({
    queryKey: [...ticketKeys.detail(activeTicketId ?? ''), 'dept-ai', user?.id],
    queryFn: () => getTicket(activeTicketId!),
    enabled: Boolean(activeTicketId),
  })
  const ticket = detail.data

  const hotspots = useQuery({
    queryKey: ['ai', 'hotspots', 'dept', user?.id],
    queryFn: () => listHotspots(30),
    enabled: hotspotsOpen,
  })

  const mergeTicketSuggestions = (tid: string, incoming: AiSuggestion[]) => {
    setSuggestionsByTicket((prev) => {
      const existing = prev[tid] ?? []
      const byId = new Map<string, AiSuggestion>()
      for (const row of [...existing, ...incoming]) byId.set(row.id, row)
      const sorted = Array.from(byId.values()).sort((a, b) => b.created_at.localeCompare(a.created_at))
      return { ...prev, [tid]: sorted }
    })
    if (incoming[0]) {
      setActiveSuggestionByTicket((prev) => ({ ...prev, [tid]: incoming[0].id }))
    }
  }

  const analyze = useMutation({
    mutationFn: (tid: string) => analyzeTicket(tid.trim().toUpperCase(), HANDLING_TYPES, 'handling_assistant'),
    onSuccess: (data, tid) => {
      const normalized = tid.trim().toUpperCase()
      mergeTicketSuggestions(normalized, data)
      void message.success('AI 建议已生成，仅供人工参考，不会自动变更工单状态')
    },
    onError: (e) => { void message.error(e instanceof ApiError ? e.message : '分析失败') },
  })

  const history = useMutation({
    mutationFn: (tid: string) => listSuggestions(tid.trim().toUpperCase()),
    onSuccess: (data, tid) => {
      const normalized = tid.trim().toUpperCase()
      const filtered = data.filter((item) => ['handling_assistant', 'ticket_advice', 'document_draft'].includes(item.suggestion_type))
      if (filtered.length === 0) {
        void message.info('该工单暂无本角色可见的历史建议')
      } else {
        mergeTicketSuggestions(normalized, filtered)
        void message.success(`已加载 ${filtered.length} 条历史建议`)
      }
    },
    onError: (e) => { void message.error(e instanceof ApiError ? e.message : '加载历史建议失败') },
  })

  const currentSuggestions = activeTicketId ? (suggestionsByTicket[activeTicketId] ?? []) : []
  const activeSuggestion = activeTicketId
    ? currentSuggestions.find((row) => row.id === activeSuggestionByTicket[activeTicketId]) ?? currentSuggestions[0]
    : undefined

  const updateDecisionLocal = (item: AiSuggestion, decision: NonNullable<AiSuggestion['review_decision']>) => {
    setSuggestionsByTicket((prev) => {
      const list = prev[item.ticket_id] ?? []
      return {
        ...prev,
        [item.ticket_id]: list.map((row) => (row.id === item.id ? { ...row, review_decision: decision } : row)),
      }
    })
  }

  const qualityReview = async (item: AiSuggestion, decision: 'helpful' | 'not_helpful') => {
    try {
      await reviewSuggestion(item.id, decision)
      updateDecisionLocal(item, decision)
      void message.success('模型质量反馈已记录（不会修改工单字段）')
    } catch (e) {
      void message.error(e instanceof ApiError ? e.message : '反馈提交失败')
    }
  }

  const adoptReview = async (item: AiSuggestion, decision: 'adopted' | 'adopted_with_edits' | 'rejected') => {
    try {
      await reviewSuggestion(item.id, decision)
      updateDecisionLocal(item, decision)
      void message.success(decision === 'rejected' ? '已放弃本条建议' : '已记录采纳意见（不会自动派发/办结，请在工单详情继续操作）')
    } catch (e) {
      void message.error(e instanceof ApiError ? e.message : '审核记录保存失败')
    }
  }

  const handleSearch = (raw: string) => {
    const trimmed = raw.trim()
    setKeyword(trimmed)
    setPage(1)
    if (looksLikeTicketId(trimmed)) {
      setSelectedId(trimmed.toUpperCase())
    } else if (!trimmed) {
      setSelectedId(undefined)
    }
  }

  const triggerAnalyze = () => {
    const targetId = typedTicketId && typedTicketId !== selectedId ? typedTicketId : activeTicketId
    if (!targetId) {
      void message.warning('请先从左侧选择工单或输入工单编号')
      return
    }
    setSelectedId(targetId)
    analyze.mutate(targetId)
  }

  const triggerHistory = () => {
    const targetId = typedTicketId && typedTicketId !== selectedId ? typedTicketId : activeTicketId
    if (!targetId) {
      void message.warning('请先从左侧选择工单或输入工单编号')
      return
    }
    setSelectedId(targetId)
    setHistoryOpen(true)
    history.mutate(targetId)
  }

  const busy = analyze.isPending || history.isPending

  return (
    <div className="triage-page">
      <PageHeader
        title="AI 办件与文书"
        description="从本部门在办队列点选工单，核对事实摘要并生成办件方案与回复文书草稿。"
        extra={(
          <Space wrap>
            <Button icon={<HistoryOutlined aria-hidden />} disabled={!activeTicketId || busy} onClick={triggerHistory}>
              加载历史建议
            </Button>
            <Button
              type="primary"
              icon={<ThunderboltOutlined aria-hidden />}
              loading={analyze.isPending}
              disabled={!activeTicketId || busy}
              onClick={triggerAnalyze}
            >
              生成办件建议
            </Button>
          </Space>
        )}
      />

      <div className="ai-boundary-strip" role="note">
        <SafetyCertificateOutlined aria-hidden />
        <strong>人机协同边界</strong>
        <span className="ai-boundary-strip-sep" aria-hidden="true" />
        <span>AI 只提供建议，采纳记录不会自动派发、填写办理结果或办结；真实业务操作请在工单详情完成。</span>
      </div>

      <div className="triage-grid">
        <section aria-label="本部门在办队列" className="triage-panel triage-queue">
          <Tabs
            className="triage-queue-tabs"
            aria-label="在办队列状态"
            size="small"
            activeKey={queueTab}
            items={[
              { key: 'all', label: '全部在办', disabled: busy },
              { key: 'assigned', label: '已派发', disabled: busy },
              { key: 'processing', label: '处理中', disabled: busy },
              { key: 'waiting_agent', label: '等坐席', disabled: busy },
            ]}
            onChange={(next) => {
              setQueueTab(next as DeptQueueTab)
              setPage(1)
              setSelectedId(undefined)
            }}
            tabBarExtraContent={queue.data && <span className="triage-counter">共 {queue.data.total} 件</span>}
          />
          <div className="triage-search">
            <Input.Search
              aria-label="工单编号"
              placeholder="搜索关键词或输入工单编号定位"
              allowClear
              maxLength={100}
              value={searchInput}
              onChange={(e) => {
                const v = e.target.value
                setSearchInput(v)
                if (!v.trim()) {
                  setKeyword('')
                  setSelectedId(undefined)
                  setPage(1)
                }
              }}
              enterButton={<SearchOutlined aria-label="搜索" />}
              onSearch={handleSearch}
            />
          </div>

          {queue.isPending ? (
            <WorkspaceLoading label="加载本部门工单队列" />
          ) : queue.isError ? (
            <WorkspaceError error={queue.error} fallback="部门工单队列加载失败。" retry={() => void queue.refetch()} />
          ) : queue.data.items.length === 0 ? (
            <WorkspaceEmpty text={keyword ? '没有匹配的工单，可直接点击右上角按单号生成办件建议' : '本部门当前暂无在办工单'} />
          ) : (
            <div className="triage-table-region" role="region" aria-label="本部门工单列表" tabIndex={0}>
              <table className="triage-queue-table">
                <thead>
                  <tr>
                    <th scope="col">工单</th>
                    <th scope="col" className="triage-summary-column">诉求摘要</th>
                    <th scope="col">状态</th>
                  </tr>
                </thead>
                <tbody>
                  {queue.data.items.map((row) => (
                    <tr
                      key={row.ticket_id}
                      className={[row.ticket_id === activeTicketId ? 'triage-selected' : '', busy ? 'triage-row-busy' : ''].filter(Boolean).join(' ') || undefined}
                      onClick={(event) => {
                        if (busy || shouldIgnoreRowClick(event)) return
                        setSelectedId(row.ticket_id)
                      }}
                    >
                      <th scope="row">
                        <button
                          type="button"
                          className="triage-ticket-button workspace-reference"
                          aria-pressed={row.ticket_id === activeTicketId}
                          disabled={busy}
                          onClick={() => { if (!busy) setSelectedId(row.ticket_id) }}
                        >
                          {row.ticket_id}
                        </button>
                        <span className="triage-summary-mobile">{row.description}</span>
                      </th>
                      <td className="triage-summary-column"><span>{row.description}</span></td>
                      <td>
                        <TicketStatusTag status={row.status} label={row.status_label} />
                        {({
                          awaiting_citizen: '待补充材料',
                          awaiting_dispatch: '待重新派发',
                          awaiting_summary: '待主办汇总',
                          awaiting_review: '等坐席复核',
                          disputed: '归属争议',
                        } as Record<string, string>)[row.collaboration_status] && (
                          <div className="ticket-attention">{({
                            awaiting_citizen: '待补充材料',
                            awaiting_dispatch: '待重新派发',
                            awaiting_summary: '待主办汇总',
                            awaiting_review: '等坐席复核',
                            disputed: '归属争议',
                          } as Record<string, string>)[row.collaboration_status]}</div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {(queue.data?.total ?? 0) > DEPT_PAGE_SIZE && (
            <Pagination
              size="small"
              simple
              current={page}
              pageSize={DEPT_PAGE_SIZE}
              total={queue.data!.total}
              onChange={(nextPage) => {
                setPage(nextPage)
                setSelectedId(undefined)
              }}
            />
          )}
        </section>

        <section aria-label="选中工单与 AI 办件助手" className="triage-panel triage-inspector ce-ai-shimmer">
          {!activeTicketId ? (
            <WorkspaceEmpty text="请从左侧选择一条本部门工单，查看事实摘要并生成办件与文书建议" />
          ) : (
            <>
              <div className="triage-inspector-head">
                <h2 className="triage-fact-title">
                  {ticket?.description ? (ticket.description.split(/[。！？\n]/, 1)[0] || ticket.request_type) : `工单 ${activeTicketId}`}
                </h2>
                <div className="triage-fact-meta">
                  <Space size={8} wrap>
                    <span className="workspace-reference">{activeTicketId}</span>
                    {ticket && <TicketStatusTag status={ticket.status} label={ticket.status_label} />}
                  </Space>
                  <Link className="triage-detail-link" to={`/department/tickets/${encodeURIComponent(activeTicketId)}`}>
                    前往工单详情继续办理 <ArrowRightOutlined aria-hidden />
                  </Link>
                </div>
              </div>

              <div className="dept-inspector-body">
                {detail.isPending ? (
                  <WorkspaceLoading label="加载工单事实摘要" />
                ) : detail.isError ? (
                  <WorkspaceError error={detail.error} fallback="工单详情加载失败，但仍可尝试按单号生成办件建议。" retry={() => void detail.refetch()} />
                ) : ticket ? (
                  <DeptTicketFacts ticket={ticket} />
                ) : null}

                {analyze.isPending && (
                  <div className="dept-handling-card">
                    <div className="dept-handling-content">
                      <WorkspaceLoading label="正在生成结构化办件方案与文书草稿" />
                    </div>
                  </div>
                )}

                {activeSuggestion && !analyze.isPending && (
                  <div className="dept-handling-card">
                    <div className="dept-handling-head">
                      <Space wrap size={8}>
                        <h3>{HISTORY_TYPE_LABELS[activeSuggestion.suggestion_type] ?? activeSuggestion.suggestion_type}</h3>
                        <SuggestionRisk level={activeSuggestion.risk_level} />
                      </Space>
                      <AiSourceStatus
                        provider={activeSuggestion.provider}
                        model={activeSuggestion.model_name}
                        degraded={activeSuggestion.result.degraded === true}
                        reason={typeof activeSuggestion.result.degrade_reason === 'string' ? activeSuggestion.result.degrade_reason : undefined}
                        latencyMs={typeof activeSuggestion.result.latency_ms === 'number' ? activeSuggestion.result.latency_ms : undefined}
                      />
                    </div>

                    {activeSuggestion.suggestion_type === 'handling_assistant' ? (
                      <HandlingBody item={activeSuggestion} />
                    ) : (
                      <div className="dept-handling-content">
                        <LegacyBody item={activeSuggestion} ticketBase="/department/tickets" />
                      </div>
                    )}

                    <div className="dept-handling-review">
                      <p className="dept-handling-review-note">
                        采纳仅记审核决策，不会自动派发、填写办理结果或办结；真实业务操作请前往工单详情完成。
                      </p>
                      <Space wrap>
                        {activeSuggestion.suggestion_type === 'handling_assistant' && (
                          <>
                            <Button size="small" type="primary" onClick={() => void adoptReview(activeSuggestion, 'adopted')}>
                              记录采纳意见
                            </Button>
                            <Tooltip title="仅记录审核决策，不会自动修改工单字段、派发或办结">
                              <Button size="small" onClick={() => void adoptReview(activeSuggestion, 'adopted_with_edits')}>
                                记录修改后采纳
                              </Button>
                            </Tooltip>
                            <Button size="small" danger onClick={() => void adoptReview(activeSuggestion, 'rejected')}>
                              放弃本次建议
                            </Button>
                          </>
                        )}
                        <Button
                          size="small"
                          type={activeSuggestion.review_decision === 'helpful' ? 'primary' : 'default'}
                          onClick={() => void qualityReview(activeSuggestion, 'helpful')}
                        >
                          有帮助
                        </Button>
                        <Button
                          size="small"
                          danger={activeSuggestion.review_decision === 'not_helpful'}
                          onClick={() => void qualityReview(activeSuggestion, 'not_helpful')}
                        >
                          无帮助
                        </Button>
                      </Space>
                    </div>
                  </div>
                )}

                {ticket && <AiCaseAssistant key={ticket.ticket_id} ticket={ticket} embedded />}
              </div>
            </>
          )}
        </section>
      </div>

      <div className="triage-feedback">
        <span>建议质量反馈</span>
        <Space wrap>
          <Button
            size="small"
            disabled={!activeSuggestion || busy}
            type={activeSuggestion?.review_decision === 'helpful' ? 'primary' : 'default'}
            onClick={() => activeSuggestion && void qualityReview(activeSuggestion, 'helpful')}
          >
            有帮助
          </Button>
          <Button
            size="small"
            disabled={!activeSuggestion || busy}
            danger={activeSuggestion?.review_decision === 'not_helpful'}
            onClick={() => activeSuggestion && void qualityReview(activeSuggestion, 'not_helpful')}
          >
            无帮助
          </Button>
        </Space>
        <Button className="triage-hotspots" type="link" onClick={() => setHotspotsOpen(true)}>
          近 30 天热点
        </Button>
      </div>

      <Drawer title="历史办件建议" open={historyOpen} onClose={() => setHistoryOpen(false)} size="min(440px, 100vw)">
        {history.isPending ? (
          <WorkspaceLoading label="加载历史办件建议" />
        ) : currentSuggestions.length === 0 ? (
          <WorkspaceEmpty text="该工单暂无历史办件建议" />
        ) : (
          <div className="triage-history">
            {currentSuggestions.map((entry) => (
              <Button
                key={entry.id}
                block
                icon={<InboxOutlined />}
                onClick={() => {
                  if (activeTicketId) {
                    setActiveSuggestionByTicket((prev) => ({ ...prev, [activeTicketId]: entry.id }))
                  }
                  setHistoryOpen(false)
                }}
              >
                {dayjs(entry.created_at).format('YYYY-MM-DD HH:mm')} · {HISTORY_TYPE_LABELS[entry.suggestion_type] ?? entry.suggestion_type}
              </Button>
            ))}
          </div>
        )}
      </Drawer>

      <Drawer title="近 30 天热点问题聚类" open={hotspotsOpen} onClose={() => setHotspotsOpen(false)} size="min(460px, 100vw)">
        <HotspotList
          items={hotspots.data}
          loading={hotspots.isLoading}
          error={hotspots.isError ? hotspots.error : null}
          retry={() => void hotspots.refetch()}
          ticketBase="/department/tickets"
        />
      </Drawer>
    </div>
  )
}

/* ==================== Admin Mode: Intelligence & Platform Integrations ==================== */

function PlatformIntegrationCard({ item }: { item: IntegrationStatus }) {
  const meta = INTEGRATION_META[item.integration_type] ?? {
    name: item.integration_type,
    desc: '外部平台集成服务',
  }
  const modeLabel = INTEGRATION_MODE_LABELS[item.mode] ?? item.mode
  const statusClass = item.configured ? 'is-ready' : item.enabled ? 'is-pending' : 'is-local'
  const statusLabel = item.configured ? '已接入' : item.enabled ? '待完善配置' : '本地降级'
  const showCustomMsg = item.configured && item.message && item.message !== '已配置'

  return (
    <article className="platform-int-card">
      <div>
        <div className="platform-int-head">
          <h3 className="platform-int-title">{meta.name}</h3>
          <span className={`platform-int-status ${statusClass}`}>
            <span className="platform-int-dot" aria-hidden="true" />
            {statusLabel}
          </span>
        </div>
        <p className="platform-int-desc" style={{ marginTop: 6 }}>
          {showCustomMsg ? item.message : meta.desc}
        </p>
      </div>
      <div className="platform-int-foot">
        <span>{modeLabel}</span>
        <span>{item.configured ? '外部运行' : '本地兜底'}</span>
      </div>
    </article>
  )
}

function AdminIntelligenceWorkbench() {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const [form] = Form.useForm<{ ticket_id: string }>()
  const [suggestions, setSuggestions] = useState<AiSuggestion[]>([])

  const hotspots = useQuery({
    queryKey: ['ai', 'hotspots'],
    queryFn: () => listHotspots(30),
  })
  const integrations = useQuery({
    queryKey: ['integrations', 'status'],
    queryFn: listIntegrationStatuses,
  })
  const recentTickets = useQuery({
    queryKey: [...ticketKeys.list({ page: 1, page_size: 6, sort: 'created_at', order: 'desc' }), 'admin-ai-lookup'],
    queryFn: () => listTickets({ page: 1, page_size: 6, sort: 'created_at', order: 'desc' }),
  })

  const mergeSuggestions = (incoming: AiSuggestion[]) => setSuggestions((prev) => {
    const byId = new Map<string, AiSuggestion>()
    for (const item of [...prev, ...incoming]) byId.set(item.id, item)
    return Array.from(byId.values()).sort((a, b) => b.created_at.localeCompare(a.created_at))
  })

  const analyze = useMutation({
    mutationFn: (ticketId: string) => analyzeTicket(ticketId.trim().toUpperCase(), TRIAGE_TYPES, 'triage_assistant'),
    onSuccess: (data) => {
      mergeSuggestions(data)
      void message.success('AI 建议已生成，仅供人工参考，不会自动变更工单状态')
    },
    onError: (e) => { void message.error(e instanceof ApiError ? e.message : '分析失败') },
  })

  const history = useMutation({
    mutationFn: (ticketId: string) => listSuggestions(ticketId.trim().toUpperCase()),
    onSuccess: (data) => {
      const filtered = data.filter((item) => ['triage_assistant', 'assignment', 'summary', 'completeness', 'risk', 'similarity'].includes(item.suggestion_type))
      if (filtered.length === 0) void message.info('该工单暂无历史分诊建议')
      else {
        mergeSuggestions(filtered)
        void message.success(`已加载 ${filtered.length} 条历史建议`)
      }
    },
    onError: (e) => { void message.error(e instanceof ApiError ? e.message : '加载历史建议失败') },
  })

  const directory = useMutation({
    mutationFn: syncDirectory,
    onSuccess: (r) => {
      void message.success(`目录同步完成：新增 ${r.created}，更新 ${r.updated}`)
      void qc.invalidateQueries({ queryKey: ['integrations'] })
    },
    onError: (e) => { void message.error(e instanceof Error ? e.message : '同步失败') },
  })

  const external = useMutation({
    mutationFn: (id: string) => syncExternalTicket(id.trim().toUpperCase()),
    onSuccess: (r) => { void message.success(`已请求外部工单同步 ${r.external_ticket_id}`) },
    onError: (e) => { void message.error(e instanceof Error ? e.message : '同步失败') },
  })

  const qualityReview = async (item: AiSuggestion, decision: 'helpful' | 'not_helpful') => {
    try {
      await reviewSuggestion(item.id, decision)
      setSuggestions((current) => current.map((row) => (row.id === item.id ? { ...row, review_decision: decision } : row)))
      void message.success('模型质量反馈已记录（不会修改工单字段）')
    } catch (e) {
      void message.error(e instanceof ApiError ? e.message : '反馈提交失败')
    }
  }

  const adoptReview = async (item: AiSuggestion, decision: 'adopted' | 'adopted_with_edits' | 'rejected') => {
    try {
      await reviewSuggestion(item.id, decision)
      setSuggestions((current) => current.map((row) => (row.id === item.id ? { ...row, review_decision: decision } : row)))
      void message.success(decision === 'rejected' ? '已拒绝本条建议' : '已记录业务采纳（不会自动派发/办结，请在工单详情继续操作）')
    } catch (e) {
      void message.error(e instanceof ApiError ? e.message : '审核记录保存失败')
    }
  }

  const workOrderConfigured = useMemo(
    () => (integrations.data || []).some((item) => item.integration_type === 'work_order' && item.configured),
    [integrations.data],
  )
  const configuredCount = useMemo(
    () => (integrations.data || []).filter((item) => item.configured).length,
    [integrations.data],
  )
  const totalIntegrations = integrations.data?.length ?? 0

  return (
    <>
      <PageHeader
        title="智能与平台接入"
        description="统一监控外部平台接入状态、近 30 天热点诉求聚类，并支持按工单快速核查 AI 分诊建议。"
        extra={(
          <Button icon={<CloudSyncOutlined />} loading={directory.isPending} onClick={() => directory.mutate()}>
            同步组织人员目录
          </Button>
        )}
      />

      <div className="ai-boundary-strip" role="note">
        <SafetyCertificateOutlined aria-hidden />
        <strong>人机协同边界</strong>
        <span className="ai-boundary-strip-sep" aria-hidden="true" />
        <span>AI 只提供建议，采纳记录不会自动派发、填写办理结果或办结；真实业务操作请在工单详情完成。</span>
      </div>

      <Tabs
        className="admin-intel-tabs"
        defaultActiveKey="integrations"
        items={[
          {
            key: 'integrations',
            label: totalIntegrations > 0 ? `平台接入监控 (${configuredCount}/${totalIntegrations})` : '平台接入监控',
            children: integrations.isError ? (
              <ErrorState error={integrations.error} retry={() => void integrations.refetch()} />
            ) : integrations.isLoading ? (
              <Card className="surface"><WorkspaceLoading label="正在加载平台接入状态" /></Card>
            ) : (
              <div>
                <div className="platform-int-summary">
                  <span className="platform-int-summary-count">
                    <span className={`ce-status-dot ${configuredCount > 0 ? 'tone-ok' : 'tone-muted'}`} aria-hidden="true" />
                    已接入外部服务 {configuredCount} / {totalIntegrations} 项
                  </span>
                  <span>未配置服务默认以本地安全降级模式运行，不影响工单办理与查询主流程。</span>
                </div>
                {totalIntegrations === 0 ? (
                  <Card className="surface"><Empty description="暂无平台接入配置项" /></Card>
                ) : (
                  <div className="platform-int-grid" role="list" aria-label="平台接入监控列表">
                    {integrations.data!.map((item) => (
                      <div key={item.integration_type} role="listitem">
                        <PlatformIntegrationCard item={item} />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ),
          },
          {
            key: 'hotspots',
            label: hotspots.data?.length ? `热点洞察 (${hotspots.data.length})` : '热点洞察',
            children: (
              <Card className="surface" title="近 30 天热点问题聚类">
                <HotspotList
                  items={hotspots.data}
                  loading={hotspots.isLoading}
                  error={hotspots.isError ? hotspots.error : null}
                  retry={() => void hotspots.refetch()}
                  ticketBase="/admin/tickets"
                />
              </Card>
            ),
          },
          {
            key: 'lookup',
            label: '工单 AI 速查',
            children: (
              <Space direction="vertical" size={16} style={{ width: '100%' }}>
                <Card className="surface" title="按工单核查 AI 分诊建议" extra={<BulbOutlined />}>
                  <Form
                    form={form}
                    className="ticket-filter-form"
                    layout="inline"
                    onFinish={(v) => {
                      setSuggestions([])
                      analyze.mutate(v.ticket_id)
                    }}
                  >
                    <Form.Item name="ticket_id" label="工单编号" className="ticket-keyword" rules={[{ required: true, message: '请输入工单编号' }]}>
                      <Input aria-label="工单编号" placeholder="输入工单编号或从下方最近工单快速选择" />
                    </Form.Item>
                    <Form.Item>
                      <Space wrap>
                        <Button type="primary" htmlType="submit" loading={analyze.isPending}>
                          生成分诊建议
                        </Button>
                        <Button
                          loading={history.isPending}
                          onClick={() => {
                            const id = form.getFieldValue('ticket_id')
                            if (id) {
                              setSuggestions([])
                              history.mutate(id)
                            } else {
                              void message.warning('请先输入工单编号')
                            }
                          }}
                        >
                          加载历史建议
                        </Button>
                        {workOrderConfigured && (
                          <Button
                            icon={<CloudSyncOutlined />}
                            loading={external.isPending}
                            onClick={() => {
                              const id = form.getFieldValue('ticket_id')
                              if (id) external.mutate(id)
                              else void message.warning('请先输入工单编号')
                            }}
                          >
                            同步外部工单
                          </Button>
                        )}
                      </Space>
                    </Form.Item>
                  </Form>

                  {(recentTickets.data?.items.length ?? 0) > 0 && (
                    <div className="admin-quick-tickets">
                      <span className="admin-quick-label">最近工单速选：</span>
                      {recentTickets.data!.items.map((t) => (
                        <button
                          key={t.ticket_id}
                          type="button"
                          className="admin-quick-chip"
                          onClick={() => {
                            form.setFieldValue('ticket_id', t.ticket_id)
                            setSuggestions([])
                            analyze.mutate(t.ticket_id)
                          }}
                        >
                          <span className="workspace-reference">{t.ticket_id}</span>
                          <span className="admin-quick-chip-text">{t.description}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </Card>

                {suggestions.map((item) => (
                  <Card
                    key={item.id}
                    className="surface ai-suggestion-card"
                    title={(
                      <Space wrap>
                        <span>{HISTORY_TYPE_LABELS[item.suggestion_type] ?? item.suggestion_type}</span>
                        <span className="workspace-reference">{item.ticket_id}</span>
                        <SuggestionRisk level={item.risk_level} />
                      </Space>
                    )}
                    extra={(
                      <AiSourceStatus
                        provider={item.provider}
                        model={item.model_name}
                        degraded={item.result.degraded === true}
                        reason={typeof item.result.degrade_reason === 'string' ? item.result.degrade_reason : undefined}
                        latencyMs={typeof item.result.latency_ms === 'number' ? item.result.latency_ms : undefined}
                      />
                    )}
                  >
                    {item.suggestion_type === 'triage_assistant' ? (
                      <TriageSuggestion item={item} />
                    ) : item.suggestion_type === 'handling_assistant' ? (
                      <HandlingBody item={item} />
                    ) : (
                      <LegacyBody item={item} ticketBase="/admin/tickets" />
                    )}

                    <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--ce-line)' }}>
                      <Space wrap>
                        {item.suggestion_type === 'triage_assistant' && (
                          <>
                            <Button size="small" type="primary" onClick={() => void adoptReview(item, 'adopted')}>
                              记录为已采纳
                            </Button>
                            <Tooltip title="仅记录审核决策，不会自动修改工单字段、派发或办结">
                              <Button size="small" onClick={() => void adoptReview(item, 'adopted_with_edits')}>
                                记录修改后采纳
                              </Button>
                            </Tooltip>
                            <Button size="small" danger onClick={() => void adoptReview(item, 'rejected')}>
                              拒绝建议
                            </Button>
                          </>
                        )}
                        <Link to={`/admin/tickets/${encodeURIComponent(item.ticket_id)}`}>
                          <Button size="small">前往工单详情继续办理</Button>
                        </Link>
                        <Button
                          size="small"
                          type={item.review_decision === 'helpful' ? 'primary' : 'default'}
                          onClick={() => void qualityReview(item, 'helpful')}
                        >
                          有帮助
                        </Button>
                        <Button
                          size="small"
                          danger={item.review_decision === 'not_helpful'}
                          onClick={() => void qualityReview(item, 'not_helpful')}
                        >
                          无帮助
                        </Button>
                      </Space>
                    </div>
                  </Card>
                ))}
              </Space>
            ),
          },
        ]}
      />
    </>
  )
}
