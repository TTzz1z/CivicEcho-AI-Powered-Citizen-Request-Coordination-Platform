import { useMemo, useState } from 'react'
import { Button, Card, Col, Collapse, Descriptions, Drawer, Empty, Grid, Input, Row, Select, Table, Tabs, Tag, Typography, type TableProps } from 'antd'
import {
  ApiOutlined, ClockCircleOutlined, DollarOutlined, SafetyOutlined, ThunderboltOutlined,
} from '@ant-design/icons'
import { useQuery } from '@tanstack/react-query'
import dayjs from 'dayjs'
import type { EChartsOption } from 'echarts'
import { getAiUsageLogs, getAiUsageStats, type AiUsageLogItem, type AiUsageStats } from '../api/aiUsage'
import { ChartPanel } from '../components/ChartPanel'
import { ErrorState } from '../components/ErrorState'
import { PageHeader } from '../components/PageHeader'
import { WorkspaceLoading } from '../components/WorkspaceState'
import { WorkspaceTableRegion } from '../components/WorkspaceTableRegion'
import '../styles/ai-workbench-polish.css'

const ROUTE_LABELS: Record<string, string> = {
  policy_rag: '政策咨询', service_guide: '办事指南', ticket_intake: '投诉/报修',
  suggestion_intake: '意见建议', ticket_progress: '工单查询',
  department_navigation: '部门导航', emergency_route: '紧急事项',
  general_chat: '日常对话', human_handoff: '人工服务', clarify: '信息确认',
  out_of_scope: '范围外拦截',
  citizen_query: '市民咨询', ticket_advice: '办件助手', ai_analyze: 'AI 分析',
  triage_assistant: '智能分诊', handling_assistant: '办件文书',
  pre_review: '预审', kb_index: '知识库索引', rag_query: 'RAG 检索',
  semantic_cache_lookup: '语义缓存',
}
const TIER_LABELS: Record<string, string> = {
  rules: '规则层', embedding: '向量层', llm_lite: 'LLM 轻量', llm_full: 'LLM 全量',
}
const TIER_COLORS: Record<string, string> = {
  rules: 'default',
  embedding: 'cyan',
  llm_lite: 'blue',
  llm_full: 'geekblue',
}
const ROLE_LABELS: Record<string, string> = {
  anonymous: '访客', citizen: '市民', agent: '坐席',
  department_staff: '部门人员', admin: '管理员', service: '服务调用',
}
const CAPABILITY_LABELS: Record<string, string> = {
  orchestrator_classify: '意图分类',
  ticket_draft: '工单草稿',
  policy_rag: '政策 RAG',
  service_guide: '办事指南',
  ticket_advice: '办件助手(旧)',
  triage_assistant: '智能分诊',
  handling_assistant: '办件文书',
  ai_analyze: 'AI 分析',
  pre_review: 'AI 预审',
  embedding_index: '索引向量',
  embedding_query: '检索向量',
  semantic_cache: '语义缓存',
}
const PROVIDER_LABELS: Record<string, string> = {
  deepseek: 'DeepSeek',
  silicon_flow: 'SiliconFlow',
  openai: 'OpenAI',
  volcengine: '火山引擎',
  rules: '规则引擎',
  fallback: '本地降级',
  unknown: '未知',
}
const DEGRADE_REASON_LABELS: Record<string, string> = {
  budget_exceeded: '超出预算上限',
  rate_limited: '触发频次限流',
  timeout: '模型响应超时',
  provider_error: '模型服务异常',
  no_api_key: '未配置模型密钥',
  fallback_rules: '规则层兜底',
  disabled: '模型能力未开启',
}

export function formatLatencyMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return '0 ms'
  if (ms < 1000) return `${Math.round(ms)} ms`
  return `${(ms / 1000).toFixed(1)}s`
}

function formatCostRmb(cost: number | null | undefined): string {
  const val = Number(cost ?? 0)
  if (!Number.isFinite(val) || val <= 0) return '¥0.00'
  if (val < 1) return `¥${val.toFixed(4)}`
  return `¥${val.toFixed(2)}`
}

