import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderApp } from '../test/render'
import { AftercarePage } from './AftercarePage'

const authState = { user: { id: 4, role: 'admin', display_name: '管理员' } }

vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: authState.user }) }))

vi.mock('../api/aftercare', async () => {
  const actual = await vi.importActual<typeof import('../api/aftercare')>('../api/aftercare')
  return {
    ...actual,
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
    listAppeals: vi.fn().mockResolvedValue({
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
      page: 1,
      page_size: 100,
      total: 2,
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
    expect(within(listbox).getAllByRole('option')).toHaveLength(1)
    expect(within(detail).getByRole('heading', { name: 'QT2026071400000001-SS-1' })).toBeInTheDocument()

    // Switch via Segmented filter to 已驳回
    await userEvent.click(screen.getByText('已驳回', { selector: '.ant-segmented-item-label' }))
    expect(within(listbox).getAllByRole('option')).toHaveLength(1)
    expect(within(detail).getByRole('heading', { name: 'QT2026071400000002-SS-1' })).toBeInTheDocument()
  })
})
