import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getDashboard } from '../api/admin'
import { getAiUsageStats } from '../api/aiUsage'
import { renderApp } from '../test/render'
import type { Dashboard } from '../types'
import { DashboardPage } from './DashboardPage'

vi.mock('../api/admin', async () => {
  const actual = await vi.importActual<typeof import('../api/admin')>('../api/admin')
  return {
    ...actual,
    getDashboard: vi.fn(),
  }
})

vi.mock('../api/aiUsage', async () => {
  const actual = await vi.importActual<typeof import('../api/aiUsage')>('../api/aiUsage')
  return {
    ...actual,
    getAiUsageStats: vi.fn(),
  }
})

vi.mock('../components/ChartPanel', () => ({
  ChartPanel: ({ label, onItemClick }: { label: string; onItemClick?: (p: { name?: string }) => void }) => (
    <button
      type="button"
      data-testid={`chart-${label}`}
      onClick={() => onItemClick?.({ name: label.includes('状态') ? '待受理' : '投诉' })}
    >
      {label}
    </button>
  ),
}))

const sampleDashboard: Dashboard = {
  initiative_counts: { draft: 1, active: 8, observing: 3, review_due: 2, closed: 20 },
  sla_history: { paused: 1, completed_late: 3 },
  metrics: [
    { key: 'total', label: '工单总数', value: 18, unit: '件', has_samples: true },
    { key: 'due_soon', label: '即将超时', value: 1, unit: '件', has_samples: true },
    { key: 'overdue', label: '已超时', value: 2, unit: '件', has_samples: true },
    { key: 'avg_accept', label: '平均受理时长', value: 45, unit: '分钟', has_samples: true },
    { key: 'avg_resolve', label: '平均办理时长', value: 1449, unit: '分钟', has_samples: true },
  ],
  status_distribution: [
    { name: '待受理', value: 3 },
    { name: '处理中', value: 5 },
    { name: '已办结', value: 10 },
  ],
  request_type_distribution: [
    { name: '投诉', value: 8 },
    { name: '求助', value: 10 },
  ],
  department_distribution: [],
  department_sla: [
    { department_id: 7, department_name: '城市管理', total: 6, overdue: 1, overdue_rate: 17 },
  ],
  recent_tickets: [
    {
      ticket_id: 'QT2026112600000099',
      request_type: '投诉',
      description: '幸福路路灯故障待核查',
      location: '幸福路',
      timezone: 'Asia/Shanghai',
      priority: 'normal',
      status: 'processing',
      status_label: '处理中',
      source: 'web',
      version: 2,
      department_name: '市政养护',
      created_at: '2026-11-26T02:00:00Z',
      updated_at: '2026-11-26T02:00:00Z',
      needs_supplement: false,
      is_overdue: false,
      sla_state: 'on_track',
      total_paused_seconds: 0,
      reminder_count: 0,
      collaboration_status: 'none',
      handling_round: 1,
      appeal_count: 0,
    },
  ],
  intake_trend: [
    { day: '2026-11-25', count: 4 },
    { day: '2026-11-26', count: 6 },
  ],
  trend_timezone: 'Asia/Shanghai',
}

function TicketsTargetEcho() {
  const loc = useLocation()
  return <div data-testid="tickets-target">{`${loc.pathname}${loc.search}`}</div>
}