function formatCount(value: number | null | undefined): string {
  const val = Number(value ?? 0)
  return Number.isFinite(val) ? val.toLocaleString('zh-CN') : '0'
}

export function AdminAiUsagePage() {
  const [days, setDays] = useState(7)
  const stats = useQuery({
    queryKey: ['admin', 'ai-usage', 'stats', days],
    queryFn: () => getAiUsageStats(days),
    refetchInterval: 30_000,
  })

  return (
    <div className="ai-usage-page">
      <PageHeader
        title="AI 用量与安全"
        description="按时段查看模型调用量、Token 消耗、预估费用、限流拦截与降级运行状态。"
        extra={
          <Select
            aria-label="用量统计时段"
            value={days}
            onChange={setDays}
            style={{ width: 160 }}
            options={[
              { value: 1, label: '最近 1 天' },
              { value: 7, label: '最近 7 天' },
              { value: 14, label: '最近 14 天' },
              { value: 30, label: '最近 30 天' },
              { value: 90, label: '最近 90 天' },
            ]}
          />
        }
      />
      {stats.isError ? (
        <ErrorState error={stats.error} retry={() => stats.refetch()} />
      ) : (
        <Tabs
          defaultActiveKey="overview"
          items={[
            { key: 'overview', label: '用量概览', children: <OverviewTab data={stats.data} loading={stats.isLoading} /> },
            { key: 'timeseries', label: '每日趋势', children: <TimeseriesTab data={stats.data} loading={stats.isLoading} /> },
            { key: 'breakdown', label: '场景与角色', children: <BreakdownTab data={stats.data} loading={stats.isLoading} /> },
            { key: 'safety', label: '安全与降级', children: <SafetyTab data={stats.data} loading={stats.isLoading} /> },
            { key: 'logs', label: '调用明细', children: <LogsTab /> },
          ]}
        />
      )}
    </div>
  )
}

// ========== Overview Tab ==========

