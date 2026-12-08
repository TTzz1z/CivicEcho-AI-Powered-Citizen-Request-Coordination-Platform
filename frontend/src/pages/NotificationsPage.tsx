import { useEffect, useMemo, useState } from 'react'
import { Badge, Button, Empty, Pagination, Segmented, Space, Spin, Tag } from 'antd'
import {
  ArrowRightOutlined,
  AuditOutlined,
  CheckCircleOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  ExclamationCircleOutlined,
  FileTextOutlined,
  LinkOutlined,
} from '@ant-design/icons'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import dayjs from 'dayjs'
import { useNavigate } from 'react-router-dom'
import { listNotificationChannels, listNotifications, notificationKeys, readAllNotifications, readNotification } from '../api/aftercare'
import { useAuth } from '../auth/AuthContext'
import { ErrorState } from '../components/ErrorState'
import { PageHeader } from '../components/PageHeader'
import { NotificationRecovery } from '../components/NotificationRecovery'
import { WorkspaceError } from '../components/WorkspaceState'
import type { NotificationItem } from '../types'

type CategoryKey = 'all' | 'sla' | 'workflow' | 'appeal'

const CATEGORY_OPTIONS: { key: CategoryKey; label: string }[] = [
  { key: 'all', label: '全部类型' },
  { key: 'sla', label: '时限预警' },
  { key: 'workflow', label: '工单流转' },
  { key: 'appeal', label: '申诉回访' },
]

const eventLabels: Record<string, string> = {
  ticket_created: '工单创建',
  ticket_accepted: '受理登记',
  supplement_required: '补充材料',
  ticket_assigned: '派发办理',
  ticket_due_soon: '时限提醒',
  ticket_overdue: '已超时预警',
  sla_due_soon: '时限提醒',
  sla_overdue: '已超时预警',
  processing_completed: '处理完成',
  awaiting_confirmation: '待市民确认',
  ticket_closed: '已办结',
  appeal_submitted: '新申诉',
  appeal_approved: '申诉通过',
  appeal_rejected: '申诉结果',
  appeal_completed: '重办完成',
  appeal_prompt: '申诉提示',
  review_requested: '待复核',
  dispatch_returned: '待重新派发',
  department_returned: '退回补充',
  summary_waiting: '待汇总',
}

const eventColors: Record<string, string> = {
  ticket_created: 'blue',
  ticket_accepted: 'blue',
  supplement_required: 'orange',
  ticket_assigned: 'geekblue',
  ticket_due_soon: 'red',
  ticket_overdue: 'red',
  sla_due_soon: 'red',
  sla_overdue: 'red',
  processing_completed: 'green',
  awaiting_confirmation: 'gold',
  ticket_closed: 'green',
  appeal_submitted: 'purple',
  appeal_approved: 'green',
  appeal_rejected: 'red',
  appeal_completed: 'cyan',
  appeal_prompt: 'orange',
  review_requested: 'blue',
  dispatch_returned: 'orange',
  department_returned: 'orange',
}

function classifyEvent(eventType: string): Exclude<CategoryKey, 'all'> {
  if (eventType.includes('due_soon') || eventType.includes('overdue') || eventType.startsWith('sla_')) return 'sla'
  if (eventType.startsWith('appeal_') || eventType.startsWith('follow_up')) return 'appeal'
  return 'workflow'
}

function getEventVisual(eventType: string): { tone: 'sla' | 'done' | 'warn' | 'appeal' | 'flow'; icon: JSX.Element } {
  if (classifyEvent(eventType) === 'sla') {
    return { tone: 'sla', icon: <ClockCircleOutlined aria-hidden="true" /> }
  }
  if (eventType === 'processing_completed' || eventType === 'ticket_closed' || eventType === 'appeal_approved' || eventType === 'appeal_completed') {
    return { tone: 'done', icon: <CheckCircleOutlined aria-hidden="true" /> }
  }
  if (eventType === 'supplement_required' || eventType === 'awaiting_confirmation' || eventType === 'appeal_prompt' || eventType === 'appeal_rejected') {
    return { tone: 'warn', icon: <ExclamationCircleOutlined aria-hidden="true" /> }
  }
  if (classifyEvent(eventType) === 'appeal') {
    return { tone: 'appeal', icon: <AuditOutlined aria-hidden="true" /> }
  }
  return { tone: 'flow', icon: <FileTextOutlined aria-hidden="true" /> }
}

function formatShortTime(iso: string): string {
  const dt = dayjs(iso)
  if (!dt.isValid()) return ''
  return dt.isSame(dayjs(), 'day') ? dt.format('HH:mm') : dt.format('MM-DD')
}

