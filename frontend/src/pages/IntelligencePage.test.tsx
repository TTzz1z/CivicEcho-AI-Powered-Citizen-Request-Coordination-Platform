import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { listCategories } from '../api/admin'
import { renderApp } from '../test/render'
import { IntelligencePage } from './IntelligencePage'
import { analyzeTicket, listHotspots, listIntegrationStatuses, reviewSuggestion } from '../api/intelligence'
import { acceptTicket, getTicket, listTickets } from '../api/tickets'
import type { TicketDetail } from '../types'

const authState = vi.hoisted(() => ({
  user: { id: 2, role: 'agent' as string, display_name: '坐席' },
}))

vi.mock('../auth/AuthContext', async importOriginal => ({
  ...(await importOriginal<typeof import('../auth/AuthContext')>()), useAuth: () => ({ user: authState.user }) }))
vi.mock('../api/admin', async (importOriginal) => ({
  ...await importOriginal<typeof import('../api/admin')>(),
  listCategories: vi.fn().mockResolvedValue([
    { id: 11, code: 'CSGL-LD', name: '路灯故障', parent_id: null, level: 3, accept_sla_minutes: 60, resolve_sla_minutes: 1440, is_active: true },
  ]),
  listDepartments: vi.fn().mockResolvedValue([
    { id: 1, code: 'ZH', name: '综合受理', is_active: true },
  ]),
  listDepartmentStaff: vi.fn().mockResolvedValue([]),
}))
vi.mock('../api/tickets', async (importOriginal) => ({
  ...await importOriginal<typeof import('../api/tickets')>(),
  listTickets: vi.fn(),
  getTicket: vi.fn(),
  acceptTicket: vi.fn(),
  assignTicket: vi.fn(),
}))
vi.mock('../api/kb', () => ({
  getKbTicketAdvice: vi.fn(),
  listKbTicketAdviceReviews: vi.fn().mockResolvedValue([]),
  reviewKbTicketAdvice: vi.fn().mockResolvedValue({}),
}))
vi.mock('../api/intelligence', () => ({
  analyzeTicket: vi.fn(),
  listSuggestions: vi.fn().mockResolvedValue([]),
  listHotspots: vi.fn().mockResolvedValue([]),
  listIntegrationStatuses: vi.fn().mockResolvedValue([]),
  reviewSuggestion: vi.fn().mockResolvedValue({}),
  syncDirectory: vi.fn(),
  syncExternalTicket: vi.fn(),
}))

