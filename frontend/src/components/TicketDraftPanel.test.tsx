import { useState } from 'react'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderApp } from '../test/render'
import { TicketDraftPanel, type DraftState } from './TicketDraftPanel'

const authState: { user: { id: number; role: string; phone?: string | null } | null } = {
  user: null,
}

vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({ user: authState.user }),
}))

vi.mock('../api/intelligence', () => ({
  preReview: vi.fn(),
}))

vi.mock('../api/tickets', () => ({
  createTicket: vi.fn(),
}))

import { preReview } from '../api/intelligence'
import { createTicket } from '../api/tickets'

function DraftHarness({ initial, onSubmitted = vi.fn() }: { initial: DraftState; onSubmitted?: (id: string) => void }) {
  const [draft, setDraft] = useState<DraftState>(initial)
  return (
    <MemoryRouter>
      <TicketDraftPanel draft={draft} missing={[]} onChange={setDraft} onSubmitted={onSubmitted} />
    </MemoryRouter>
  )
}

describe('TicketDraftPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authState.user = null
  })

  it('supports direct editing, radio type switch, quick-fill location and submit validation', async () => {
    const onSubmitted = vi.fn()
    vi.mocked(createTicket).mockResolvedValueOnce({ ticket: { ticket_id: 'QT2026112600000001' } } as never)
    renderApp(<DraftHarness initial={{ request_type: '投诉', description: '社区门口路灯连续三天未亮' }} onSubmitted={onSubmitted} />)

    expect(screen.getByText('还差 1 项必填')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /编辑发生地点/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /确认提交工单/ })).toBeDisabled()

    await userEvent.click(screen.getByRole('radio', { name: '咨询' }))
    expect(screen.getByRole('radio', { name: '咨询' })).toHaveAttribute('aria-checked', 'true')

    await userEvent.click(screen.getByRole('button', { name: '咨询可填：不适用' }))
    expect(screen.getByLabelText('发生地点')).toHaveValue('不适用')
    expect(screen.getByText('已就绪 · 可提交')).toBeInTheDocument()

    await userEvent.type(screen.getByLabelText('发生时间'), '近三天')
    await userEvent.type(screen.getByLabelText('涉及对象'), '市政路灯')
    await userEvent.click(screen.getByRole('button', { name: /确认提交工单/ }))

    expect(createTicket).toHaveBeenCalledWith(expect.objectContaining({
      request_type: '咨询',
      description: '社区门口路灯连续三天未亮',
      location: '不适用',
      occurred_at_text: '近三天',
      target: '市政路灯',
    }))
    expect(await screen.findByText('QT2026112600000001')).toBeInTheDocument()
    expect(onSubmitted).toHaveBeenCalledWith('QT2026112600000001')
  })

  it('prefills logged-in citizen phone, shows compact helper, validates contact and toggles normalized text', async () => {
    authState.user = { id: 5, role: 'citizen', phone: '13800138000' }
    vi.mocked(preReview).mockResolvedValueOnce({ normalized_description: '【规范版】幸福路 3 号楼路灯持续故障，请核查维修。' } as never)
    vi.mocked(createTicket).mockResolvedValueOnce({ ticket: { ticket_id: 'QT2026112600000002' } } as never)

    renderApp(<DraftHarness initial={{ request_type: '求助', description: '幸福路路灯坏了', location: '幸福路3号楼' }} />)

    const contactInput = screen.getByLabelText('联系方式')
    expect(contactInput).toHaveValue('13800138000')
    expect(screen.getByText('已绑定市民账号，可留空或修改')).toBeInTheDocument()

    await userEvent.clear(contactInput)
    await userEvent.type(contactInput, '12345')
    expect(screen.getByText('请输入有效的 11 位手机号或邮箱')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /确认提交工单/ })).toBeDisabled()

    await userEvent.clear(contactInput)
    await userEvent.type(contactInput, '13900139000')
    expect(screen.getByRole('button', { name: /确认提交工单/ })).toBeEnabled()

    await userEvent.click(screen.getByRole('button', { name: '生成规范描述' }))
    expect(await screen.findByText('【规范版】幸福路 3 号楼路灯持续故障，请核查维修。')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '使用规范版' })).toHaveAttribute('aria-pressed', 'true')

    await userEvent.click(screen.getByRole('button', { name: /确认提交工单/ }))
    expect(createTicket).toHaveBeenCalledWith(expect.objectContaining({
      description: '【规范版】幸福路 3 号楼路灯持续故障，请核查维修。',
      contact: '13900139000',
    }))
  })
})
