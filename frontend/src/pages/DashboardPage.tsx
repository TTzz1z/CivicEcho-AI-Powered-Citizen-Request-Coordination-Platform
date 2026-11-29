import { Button, Card, Progress, Space, Table, Tag } from 'antd'
import { ArrowRightOutlined, AuditOutlined, ClockCircleOutlined, FileTextOutlined, ReloadOutlined, SafetyOutlined, WarningOutlined } from '@ant-design/icons'
import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import type { EChartsOption } from 'echarts'
import dayjs from 'dayjs'
import { Link, useNavigate } from 'react-router-dom'
import { getDashboard } from '../api/admin'
import { getGovernanceShowcase, getInitiative } from '../api/initiatives'
import { demoMode } from '../demoMode'
import { getAiUsageStats } from '../api/aiUsage'
import { ChartPanel } from '../components/ChartPanel'
import { OperationsTrend } from '../components/OperationsTrend'
import { PageHeader } from '../components/PageHeader'
import { TicketStatusTag } from '../components/TicketStatusTag'
import { WorkspaceError, WorkspaceLoading } from '../components/WorkspaceState'
import { WorkspaceTableRegion } from '../components/WorkspaceTableRegion'
import type { TicketStatus } from '../types'
import { shouldIgnoreRowClick } from '../utils/tableRowClick'

const metricIcons = { total: FileTextOutlined, due_soon: ClockCircleOutlined, overdue: WarningOutlined }
const metricLinks: Record<string, string> = {
  total: '/admin/tickets', due_soon: '/admin/tickets?sla_state=due_soon', overdue: '/admin/tickets?sla_state=overdue',
}
const statusLabelToKey: Record<string, TicketStatus> = {
  待受理: 'pending',
  已受理: 'accepted',
  已派发: 'assigned',
  处理中: 'processing',
  待市民确认: 'resolved',
  已解决: 'resolved',
  已办结: 'closed',
  不予受理: 'rejected',
  pending: 'pending',
  accepted: 'accepted',
  assigned: 'assigned',
  processing: 'processing',
  resolved: 'resolved',
  closed: 'closed',
  rejected: 'rejected',
}
const activeStatusKeys = new Set<TicketStatus>(['pending', 'accepted', 'assigned', 'processing'])

function formatMetricValue(value: number, unit?: string | null): { display: string; unit: string; title?: string } {
  const safeUnit = unit ?? ''
  if (safeUnit === '分钟' && value > 120) {
    const title = `${value.toLocaleString('zh-CN')} 分钟`
    if (value % 1440 === 0) {
      return { display: (value / 1440).toLocaleString('zh-CN'), unit: '天', title }
    }
    if (value >= 2880) {
      const days = Math.floor(value / 1440)
      const remHours = Math.round(((value % 1440) / 60) * 10) / 10
      return remHours > 0
        ? { display: `${days} 天 ${remHours}`, unit: '小时', title }
        : { display: String(days), unit: '天', title }
    }
    const hours = Math.round((value / 60) * 10) / 10
    return { display: Number.isInteger(hours) ? String(hours) : hours.toFixed(1), unit: '小时', title }
  }
  return { display: value.toLocaleString('zh-CN'), unit: safeUnit }
}