describe('DashboardPage interactive cockpit', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getDashboard).mockResolvedValue(sampleDashboard)
    vi.mocked(getAiUsageStats).mockResolvedValue({
      total_calls: 120,
      total_tokens: 42000,
      total_input_tokens: 30000,
      total_output_tokens: 12000,
      total_cost_rmb: 0.12,
      cache_hit_count: 42,
      avg_latency_ms: 480,
      cache_hit_rate: 0.35,
      degraded_count: 2,
      rate_limited_count: 0,
      out_of_scope_blocked_count: 5,
      failed_count: 0,
      usage_unavailable_count: 0,
      by_route: [],
      by_tier: [],
      by_role: [],
      by_capability: [],
      by_provider: [],
      by_model: [],
      by_degrade_reason: [],
      timeseries: [],
    })
  })

  it('links platform-wide counts to the corresponding queues and ledger', async () => {
    renderApp(<MemoryRouter initialEntries={['/admin/dashboard']}><DashboardPage /></MemoryRouter>)
    await screen.findByText('共 34 项', {}, { timeout: 5000 })
    const panel = within(screen.getByRole('region', { name: '专项治理' }))
    for (const [name, stage] of [['到期复查 2 项', 'review_due'], ['待启动 1 项', 'draft'], ['实施中 8 项', 'active'],
      ['观察中 3 项', 'observing'], ['已结项 20 项', 'closed']]) {
      expect(panel.getByRole('link', { name })).toHaveAttribute('href', '/admin/initiatives?stage=' + stage)
    }
    expect(panel.getByRole('link', { name: '查看专项台账' })).toHaveAttribute('href', '/admin/initiatives')
    expect(screen.queryByText(/柳溪巷/)).not.toBeInTheDocument()
  })

  it('distinguishes an empty ledger from unavailable aggregate data', async () => {
    vi.mocked(getDashboard).mockResolvedValue({ ...sampleDashboard, initiative_counts: { draft: 0, active: 0, observing: 0, review_due: 0, closed: 0 } })
    const { unmount } = renderApp(<MemoryRouter><DashboardPage /></MemoryRouter>)
    expect(await screen.findByText('共 0 项', {}, { timeout: 5000 })).toBeInTheDocument()
    expect(screen.getByText('当前没有到期专项')).toBeInTheDocument()
    unmount()
    vi.mocked(getDashboard).mockResolvedValue({ ...sampleDashboard, initiative_counts: undefined })
    renderApp(<MemoryRouter><DashboardPage /></MemoryRouter>)
    expect(await screen.findByText('专项统计暂不可用，可进入台账查看。', {}, { timeout: 5000 })).toBeInTheDocument()
    expect(screen.queryByText('共 0 项')).not.toBeInTheDocument()
  })

  it('renders donut center summary, AI efficacy strip, and drills down on status / type / department click', async () => {
    const user = userEvent.setup()
    const { unmount } = renderApp(
      <MemoryRouter initialEntries={['/admin/dashboard']}>
        <Routes>
          <Route path="/admin/dashboard" element={<DashboardPage />} />
          <Route path="/admin/tickets" element={<TicketsTargetEcho />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByText('AI 辅助效能（近 7 天）')).toBeInTheDocument()
    expect(screen.getByText('历史超时办结：3 件工单（按工单去重，含重新办理的工单）')).toBeInTheDocument()
    expect(screen.getByText('仅作辅助建议 · 零越权改单')).toBeInTheDocument()
    expect(screen.getByText('24.2')).toBeInTheDocument()
    expect(screen.getByText('小时')).toBeInTheDocument()
    expect(screen.getByText('120')).toBeInTheDocument()
    expect(screen.getByText('35.0%')).toBeInTheDocument()
    expect(screen.getByText('在办 8')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /查看 AI 用量与安全/ })).toHaveAttribute('href', '/admin/ai-usage')

    await user.click(screen.getByRole('button', { name: '筛选状态 待受理，共 3 条' }))
    expect(await screen.findByTestId('tickets-target')).toHaveTextContent('/admin/tickets?status=pending')
    unmount()

    renderApp(
      <MemoryRouter initialEntries={['/admin/dashboard']}>
        <Routes>
          <Route path="/admin/dashboard" element={<DashboardPage />} />
          <Route path="/admin/tickets" element={<TicketsTargetEcho />} />
        </Routes>
      </MemoryRouter>,
    )
    await screen.findByText('诉求类型分布')
    await user.click(screen.getByTestId('chart-各诉求类型工单柱状图'))
    expect(await screen.findByTestId('tickets-target')).toHaveTextContent('/admin/tickets?request_type=%E6%8A%95%E8%AF%89')
  })

  it('degrades AI efficacy strip gracefully when getAiUsageStats fails without blocking dashboard', async () => {
    vi.mocked(getAiUsageStats).mockRejectedValueOnce(new Error('ai stats offline'))
    renderApp(
      <MemoryRouter initialEntries={['/admin/dashboard']}>
        <Routes>
          <Route path="/admin/dashboard" element={<DashboardPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByText('运营总览')).toBeInTheDocument()
    await waitFor(() => {
      expect(screen.getByText(/AI 用量统计暂不可用/)).toBeInTheDocument()
    })
    expect(screen.getByText('城市管理')).toBeInTheDocument()
  })

  it('navigates to ticket detail when clicking a recent ticket row description', async () => {
    const user = userEvent.setup()
    renderApp(
      <MemoryRouter initialEntries={['/admin/dashboard']}>
        <Routes>
          <Route path="/admin/dashboard" element={<DashboardPage />} />
          <Route path="/admin/tickets/:ticketId" element={<TicketsTargetEcho />} />
        </Routes>
      </MemoryRouter>,
    )

    const desc = await screen.findByText('幸福路路灯故障待核查')
    await user.click(desc)
    expect(await screen.findByTestId('tickets-target')).toHaveTextContent('/admin/tickets/QT2026112600000099')
  })

  it('drills into the same SLA population using the department ID', async () => {
    const user = userEvent.setup()
    renderApp(<MemoryRouter initialEntries={['/admin/dashboard']}><Routes>
      <Route path="/admin/dashboard" element={<DashboardPage />} />
      <Route path="/admin/tickets" element={<TicketsTargetEcho />} />
    </Routes></MemoryRouter>)
    await user.click(await screen.findByRole('link', { name: '城市管理' }))
    expect(await screen.findByTestId('tickets-target')).toHaveTextContent('/admin/tickets?department_id=7&sla_population=true')
  })

})
