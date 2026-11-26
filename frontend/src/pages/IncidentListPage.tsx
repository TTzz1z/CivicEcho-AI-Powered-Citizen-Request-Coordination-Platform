import { useState } from 'react'
import { Button, Card, Table, Tag } from 'antd'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import dayjs from 'dayjs'
import { listIncidents, incidentKeys } from '../api/incidents'
import { useAuth } from '../auth/AuthContext'
import { PageHeader } from '../components/PageHeader'
import { ErrorState } from '../components/ErrorState'
import { WorkspaceTableRegion } from '../components/WorkspaceTableRegion'
import { CreateIncidentButton } from '../components/CreateIncidentButton'

export const incidentStatus: Record<string, string> = {
  awaiting_dispatch: '待派发',
  processing: '办理中',
  awaiting_review: '待签认',
  resolved: '已签认',
}
export function IncidentListPage() {
  const { user } = useAuth()
  const [page, setPage] = useState(1)
  const query = useQuery({
    queryKey: [...incidentKeys.all, 'list', page],
    queryFn: () => listIncidents(page),
  })
  const base = user?.role === 'department_staff' ? '/department' : `/${user?.role}`
  return (
    <>
      <PageHeader
        eyebrow="协同办理"
        title="公共事件"
        description="共同处置事件，逐单核对并答复市民。"
        extra={
          user && ['agent', 'admin'].includes(user.role) ? <CreateIncidentButton base={base} /> : undefined
        }
      />
      <Card className="surface">
        {query.isError ? (
          <ErrorState error={query.error} retry={() => query.refetch()} />
        ) : (
          <WorkspaceTableRegion label="公共事件列表">
            <Table
              scroll={{ x: 700 }}
              rowKey="id"
              loading={query.isLoading}
              dataSource={query.data?.items || []}
              pagination={{ current: page, pageSize: 20, total: query.data?.total, onChange: setPage }}
              columns={[
                {
                  title: '事件',
                  dataIndex: 'title',
                  render: (title: string, row) => <Link to={`${base}/incidents/${row.id}`}>{title}</Link>,
                },
                { title: '地点', dataIndex: 'location' },
                {
                  title: '发生时间',
                  dataIndex: 'occurred_at',
                  render: (value: string) => dayjs(value).format('YYYY-MM-DD HH:mm'),
                },
                {
                  title: '状态',
                  dataIndex: 'status',
                  render: (value: string) => <Tag>{incidentStatus[value] || value}</Tag>,
                },
                { title: '轮次', dataIndex: 'round_number' },
              ]}
            />
          </WorkspaceTableRegion>
        )}
      </Card>
    </>
  )
}