function OverviewTab({ data, loading }: { data?: AiUsageStats; loading: boolean }) {
  if (loading && !data) return <Card className="surface"><WorkspaceLoading label="正在加载 AI 用量统计" /></Card>
  if (!data) return <Empty description="暂无数据" />

  const degradedAndBlocked = data.degraded_count + data.out_of_scope_blocked_count
  const hasError = data.failed_count > 0 || data.rate_limited_count > 0
  const hasWarn = !hasError && (data.degraded_count > 0 || data.usage_unavailable_count > 0)
  const healthDotTone = hasError ? 'tone-err' : hasWarn ? 'tone-warn' : 'tone-ok'

  return (
    <>
      <section className="ai-usage-metrics" aria-label="AI 核心用量指标">
        <article className="ai-usage-metric">
          <div className="ai-usage-metric-heading">
            <span>总调用次数</span>
            <ApiOutlined aria-hidden />
          </div>
          <div className="ai-usage-metric-value">{formatCount(data.total_calls)}</div>
          <div className="ai-usage-metric-sub">缓存命中 {(data.cache_hit_rate * 100).toFixed(1)}%</div>
        </article>

        <article className="ai-usage-metric">
          <div className="ai-usage-metric-heading">
            <span>Token 消耗</span>
            <ThunderboltOutlined aria-hidden />
          </div>
          <div className="ai-usage-metric-value">{formatCount(data.total_tokens)}</div>
          <div className="ai-usage-metric-sub">
            入 {formatCount(data.total_input_tokens)} / 出 {formatCount(data.total_output_tokens)}
          </div>
        </article>

        <article className="ai-usage-metric">
          <div className="ai-usage-metric-heading">
            <span>预估费用</span>
            <DollarOutlined aria-hidden />
          </div>
          <div className="ai-usage-metric-value">{formatCostRmb(data.total_cost_rmb)}</div>
          <div className="ai-usage-metric-sub">按模型单价折算</div>
        </article>

        <article className="ai-usage-metric">
          <div className="ai-usage-metric-heading">
            <span>平均响应耗时</span>
            <ClockCircleOutlined aria-hidden />
          </div>
          <div className="ai-usage-metric-value">{formatLatencyMs(data.avg_latency_ms)}</div>
          <div className="ai-usage-metric-sub">全链路响应均值</div>
        </article>

        <article className={`ai-usage-metric${degradedAndBlocked > 0 ? ' is-warn' : ''}`}>
          <div className="ai-usage-metric-heading">
            <span>降级与拦截数</span>
            <SafetyOutlined aria-hidden />
          </div>
          <div className="ai-usage-metric-value">{formatCount(degradedAndBlocked)}</div>
          <div className="ai-usage-metric-sub">
            降级 {data.degraded_count} · 拦截 {data.out_of_scope_blocked_count}
          </div>
        </article>
      </section>

      <section className="ai-usage-health-strip" aria-label="安全与成本健康摘要">
        <span className="ai-usage-health-title">
          <span className={`ce-status-dot ${healthDotTone}`} aria-hidden="true" />
          安全与成本健康摘要
        </span>
        <div className="ai-usage-health-items">
          <span className="ai-usage-health-item">
            <span>缓存命中率</span>
            <strong>{(data.cache_hit_rate * 100).toFixed(1)}%</strong>
          </span>
          <span className={`ai-usage-health-item${data.rate_limited_count > 0 ? ' is-err' : ''}`}>
            <span>限流拦截</span>
            <strong>{data.rate_limited_count} 次</strong>
          </span>
          <span className={`ai-usage-health-item${data.failed_count > 0 ? ' is-err' : ''}`}>
            <span>调用失败</span>
            <strong>{data.failed_count} 次</strong>
          </span>
          <span className={`ai-usage-health-item${data.usage_unavailable_count > 0 ? ' is-warn' : ''}`}>
            <span>用量未上报</span>
            <strong>{data.usage_unavailable_count} 次</strong>
          </span>
        </div>
      </section>

      <Card title="按功能能力统计" className="surface" style={{ marginTop: 16 }} styles={{ body: { padding: 0 } }}>
        <Table
          rowKey="capability"
          size="small"
          pagination={false}
          dataSource={data.by_capability}
          columns={[
            { title: '功能能力', dataIndex: 'capability', render: (v: string) => <Tag color="blue">{CAPABILITY_LABELS[v] || v || '未知'}</Tag> },
            { title: '调用次数', dataIndex: 'calls', align: 'right', render: (v: number) => formatCount(v) },
            { title: 'Token 消耗', dataIndex: 'tokens', align: 'right', render: (v: number) => formatCount(v) },
            { title: '预估费用（元）', dataIndex: 'cost', align: 'right', render: (v: number) => v.toFixed(4) },
          ]}
        />
      </Card>

      <Card title="按模型分层统计" className="surface" style={{ marginTop: 16 }} styles={{ body: { padding: 0 } }}>
        <Table
          rowKey="tier"
          size="small"
          pagination={false}
          dataSource={data.by_tier}
          columns={[
            { title: '模型分层', dataIndex: 'tier', render: (v: string) => <Tag color={TIER_COLORS[v] || 'default'}>{TIER_LABELS[v] || v}</Tag> },
            { title: '调用次数', dataIndex: 'calls', align: 'right', render: (v: number) => formatCount(v) },
            { title: 'Token 消耗', dataIndex: 'tokens', align: 'right', render: (v: number) => formatCount(v) },
            { title: '预估费用（元）', dataIndex: 'cost', align: 'right', render: (v: number) => v.toFixed(4) },
          ]}
        />
      </Card>
    </>
  )
}

// ========== Timeseries Tab ==========

