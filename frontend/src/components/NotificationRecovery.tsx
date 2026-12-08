import { useState } from 'react'
import { Alert, Button, Card, Empty, Pagination, Space, Table } from 'antd'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import dayjs from 'dayjs'
import { getDeliveryStatus, listFailedDeliveries, replayDelivery, type DeliveryStatus } from '../api/aftercare'
import { ErrorState } from './ErrorState'

export function NotificationRecovery({ adminId }: { adminId: number }) {
  const [page, setPage] = useState(1)
  const [trackingId, setTrackingId] = useState('')
  const qc = useQueryClient()
  const key = ['delivery-recovery', adminId]
  const failures = useQuery({
    queryKey: [...key, 'failed', page], queryFn: () => listFailedDeliveries(page), refetchInterval: 15_000,
  })
  const tracked = useQuery({
    queryKey: [...key, 'item', trackingId], queryFn: () => getDeliveryStatus(trackingId), enabled: Boolean(trackingId),
    refetchInterval: query => query.state.data?.status === 'pending' ? 2000 : false,
  })
  const replay = useMutation({
    mutationFn: replayDelivery,
    onSuccess: async item => {
      qc.setQueryData([...key, 'item', item.id], item)
      setTrackingId(item.id)
      setPage(1)
      await qc.invalidateQueries({ queryKey: [...key, 'failed'] })
    },
    onError: () => { void failures.refetch() },
  })
  const receipt = tracked.data
  return <Card title="站内通知投递恢复" className="surface" style={{ marginBottom: 16 }}>
    <Space orientation="vertical" style={{ width: '100%' }}>
      {receipt && <div role="status"><Alert showIcon type={receipt.status === 'sent' ? 'success' : receipt.status === 'failed' ? 'error' : 'info'}
        title={`${receipt.title} · ${receipt.status === 'sent' ? '已送达' : receipt.status === 'failed' ? '重试后仍失败' : '已排队，等待投递'}`}
        description={receipt.sent_at ? dayjs(receipt.sent_at).format('YYYY-MM-DD HH:mm:ss') : undefined}
      /></div>}
      {tracked.isError && <ErrorState error={tracked.error} retry={() => { void tracked.refetch() }} />}
      {replay.isError && <Alert showIcon type="error" title={replay.error.message || '重新投递失败'} />}
      {failures.isError ? <ErrorState error={failures.error} retry={() => { void failures.refetch() }} /> :
        <Table<DeliveryStatus> size="small" rowKey="id" pagination={false} loading={failures.isLoading}
          dataSource={failures.data?.items} locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前没有需要恢复的通知" /> }}
          columns={[
            { title: '待恢复通知', dataIndex: 'title' },
            { title: '工单编号', dataIndex: 'ticket_id', render: value => value || '—' },
            { title: '事件', dataIndex: 'event_type', render: value => value || '—' },
            { title: '最后错误', dataIndex: 'error_message', ellipsis: true, render: value => value || '—' },
            { title: '失败次数', dataIndex: 'retry_count' },
            { title: '操作', render: (_, item) => <Button size="small" loading={replay.isPending && replay.variables?.id === item.id}
              disabled={replay.isPending} onClick={() => replay.mutate(item)}>重新投递</Button> },
          ]}
        />}
      {(failures.data?.total || 0) > 10 && <Pagination current={page} total={failures.data?.total} pageSize={10} onChange={setPage} showSizeChanger={false} />}
      {page > 1 && !failures.data?.items.length && <Button onClick={() => setPage(1)}>返回第一页</Button>}
    </Space>
  </Card>
}
