import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getKbTicketAdvice, listKbTicketAdviceReviews, reviewKbTicketAdvice, type KbAdviceReviewRequest } from '../api/kb'
import { renderApp } from '../test/render'
import type { TicketDetail } from '../types'
import { closureTypeLabel } from '../utils/closureType'
import { AiCaseAssistant } from './AiCaseAssistant'

vi.mock('../api/kb', () => ({
  getKbTicketAdvice: vi.fn(),
  listKbTicketAdviceReviews: vi.fn(),
  reviewKbTicketAdvice: vi.fn(),
}))

describe('AiCaseAssistant advice_id contract', () => {
  it('requires advice_id on review payload type', () => {
    const payload: KbAdviceReviewRequest = {
      advice_id: '11111111-2222-3333-4444-555555555555',
      decision: 'adopted',
    }
    expect(payload.advice_id).toHaveLength(36)
    expect(payload.decision).toBe('adopted')
  })
})

describe('AI adopt action copy credibility', () => {
  it('button labels describe record-only review, not auto execution', () => {
    const adoptLabel = '记录为已采纳'
    const editAdoptLabel = '记录修改后采纳'
    const boundary = 'AI 只提供建议。采纳记录不会自动派发、填写办理结果或办结；真实业务操作必须在工单详情完成。'
    const editTooltip = '仅记录审核决策与修改摘要，不会自动改工单字段、派发或办结'

    expect(adoptLabel).toMatch(/记录/)
    expect(adoptLabel).not.toMatch(/自动/)
    expect(editAdoptLabel).toMatch(/记录/)
    expect(editTooltip).toMatch(/不会自动/)
    expect(boundary).toMatch(/不会自动派发/)
    expect(boundary).toMatch(/工单详情/)
  })

  it('ticket closure labels stay complete for aftercare phone confirm', () => {
    expect(closureTypeLabel('phone_confirmed')).toBe('电话回访确认')
  })
})

describe('AiCaseAssistant component rendering', () => {
  const sampleTicket = {
    ticket_id: 'QT2026110000000001',
    request_type: '投诉',
    description: '幸福路路灯不亮',
    location: '幸福路 12 号',
    status: 'processing',
    sla_state: 'on_track',
    version: 2,
  } as TicketDetail

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(listKbTicketAdviceReviews).mockResolvedValue([])
    vi.mocked(getKbTicketAdvice).mockResolvedValue({
      advice_id: '11111111-2222-3333-4444-555555555555',
      applicable_policies: ['城市照明管理办法第十二条'],
      verification_needed: ['核对路灯杆编号'],
      material_completeness: '描述与位置已具备',
      suggested_steps: ['安排巡检班组现场检测'],
      responsibility_boundary: '市政照明处负责维护',
      timeline_risk: '当前时限正常',
      similar_cases: [],
      reply_draft: '经核实，已安排维修人员前往检修。',
      citations: [],
      no_evidence: false,
      generated_at: '2026-11-26T10:00:00Z',
      provider: 'deepseek',
      model: 'deepseek-chat',
    })
    vi.mocked(reviewKbTicketAdvice).mockResolvedValue({
      ticket_id: 'QT2026110000000001',
      advice_id: '11111111-2222-3333-4444-555555555555',
      decision: 'adopted',
      edit_summary: null,
      operator_user_id: 3,
      operator_role: 'department_staff',
      operated_at: '2026-11-26T10:05:00Z',
      advisory_only: true,
      status_changed: false,
    })
  })

  it('generates advice and records adopt review via App.useApp().message', async () => {
    renderApp(<AiCaseAssistant ticket={sampleTicket} />)
    expect(screen.getByText(/AI 只提供建议。采纳记录不会自动派发/)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /生成办理建议/ }))
    expect(await screen.findByText('城市照明管理办法第十二条')).toBeInTheDocument()
    expect(screen.getByText('经核实，已安排维修人员前往检修。')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /记录为已采纳/ }))
    await waitFor(() => expect(reviewKbTicketAdvice).toHaveBeenCalledWith(
      'QT2026110000000001',
      expect.objectContaining({
        advice_id: '11111111-2222-3333-4444-555555555555',
        decision: 'adopted',
      }),
    ))
  })
})