function TimeseriesTab({ data, loading }: { data?: AiUsageStats; loading: boolean }) {
  const option = useMemo<EChartsOption>(() => {
    const rows = [...(data?.timeseries || [])].reverse()  // chronological
    return {
      animation: false,
      tooltip: { trigger: 'axis' },
      legend: { bottom: 0, data: ['调用次数', 'Token 消耗', '缓存命中', '降级', '限流'] },
      grid: { left: 50, right: 20, top: 25, bottom: 50 },
      xAxis: { type: 'category', data: rows.map(r => r.date) },
      yAxis: [
        { type: 'value', name: '次数', minInterval: 1 },
        { type: 'value', name: 'Token', minInterval: 1 },
      ],
      series: [
        { name: '调用次数', type: 'bar', barMaxWidth: 24, data: rows.map(r => r.calls), itemStyle: { color: '#09090b', borderRadius: [4, 4, 0, 0] } },
        { name: 'Token 消耗', type: 'line', yAxisIndex: 1, data: rows.map(r => r.tokens), smooth: true, itemStyle: { color: '#2563eb' } },
        { name: '缓存命中', type: 'line', data: rows.map(r => r.cache_hits), smooth: true, itemStyle: { color: '#10b981' } },
        { name: '降级', type: 'line', data: rows.map(r => r.degraded), smooth: true, itemStyle: { color: '#f59e0b' } },
        { name: '限流', type: 'line', data: rows.map(r => r.rate_limited), smooth: true, itemStyle: { color: '#e11d48' } },
      ],
    }
  }, [data])

  if (loading && !data) return <Card className="surface"><WorkspaceLoading label="正在加载调用趋势" /></Card>
  const empty = !data?.timeseries.length
  return (
    <Card title="每日 AI 调用趋势" className="surface">
      <ChartPanel label="每日 AI 调用趋势图" option={option} empty={empty} />
      {!empty && <Collapse items={[{ key: 'rows', label: '查看每日调用数据', children:
        <WorkspaceTableRegion label="每日 AI 调用数据">
          <Table size="small" rowKey="date" scroll={{ x: 500 }} pagination={false} dataSource={data?.timeseries} columns={[
            { title: '日期', dataIndex: 'date' },
            { title: '调用次数', dataIndex: 'calls', align: 'right' },
            { title: 'Token 消耗', dataIndex: 'tokens', align: 'right' },
            { title: '缓存命中', dataIndex: 'cache_hits', align: 'right' },
            { title: '降级次数', dataIndex: 'degraded', align: 'right' },
            { title: '限流次数', dataIndex: 'rate_limited', align: 'right' },
          ]} />
        </WorkspaceTableRegion>,
      }]} />}
    </Card>
  )
}

// ========== Breakdown Tab ==========

