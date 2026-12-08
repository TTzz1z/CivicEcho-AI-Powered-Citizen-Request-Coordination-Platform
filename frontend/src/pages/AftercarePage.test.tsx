import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderApp } from '../test/render'
import { getAftercareSummary, listAppeals, listFollowUps } from '../api/aftercare'
import { AftercarePage } from './AftercarePage'

vi.mock('../api/tickets', async () => {
  const actual = await vi.importActual<typeof import('../api/tickets')>('../api/tickets')
  return {
    ...actual,
    listTickets: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, page_size: 20 }),
  }
})

const authState = { user: { id: 4, role: 'admin', display_name: '管理员' } }

vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: authState.user }) }))

vi.mock('../api/aftercare', async () => {
  const actual = await vi.importActual<typeof import('../api/aftercare')>('../api/aftercare')
  return {
    ...actual,
    getAftercareSummary: vi.fn().mockResolvedValue({
      appeals_by_status: { submitted: 108, rejected: 1 },
      follow_ups_by_status: { pending: 22, in_progress: 4 },
    }),
    listFollowUps: vi.fn().mockResolvedValue({
      items: [
        {
          id: 'f1',
          ticket_id: 'QT2026071400000001',
          handling_round: 1,
          status: 'pending',
          due_at: '2026-07-16T10:00:00Z',
          created_at: '2026-07-14T10:00:00Z',
          updated_at: '2026-07-14T10:00:00Z',
          records: [],
        },
      ],
      page: 1,
      page_size: 100,
      total: 1,
    }),
    listAppeals: vi.fn(async (status?: string, page = 1) => {
      const result = {
      items: [
        {
          id: 'a1',
          appeal_no: 'QT2026071400000001-SS-1',
          ticket_id: 'QT2026071400000001',
          sequence: 1,
          status: 'submitted',
          reason: '首次处理没有覆盖夜间反复出现的问题',
          desired_resolution: '安排夜间复查',
          created_at: '2026-07-14T10:00:00Z',
          updated_at: '2026-07-14T10:00:00Z',
        },
        {
          id: 'a2',
          appeal_no: 'QT2026071400000002-SS-1',
          ticket_id: 'QT2026071400000002',
          sequence: 1,
          status: 'rejected',
          reason: '重复提交历史问题说明',
          desired_resolution: '重新派发',
          review_comment: '该事项已按标准核查办结，不予重复重办',
          created_at: '2026-07-13T09:00:00Z',
          updated_at: '2026-07-13T15:00:00Z',
        },
      ],
        page,
        page_size: 20,
        total: status === 'rejected' ? 1 : status === 'submitted' ? 108 : 109,
      }
      const matching = status ? result.items.filter(item => status.split(',').includes(item.status)) : result.items
      return { ...result, items: page === 1 ? matching : matching.slice(0, 1).map(item => ({ ...item, id: 'a3', appeal_no: '第二页申诉' })) }
    }),
    reviewAppeal: vi.fn(),
    recordPhoneFollowUp: vi.fn(),
    createAppeal: vi.fn(),
  }
})

describe('AftercarePage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authState.user = { id: 4, role: 'admin', display_name: '管理员' }
    vi.mocked(getAftercareSummary).mockResolvedValue({
      appeals_by_status: { submitted: 108, rejected: 1 },
      follow_ups_by_status: { pending: 22, in_progress: 4 },
    })
  })

  it('shows automatic follow-up and opens appeal review for administrators', async () => {
    renderApp(<MemoryRouter><AftercarePage /></MemoryRouter>)
    expect(await screen.findByText('待回访')).toBeInTheDocument()
    const detail = screen.getByLabelText('申诉案件详情')
    expect(within(detail).getByText('QT2026071400000001-SS-1')).toBeInTheDocument()
    await userEvent.click(within(detail).getByRole('button', { name: '审核申诉' }))
    expect(await screen.findByRole('dialog', { name: '申诉审核' })).toBeInTheDocument()
    expect(screen.getByLabelText('重新办理要求')).toBeInTheDocument()
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
  })

  it('supports split case selection, rejected stepper branch, status filter and KPI card linkage', async () => {
    renderApp(<MemoryRouter><AftercarePage /></MemoryRouter>)
    const detail = screen.getByLabelText('申诉案件详情')
    expect(await within(detail).findByText('QT2026071400000001-SS-1')).toBeInTheDocument()

    // Select second (rejected) appeal from left listbox
    const listbox = screen.getByRole('listbox', { name: '申诉案件列表' })
    await userEvent.click(within(listbox).getByRole('option', { name: /QT2026071400000002-SS-1/ }))
    expect(within(detail).getByRole('heading', { name: 'QT2026071400000002-SS-1' })).toBeInTheDocument()
    expect(within(detail).getByText('审核驳回')).toBeInTheDocument()
    expect(within(detail).getByText('该事项已按标准核查办结，不予重复重办')).toBeInTheDocument()

    // Click top KPI card "申诉待审核" to filter to submitted only
    const kpiStrip = screen.getByLabelText('实时状态统计')
    await userEvent.click(within(kpiStrip).getByRole('button', { name: /申诉待审核/ }))
    expect(await screen.findByRole('listbox', { name: '申诉案件列表' })).toBeInTheDocument()
    expect(within(screen.getByRole('listbox', { name: '申诉案件列表' })).getAllByRole('option')).toHaveLength(1)
    expect(within(detail).getByRole('heading', { name: 'QT2026071400000001-SS-1' })).toBeInTheDocument()

    // Switch via Segmented filter to 已驳回
    await userEvent.click(screen.getByText('已驳回', { selector: '.ant-segmented-item-label' }))
    expect(await screen.findByRole('listbox', { name: '申诉案件列表' })).toBeInTheDocument()
    expect(within(screen.getByRole('listbox', { name: '申诉案件列表' })).getAllByRole('option')).toHaveLength(1)
    expect(within(detail).getByRole('heading', { name: 'QT2026071400000002-SS-1' })).toBeInTheDocument()
  })

  it('renders scoped summary totals independently of pages and sends pagination to the server', async () => {
    renderApp(<MemoryRouter><AftercarePage /></MemoryRouter>)
    const summary = within(screen.getByLabelText('实时状态统计'))
    expect(await summary.findByRole('button', { name: /全部申诉.*109/ })).toBeInTheDocument()
    expect(summary.getByRole('button', { name: /待回访任务.*26/ })).toBeInTheDocument()
    await userEvent.click(await screen.findByTitle('2'))
    expect(await screen.findByRole('heading', { name: '第二页申诉' })).toBeInTheDocument()
    expect(listAppeals).toHaveBeenLastCalledWith(undefined, 2, 20, expect.any(AbortSignal))
    await userEvent.click(summary.getByRole('button', { name: /重新办理中/ }))
    expect(listAppeals).toHaveBeenLastCalledWith('approved,reprocessing', 1, 20, expect.any(AbortSignal))
  })

  it.each(['citizen', 'department_staff'])('keeps phone tasks hidden for %s', async role => {
    authState.user = { id: 8, role, display_name: '当前账号' }
    vi.mocked(getAftercareSummary).mockResolvedValue({ appeals_by_status: {}, follow_ups_by_status: {} })
    renderApp(<MemoryRouter><AftercarePage /></MemoryRouter>)
    expect(await screen.findByRole('button', { name: /^全部申诉\s*0$/ }, { timeout: 5_000 })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '自动回访任务' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '审核申诉' })).not.toBeInTheDocument()
    expect(listFollowUps).not.toHaveBeenCalled()
  })
})