describe('IntelligencePage role split', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authState.user = { id: 2, role: 'agent', display_name: '坐席' }
    const ticket = {
      ticket_id: 'QT2026071400000001',
      status: 'pending',
      version: 1,
      description: '路灯损坏',
      location: '幸福路',
      sla_state: 'on_track',
    } as TicketDetail
    vi.mocked(listTickets).mockResolvedValue({ items: [ticket], total: 1, page: 1, page_size: 8 })
    vi.mocked(getTicket).mockResolvedValue(ticket)
    vi.mocked(listHotspots).mockResolvedValue([])
    vi.mocked(listIntegrationStatuses).mockResolvedValue([])
    vi.mocked(listCategories).mockResolvedValue([
      { id: 11, code: 'CSGL-LD', name: '路灯故障', parent_id: null, level: 3, accept_sla_minutes: 60, resolve_sla_minutes: 1440, is_active: true },
    ])
    vi.mocked(acceptTicket).mockResolvedValue({ ...ticket, status: 'accepted', version: 2 })
    vi.mocked(analyzeTicket).mockResolvedValue([{
      id: 't1',
      ticket_id: 'QT2026071400000001',
      suggestion_type: 'triage_assistant',
      status: 'completed',
      risk_level: 'attention',
      confidence: 0,
      provider: 'rules',
      model_name: 'rules',
      result: {
        case_summary: { description: '路灯损坏', location: '幸福路', duration: '3天', affected_scope: '行人' },
        classification: { request_type: '投诉', category: '路灯', subcategory: '', reason: '设施报修' },
        urgency: { level: 'normal', emergency: false, reason: '一般性诉求' },
        completeness: { complete: false, missing_fields: ['联系方式'], follow_up_questions: ['请补充联系电话'], completeness_score: 70 },
        department_candidates: [{ department_name: '综合受理', recommendation_level: 'high', reason: '统一受理' }],
        sla_recommendation: { response_deadline: '24小时', handling_deadline: '按分类', reason: '内部参考' },
        intake_notice_draft: '您的诉求已受理，平台将根据设施权属派发至相关责任部门。',
      },
      explanation: 'capability=triage_assistant',
      created_at: '2026-07-14T10:00:00Z',
      advisory_only: true,
    }])
  })

  it('agent page shows triage content and not handling document draft', async () => {
    renderApp(<MemoryRouter><IntelligencePage /></MemoryRouter>)
    expect(screen.getByText('智能分诊与派发')).toBeInTheDocument()
    expect(screen.getByText('人机协同边界')).toBeInTheDocument()
    await screen.findByText('市民原始诉求')
    await userEvent.click(screen.getByRole('button', { name: '生成分诊建议' }))
    expect(await screen.findByText('责任部门推荐')).toBeInTheDocument()
    expect(screen.getByText('综合受理')).toBeInTheDocument()
    expect(screen.getByText(/受理告知语/)).toBeInTheDocument()
    expect(screen.queryByText('处理文书草稿')).not.toBeInTheDocument()
    expect(screen.queryByText('现场核查清单')).not.toBeInTheDocument()
    expect(analyzeTicket).toHaveBeenCalledWith('QT2026071400000001', ['triage_assistant'], 'triage_assistant')
    expect(screen.getByRole('button', { name: '记录为已采纳' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '记录修改后采纳' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '前往工单详情继续办理' })).toHaveAttribute('href', '/agent/tickets/QT2026071400000001')
    expect(screen.getByText(/采纳仅记审核决策，不会自动派发/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '采纳分派建议' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '同步建议到工单详情' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '有帮助' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '有帮助' }))
    await waitFor(() => expect(reviewSuggestion).toHaveBeenCalledWith('t1', 'helpful', undefined, undefined))
  })

  it('department dual-column workbench loads queue, facts, AiCaseAssistant, and records adopt opinion', async () => {
    authState.user = { id: 3, role: 'department_staff', display_name: '部门' }
    const deptTicket = {
      ticket_id: 'QT2026071400000001',
      status: 'processing',
      version: 2,
      description: '路灯损坏',
      location: '幸福路',
      department_name: '城管照明处',
      sla_state: 'on_track',
    } as TicketDetail
    vi.mocked(listTickets).mockResolvedValue({ items: [deptTicket], total: 1, page: 1, page_size: 8 })
    vi.mocked(getTicket).mockResolvedValue(deptTicket)
    vi.mocked(analyzeTicket).mockResolvedValue([{
      id: 'h1',
      ticket_id: 'QT2026071400000001',
      suggestion_type: 'handling_assistant',
      status: 'completed',
      risk_level: 'attention',
      confidence: 0,
      provider: 'rules',
      model_name: 'rules',
      result: {
        case_summary: { description: '路灯', assigned_department: '综合受理', classification: '路灯', known_facts: [] },
        verification_checklist: ['核实杆号'],
        handling_plan: ['现场核查'],
        risk_warnings: ['临近 SLA'],
        policy_references: ['照明管理办法'],
        missing_handling_facts: ['处理措施'],
        reply_draft: '经现场核查，该设施位于【位置】',
        facts_sufficient: false,
      },
      explanation: 'capability=handling_assistant',
      created_at: '2026-07-14T10:00:00Z',
      advisory_only: true,
    }])

    renderApp(<MemoryRouter><IntelligencePage /></MemoryRouter>)
    expect(screen.getByRole('heading', { level: 1, name: 'AI 办件与文书' })).toBeInTheDocument()
    expect(screen.queryByText('AI ADVISORY')).not.toBeInTheDocument()
    await screen.findByText('市民原始诉求')
    expect(screen.getByRole('button', { name: /生成办理建议/ })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /生成办件建议/ }))
    expect(await screen.findByRole('button', { name: '记录采纳意见' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '插入办理草稿记录' })).not.toBeInTheDocument()
    expect(screen.getAllByText(/不会自动派发、填写办理结果或办结/).length).toBeGreaterThanOrEqual(1)
    await userEvent.click(screen.getByRole('button', { name: '记录采纳意见' }))
    await waitFor(() => expect(reviewSuggestion).toHaveBeenCalledWith('h1', 'adopted'))
  })

  it('department page supports quick ticket ID input and shows handling checklist', async () => {
    authState.user = { id: 3, role: 'department_staff', display_name: '部门' }
    vi.mocked(listTickets).mockResolvedValue({ items: [], total: 0, page: 1, page_size: 8 })
    vi.mocked(analyzeTicket).mockResolvedValue([{
      id: 'h1',
      ticket_id: 'QT2026071400000001',
      suggestion_type: 'handling_assistant',
      status: 'completed',
      risk_level: 'attention',
      confidence: 0,
      provider: 'rules',
      model_name: 'rules',
      result: {
        case_summary: { description: '路灯', assigned_department: '综合受理', classification: '路灯', known_facts: [] },
        verification_checklist: ['核实杆号'],
        handling_plan: ['现场核查'],
        risk_warnings: ['临近 SLA'],
        policy_references: ['照明管理办法'],
        missing_handling_facts: ['处理措施'],
        reply_draft: '经现场核查，该设施位于【位置】',
        facts_sufficient: false,
      },
      explanation: 'capability=handling_assistant',
      created_at: '2026-07-14T10:00:00Z',
      advisory_only: true,
    }])

    renderApp(<MemoryRouter><IntelligencePage /></MemoryRouter>)
    expect(screen.getByRole('heading', { level: 1, name: 'AI 办件与文书' })).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('工单编号'), 'QT2026071400000001')
    await userEvent.click(screen.getByRole('button', { name: /生成办件建议/ }))
    expect(await screen.findByText('现场核查清单')).toBeInTheDocument()
    expect(screen.getByText('核实杆号')).toBeInTheDocument()
    expect(screen.getByText('办理方案')).toBeInTheDocument()
    expect(screen.queryByText('处理文书草稿')).not.toBeInTheDocument()
    expect(screen.queryByText(/同步真实工单平台/)).not.toBeInTheDocument()
    expect(analyzeTicket).toHaveBeenCalledWith('QT2026071400000001', ['handling_assistant'], 'handling_assistant')
  })

  it('admin page unifies H1, maps 4x2 Chinese platform grid, and links hotspot sample ticket IDs', async () => {
    authState.user = { id: 1, role: 'admin', display_name: '管理员' }
    vi.mocked(listIntegrationStatuses).mockResolvedValue([
      { integration_type: 'oidc', enabled: true, configured: true, mode: 'OIDC', message: '已配置' },
      { integration_type: 'directory', enabled: false, configured: false, mode: 'HTTP API', message: '未配置，使用本地安全降级' },
      { integration_type: 'work_order', enabled: false, configured: false, mode: 'disabled', message: '未配置，使用本地安全降级' },
      { integration_type: 'sms', enabled: false, configured: false, mode: 'HTTP API', message: '未配置，使用本地安全降级' },
      { integration_type: 'map', enabled: false, configured: false, mode: 'HTTP API', message: '未配置，使用本地安全降级' },
      { integration_type: 'division', enabled: false, configured: false, mode: 'HTTP API', message: '未配置，使用本地安全降级' },
      { integration_type: 'logging', enabled: false, configured: false, mode: 'JSON/HTTP', message: '未配置，使用本地安全降级' },
      { integration_type: 'monitoring', enabled: false, configured: false, mode: 'scrape/webhook', message: '未配置，使用本地安全降级' },
    ])
    vi.mocked(listHotspots).mockResolvedValue([
      {
        cluster_key: 'lighting',
        label: '幸福路路灯报修集中',
        count: 5,
        urgent_count: 1,
        sample_ticket_ids: ['QT2026071400000001', 'QT2026071400000002'],
      },
    ])

    renderApp(<MemoryRouter><IntelligencePage /></MemoryRouter>)
    expect(screen.getByRole('heading', { level: 1, name: '智能与平台接入' })).toBeInTheDocument()
    expect(screen.queryByText('AI ADVISORY')).not.toBeInTheDocument()

    expect(await screen.findByText('统一身份认证（OIDC）')).toBeInTheDocument()
    expect(screen.getByText('政务工单同步')).toBeInTheDocument()
    expect(screen.getByText('短信通知网关')).toBeInTheDocument()
    expect(screen.getByText('监控指标与告警回调')).toBeInTheDocument()
    expect(screen.getByText('已接入')).toBeInTheDocument()
    expect(screen.queryByText('scrape/webhook')).not.toBeInTheDocument()
    expect(screen.queryByText('work_order')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: /热点洞察/ }))
    expect(await screen.findByText('幸福路路灯报修集中')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'QT2026071400000001' })).toHaveAttribute('href', '/admin/tickets/QT2026071400000001')
    expect(screen.getByRole('link', { name: 'QT2026071400000002' })).toHaveAttribute('href', '/admin/tickets/QT2026071400000002')
  })

  it('reveals human-confirmed 快捷受理 modal only after agent adopts triage suggestion', async () => {
    const user = userEvent.setup({ delay: null })
    vi.mocked(reviewSuggestion).mockResolvedValueOnce({
      id: 't1',
      ticket_id: 'QT2026071400000001',
      suggestion_type: 'triage_assistant',
      status: 'completed',
      risk_level: 'attention',
      confidence: 0,
      provider: 'rules',
      model_name: 'rules',
      result: { urgency: { level: 'expedited' } },
      review_decision: 'adopted',
      created_at: '2026-07-14T10:00:00Z',
      advisory_only: true,
    })

    renderApp(<MemoryRouter><IntelligencePage /></MemoryRouter>)
    await screen.findByText('市民原始诉求')
    await user.click(screen.getByRole('button', { name: '生成分诊建议' }))
    await screen.findByText('责任部门推荐')

    expect(screen.queryByRole('button', { name: '快捷受理' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '记录为已采纳' }))
    const quickBtn = await screen.findByRole('button', { name: '快捷受理' })
    await user.click(quickBtn)

    const dialog = await screen.findByRole('dialog', { name: '人工确认受理工单' })
    await user.click(within(dialog).getByRole('combobox', { name: '末级诉求分类' }))
    await user.click(await screen.findByText('路灯故障 · CSGL-LD'))
    await user.click(within(dialog).getByRole('button', { name: '确认受理' }))

    await waitFor(() => expect(acceptTicket).toHaveBeenCalledWith('QT2026071400000001', expect.objectContaining({
      version: 1,
      category_id: 11,
      priority: 'expedited',
    })))
  })

  it('switches selected ticket when clicking summary text across full row in agent triage and department AI queues', async () => {
    const user = userEvent.setup({ delay: null })
    const first = {
      ticket_id: 'QT2026071400000001',
      status: 'pending',
      version: 1,
      description: '第一条诉求：路灯损坏',
      location: '幸福路',
      sla_state: 'on_track',
    } as TicketDetail
    const second = {
      ticket_id: 'QT2026071400000002',
      status: 'pending',
      version: 1,
      description: '第二条诉求：路面井盖破损松动',
      location: '建设路',
      sla_state: 'on_track',
    } as TicketDetail
    vi.mocked(listTickets).mockResolvedValue({ items: [first, second], total: 2, page: 1, page_size: 8 })
    vi.mocked(getTicket).mockImplementation(async (id: string) => (id === second.ticket_id ? second : first))

    // 1. Agent triage queue
    const { unmount } = renderApp(<MemoryRouter><IntelligencePage /></MemoryRouter>)
    await screen.findByRole('heading', { level: 2, name: /第一条诉求/ })

    const secondSummary = within(screen.getByRole('region', { name: '工单列表' }))
      .getAllByText('第二条诉求：路面井盖破损松动')[0]
    await user.click(secondSummary)

    expect(await screen.findByRole('heading', { level: 2, name: /第二条诉求/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: second.ticket_id })).toHaveAttribute('aria-pressed', 'true')
    unmount()

    // 2. Department AI workbench queue
    authState.user = { id: 3, role: 'department_staff', display_name: '部门' }
    const deptFirst = { ...first, status: 'processing' } as TicketDetail
    const deptSecond = { ...second, status: 'processing' } as TicketDetail
    vi.mocked(listTickets).mockResolvedValue({ items: [deptFirst, deptSecond], total: 2, page: 1, page_size: 8 })
    vi.mocked(getTicket).mockImplementation(async (id: string) => (id === deptSecond.ticket_id ? deptSecond : deptFirst))

    renderApp(<MemoryRouter><IntelligencePage /></MemoryRouter>)
    await screen.findByRole('heading', { level: 2, name: /第一条诉求/ })

    const deptSecondSummary = within(screen.getByRole('region', { name: '本部门工单列表' }))
      .getAllByText('第二条诉求：路面井盖破损松动')[0]
    await user.click(deptSecondSummary)

    expect(await screen.findByRole('heading', { level: 2, name: /第二条诉求/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: deptSecond.ticket_id })).toHaveAttribute('aria-pressed', 'true')
  })
})