function groupByDate(items: NotificationItem[]): { label: string; items: NotificationItem[] }[] {
  const today = dayjs()
  const yesterday = today.subtract(1, 'day')
  const buckets: Record<'今天' | '昨天' | '更早', NotificationItem[]> = { 今天: [], 昨天: [], 更早: [] }
  for (const item of items) {
    const dt = dayjs(item.created_at)
    if (dt.isSame(today, 'day')) buckets['今天'].push(item)
    else if (dt.isSame(yesterday, 'day')) buckets['昨天'].push(item)
    else buckets['更早'].push(item)
  }
  return (['今天', '昨天', '更早'] as const)
    .filter(label => buckets[label].length > 0)
    .map(label => ({ label, items: buckets[label] }))
}

export function NotificationsPage() {
  const { user } = useAuth()
  const nav = useNavigate()
  const qc = useQueryClient()
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [category, setCategory] = useState<CategoryKey>('all')
  const [page, setPage] = useState(1)
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const query = useQuery({
    queryKey: [...notificationKeys.list(unreadOnly), page],
    queryFn: () => listNotifications(unreadOnly, page, 20),
    refetchInterval: 30_000,
  })
  const channels = useQuery({ queryKey: ['notifications', 'channels'], queryFn: listNotificationChannels })
  const readOne = useMutation({
    mutationFn: readNotification,
    onSuccess: () => qc.invalidateQueries({ queryKey: notificationKeys.all }),
  })
  const readAll = useMutation({
    mutationFn: readAllNotifications,
    onSuccess: () => qc.invalidateQueries({ queryKey: notificationKeys.all }),
  })

  const rawItems = query.data?.items ?? []
  const filteredItems = useMemo(
    () => (category === 'all' ? rawItems : rawItems.filter(item => classifyEvent(item.event_type) === category)),
    [rawItems, category],
  )
  const groups = useMemo(() => groupByDate(filteredItems), [filteredItems])

  useEffect(() => {
    if (!filteredItems.length) {
      setSelectedId(null)
      return
    }
    if (!selectedId || !filteredItems.some(item => item.id === selectedId)) {
      setSelectedId(filteredItems[0].id)
    }
  }, [filteredItems, selectedId])

  const selected = useMemo(
    () => filteredItems.find(item => item.id === selectedId) ?? filteredItems[0] ?? null,
    [filteredItems, selectedId],
  )

  const ticketPath = (id: string) => `/${user?.role === 'department_staff' ? 'department' : user?.role}/tickets/${id}`
  const openTicket = (item: NotificationItem) => {
    if (!item.ticket_id) return
    if (item.status === 'unread') readOne.mutate(item.id)
    nav(ticketPath(item.ticket_id))
  }

  return (
    <div className="notification-page">
      <PageHeader
        title="通知中心"
        description="集中查看工单进度、时限提醒和申诉结果。"
        extra={
          <Space>
            <Badge count={query.data?.unread_count || 0} overflowCount={99} />
            <Button
              icon={<CheckOutlined />}
              disabled={!query.data?.unread_count}
              loading={readAll.isPending}
              onClick={() => readAll.mutate()}
            >
              全部已读
            </Button>
          </Space>
        }
      />

      {(readAll.isError || readOne.isError) && (
        <WorkspaceError error={readAll.error ?? readOne.error} fallback="无法标记通知，请重试" />
      )}

      {user?.role === 'admin' && <NotificationRecovery adminId={user.id} />}

      <div className="inbox-toolbar surface">
        <Segmented
          aria-label="通知范围"
          value={unreadOnly ? 'unread' : 'all'}
          options={[
            { label: '全部通知', value: 'all' },
            { label: '仅未读', value: 'unread' },
          ]}
          onChange={value => {
            setUnreadOnly(value === 'unread')
            setPage(1)
          }}
        />
        <div className="inbox-category-pills" role="group" aria-label="事件分类">
          {CATEGORY_OPTIONS.map(opt => (
            <button
              key={opt.key}
              type="button"
              className={`inbox-cat-pill${category === opt.key ? ' is-active' : ''}`}
              aria-pressed={category === opt.key}
              onClick={() => setCategory(opt.key)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {query.isError ? (
        <ErrorState error={query.error} retry={() => { void query.refetch() }} />
      ) : (
        <div className="inbox-layout">
          <section className="inbox-feed surface" aria-label="通知列表">
            {query.isLoading ? (
              <div className="inbox-loading">
                <Spin />
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="inbox-empty">
                <Empty description={category === 'all' ? '暂无通知' : '当前分类暂无通知'} />
              </div>
            ) : (
              <div className="inbox-groups" role="listbox" aria-label="消息收件箱">
                {groups.map(group => (
                  <div key={group.label} className="inbox-group">
                    <div className="inbox-group-head">{group.label}</div>
                    {group.items.map(item => {
                      const visual = getEventVisual(item.event_type)
                      const isSelected = selected?.id === item.id
                      const isUnread = item.status === 'unread'
                      return (
                        <div
                          key={item.id}
                          role="option"
                          tabIndex={0}
                          aria-selected={isSelected}
                          className={`inbox-row${isSelected ? ' is-selected' : ''}${isUnread ? ' is-unread' : ''}`}
                          onClick={() => setSelectedId(item.id)}
                          onKeyDown={e => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault()
                              setSelectedId(item.id)
                            }
                          }}
                        >
                          <div className={`inbox-row-icon tone-${visual.tone}`}>{visual.icon}</div>
                          <div className="inbox-row-body">
                            <div className="inbox-row-top">
                              <span className="inbox-row-title-wrap">
                                {isUnread && <span className="inbox-unread-dot" aria-label="未读" />}
                                <span className="inbox-row-title">{item.title}</span>
                              </span>
                              <time className="inbox-row-time" dateTime={item.created_at}>
                                {formatShortTime(item.created_at)}
                              </time>
                            </div>
                            <p className="inbox-row-preview">{item.content}</p>
                            <div className="inbox-row-mobile-actions">
                              <Tag color={eventColors[item.event_type]}>
                                {eventLabels[item.event_type] || item.event_type}
                              </Tag>
                              <div className="inbox-row-mobile-btns">
                                {item.ticket_id && (
                                  <Button
                                    size="small"
                                    type="link"
                                    icon={<LinkOutlined />}
                                    onClick={e => {
                                      e.stopPropagation()
                                      openTicket(item)
                                    }}
                                  >
                                    查看工单
                                  </Button>
                                )}
                                {isUnread && (
                                  <Button
                                    size="small"
                                    type="text"
                                    onClick={e => {
                                      e.stopPropagation()
                                      readOne.mutate(item.id)
                                    }}
                                  >
                                    标为已读
                                  </Button>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ))}
              </div>
            )}

            {(query.data?.total || 0) > 20 && (
              <div className="inbox-pagination">
                <Pagination
                  current={page}
                  pageSize={20}
                  total={query.data?.total}
                  showSizeChanger={false}
                  size="small"
                  onChange={setPage}
                />
              </div>
            )}
          </section>

          <aside className="inbox-aside" aria-label="通知详情与推送渠道">
            <div className="inbox-detail surface">
              {selected ? (
                <>
                  <div className="inbox-detail-head">
                    <div className={`inbox-detail-icon tone-${getEventVisual(selected.event_type).tone}`}>
                      {getEventVisual(selected.event_type).icon}
                    </div>
                    <div className="inbox-detail-meta">
                      <div className="inbox-detail-title-row">
                        <h2 className="inbox-detail-title">{selected.title}</h2>
                        <span className={`inbox-read-pill ${selected.status === 'unread' ? 'is-unread' : 'is-read'}`}>
                          {selected.status === 'unread' ? '未读' : '已读'}
                        </span>
                      </div>
                      <div className="inbox-detail-sub">
                        <Tag color={eventColors[selected.event_type]}>
                          {eventLabels[selected.event_type] || selected.event_type}
                        </Tag>
                        <time className="inbox-detail-time" dateTime={selected.created_at}>
                          <ClockCircleOutlined aria-hidden="true" />{' '}
                          {dayjs(selected.created_at).format('YYYY-MM-DD HH:mm')}
                        </time>
                      </div>
                    </div>
                  </div>

                  <div className="inbox-detail-body">{selected.content}</div>

                  {selected.ticket_id ? (
                    <div className="inbox-ticket-bar">
                      <div className="inbox-ticket-info">
                        <span className="inbox-ticket-label">关联工单</span>
                        <span className="inbox-ticket-id">{selected.ticket_id}</span>
                      </div>
                      <Space wrap>
                        {selected.status === 'unread' && (
                          <Button
                            loading={readOne.isPending}
                            onClick={() => readOne.mutate(selected.id)}
                          >
                            标为已读
                          </Button>
                        )}
                        <Button
                          type="primary"
                          icon={<ArrowRightOutlined />}
                          iconPlacement="end"
                          onClick={() => openTicket(selected)}
                        >
                          前往工单详情
                        </Button>
                      </Space>
                    </div>
                  ) : selected.status === 'unread' ? (
                    <div className="inbox-detail-actions">
                      <Button loading={readOne.isPending} onClick={() => readOne.mutate(selected.id)}>
                        标为已读
                      </Button>
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="inbox-empty">
                  <Empty description="暂无选中通知" />
                </div>
              )}
            </div>

            {channels.data && channels.data.length > 0 && (
              <div className="inbox-channels surface">
                <div className="inbox-channels-head">推送渠道</div>
                <ul className="inbox-channels-list">
                  {channels.data.map(channel => (
                    <li key={channel.channel} className="inbox-channel-item">
                      <span
                        className={`ce-status-dot ${channel.enabled ? 'tone-ok' : ''}`}
                        aria-hidden="true"
                      />
                      <span className={channel.enabled ? 'inbox-channel-enabled' : 'inbox-channel-reserved'}>
                        {channel.label} · {channel.enabled ? '已启用' : '已预留'}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  )
}