function BreakdownTab({ data, loading }: { data?: AiUsageStats; loading: boolean }) {
  if (loading && !data) return <Card className="surface"><WorkspaceLoading label="正在加载调用分布" /></Card>
  if (!data) return <Empty description="暂无数据" />
  return (
    <Row gutter={[16, 16]}>
      <Col xs={24} lg={12}>
        <Card title="按业务场景" className="surface" styles={{ body: { padding: 0 } }}>
          <Table
            rowKey="route"
            size="small"
            pagination={false}
            dataSource={data.by_route}
            columns={[
              { title: '场景', dataIndex: 'route', render: (v: string) => ROUTE_LABELS[v] || v || '未知' },
              { title: '调用次数', dataIndex: 'calls', align: 'right' },
              { title: 'Token 消耗', dataIndex: 'tokens', align: 'right' },
              { title: '预估费用（元）', dataIndex: 'cost', align: 'right', render: (v: number) => v.toFixed(4) },
            ]}
          />
        </Card>
      </Col>
      <Col xs={24} lg={12}>
        <Card title="按功能能力" className="surface" styles={{ body: { padding: 0 } }}>
          <Table
            rowKey="capability"
            size="small"
            pagination={false}
            dataSource={data.by_capability}
            columns={[
              { title: '功能能力', dataIndex: 'capability', render: (v: string) => <Tag color="blue">{CAPABILITY_LABELS[v] || v || '未知'}</Tag> },
              { title: '调用次数', dataIndex: 'calls', align: 'right' },
              { title: 'Token 消耗', dataIndex: 'tokens', align: 'right' },
              { title: '预估费用（元）', dataIndex: 'cost', align: 'right', render: (v: number) => v.toFixed(4) },
            ]}
          />
        </Card>
      </Col>
      <Col xs={24} lg={12}>
        <Card title="按模型供应商" className="surface" styles={{ body: { padding: 0 } }}>
          <Table
            rowKey="provider"
            size="small"
            pagination={false}
            dataSource={data.by_provider}
            columns={[
              { title: '供应商', dataIndex: 'provider', render: (v: string) => <Tag color="geekblue">{PROVIDER_LABELS[v] || v || '未知'}</Tag> },
              { title: '调用次数', dataIndex: 'calls', align: 'right' },
              { title: 'Token 消耗', dataIndex: 'tokens', align: 'right' },
              { title: '预估费用（元）', dataIndex: 'cost', align: 'right', render: (v: number) => v.toFixed(4) },
            ]}
          />
        </Card>
      </Col>
      <Col xs={24} lg={12}>
        <Card title="按具体模型" className="surface" styles={{ body: { padding: 0 } }}>
          <Table
            rowKey="model"
            size="small"
            pagination={false}
            dataSource={data.by_model}
            columns={[
              { title: '模型名称', dataIndex: 'model', render: (v: string) => <code style={{ fontSize: 12 }}>{v || '未知'}</code> },
              { title: '调用次数', dataIndex: 'calls', align: 'right' },
              { title: 'Token 消耗', dataIndex: 'tokens', align: 'right' },
              { title: '预估费用（元）', dataIndex: 'cost', align: 'right', render: (v: number) => v.toFixed(4) },
            ]}
          />
        </Card>
      </Col>
      <Col xs={24} lg={12}>
        <Card title="按用户角色" className="surface" styles={{ body: { padding: 0 } }}>
          <Table
            rowKey="role"
            size="small"
            pagination={false}
            dataSource={data.by_role}
            columns={[
              { title: '角色', dataIndex: 'role', render: (v: string) => ROLE_LABELS[v] || v || '未知' },
              { title: '调用次数', dataIndex: 'calls', align: 'right' },
              { title: 'Token 消耗', dataIndex: 'tokens', align: 'right' },
              { title: '预估费用（元）', dataIndex: 'cost', align: 'right', render: (v: number) => v.toFixed(4) },
            ]}
          />
        </Card>
      </Col>
    </Row>
  )
}

// ========== Safety Tab ==========

function SafetyTab({ data, loading }: { data?: AiUsageStats; loading: boolean }) {
  if (loading && !data) return <Card className="surface"><WorkspaceLoading label="正在加载降级统计" /></Card>
  if (!data) return <Empty description="暂无数据" />

  const safetyRows = [
    { key: 'oos', label: '无关问题拦截', count: data.out_of_scope_blocked_count, tone: data.out_of_scope_blocked_count > 0 ? 'warn' : 'ok' },
    { key: 'rate', label: '触发频次限流', count: data.rate_limited_count, tone: data.rate_limited_count > 0 ? 'err' : 'ok' },
    { key: 'degrade', label: '自动降级次数', count: data.degraded_count, tone: data.degraded_count > 0 ? 'warn' : 'ok' },
    { key: 'fail', label: '模型调用失败', count: data.failed_count, tone: data.failed_count > 0 ? 'err' : 'ok' },
    { key: 'unavail', label: '用量未上报', count: data.usage_unavailable_count, tone: data.usage_unavailable_count > 0 ? 'warn' : 'ok' },
  ] as const

  return (
    <Row gutter={[16, 16]}>
      <Col xs={24} lg={8}>
        <Card title="安全与降级指标" className="surface" styles={{ body: { padding: 0 } }}>
          <div className="ai-usage-safety-list">
            {safetyRows.map((row) => (
              <div key={row.key} className="ai-usage-safety-row">
                <span className="ai-usage-safety-label">
                  <span
                    className={`ce-status-dot ${row.tone === 'err' ? 'tone-err' : row.tone === 'warn' ? 'tone-warn' : 'tone-muted'}`}
                    aria-hidden="true"
                  />
                  {row.label}
                </span>
                <span className={`ai-usage-safety-val${row.tone === 'err' ? ' is-err' : row.tone === 'warn' ? ' is-warn' : ''}`}>
                  {formatCount(row.count)}
                </span>
              </div>
            ))}
          </div>
        </Card>
      </Col>
      <Col xs={24} lg={16}>
        <Card title="降级原因分布" className="surface" styles={{ body: { padding: 0 } }}>
          <Table
            rowKey="reason"
            size="small"
            pagination={false}
            locale={{ emptyText: '统计时段内暂无降级记录' }}
            dataSource={data.by_degrade_reason}
            columns={[
              { title: '降级原因', dataIndex: 'reason', render: (v: string) => <Tag color="orange">{DEGRADE_REASON_LABELS[v] || v || '未知'}</Tag> },
              { title: '次数', dataIndex: 'count', align: 'right', render: (v: number) => formatCount(v) },
            ]}
          />
          <Typography.Paragraph type="secondary" style={{ padding: 12, marginBottom: 0, fontSize: 12.5 }}>
            说明：范围外拦截由规则与大模型双重判定，命中后直接返回标准政务引导语，不进入生成链路；
            限流与降级在模型调用前自动生效，命中后工单办理与查询主流程不受影响；
            “用量未上报”指上游模型响应未返回 Token 统计明细的记录，系统按实记录不补零。
          </Typography.Paragraph>
        </Card>
      </Col>
    </Row>
  )
}

