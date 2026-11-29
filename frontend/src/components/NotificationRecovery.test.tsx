import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { getDeliveryStatus, listFailedDeliveries, replayDelivery, type DeliveryStatus } from '../api/aftercare'
import { renderApp } from '../test/render'
import { NotificationRecovery } from './NotificationRecovery'

vi.mock('../api/aftercare', () => ({
  getDeliveryStatus: vi.fn(), listFailedDeliveries: vi.fn(), replayDelivery: vi.fn(),
}))

it('shows the worker delivery receipt after the admin requests a retry', async () => {
  const failed: DeliveryStatus = {
    id: 'delivery-1', title: '复查通知', ticket_id: 'QT-25', status: 'failed',
    retry_count: 3, created_at: '2026-11-30T08:00:00Z', next_retry_at: '2026-11-30T08:05:00Z', sent_at: null,
  }
  vi.mocked(listFailedDeliveries).mockResolvedValueOnce({ items: [failed], total: 1 }).mockResolvedValue({ items: [], total: 0 })
  vi.mocked(replayDelivery).mockResolvedValue({ ...failed, status: 'pending', retry_count: 0 })
  vi.mocked(getDeliveryStatus).mockResolvedValue({ ...failed, status: 'sent', sent_at: '2026-11-30T09:00:00Z' })
  renderApp(<NotificationRecovery adminId={7} />)
  await userEvent.click(await screen.findByRole('button', { name: '重新投递' }))
  expect(vi.mocked(replayDelivery).mock.calls[0][0]).toEqual(failed)
  expect(await screen.findByText('复查通知 · 已送达', {}, { timeout: 5000 })).toBeVisible()
  expect(screen.queryByRole('button', { name: '重新投递' })).not.toBeInTheDocument()
})
