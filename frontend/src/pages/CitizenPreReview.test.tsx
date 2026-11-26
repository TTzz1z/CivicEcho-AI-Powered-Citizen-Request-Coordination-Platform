import { cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { preReview, type PreReviewData } from '../api/intelligence'
import { createTicket } from '../api/tickets'
import { renderApp } from '../test/render'
import { saveChatDraft } from '../utils/chatStorage'
import { CitizenPreReview } from './CitizenPreReview'

vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 18, username: 'citizen_demo', display_name: '演示市民', role: 'citizen' as const },
  }),
}))

vi.mock('../api/intelligence', () => ({
  preReview: vi.fn(),
}))

vi.mock('../api/tickets', () => ({
  createTicket: vi.fn(),
}))

const samplePreReview: PreReviewData = {
  identified_type: '投诉',
  identified_location: '幸福路社区3号楼旁',
  identified_time: '近三天',
  identified_target: '市政路灯',
  impact: '影响居民夜间出行安全',
  urgency_hint: '涉及夜间出行安全，建议优先处理',
  missing_fields: ['具体地点'],
  field_tips: { 具体地点: '请补充精确到楼栋或路口的详细位置' },
  normalized_description: '市民反映幸福路社区3号楼旁市政路灯近三日持续不亮，存在夜间出行安全隐患，请求尽快检修恢复。',
  recommended_department: '城市管理行政执法局',
  department_reason: '道路照明设施维护属于城市管理部门职责范围',
  provider: 'deepseek',
  advisory_only: true,
}

describe('CitizenPreReview', () => {
  afterEach(cleanup)

  beforeEach(() => {
    localStorage.clear()
    vi.clearAllMocks()
    vi.mocked(preReview).mockResolvedValue(samplePreReview)
    vi.mocked(createTicket).mockResolvedValue({
      ticket: { ticket_id: 'QT2026112600000099' } as never,
      idempotent_replay: false,
    })
  })

  it('omits English uppercase eyebrow, removes legacy teal icon color, and restores saved draft', async () => {
    saveChatDraft('tingting_pre_review_draft_18', {
      description: '草稿中的路灯报修问题',
      request_type: '求助',
    })

    const { container } = renderApp(
      <MemoryRouter>
        <CitizenPreReview />
      </MemoryRouter>,
    )

    expect(screen.queryByText('PRE-SUBMISSION CHECK')).not.toBeInTheDocument()
    expect(container.innerHTML).not.toContain('#167c72')
    expect(await screen.findByDisplayValue('草稿中的路灯报修问题')).toBeInTheDocument()

    const topGroup = screen.getByRole('radiogroup', { name: '诉求类型' })
    await waitFor(() => expect(within(topGroup).getByRole('radio', { name: '求助' })).toHaveAttribute('aria-checked', 'true'))
  })

  it('uses directly editable controls without pencil buttons and submits edited values', async () => {
    const user = userEvent.setup()
    const { container } = renderApp(
      <MemoryRouter initialEntries={['/citizen/intelligence']}>
        <Routes>
          <Route path="/citizen/intelligence" element={<CitizenPreReview />} />
          <Route path="/citizen/tickets/:ticketId" element={<div>工单详情页</div>} />
        </Routes>
      </MemoryRouter>,
    )

    await user.type(screen.getByLabelText('诉求描述'), '幸福路社区3号楼旁路灯连续三天不亮')
    await user.click(screen.getByRole('button', { name: /开始智能预审/ }))

    expect(await screen.findByText('AI 识别与核对')).toBeInTheDocument()
    // No legacy pencil edit icons anywhere in the review card
    expect(container.querySelector('.anticon-edit')).toBeNull()

    // Directly switch request type pill & edit inputs without clicking an edit button
    const reviewGroup = screen.getByRole('radiogroup', { name: '核对诉求类型' })
    expect(within(reviewGroup).getByRole('radio', { name: '投诉' })).toHaveAttribute('aria-checked', 'true')
    await user.click(within(reviewGroup).getByRole('radio', { name: '求助' }))
    expect(within(reviewGroup).getByRole('radio', { name: '求助' })).toHaveAttribute('aria-checked', 'true')

    const locInput = screen.getByLabelText('核对发生地点')
    await user.clear(locInput)
    await user.type(locInput, '幸福路社区3号楼东侧路口')

    const targetInput = screen.getByLabelText('核对涉及对象')
    await user.clear(targetInput)
    await user.type(targetInput, '市政照明设施')

    const timeInput = screen.getByLabelText('核对发生时间')
    await user.clear(timeInput)
    await user.type(timeInput, '2026年11月24日晚起')

    const normArea = screen.getByLabelText('规范化诉求描述')
    expect(normArea).toHaveValue(samplePreReview.normalized_description)

    await user.click(screen.getByRole('button', { name: /确认提交工单/ }))

    await waitFor(() => {
      expect(createTicket).toHaveBeenCalledWith(expect.objectContaining({
        request_type: '求助',
        location: '幸福路社区3号楼东侧路口',
        target: '市政照明设施',
        occurred_at_text: '2026年11月24日晚起',
        description: samplePreReview.normalized_description,
        source: 'web-pre-review',
      }))
    })
    expect(await screen.findByText('工单详情页')).toBeInTheDocument()
  })

  it('allows switching to original description before submission', async () => {
    const user = userEvent.setup()
    renderApp(
      <MemoryRouter initialEntries={['/citizen/intelligence']}>
        <Routes>
          <Route path="/citizen/intelligence" element={<CitizenPreReview />} />
          <Route path="/citizen/tickets/:ticketId" element={<div>工单详情页</div>} />
        </Routes>
      </MemoryRouter>,
    )

    const originalText = '小区北门垃圾桶清运不及时，气味较大'
    await user.type(screen.getByLabelText('诉求描述'), originalText)
    await user.click(screen.getByRole('button', { name: /开始智能预审/ }))
    expect(await screen.findByText('规范化诉求描述')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '保留原文' }))
    expect(screen.getByLabelText('规范化诉求描述')).toHaveValue(originalText)

    await user.click(screen.getByRole('button', { name: /确认提交工单/ }))
    await waitFor(() => {
      expect(createTicket).toHaveBeenCalledWith(expect.objectContaining({
        description: originalText,
      }))
    })
  })
})