// ========== Logs Tab ==========

function LogsTab() {
  const compact = !Grid.useBreakpoint().md
  const [selected, setSelected] = useState<AiUsageLogItem | null>(null)
  const [page, setPage] = useState(1)
  const [route, setRoute] = useState<string | undefined>(undefined)
  const [tier, setTier] = useState<string | undefined>(undefined)
  const [capability, setCapability] = useState<string | undefined>(undefined)
  const [provider, setProvider] = useState<string | undefined>(undefined)
  const [sessionId, setSessionId] = useState<string | undefined>(undefined)
  const [success, setSuccess] = useState<boolean | undefined>(undefined)
  const [degraded, setDegraded] = useState<boolean | undefined>(undefined)
  const query = useQuery({
    queryKey: ['admin', 'ai-usage', 'logs', page, route, tier, capability, provider, sessionId, success, degraded],
    queryFn: () => getAiUsageLogs({ page, page_size: 20, route, model_tier: tier, capability, provider, session_id: sessionId, success, degraded }),
  })
  if (query.isError) return <ErrorState error={query.error} retry={() => query.refetch()} />

  const mobileColumns: TableProps<AiUsageLogItem>['columns'] = [
    { title: '调用', key: 'call', render: (_, row) => <div className="policy-result-text">
      <div>{CAPABILITY_LABELS[row.capability || ''] || row.capability || '未知能力'}</div>
      <Typography.Text type="secondary">{dayjs(row.created_at).format('MM-DD HH:mm')}</Typography.Text>
    </div> },
    { title: '状态', key: 'status', width: 72, render: (_, row) => <Tag color={!row.success ? 'red' : row.degraded ? 'gold' : 'green'}>
      {!row.success ? '失败' : row.degraded ? '降级' : '成功'}
    </Tag> },
    { title: '操作', key: 'actions', width: 64, render: (_, row) => <Button size="small" type="link" onClick={() => setSelected(row)}>详情</Button> },
  ]

  return (
    <Card
      title="近期模型调用明细"
      className="surface"
      styles={{ body: { padding: compact ? 8 : 16 } }}
    >
      <div className="ai-usage-filters">
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Select
            aria-label="按能力筛选" allowClear placeholder="功能能力" style={{ width: 140 }}
            value={capability} onChange={v => { setCapability(v); setPage(1) }}
            options={Object.entries(CAPABILITY_LABELS).map(([value, label]) => ({ value, label }))}
          />
          <Select
            aria-label="按供应商筛选" allowClear placeholder="供应商" style={{ width: 140 }}
            value={provider} onChange={v => { setProvider(v); setPage(1) }}
            options={Object.entries(PROVIDER_LABELS).map(([value, label]) => ({ value, label }))}
          />
          <Input.Search
            aria-label="按会话编号搜索" allowClear placeholder="会话编号" style={{ width: 180 }}
            value={sessionId} onChange={e => { setSessionId(e.target.value || undefined); setPage(1) }}
            onSearch={v => { setSessionId(v || undefined); setPage(1) }}
          />
          <Select
            aria-label="按场景筛选" allowClear placeholder="场景" style={{ width: 140 }}
            value={route} onChange={v => { setRoute(v); setPage(1) }}
            options={Object.entries(ROUTE_LABELS).map(([value, label]) => ({ value, label }))}
          />
          <Select
            aria-label="按模型分层筛选" allowClear placeholder="模型分层" style={{ width: 140 }}
            value={tier} onChange={v => { setTier(v); setPage(1) }}
            options={Object.entries(TIER_LABELS).map(([value, label]) => ({ value, label }))}
          />
          <Select
            aria-label="按调用结果筛选" allowClear placeholder="结果" style={{ width: 120 }}
            value={success} onChange={v => { setSuccess(v); setPage(1) }}
            options={[{ value: true, label: '成功' }, { value: false, label: '失败' }]}
          />
          <Select
            aria-label="按降级状态筛选" allowClear placeholder="降级" style={{ width: 120 }}
            value={degraded} onChange={v => { setDegraded(v); setPage(1) }}
            options={[{ value: true, label: '已降级' }, { value: false, label: '正常' }]}
          />
        </div>
      </div>
      <WorkspaceTableRegion label="模型调用明细"><Table<AiUsageLogItem>
        rowKey="id"
        size="small"
        loading={query.isLoading}
        dataSource={query.data?.items}
        scroll={compact ? undefined : { x: 1400 }}
        columns={compact ? mobileColumns : [
          { title: '时间', dataIndex: 'created_at', width: 152, render: (v: string) => dayjs(v).format('MM-DD HH:mm:ss') },
          { title: '请求编号', dataIndex: 'request_id', width: 118, ellipsis: true, render: (v: string) => <code style={{ fontSize: 11 }}>{v ? v.slice(0, 10) + '…' : '—'}</code> },
          { title: '会话编号', dataIndex: 'session_id', width: 136, ellipsis: true, render: (v: string | null) => <code style={{ fontSize: 11 }}>{v ? v.slice(0, 14) + '…' : '—'}</code> },
          { title: '角色', dataIndex: 'role', width: 88, render: (v: string) => ROLE_LABELS[v] || v || '—' },
          { title: '能力', dataIndex: 'capability', width: 108, render: (v: string) => v ? <Tag color="blue" style={{ fontSize: 11 }}>{CAPABILITY_LABELS[v] || v}</Tag> : '—' },
          { title: '场景', dataIndex: 'route', width: 108, render: (v: string) => v ? (ROUTE_LABELS[v] || v) : '—' },
          { title: '分层', dataIndex: 'model_tier', width: 90, render: (v: string) => <Tag color={TIER_COLORS[v] || 'default'} style={{ fontSize: 11 }}>{TIER_LABELS[v] || v}</Tag> },
          { title: '供应商', dataIndex: 'provider', width: 100, render: (v: string) => v ? <Tag color="geekblue" style={{ fontSize: 11 }}>{PROVIDER_LABELS[v] || v}</Tag> : '—' },
          { title: '模型', dataIndex: 'model_name', width: 130, ellipsis: true, render: (v: string) => <code style={{ fontSize: 11 }}>{v || '—'}</code> },
          { title: 'Token', width: 128, render: (_: unknown, r: AiUsageLogItem) => (
            <span>
              <span>{r.total_tokens || (r.input_tokens + r.output_tokens)}</span>
              {r.usage_unavailable && <Tag color="orange" style={{ fontSize: 10, marginLeft: 4 }}>未上报</Tag>}
              {r.text_count != null && <small style={{ color: '#888', marginLeft: 4 }}>(×{r.text_count})</small>}
            </span>
          ) },
          { title: '耗时', dataIndex: 'latency_ms', width: 82, render: (v: number) => formatLatencyMs(v) },
          { title: '费用（元）', dataIndex: 'estimated_cost_rmb', width: 96, render: (v: number) => v ? v.toFixed(4) : '0' },
          {
            title: '标记', width: 210, render: (_: unknown, r: AiUsageLogItem) => (
              <>
                {r.cache_hit && <Tag color="green" style={{ fontSize: 11 }}>缓存</Tag>}
                {r.rate_limited && <Tag color="red" style={{ fontSize: 11 }}>限流</Tag>}
                {r.budget_exceeded && <Tag color="magenta" style={{ fontSize: 11 }}>超预算</Tag>}
                {r.degraded && <Tag color="orange" style={{ fontSize: 11 }}>降级</Tag>}
                {r.degrade_reason && <Tag style={{ fontSize: 11 }}>{DEGRADE_REASON_LABELS[r.degrade_reason] || r.degrade_reason}</Tag>}
                {!r.success && <Tag color="volcano" style={{ fontSize: 11 }}>失败</Tag>}
                {r.error_code && <Tag color="red" style={{ fontSize: 11 }}>{r.error_code}</Tag>}
                {r.success && !r.cache_hit && !r.rate_limited && !r.degraded && <Tag style={{ fontSize: 11 }}>正常</Tag>}
              </>
            ),
          },
          { title: '错误码', dataIndex: 'error_code', ellipsis: true, render: (v: string | null) => v || '—' },
          { title: '操作', key: 'actions', width: 72, render: (_, row) => <Button size="small" type="link" onClick={() => setSelected(row)}>详情</Button> },
        ]}
        pagination={{
          current: page,
          pageSize: 20,
          total: query.data?.total,
          onChange: setPage,
          showTotal: t => `共 ${t} 条`,
        }}
      /></WorkspaceTableRegion>
      <Drawer title="模型调用详情" open={Boolean(selected)} onClose={() => setSelected(null)} size="min(480px, 100vw)">
        {selected && <AiUsageLogDetail log={selected} />}
      </Drawer>
    </Card>
  )
}

