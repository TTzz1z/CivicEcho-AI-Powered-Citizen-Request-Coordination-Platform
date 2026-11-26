import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getAiUsageLogs, getAiUsageStats, type AiUsageStats } from '../api/aiUsage'
import { renderApp } from '../test/render'
import { AdminAiUsagePage, formatLatencyMs } from './AdminAiUsagePage'

vi.mock('../api/aiUsage', () => ({
  getAiUsageStats: vi.fn(),
  getAiUsageLogs: vi.fn(),
}))

const mockStats: AiUsageStats = {
  total_calls: 1280,
  total_input_tokens: 94200,
  total_output_tokens: 31500,
  total_tokens: 125700,
  total_cost_rmb: 1.8642,
  cache_hit_count: 320,
  cache_hit_rate: 0.25,
  rate_limited_count: 2,
  degraded_count: 4,
  failed_count: 1,
  out_of_scope_blocked_count: 9,
  usage_unavailable_count: 3,
  avg_latency_ms: 1222.39,
  by_route: [{ route: 'policy_rag', calls: 500, tokens: 60000, cost: 0.85 }],
  by_role: [{ role: 'citizen', calls: 900, tokens: 80000, cost: 1.1 }],
  by_tier: [{ tier: 'llm_lite', calls: 1000, tokens: 100000, cost: 1.2 }],
  by_capability: [{ capability: 'triage_assistant', calls: 240, tokens: 35000, cost: 0.45 }],
  by_provider: [{ provider: 'deepseek', calls: 1200, tokens: 125700, cost: 1.8642 }],
  by_model: [{ model: 'deepseek-chat', calls: 1200, tokens: 125700, cost: 1.8642 }],
  by_degrade_reason: [{ reason: 'budget_exceeded', count: 4 }],
  timeseries: [],
}

describe('AdminAiUsagePage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getAiUsageStats).mockResolvedValue(mockStats)
    vi.mocked(getAiUsageLogs).mockResolvedValue({ items: [], total: 0, page: 1, page_size: 20 })
  })

  it('formats latency into friendly integer ms or seconds', () => {
    expect(formatLatencyMs(0)).toBe('0 ms')
    expect(formatLatencyMs(426.7)).toBe('427 ms')
    expect(formatLatencyMs(1222.39)).toBe('1.2s')
  })

  it('renders 5-metric monochrome KPI strip and health summary without raw technical copy', async () => {
    renderApp(<AdminAiUsagePage />)

    expect(screen.getByRole('heading', { level: 1, name: 'AI 用量与安全' })).toBeInTheDocument()
    expect(screen.queryByText('AI USAGE & SAFETY')).not.toBeInTheDocument()

    expect(await screen.findByText('总调用次数')).toBeInTheDocument()
    expect(screen.getByText('1,280')).toBeInTheDocument()
    expect(screen.getByText('125,700')).toBeInTheDocument()
    expect(screen.getByText('¥1.86')).toBeInTheDocument()
    expect(screen.getByText('1.2s')).toBeInTheDocument()
    expect(screen.getByText('降级与拦截数')).toBeInTheDocument()
    expect(screen.getByText('13')).toBeInTheDocument()

    expect(screen.getByText('安全与成本健康摘要')).toBeInTheDocument()
    expect(screen.getByText('25.0%')).toBeInTheDocument()
    expect(screen.getByText('用量未上报')).toBeInTheDocument()
    expect(screen.getByText('按功能能力统计')).toBeInTheDocument()

    expect(screen.queryByText('Token 缺失行数')).not.toBeInTheDocument()
    expect(screen.queryByText('按能力 (capability) 统计')).not.toBeInTheDocument()
    expect(screen.queryByText(/1,222\.39/)).not.toBeInTheDocument()
  })

  it('shows clean Chinese safety metrics and degrade reason mapping in Safety tab', async () => {
    renderApp(<AdminAiUsagePage />)
    await screen.findByText('总调用次数')

    await userEvent.click(screen.getByRole('tab', { name: '安全与降级' }))
    expect(await screen.findByText('安全与降级指标')).toBeInTheDocument()
    expect(screen.getByText('超出预算上限')).toBeInTheDocument()
    expect(screen.queryByText('Token 缺失行数')).not.toBeInTheDocument()
  })

  it('re-queries stats when switching time range', async () => {
    renderApp(<AdminAiUsagePage />)
    await screen.findByText('总调用次数')
    expect(getAiUsageStats).toHaveBeenCalledWith(7)

    await userEvent.click(screen.getByRole('combobox', { name: '用量统计时段' }))
    await userEvent.click(await screen.findByText('最近 30 天'))
    await waitFor(() => expect(getAiUsageStats).toHaveBeenCalledWith(30))
  })
})
