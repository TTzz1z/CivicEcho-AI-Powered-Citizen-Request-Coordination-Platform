import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderApp } from '../test/render'
import { readAllNotifications, readNotification } from '../api/aftercare'
import { NotificationsPage } from './NotificationsPage'

vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 1, role: 'citizen', display_name: '市民' } }) }))

vi.mock('../api/aftercare', async () => {
  const actual = await vi.importActual<typeof import('../api/aftercare')>('../api/aftercare')
  return {
    ...actual,
    listNotifications: vi.fn().mockResolvedValue({
      items: [
        {
          id: 'n1',
          ticket_id: 'QT2026071400000001',
          event_type: 'awaiting_confirmation',
          channel: 'in_app',
          title: '等待市民确认',
          content: '请查看办理结果并确认',
          status: 'unread',
          delivery_status: 'delivered',
          created_at: new Date().toISOString(),
        },
        {
          id: 'n2',
          ticket_id: 'QT2026071400000002',
          event_type: 'ticket_due_soon',
          channel: 'in_app',
          title: '工单临期预警',
          content: '工单剩余办理时间不足 4 小时',
          status: 'read',
          delivery_status: 'delivered',
          created_at: '2026-07-14T10:00:00Z',
        },
      ],
      page: 1,
      page_size: 20,
      total: 2,
      unread_count: 1,
    }),
    listNotificationChannels: vi.fn().mockResolvedValue([
      { channel: 'in_app', label: '站内通知', enabled: true, phase: 'P1' },
      { channel: 'sms', label: '短信', enabled: false, phase: 'reserved' },
    ]),
    readNotification: vi.fn().mockResolvedValue({}),
    readAllNotifications: vi.fn().mockResolvedValue({ read_count: 1 }),
  }
})

describe('NotificationsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('shows split inbox, reserved channels in side card, and supports mark all read', async () => {
    renderApp(<MemoryRouter><NotificationsPage /></MemoryRouter>)
    const detailAside = screen.getByLabelText('通知详情与推送渠道')
    expect(await within(detailAside).findByRole('heading', { name: '等待市民确认' })).toBeInTheDocument()
    expect(within(detailAside).getByText('站内通知 · 已启用')).toBeInTheDocument()
    expect(within(detailAside).getByText('短信 · 已预留')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /全部已读/ }))
    await waitFor(() => expect(readAllNotifications).toHaveBeenCalled())
  })

  it('switches selected message in detail pane, filters by event category, and marks single read', async () => {
    renderApp(<MemoryRouter><NotificationsPage /></MemoryRouter>)
    const detailAside = screen.getByLabelText('通知详情与推送渠道')
    expect(await within(detailAside).findByText('QT2026071400000001')).toBeInTheDocument()

    await userEvent.click(within(detailAside).getByRole('button', { name: '标为已读' }))
    await waitFor(() => expect(vi.mocked(readNotification).mock.calls[0]?.[0]).toBe('n1'))

    const listbox = screen.getByRole('listbox', { name: '消息收件箱' })
    const secondOption = within(listbox).getByRole('option', { name: /工单临期预警/ })
    await userEvent.click(secondOption)
    expect(within(detailAside).getByRole('heading', { name: '工单临期预警' })).toBeInTheDocument()
    expect(within(detailAside).getByText('QT2026071400000002')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '时限预警' }))
    expect(within(listbox).getAllByRole('option')).toHaveLength(1)
    expect(within(listbox).queryByText('等待市民确认')).not.toBeInTheDocument()
  })
})