function AiUsageLogDetail({ log }: { log: AiUsageLogItem }) {
  const tokens = log.usage_unavailable ? '未上报' : log.total_tokens || (log.input_tokens + log.output_tokens)
  return <Descriptions column={1} size="small" className="policy-result-text" items={[
    { key: 'date', label: '时间', children: dayjs(log.created_at).format('YYYY-MM-DD HH:mm:ss') },
    { key: 'request', label: '请求编号', children: log.request_id || '—' },
    { key: 'session', label: '会话编号', children: log.session_id || '—' },
    { key: 'role', label: '角色', children: ROLE_LABELS[log.role || ''] || log.role || '—' },
    { key: 'scenario', label: '场景', children: ROUTE_LABELS[log.route || ''] || log.route || '—' },
    { key: 'model', label: '模型', children: log.model_name || '—' },
    { key: 'provider', label: '供应商', children: PROVIDER_LABELS[log.provider || ''] || log.provider || '—' },
    { key: 'tier', label: '分层', children: TIER_LABELS[log.model_tier] || log.model_tier || '—' },
    { key: 'tokens', label: '使用 Token', children: tokens },
    { key: 'latency', label: '耗时', children: formatLatencyMs(log.latency_ms) },
    { key: 'cost', label: '预估费用（元）', children: log.estimated_cost_rmb?.toFixed(4) ?? '—' },
    { key: 'result', label: '结果', children: log.success ? '成功' : '失败' },
    { key: 'degrade', label: '降级原因', children: log.degrade_reason ? (DEGRADE_REASON_LABELS[log.degrade_reason] || log.degrade_reason) : '—' },
    { key: 'error', label: '错误码', children: log.error_code || '—' },
  ]} />
}