export function DashboardPage() {
  const navigate = useNavigate()
  const query = useQuery({ queryKey: ['admin', 'dashboard'], queryFn: getDashboard, refetchInterval: 60_000 })
  const aiStats = useQuery({
    queryKey: ['admin', 'ai-usage', 'stats', 7],
    queryFn: () => getAiUsageStats(7),
    retry: false,
    staleTime: 60_000,
  })
  const showcase = useQuery({ queryKey: ['governance-showcase'], queryFn: getGovernanceShowcase, enabled: demoMode, retry: false })
  const governance = useQuery({ queryKey: ['initiative', showcase.data?.id], queryFn: () => getInitiative(showcase.data!.id), enabled: demoMode && !!showcase.data, retry: false })
  const data = query.data
  const reducedMotion = typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches

  const totalCount = useMemo(
    () => (data?.status_distribution ?? []).reduce((sum, slice) => sum + slice.value, 0),
    [data?.status_distribution],
  )
  const activeCount = useMemo(
    () => (data?.status_distribution ?? []).reduce((sum, slice) => {
      const key = statusLabelToKey[slice.name]
      return key && activeStatusKeys.has(key) ? sum + slice.value : sum
    }, 0),
    [data?.status_distribution],
  )

  const drillToStatus = (name?: string) => {
    if (!name) return
    const key = statusLabelToKey[name]
    navigate(key ? `/admin/tickets?status=${encodeURIComponent(key)}` : '/admin/tickets')
  }
  const drillToRequestType = (name?: string) => {
    if (!name) return
    navigate(`/admin/tickets?request_type=${encodeURIComponent(name)}`)
  }
  const drillToDepartment = (departmentId: number) => {
    navigate(`/admin/tickets?department_id=${departmentId}&sla_population=true`)
  }

  const statusOption = useMemo<EChartsOption>(() => ({
    animation: !reducedMotion,
    animationDuration: 350,
    animationEasing: 'cubicOut',
    tooltip: { trigger: 'item' },
    color: ['#09090b', '#2563eb', '#10b981', '#d4d7dd', '#f59e0b', '#e11d48', '#71717a'],
    series: [{ type: 'pie', radius: ['66%', '84%'], center: ['50%', '50%'], label: { show: false },
      itemStyle: { borderColor: '#fff', borderWidth: 2 }, data: data?.status_distribution ?? [] }],
  }), [data, reducedMotion])
  const typeOption = useMemo<EChartsOption>(() => ({
    animation: !reducedMotion,
    animationDuration: 350,
    animationEasing: 'cubicOut',
    tooltip: { trigger: 'axis' }, grid: { left: 44, right: 16, top: 18, bottom: 36 },
    xAxis: { type: 'category', data: data?.request_type_distribution.map((slice) => slice.name) ?? [], axisLabel: { hideOverlap: true, color: '#71717a' }, axisLine: { lineStyle: { color: '#eceef2' } } },
    yAxis: { type: 'value', minInterval: 1, axisLabel: { color: '#8b92a0' }, splitLine: { lineStyle: { color: '#f1f2f5' } } },
    series: [{ type: 'bar', barMaxWidth: 28, data: data?.request_type_distribution.map((slice) => slice.value) ?? [],
      itemStyle: { color: '#09090b', borderRadius: [5, 5, 0, 0] } }],
  }), [data, reducedMotion])

  return <div className="ops-page">
    <PageHeader title="运营总览" description="跟踪诉求登记、办理时限与部门处理情况。点击图表或部门行可下钻工单台账。"
      extra={<Space wrap>
        <Link className="workspace-action-link" to="/admin/audit"><AuditOutlined aria-hidden /> 审计日志</Link>
        <Button icon={<ReloadOutlined aria-hidden />} loading={query.isFetching} onClick={() => void query.refetch()}>刷新数据</Button>
      </Space>} />
    {!data ? query.isError ? <WorkspaceError error={query.error} fallback="运营数据加载失败。" retry={() => void query.refetch()} />
      : <Card className="surface"><WorkspaceLoading label="加载运营数据" /></Card> : <>
      {query.isError && <WorkspaceError error={query.error} fallback="刷新失败，暂时展示上一次加载的数据。" retry={() => void query.refetch()} />}
      {governance.data?.rounds && governance.data.rounds.length > 1 && <Card className="surface" title={governance.data.title} style={{ marginBottom: 16 }}
        extra={<Link to="/admin/initiatives?showcase=1">查看治理详情 <ArrowRightOutlined aria-hidden /></Link>}>
        <p>人工复查快照 · {governance.data.place_key} · {governance.data.department_name || '责任部门'}</p>
        <Space size="large" wrap>
          {governance.data.rounds.map(round => round.baseline && round.follow_up && <div key={round.number}>
            <strong>第 {round.number} 轮</strong><br />
            基线 {dayjs(round.baseline.end).diff(dayjs(round.baseline.start), 'hour', true) / 24} 天：{round.baseline.reports} 条申报、{round.baseline.incidents} 个事件、{round.baseline.recurrences} 个复发<br />
            实施后 {dayjs(round.follow_up.end).diff(dayjs(round.follow_up.start), 'hour', true) / 24} 天：{round.follow_up.reports} 条申报、{round.follow_up.incidents} 个事件、{round.follow_up.recurrences} 个复发
          </div>)}
        </Space>
      </Card>}
      <section className="ops-metrics" aria-label="运营指标">
        {data.metrics.map((metric) => {
          const Icon = metricIcons[metric.key as keyof typeof metricIcons] ?? ClockCircleOutlined
          const target = metricLinks[metric.key]
          const formatted = formatMetricValue(metric.value, metric.unit)
          return <article key={metric.key} className={`ops-metric ops-metric-${metric.key}`}>
            <div className="ops-metric-heading"><span>{metric.label}</span><Icon aria-hidden /></div>
            <div className="ops-metric-value" title={metric.has_samples === false ? undefined : formatted.title}>
              {metric.has_samples === false ? <span aria-label="暂无样本">—</span> :
                <>{formatted.display} <small>{formatted.unit}</small></>}
            </div>
            {target && <Link to={target}>查看{metric.key === 'total' ? '工单' : metric.label + '工单'}</Link>}
          </article>
        })}
      </section>
      {data.sla_history && <p>历史超时办结：{data.sla_history.completed_late} 件工单（按工单去重，含重新办理的工单）</p>}
      <section className="ops-ai-strip surface" aria-label="AI 辅助效能概况">
        <div className="ops-ai-strip-head">
          <Space size={8} wrap>
            <SafetyOutlined aria-hidden style={{ color: 'var(--ce-accent)' }} />
            <strong>AI 辅助效能（近 7 天）</strong>
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>仅作辅助建议 · 零越权改单</Tag>
          </Space>
          <Link to="/admin/ai-usage" className="ops-ai-strip-link">
            查看 AI 用量与安全 <ArrowRightOutlined aria-hidden />
          </Link>
        </div>
        {aiStats.data ? (
          <div className="ops-ai-strip-metrics">
            <div><span>调用总次数</span><strong>{aiStats.data.total_calls.toLocaleString('zh-CN')}</strong></div>
            <div><span>缓存命中率</span><strong>{(aiStats.data.cache_hit_rate * 100).toFixed(1)}%</strong></div>
            <div><span>平均响应</span><strong>{Math.round(aiStats.data.avg_latency_ms)} ms</strong></div>
            <div><span>范围外拦截</span><strong>{aiStats.data.out_of_scope_blocked_count} 次</strong></div>
          </div>
        ) : (
          <div className="ops-ai-strip-fallback">
            {aiStats.isLoading ? '正在同步 AI 调用统计…' : 'AI 用量统计暂不可用，不影响工单运营监控。'}
          </div>
        )}
      </section>
      <div className="ops-primary">
        <OperationsTrend points={data.intake_trend} timezone={data.trend_timezone} />
        <Card title="工单状态分布" className="surface ops-status" extra={<span className="ops-chart-hint">点击下钻</span>}>
          <div className="ops-donut-wrap">
            <ChartPanel
              label="工单状态分布环形图"
              option={statusOption}
              empty={!data.status_distribution.length}
              onItemClick={(params) => drillToStatus(params.name)}
            />
            {data.status_distribution.length > 0 && (
              <div className="ops-donut-center" aria-hidden="true">
                <strong>{totalCount.toLocaleString('zh-CN')}</strong>
                <span>在办 {activeCount}</span>
              </div>
            )}
          </div>
          <ul className="ops-distribution">{data.status_distribution.map((slice) => (
            <li key={slice.name}>
              <button
                type="button"
                className="ops-distribution-btn"
                aria-label={`筛选状态 ${slice.name}，共 ${slice.value} 条`}
                onClick={() => drillToStatus(slice.name)}
              >
                <span>{slice.name}</span><strong>{slice.value}</strong>
              </button>
            </li>
          ))}</ul>
        </Card>
      </div>
      <div className="ops-secondary">
        <Card title="部门办理时限" className="surface" styles={{ body: { padding: 0 } }}>
          <WorkspaceTableRegion label="部门 SLA 统计">
            <Table
              size="small"
              rowKey="department_id"
              rowClassName="ce-row-clickable"
              pagination={false}
              dataSource={data.department_sla}
              scroll={{ x: 450 }}
              onRow={(record) => ({
                onClick: (event) => {
                  if (shouldIgnoreRowClick(event)) return
                  drillToDepartment(record.department_id)
                },
              })}
              columns={[
                {
                  title: '责任部门',
                  dataIndex: 'department_name',
                  rowScope: 'row',
                  render: (name: string, record) => (
                    <Link
                      className="ops-dept-link"
                      to={`/admin/tickets?department_id=${record.department_id}&sla_population=true`}
                      onClick={(e) => e.stopPropagation()}
                    >
                      {name}
                    </Link>
                  ),
                },
                { title: '纳入统计', dataIndex: 'total', align: 'right' },
                { title: '超时工单', dataIndex: 'overdue', align: 'right' },
                { title: '超时率', dataIndex: 'overdue_rate', width: 143, render: (value, record) =>
                  <Progress aria-label={`${record.department_name}超时率`} percent={value} size="small" strokeColor={value > 0 ? '#e11d48' : '#09090b'} /> },
              ]}
            />
          </WorkspaceTableRegion>
        </Card>
        <Card title="诉求类型分布" className="surface" extra={<span className="ops-chart-hint">点击下钻</span>}>
          <ChartPanel
            label="各诉求类型工单柱状图"
            option={typeOption}
            empty={!data.request_type_distribution.length}
            onItemClick={(params) => drillToRequestType(params.name)}
          />
          <ul className="ops-distribution">{data.request_type_distribution.map((slice) => (
            <li key={slice.name}>
              <button
                type="button"
                className="ops-distribution-btn"
                aria-label={`筛选诉求类型 ${slice.name}，共 ${slice.value} 条`}
                onClick={() => drillToRequestType(slice.name)}
              >
                <span>{slice.name}</span><strong>{slice.value}</strong>
              </button>
            </li>
          ))}</ul>
        </Card>
      </div>
      <Card title="最近工单" className="surface" styles={{ body: { padding: 0 } }}>
        <WorkspaceTableRegion label="最近工单列表">
          <Table
            size="small"
            rowKey="ticket_id"
            rowClassName="ce-row-clickable"
            pagination={false}
            scroll={{ x: 775 }}
            dataSource={data.recent_tickets}
            onRow={(record) => ({
              onClick: (event) => {
                if (shouldIgnoreRowClick(event)) return
                navigate(`/admin/tickets/${record.ticket_id}`)
              },
            })}
            columns={[
            { title: '工单编号', dataIndex: 'ticket_id', width: 188, render: (id) => <Link className="ticket-link workspace-reference" style={{ whiteSpace: 'nowrap' }} to={`/admin/tickets/${id}`}>{id}</Link> },
            { title: '诉求类型', dataIndex: 'request_type', width: 86 },
            { title: '摘要', dataIndex: 'description', ellipsis: true },
            { title: '状态', dataIndex: 'status', width: 125, render: (status, row) => <TicketStatusTag status={status} label={row.status_label} /> },
            { title: '责任部门', dataIndex: 'department_name', width: 104, render: (name) => name || '待派发' },
            { title: '创建时间', dataIndex: 'created_at', width: 110, render: (value) => <span className="kb-table-mono" title={dayjs(value).format('YYYY-MM-DD HH:mm')}>{dayjs(value).format('MM-DD HH:mm')}</span> },
          ]} />
        </WorkspaceTableRegion>
      </Card>
    </>}
  </div>
}
