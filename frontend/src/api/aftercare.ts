import { api } from './client'
import { consumeSseStream, openSseFetch } from './sse'
import { getTicket } from './tickets'
import type { ApiSuccess, Appeal, AppealPage, FollowUpPage, FollowUpTask, NotificationChannel, NotificationItem, NotificationPage } from '../types'

export const notificationKeys={all:['notifications'] as const,list:(unreadOnly=false)=>['notifications','list',unreadOnly] as const}
export async function listNotifications(unreadOnly=false,page=1,pageSize=20){return (await api.get<ApiSuccess<NotificationPage>>('/notifications',{params:{unread_only:unreadOnly,page,page_size:pageSize}})).data.data}
export async function readNotification(id:string){return (await api.post<ApiSuccess<NotificationItem>>(`/notifications/${id}/read`)).data.data}
export async function readAllNotifications(){return (await api.post<ApiSuccess<{read_count:number}>>('/notifications/read-all')).data.data}
export async function listNotificationChannels(){return (await api.get<ApiSuccess<NotificationChannel[]>>('/notifications/channels')).data.data}

export interface DeliveryStatus {
  id: string
  title: string
  ticket_id: string | null
  event_type?: string | null
  error_message?: string | null
  status: 'pending' | 'failed' | 'sent'
  retry_count: number
  created_at: string
  next_retry_at: string | null
  sent_at: string | null
}

export async function listFailedDeliveries(page: number) {
  return (await api.get<ApiSuccess<{ items: DeliveryStatus[]; total: number }>>('/notifications/delivery/failed', {
    params: { page, page_size: 10 },
  })).data.data
}

export async function getDeliveryStatus(id: string) {
  return (await api.get<ApiSuccess<DeliveryStatus>>(`/notifications/delivery/items/${id}`)).data.data
}

export async function replayDelivery(item: DeliveryStatus) {
  return (await api.post<ApiSuccess<DeliveryStatus>>(`/notifications/delivery/items/${item.id}/replay`, {
    observed_retry_at: item.next_retry_at,
  })).data.data
}

export interface NotificationStreamCallbacks {
  lastEventId?: string
  signal?: AbortSignal
  onOpen?: () => void
  onUnreadCount?: (count: number) => void
  onNotification?: (item: NotificationItem, eventId?: string) => void
  onPing?: (ts: string) => void
  onStreamError?: (err: { code: string; message: string }) => void
}

export async function streamNotifications(
  callbacks: NotificationStreamCallbacks,
): Promise<{ lastEventId?: string; reason: 'eof' | 'error_event' }> {
  const { lastEventId, signal, onOpen, onUnreadCount, onNotification, onPing, onStreamError } = callbacks
  const response = await openSseFetch('/api/v1/notifications/stream', {
    method: 'GET',
    headers: lastEventId ? { 'Last-Event-ID': lastEventId } : undefined,
    signal,
    clearAuthOn401: true,
  })
  if (!response.body) {
    return { lastEventId, reason: 'eof' }
  }
  onOpen?.()
  let latestEventId = lastEventId
  let reason: 'eof' | 'error_event' = 'eof'
  await consumeSseStream(
    response.body,
    ev => {
      if (ev.id) latestEventId = ev.id
      if (!ev.data) return
      try {
        const parsed = JSON.parse(ev.data) as Record<string, unknown>
        if (ev.event === 'unread_count' && typeof parsed.unread_count === 'number') {
          onUnreadCount?.(parsed.unread_count)
        } else if (ev.event === 'notification') {
          onNotification?.(parsed as unknown as NotificationItem, ev.id)
        } else if (ev.event === 'ping' && typeof parsed.ts === 'string') {
          onPing?.(parsed.ts)
        } else if (ev.event === 'error') {
          reason = 'error_event'
          onStreamError?.({
            code: typeof parsed.code === 'string' ? parsed.code : 'STREAM_UNAVAILABLE',
            message: typeof parsed.message === 'string' ? parsed.message : '通知流暂时不可用，请回退轮询',
          })
        }
      } catch {
        // Ignore malformed SSE payload frames.
      }
    },
    signal,
  )
  return { lastEventId: latestEventId, reason }
}

interface AftercareSummary {
  appeals_by_status: Record<string, number>
  follow_ups_by_status: Record<string, number>
}

export const aftercareKeys = {
  all: ['aftercare'] as const,
  summary: (userId?: number) => ['aftercare', 'summary', userId] as const,
  appeals: (userId: number | undefined, page: number, status?: string) => ['aftercare', 'appeals', userId, page, status] as const,
  followups: (userId: number | undefined, page: number, status?: string) => ['aftercare', 'followups', userId, page, status] as const,
}
export async function getAftercareSummary(signal?: AbortSignal) {
  return (await api.get<ApiSuccess<AftercareSummary>>('/aftercare/summary', { signal })).data.data
}
export async function listAppeals(status: string | undefined, page: number, pageSize: number, signal?: AbortSignal) {
  return (await api.get<ApiSuccess<AppealPage>>('/appeals', { params: { status, page, page_size: pageSize }, signal })).data.data
}
export async function createAppeal(ticketId:string,payload:{reason:string;desired_resolution:string}){return (await api.post<ApiSuccess<Appeal>>(`/tickets/${ticketId}/appeals`,payload)).data.data}
export async function reviewAppeal(id:string,payload:{decision:'approved'|'rejected';review_comment:string;reprocess_instructions?:string}){return (await api.post<ApiSuccess<Appeal>>(`/appeals/${id}/review`,payload)).data.data}
export async function listFollowUps(status: string | undefined, page: number, pageSize: number, signal?: AbortSignal) {
  return (await api.get<ApiSuccess<FollowUpPage>>('/follow-ups', { params: { status, page, page_size: pageSize }, signal })).data.data
}
export async function recordPhoneFollowUp(task:FollowUpTask,payload:{contact_result:string;satisfaction?:string;outcome:string;notes:string}){const ticket=await getTicket(task.ticket_id);return (await api.post<ApiSuccess<FollowUpTask>>(`/follow-ups/${task.id}/phone-record`,{...payload,ticket_version:ticket.version})).data.data}
