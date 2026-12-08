import { Empty, Grid, Table, Typography } from 'antd'
import type { ColumnsType, TablePaginationConfig } from 'antd/es/table'
import dayjs from 'dayjs'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import type { Ticket, TicketFilters } from '../types'
import { shouldIgnoreRowClick } from '../utils/tableRowClick'
import { SlaStatus } from './SlaStatus'
import { TicketStatusTag } from './TicketStatusTag'
const priority:Record<string,{label:string;color:string}>={normal:{label:'普通',color:'#52525b'},expedited:{label:'加急',color:'#b45309'},urgent:{label:'紧急',color:'#be123c'},major:{label:'重大事件',color:'#9f1239'}}
const attentionLabel: Record<string, string> = {
  awaiting_citizen: '待补充材料',
  awaiting_dispatch: '待重新派发',
  awaiting_summary: '待主办汇总',
  awaiting_review: '待坐席复核',
  disputed: '归属争议',
}
export function TicketTable({ items, total, loading, filters, onChange, basePath, selectable = false, selectedRowKeys, onSelectionChange }: {
  items?: Ticket[]
  total?: number
  loading: boolean
  filters: TicketFilters
  onChange: (next: TicketFilters) => void
  basePath: string
  selectable?: boolean
  selectedRowKeys?: string[]
  onSelectionChange?: (keys: string[], rows: Ticket[]) => void
}) {
  const screens = Grid.useBreakpoint()
  const compact = !screens.md
  const { search } = useLocation()
  const navigate = useNavigate()
  const columns: ColumnsType<Ticket> = [
    { title: '工单编号', dataIndex: 'ticket_id', width: compact ? undefined : 188, render: (id, row) => <>
      <Link className="ticket-link ticket-id-link workspace-reference" to={`${basePath}/${id}`} state={{ ticketListSearch: search }}>{id}</Link>
      {compact && <div className="ticket-compact-description">{row.description}</div>}
    </> },
    { title: '分类', dataIndex: 'category_name', width: 108, render: (value) => <span className="ticket-cell-nowrap" title={value || '待确认'}>{value || '待确认'}</span> },
    { title: '诉求摘要', dataIndex: 'description', render: (value) => <div className="ticket-summary" title={value}>{value}</div> },
    { title: '状态', dataIndex: 'status', width: compact ? 92 : 128, render: (value, row) => <div className="ticket-compact-state">
      <TicketStatusTag status={value} label={row.status_label} />
      {attentionLabel[row.collaboration_status] && <div className="ticket-attention">{attentionLabel[row.collaboration_status]}</div>}
      {row.reviewer_returned && row.collaboration_status !== 'awaiting_dispatch' && <div className="ticket-attention">已退回部门</div>}
      {compact && <SlaStatus state={row.sla_state} remainingSeconds={row.remaining_seconds} />}
    </div> },
    { title: '优先级', dataIndex: 'priority', width: 92, sorter: true, render: (value) => <Typography.Text className="ticket-cell-nowrap" style={{ color: priority[value]?.color, fontWeight: 600 }}>{priority[value]?.label || value}</Typography.Text> },
    { title: 'SLA', dataIndex: 'sla_state', width: 146, render: (value, row) => <SlaStatus state={value} remainingSeconds={row.remaining_seconds} /> },
    { title: '催办', dataIndex: 'reminder_count', width: 64, render: (value) => <span className="ticket-cell-nowrap">{value ? `${value} 次` : '—'}</span> },
    { title: '责任部门', dataIndex: 'department_name', width: 120, render: (value, row) => {
      const name = value || (row.status === 'pending' || row.status === 'accepted' ? '待派发' : '未分派')
      return <span className="ticket-cell-nowrap" title={name}>{name}</span>
    } },
    { title: '创建时间', dataIndex: 'created_at', width: 112, sorter: true, render: (value) => (
      <span className="ticket-cell-time" title={dayjs(value).format('YYYY-MM-DD HH:mm')}>
        {dayjs(value).format('MM-DD HH:mm')}
      </span>
    ) },
  ]
  const change = (page: TablePaginationConfig, _filters: unknown, sorter: unknown) => {
    const sort = sorter as { field?: string; order?: string }
    onChange({ ...filters, page: page.current, page_size: page.pageSize,
      sort: sort.field === 'priority' ? 'priority' : 'created_at', order: sort.order === 'ascend' ? 'asc' : 'desc' })
  }
  return <div onKeyDown={event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return
    if (!(event.target instanceof HTMLAnchorElement) || !event.target.classList.contains('ticket-link')) return
    if (event.key !== 'j' && event.key !== 'k') return
    const links = [...event.currentTarget.querySelectorAll<HTMLAnchorElement>('a.ticket-link')]
    const next = links[links.indexOf(event.target) + (event.key === 'j' ? 1 : -1)]
    if (next) { event.preventDefault(); next.focus() }
  }}>
  <Table rowKey="ticket_id" size={compact ? 'small' : 'middle'} className="workspace-ticket-table"
    rowClassName="ce-row-clickable"
    onRow={(record) => ({
      onClick: (event) => {
        if (shouldIgnoreRowClick(event)) return
        navigate(`${basePath}/${record.ticket_id}`, { state: { ticketListSearch: search } })
      },
    })}
    rowSelection={selectable ? {
      selectedRowKeys,
      columnWidth: compact ? 36 : 48,
      preserveSelectedRowKeys: false,
      getCheckboxProps: (record) => ({
        disabled: record.status !== 'accepted' || record.collaboration_status === 'awaiting_citizen',
        title: record.status !== 'accepted' ? '仅“已受理”状态的工单支持批量派发' : `选择工单 ${record.ticket_id}`,
        'aria-label': record.status !== 'accepted'
          ? `${record.ticket_id}（当前状态不可批量派发，仅已受理状态可派发）`
          : `选择工单 ${record.ticket_id}`,
      }),
      onChange: (keys, rows) => onSelectionChange?.(keys.map(String), rows),
    } : undefined}
    columns={compact ? columns.filter((column) => 'dataIndex' in column && ['ticket_id', 'status'].includes(String(column.dataIndex))) : columns}
    dataSource={items || []} loading={loading} onChange={change} scroll={compact ? undefined : { x: selectable ? 1120 : 1070 }}
    locale={{ emptyText: <Empty description="当前条件下暂无工单" /> }}
    pagination={{ current: filters.page || 1, pageSize: filters.page_size || 20, total, showSizeChanger: !compact, showTotal: (count) => `共 ${count} 条` }} />
  </div>
}
