import { useId, useState } from 'react'
import {
  App, Button, Card, Checkbox, Col, Descriptions, Drawer, Dropdown,
  Form, Grid, Input, InputNumber, Modal, Row, Select, Space, Table, Tabs, Tag,
  Typography, Upload,
  type MenuProps,
  type TableProps,
} from 'antd'
import {
  DownOutlined, DownloadOutlined, EditOutlined, InboxOutlined, InfoCircleOutlined, UploadOutlined,
} from '@ant-design/icons'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../auth/AuthContext'
import { ApiError } from '../api/client'
import {
  createKbDocument, directPublishKbDocument, downloadKbDocument, expireKbDocument, flagKbOcrPages, getKbDocument,
  listKbChunks, listKbDocumentVersions, listKbDocuments, listKbFeedback,
  reindexKbDocument, restoreKbDocument, reviewKbOcrPage, submitKbForReview, updateKbDocument, uploadKbDocument,
  withdrawKbDocument,
} from '../api/kb'
import { listDepartments } from '../api/admin'
import type {
  KbDocStatus, KbDocFilters, KbDocument, KbFeedbackType,
  KbType, KbVisibility,
} from '../types'
import { ErrorState } from '../components/ErrorState'
import { PageHeader } from '../components/PageHeader'
import { WorkspaceLoading } from '../components/WorkspaceState'
import { WorkspaceTableRegion } from '../components/WorkspaceTableRegion'

const { TextArea } = Input
const { Dragger } = Upload

const KB_TYPE_OPTIONS: { label: string; value: KbType }[] = [
  { label: '公开政策', value: 'policy' },
  { label: '办事指南', value: 'guide' },
  { label: '常见问题', value: 'faq' },
  { label: '部门内部制度', value: 'internal' },
  { label: '标准办理流程', value: 'procedure' },
  { label: '脱敏历史案例', value: 'case' },
]

const VISIBILITY_OPTIONS: { label: string; value: KbVisibility }[] = [
  { label: '公开可见（市民可见）', value: 'PUBLIC' },
  { label: '仅本部门', value: 'DEPARTMENT' },
  { label: '内部留存（仅管理员）', value: 'INTERNAL' },
]

const VISIBILITY_LABELS: Record<KbVisibility, { label: string; color: string }> = {
  PUBLIC: { label: '公开可见', color: 'green' },
  DEPARTMENT: { label: '仅本部门', color: 'blue' },
  INTERNAL: { label: '内部留存', color: 'red' },
}

const STATUS_LABELS: Record<KbDocStatus, { label: string; color: string }> = {
  DRAFT: { label: '草稿', color: 'default' },
  REVIEWING: { label: '待审核', color: 'processing' },
  PUBLISHED: { label: '已发布', color: 'success' },
  REJECTED: { label: '已驳回', color: 'error' },
  WITHDRAWN: { label: '已下线', color: 'warning' },
  EXPIRED: { label: '已失效', color: 'default' },
  PARSE_FAILED: { label: '解析失败', color: 'error' },
}

const PUBLICATION_LABELS: Record<NonNullable<KbDocument['publication_state']>, string> = {
  scheduled: '已发布，待生效', current: '当前生效', superseded: '已被后续版本替代', expired: '已到期',
}

function DocumentStatus({ doc }: { doc: KbDocument }) {
  const meta = STATUS_LABELS[doc.status]
  return <Space size={4} wrap><Tag color={meta.color}>{meta.label}</Tag>
    {doc.publication_state && <Typography.Text type="secondary">{PUBLICATION_LABELS[doc.publication_state]}</Typography.Text>}
  </Space>
}

export function DepartmentKbPage() {
  const { user } = useAuth()
  const isAdmin = user?.role === 'admin'
  return (
    <>
      <PageHeader
        title={isAdmin ? '部门文档维护' : '政策知识库管理'}
        description={isAdmin
          ? '维护各部门知识文档：上传、编辑、提交审核、重建索引与反馈处理（治理审核请走「知识库治理审核」）。'
          : '部门人员可上传和管理本部门文档、提交审核，并查询本部门政策库反馈。'}
      />
      <Tabs
        defaultActiveKey="documents"
        items={[
          { key: 'documents', label: '文档管理', children: <DocumentsTab /> },
          { key: 'upload', label: '上传新文档', children: <UploadTab /> },
          { key: 'raw', label: '直接录入', children: <RawContentTab /> },
          { key: 'feedback', label: '反馈与无答案', children: <FeedbackTab /> },
        ]}
      />
    </>
  )
}

// ========== Documents Tab ==========

function DocumentsTab() {
  const { user } = useAuth()
  const { message, modal } = App.useApp()
  const [filters, setFilters] = useState<KbDocFilters>({ page: 1, page_size: 20 })
  const [selectedDocId, setSelectedDocId] = useState<number | null>(null)
  const [restoreDoc, setRestoreDoc] = useState<KbDocument | null>(null)
  const [restoreReason, setRestoreReason] = useState('')
  const qc = useQueryClient()

  const list = useQuery({
    queryKey: ['kb', 'documents', filters],
    queryFn: () => listKbDocuments(filters),
  })

  const departments = useQuery({
    queryKey: ['departments'],
    queryFn: listDepartments,
    enabled: user?.role === 'admin',
  })

  const submitReview = useMutation({
    mutationFn: (docId: number) => submitKbForReview(docId),
    onSuccess: () => { message.success('已提交审核'); void qc.invalidateQueries({ queryKey: ['kb', 'documents'] }) },
    onError: e => message.error(e instanceof ApiError ? e.message : '提交失败'),
  })

  const withdraw = useMutation({
    mutationFn: (docId: number) => withdrawKbDocument(docId, '部门主动下线'),
    onSuccess: () => { message.success('已下线'); void qc.invalidateQueries({ queryKey: ['kb', 'documents'] }) },
    onError: e => message.error(e instanceof ApiError ? e.message : '下线失败'),
  })

  const expire = useMutation({
    mutationFn: (docId: number) => expireKbDocument(docId, '政策已失效'),
    onSuccess: () => { message.success('已标记失效'); void qc.invalidateQueries({ queryKey: ['kb', 'documents'] }) },
    onError: e => message.error(e instanceof ApiError ? e.message : '操作失败'),
  })

  const reindex = useMutation({
    mutationFn: (docId: number) => reindexKbDocument(docId),
    onSuccess: (data) => { message.success(`重建完成，共 ${data.chunk_count} 切片`); void qc.invalidateQueries({ queryKey: ['kb', 'documents'] }) },
    onError: e => message.error(e instanceof ApiError ? e.message : '重建失败'),
  })

  const restore = useMutation({
    mutationFn: ({ id, reason }: { id: number; reason: string }) => restoreKbDocument(id, reason),
    onSuccess: () => { message.success('已恢复发布，请核对当前生效版本'); setRestoreDoc(null); setRestoreReason(''); void qc.invalidateQueries({ queryKey: ['kb', 'documents'] }); void qc.invalidateQueries({ queryKey: ['kb', 'document'] }) },
    onError: e => message.error(e instanceof ApiError ? e.message : '恢复失败'),
  })

  const directPublish = useMutation({
    mutationFn: (docId: number) => directPublishKbDocument(docId, '管理员直发'),
    onSuccess: () => { message.success('已直接发布'); void qc.invalidateQueries({ queryKey: ['kb', 'documents'] }) },
    onError: e => message.error(e instanceof ApiError ? e.message : '发布失败'),
  })

  const compact = !Grid.useBreakpoint().md
  const documentActions = (_: unknown, r: KbDocument) => {
    const canSubmit = r.status === 'DRAFT' || r.status === 'REJECTED'
    const menuItems: NonNullable<MenuProps['items']> = [
      {
        key: 'detail',
        label: '查看详情',
        onClick: () => setSelectedDocId(r.id),
      },
    ]
    if (canSubmit) {
      menuItems.push({
        key: 'reindex',
        label: '重建索引',
        disabled: reindex.isPending,
        onClick: () => reindex.mutate(r.id),
      })
      if (user?.role === 'admin') {
        menuItems.push({
          key: 'direct-publish',
          label: '直接发布',
          disabled: directPublish.isPending,
          onClick: () => {
            modal.confirm({
              title: '直接发布此文档？',
              content: `文档《${r.title}》将跳过审核发布，并按设定时间生效。`,
              okText: '确认发布',
              cancelText: '取消',
              onOk: () => directPublish.mutateAsync(r.id),
            })
          },
        })
      }
    }
    if (r.status === 'WITHDRAWN' && user?.role === 'admin') {
      menuItems.push({ key: 'restore', label: '恢复发布', onClick: () => { setRestoreReason(''); setRestoreDoc(r) } })
    }
    if (r.status === 'PUBLISHED') {
      menuItems.push(
        {
          key: 'expire',
          label: '标记失效',
          disabled: expire.isPending,
          onClick: () => {
            modal.confirm({
              title: '确认标记为已失效？',
              content: `标记后《${r.title}》将不再作为有效政策引用。`,
              okText: '确认标记',
              cancelText: '取消',
              onOk: () => expire.mutateAsync(r.id),
            })
          },
        },
        {
          key: 'withdraw',
          label: '下线文档',
          danger: true,
          disabled: withdraw.isPending,
          onClick: () => {
            modal.confirm({
              title: '确认下线该文档？',
              content: `下线后《${r.title}》将立即停止检索召回。`,
              okText: '确认下线',
              okButtonProps: { danger: true },
              cancelText: '取消',
              onOk: () => withdraw.mutateAsync(r.id),
            })
          },
        },
      )
    }

    return (
      <Space size={4} className="kb-table-nowrap">
        {canSubmit ? (
          <Button
            size="small"
            type="link"
            style={{ paddingInline: 4 }}
            loading={submitReview.isPending}
            onClick={() => submitReview.mutate(r.id)}
          >
            提交审核
          </Button>
        ) : (
          <Button
            size="small"
            type="link"
            style={{ paddingInline: 4 }}
            loading={reindex.isPending}
            onClick={() => reindex.mutate(r.id)}
          >
            重建索引
          </Button>
        )}
        <Dropdown menu={{ items: menuItems }} trigger={['click']}>
          <Button size="small" type="link" style={{ paddingInline: 4 }} aria-label={`更多操作 ${r.title}`}>
            更多 <DownOutlined style={{ fontSize: 10 }} />
          </Button>
        </Dropdown>
      </Space>
    )
  }

  const columns: NonNullable<TableProps<KbDocument>['columns']> = [
    {
      title: '标题',
      dataIndex: 'title',
      ellipsis: { showTitle: true },
      render: (t: string, r: KbDocument) => (
        <button type="button" className="kb-document-link" onClick={() => setSelectedDocId(r.id)}>{t}</button>
      ),
    },
    {
      title: '文号',
      dataIndex: 'doc_number',
      width: 148,
      ellipsis: true,
      render: (v?: string | null) => v || '—',
    },
    {
      title: '类型',
      dataIndex: 'kb_type',
      width: 102,
      render: (t: KbType) => <Tag style={{ marginInlineEnd: 0 }}>{kbTypeLabel(t)}</Tag>,
    },
    {
      title: '公开范围',
      dataIndex: 'visibility',
      width: 96,
      render: (v: KbVisibility) => {
        const meta = VISIBILITY_LABELS[v]
        return <Tag color={meta?.color} style={{ marginInlineEnd: 0 }}>{meta?.label || v}</Tag>
      },
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: compact ? 130 : 180,
      render: (_: KbDocStatus, doc: KbDocument) => <DocumentStatus doc={doc} />,
    },
    {
      title: '部门',
      dataIndex: 'department_name',
      width: 112,
      ellipsis: true,
      render: (v?: string | null) => v || '—',
    },
    {
      title: '发布时间',
      dataIndex: 'published_at',
      width: 104,
      render: (v?: string | null) => <span className="kb-table-mono">{v ? v.slice(0, 10) : '—'}</span>,
    },
    { title: '操作', key: 'actions', width: 132, render: documentActions },
  ]
  const visibleColumns = compact ? columns.filter(column => 'dataIndex' in column && ['title', 'status'].includes(String(column.dataIndex))) : columns

  return (
    <>
      <Card className="surface" style={{ marginBottom: 16 }}>
        <Form layout="inline" onValuesChange={(_, all) => setFilters(current => ({ ...current, ...all, page: 1 }))}>
          <Form.Item name="keyword" label="关键词">
            <Input allowClear placeholder="标题/文号/关键词" style={{ width: 200 }} />
          </Form.Item>
          <Form.Item name="kb_type" label="类型">
            <Select allowClear placeholder="全部" style={{ width: 140 }} options={KB_TYPE_OPTIONS} />
          </Form.Item>
          <Form.Item name="status" label="状态">
            <Select allowClear placeholder="全部" style={{ width: 120 }}
              options={Object.entries(STATUS_LABELS).map(([k, v]) => ({ value: k, label: v.label }))} />
          </Form.Item>
          {user?.role === 'admin' && (
            <Form.Item name="department_id" label="部门">
              <Select allowClear placeholder="全部" style={{ width: 160 }}
                options={(departments.data || []).map(d => ({ value: d.id, label: d.name }))} />
            </Form.Item>
          )}
          <Form.Item name="domain" label="领域">
            <Input allowClear placeholder="不限" style={{ width: 140 }} />
          </Form.Item>
        </Form>
      </Card>

      <Card className="surface" styles={{ body: { padding: compact ? 8 : 16 } }}>
        {list.isError ? (
          <ErrorState error={list.error} retry={() => list.refetch()} />
        ) : (
          <WorkspaceTableRegion label="知识库文档"><Table<KbDocument>
            rowKey="id"
            size="small"
            loading={list.isLoading}
            dataSource={list.data?.items}
            columns={visibleColumns}
            scroll={compact ? undefined : { x: 940 }}
            expandable={compact ? {
              expandedRowRender: record => documentActions(null, record),
              expandIcon: ({ expanded, onExpand, record }) => <Button size="small" type="text" aria-expanded={expanded} aria-label={expanded ? '收起文档操作' : '展开文档操作'} onClick={event => onExpand(record, event)}>{expanded ? '−' : '+'}</Button>,
            } : undefined}
            pagination={{
              current: list.data?.page || filters.page,
              pageSize: list.data?.page_size || filters.page_size,
              total: list.data?.total || 0,
              showSizeChanger: !compact,
              onChange: (page, page_size) => setFilters(f => ({ ...f, page, page_size })),
            }}
          /></WorkspaceTableRegion>
        )}
      </Card>

      {selectedDocId && (
        <DocumentDetailDrawer docId={selectedDocId} onClose={() => setSelectedDocId(null)} />
      )}
      <Modal open={Boolean(restoreDoc)} title="确认恢复发布？" okText="确认恢复" cancelText="取消"
        confirmLoading={restore.isPending} okButtonProps={{ disabled: !restoreReason.trim() }}
        onCancel={() => { setRestoreDoc(null); setRestoreReason('') }}
        onOk={() => { if (restoreDoc && restoreReason.trim()) restore.mutate({ id: restoreDoc.id, reason: restoreReason.trim() }) }}>
        <Typography.Paragraph>请先核实《{restoreDoc?.title}》仍适用。已生效的后续版本仍会优先展示；恢复操作和理由将记录审计。</Typography.Paragraph>
        <label htmlFor="kb-restore-reason">核实依据及恢复理由</label>
        <TextArea id="kb-restore-reason" autoFocus value={restoreReason} onChange={event => setRestoreReason(event.target.value)} maxLength={2000} rows={3} />
      </Modal>
    </>
  )
}

function DocumentDetailDrawer({ docId, onClose }: { docId: number; onClose: () => void }) {
  const { message } = App.useApp()
  const [editOpen, setEditOpen] = useState(false)
  const [versionsOpen, setVersionsOpen] = useState(false)
  const [chunksOpen, setChunksOpen] = useState(false)
  const [ocrOpen, setOcrOpen] = useState(false)

  const detail = useQuery({
    queryKey: ['kb', 'document', docId],
    queryFn: () => getKbDocument(docId),
  })

  return (
    <Drawer
      open
      title={detail.data?.title || '文档详情'}
      onClose={onClose}
      size="min(760px, 100vw)"
      footer={
        <Space wrap style={{ width: '100%', justifyContent: 'flex-end' }}>
          <Button onClick={() => setVersionsOpen(true)}>版本历史</Button>
          <Button onClick={() => setChunksOpen(true)}>切片预览</Button>
          <Button icon={<DownloadOutlined />} disabled={!detail.data?.has_file} onClick={() => {
            if (detail.data) void downloadKbDocument(docId, detail.data.version).catch(e => message.error(e instanceof Error ? e.message : '下载失败'))
          }}>下载源文件</Button>
          {detail.data && (detail.data.status === 'DRAFT' || detail.data.status === 'REJECTED') && (
            <Button type="primary" icon={<EditOutlined />} onClick={() => setEditOpen(true)}>编辑元数据</Button>
          )}
          {detail.data?.file_type === 'pdf' && ['DRAFT', 'REJECTED'].includes(detail.data.status) && (
            <Button onClick={() => setOcrOpen(true)}>核对 PDF 页面</Button>
          )}
          <Button onClick={onClose}>关闭</Button>
        </Space>
      }
    >
      {detail.isLoading ? (
        <WorkspaceLoading label="正在加载文档详情" />
      ) : detail.isError ? (
        <ErrorState error={detail.error} retry={() => detail.refetch()} />
      ) : detail.data ? (
        <Descriptions size="small" column={{ xs: 1, sm: 2 }} bordered>
          <Descriptions.Item label="标题" span={2}>{detail.data.title}</Descriptions.Item>
          <Descriptions.Item label="文档 ID">
            <span className="workspace-reference">#{detail.data.id}</span>
          </Descriptions.Item>
          <Descriptions.Item label="文号">{detail.data.doc_number || '—'}</Descriptions.Item>
          <Descriptions.Item label="类型"><Tag>{kbTypeLabel(detail.data.kb_type)}</Tag></Descriptions.Item>
          <Descriptions.Item label="公开范围">
            <Tag color={VISIBILITY_LABELS[detail.data.visibility]?.color}>
              {VISIBILITY_LABELS[detail.data.visibility]?.label || detail.data.visibility}
            </Tag>
          </Descriptions.Item>
          <Descriptions.Item label="状态">
            <DocumentStatus doc={detail.data} />
          </Descriptions.Item>
          <Descriptions.Item label="版本">v{detail.data.version}</Descriptions.Item>
          <Descriptions.Item label="切片数">{detail.data.chunk_count}</Descriptions.Item>
          <Descriptions.Item label="部门">{detail.data.department_name || '—'}</Descriptions.Item>
          <Descriptions.Item label="发布部门">{detail.data.published_department_name || '—'}</Descriptions.Item>
          <Descriptions.Item label="领域">{detail.data.domain || '—'}</Descriptions.Item>
          <Descriptions.Item label="地区">{detail.data.region || '—'}</Descriptions.Item>
          <Descriptions.Item label="适用人群">{detail.data.audience || '—'}</Descriptions.Item>
          <Descriptions.Item label="生效时间">{detail.data.effective_at?.slice(0, 10) || '—'}</Descriptions.Item>
          <Descriptions.Item label="失效时间">{detail.data.expires_at?.slice(0, 10) || '—'}</Descriptions.Item>
          <Descriptions.Item label="发布时间">{detail.data.published_at?.slice(0, 10) || '—'}</Descriptions.Item>
          <Descriptions.Item label="文件类型">{detail.data.file_type}</Descriptions.Item>
          <Descriptions.Item label="OCR">{detail.data.ocr_status}</Descriptions.Item>
          <Descriptions.Item label="解析状态">{detail.data.parse_status}</Descriptions.Item>
          <Descriptions.Item label="索引状态">{detail.data.index_status}</Descriptions.Item>
          <Descriptions.Item label="嵌入模型">{detail.data.embedding_model || '—'}</Descriptions.Item>
          <Descriptions.Item label="关键词" span={2}>{detail.data.keywords || '—'}</Descriptions.Item>
          <Descriptions.Item label="标签" span={2}>{detail.data.tags.join('、') || '—'}</Descriptions.Item>
          <Descriptions.Item label="来源URL" span={2}>
            {detail.data.source_url ? <a href={detail.data.source_url} target="_blank" rel="noreferrer">{detail.data.source_url}</a> : '—'}
          </Descriptions.Item>
          {detail.data.review_comment && (
            <Descriptions.Item label="审核意见" span={2}>{detail.data.review_comment}</Descriptions.Item>
          )}
          {detail.data.rejected_reason && (
            <Descriptions.Item label="驳回原因" span={2}>{detail.data.rejected_reason}</Descriptions.Item>
          )}
        </Descriptions>
      ) : null}

      {ocrOpen && detail.data && <OcrReviewModal doc={detail.data} onClose={() => setOcrOpen(false)} />}
      {editOpen && detail.data && (
        <EditMetadataModal doc={detail.data} onClose={() => setEditOpen(false)} />
      )}
      {versionsOpen && <VersionsModal docId={docId} onClose={() => setVersionsOpen(false)} />}
      {chunksOpen && <ChunksModal docId={docId} onClose={() => setChunksOpen(false)} />}
    </Drawer>
  )
}

function OcrReviewModal({ doc, onClose }: { doc: Awaited<ReturnType<typeof getKbDocument>>; onClose: () => void }) {
  const fieldId = useId()
  const { message } = App.useApp()
  const qc = useQueryClient()
  const [page, setPage] = useState<number | null>(null)
  const [body, setBody] = useState('')
  const [blank, setBlank] = useState(false)
  const pending = Array.isArray(doc.meta.ocr_required_pages) ? doc.meta.ocr_required_pages as number[] : []
  const pageCount = typeof doc.meta.page_count === 'number' ? doc.meta.page_count : 0
  const mark = useMutation({
    mutationFn: (number: number) => flagKbOcrPages(doc.id, [number]),
    onSuccess: () => { message.success('已标记待核对页面'); void qc.invalidateQueries({ queryKey: ['kb', 'document', doc.id] }) },
    onError: e => message.error(e instanceof ApiError ? e.message : '标记失败'),
  })
  const review = useMutation({
    mutationFn: (number: number) => reviewKbOcrPage(doc.id, number, body, blank),
    onSuccess: () => { message.success('页面已核对'); void qc.invalidateQueries({ queryKey: ['kb', 'document', doc.id] }); void qc.invalidateQueries({ queryKey: ['kb', 'documents'] }); setBody(''); setBlank(false) },
    onError: e => message.error(e instanceof ApiError ? e.message : '核对失败'),
  })
  const validPage = page !== null && Number.isInteger(page) && page >= 1 && page <= pageCount
  return <Modal open title="核对 PDF 页面" onCancel={onClose} footer={<Button onClick={onClose}>关闭</Button>}>
    <p>请下载源文件逐页核对。待核对页：{pending.length ? pending.join('、') : '无'}；共 {pageCount} 页。</p>
    <Button icon={<DownloadOutlined />} disabled={!doc.has_file} onClick={() => {
      void downloadKbDocument(doc.id, doc.version).catch(e => message.error(e instanceof Error ? e.message : '下载失败'))
    }}>下载源文件</Button>
    <Form layout="vertical" onFinish={() => {
      if (!validPage) { message.error('请输入有效页码'); return }
      if (!pending.includes(page)) { mark.mutate(page); return }
      if (!blank && !body.trim()) { message.error('请输入该页完整正文，或确认空白页'); return }
      review.mutate(page)
    }}>
      <Form.Item label="页码" htmlFor={fieldId + '-page'} required>
        <InputNumber id={fieldId + '-page'} min={1} max={pageCount} precision={0}
          disabled={mark.isPending || review.isPending} value={page} onChange={number => {
            setPage(number)
            setBody('')
            setBlank(false)
          }} />
      </Form.Item>
      {validPage && pending.includes(page) && <>
        <Form.Item label="该页完整正文" htmlFor={fieldId + '-body'} extra="将替换该页原有提取文本，请包含页眉和正文。请先保存再切换页码。">
          <TextArea id={fieldId + '-body'} rows={6} value={body} disabled={blank || review.isPending} onChange={e => setBody(e.target.value)} />
        </Form.Item>
        <Form.Item><Checkbox checked={blank} onChange={e => setBlank(e.target.checked)}>确认此页为空白页</Checkbox></Form.Item>
      </>}
      <Button htmlType="submit" type="primary" loading={mark.isPending || review.isPending}>
        {validPage && pending.includes(page) ? '保存核对结果' : '标记为待核对'}
      </Button>
    </Form>
  </Modal>
}

function EditMetadataModal({ doc, onClose }: { doc: ReturnType<typeof getKbDocument> extends Promise<infer T> ? T : never; onClose: () => void }) {
  const { message } = App.useApp()
  const [form] = Form.useForm()
  const qc = useQueryClient()
  const update = useMutation({
    mutationFn: (values: Record<string, unknown>) => updateKbDocument(doc.id, values),
    onSuccess: () => {
      message.success('元数据已更新')
      void qc.invalidateQueries({ queryKey: ['kb', 'document', doc.id] })
      void qc.invalidateQueries({ queryKey: ['kb', 'documents'] })
      onClose()
    },
    onError: e => message.error(e instanceof ApiError ? e.message : '更新失败'),
  })

  return (
    <Modal
      open
      title="编辑文档元数据"
      onCancel={onClose}
      onOk={() => form.validateFields().then(values => update.mutate(values))}
      confirmLoading={update.isPending}
      width={700}
    >
      <Form
        form={form}
        layout="vertical"
        initialValues={{
          ...doc,
          tags: doc.tags.join(', '),
          effective_at: doc.effective_at?.slice(0, 10),
          expires_at: doc.expires_at?.slice(0, 10),
        }}
      >
        <Form.Item name="title" label="标题" rules={[{ required: true, min: 2, max: 500 }]}>
          <Input />
        </Form.Item>
        <Row gutter={12}>
          <Col span={12}>
            <Form.Item name="doc_number" label="文号"><Input /></Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item name="kb_type" label="类型"><Select options={KB_TYPE_OPTIONS} /></Form.Item>
          </Col>
        </Row>
        <Row gutter={12}>
          <Col span={8}>
            <Form.Item name="domain" label="领域"><Input /></Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item name="region" label="地区"><Input /></Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item name="audience" label="适用人群"><Input /></Form.Item>
          </Col>
        </Row>
        <Form.Item name="visibility" label="公开范围"><Select options={VISIBILITY_OPTIONS} /></Form.Item>
        <Form.Item name="keywords" label="关键词（逗号分隔）"><Input /></Form.Item>
        <Form.Item name="tags" label="标签（逗号分隔）"><Input /></Form.Item>
        <Form.Item name="source_url" label="来源URL"><Input /></Form.Item>
      </Form>
    </Modal>
  )
}

function VersionsModal({ docId, onClose }: { docId: number; onClose: () => void }) {
  const versions = useQuery({
    queryKey: ['kb', 'document', docId, 'versions'],
    queryFn: () => listKbDocumentVersions(docId),
  })
  return (
    <Modal open title="版本历史" onCancel={onClose} footer={<Button onClick={onClose}>关闭</Button>} width={800}>
      {versions.isLoading ? <WorkspaceLoading label="正在加载文档版本" /> : versions.isError ? (
        <ErrorState error={versions.error} retry={() => versions.refetch()} />
      ) : (
        <Table
          rowKey="id"
          size="small"
          dataSource={versions.data}
          pagination={false}
          columns={[
            { title: '版本', dataIndex: 'version', width: 60, render: (v: number) => `v${v}` },
            { title: '标题', dataIndex: 'title', ellipsis: true },
            { title: '状态', dataIndex: 'status', width: 180, render: (_: KbDocStatus, doc: KbDocument) => <DocumentStatus doc={doc} /> },
            { title: '切片', dataIndex: 'chunk_count', width: 60 },
            { title: '创建时间', dataIndex: 'created_at', width: 110, render: (v: string) => v.slice(0, 10) },
          ]}
        />
      )}
    </Modal>
  )
}

function ChunksModal({ docId, onClose }: { docId: number; onClose: () => void }) {
  const [page, setPage] = useState(1)
  const chunks = useQuery({
    queryKey: ['kb', 'document', docId, 'chunks', page],
    queryFn: () => listKbChunks(docId, page, 20),
  })
  return (
    <Modal open title="切片预览" onCancel={onClose} footer={<Button onClick={onClose}>关闭</Button>} width={900}>
      {chunks.isLoading ? <WorkspaceLoading label="正在加载文档切片" /> : chunks.isError ? (
        <ErrorState error={chunks.error} retry={() => chunks.refetch()} />
      ) : (
        <>
          <div className="kb-tab-hint" role="note">
            <InfoCircleOutlined aria-hidden />
            <span><strong>共 {chunks.data?.total || 0} 个切片</strong>切片用于政策检索，每个切片包含原文片段、字符数与关键词。</span>
          </div>
          <Table
            rowKey="id"
            size="small"
            dataSource={chunks.data?.items}
            pagination={{
              current: page, pageSize: 20, total: chunks.data?.total || 0,
              onChange: setPage,
            }}
            columns={[
              { title: '#', dataIndex: 'chunk_index', width: 50 },
              { title: '内容', dataIndex: 'content', ellipsis: true,
                render: (c: string) => <Typography.Text style={{ whiteSpace: 'pre-wrap' }}>{c.slice(0, 200)}…</Typography.Text> },
              { title: '字符数', dataIndex: 'char_count', width: 80 },
              { title: '关键词', dataIndex: 'keywords', width: 200, ellipsis: true,
                render: (k: string[]) => k.slice(0, 3).join('、') },
              { title: '嵌入', dataIndex: 'embedding_status', width: 110,
                render: (status: string | undefined, row: { has_embedding?: boolean }) => {
                  const label = ({
                    external: '外部向量',
                    hash_fallback: 'hash 回退',
                    missing: '缺失',
                    failed: '生成失败',
                  } as Record<string, string>)[status || ''] || (row.has_embedding ? '已有向量' : '缺失')
                  const color = status === 'external' ? 'success' : status === 'hash_fallback' ? 'warning' : 'error'
                  return <Tag color={color}>{label}</Tag>
                } },
            ]}
          />
        </>
      )}
    </Modal>
  )
}

// ========== Upload Tab ==========

function UploadTab() {
  const { user } = useAuth()
  const { message } = App.useApp()
  const [form] = Form.useForm()
  const [file, setFile] = useState<File | null>(null)
  const qc = useQueryClient()
  const departments = useQuery({
    queryKey: ['departments'],
    queryFn: listDepartments,
    enabled: user?.role === 'admin',
  })

  const upload = useMutation({
    mutationFn: () => {
      if (!file) throw new Error('请先选择文件')
      const values = form.getFieldsValue()
      return uploadKbDocument(file, {
        ...values,
        tags: values.tags ? (typeof values.tags === 'string' ? values.tags : values.tags.join(',')) : undefined,
      })
    },
    onSuccess: () => {
      message.success('上传成功，文档已创建并自动解析索引')
      void qc.invalidateQueries({ queryKey: ['kb', 'documents'] })
      form.resetFields()
      setFile(null)
    },
    onError: e => message.error(e instanceof ApiError ? e.message : '上传失败'),
  })

  return (
    <Card className="surface">
      <div className="kb-tab-hint" role="note">
        <UploadOutlined aria-hidden />
        <span><strong>支持 PDF / Word / Markdown / Text</strong>上传后自动解析、分片并向量化入库，扫描版 PDF 将标记待 OCR。</span>
      </div>
      <Form form={form} layout="vertical" style={{ maxWidth: 720 }}>
        <Form.Item label="选择文件" required>
          <Dragger
            accept=".pdf,.docx,.md,.markdown,.txt"
            maxCount={1}
            beforeUpload={(f) => { setFile(f); return false }}
            onRemove={() => setFile(null)}
            fileList={file ? [{ uid: '-1', name: file.name, status: 'done' }] : []}
          >
            <p className="ant-upload-drag-icon"><InboxOutlined /></p>
            <p className="ant-upload-text">点击或拖拽文件到此区域上传</p>
            <p className="ant-upload-hint">单个文件最大 20MB，支持 PDF / Word / Markdown / Text</p>
          </Dragger>
        </Form.Item>

        <Form.Item name="title" label="标题">
          <Input placeholder="留空则使用文件名" />
        </Form.Item>
        <Row gutter={12}>
          <Col span={12}>
            <Form.Item name="doc_number" label="文号"><Input /></Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item name="kb_type" label="知识库类型" initialValue="policy">
              <Select options={KB_TYPE_OPTIONS} />
            </Form.Item>
          </Col>
        </Row>
        <Row gutter={12}>
          <Col span={8}>
            <Form.Item name="domain" label="领域"><Input placeholder="如：社保" /></Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item name="region" label="适用地区"><Input placeholder="如：本市" /></Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item name="audience" label="适用人群"><Input placeholder="如：居民" /></Form.Item>
          </Col>
        </Row>
        <Form.Item name="visibility" label="公开范围" initialValue="PUBLIC">
          <Select options={VISIBILITY_OPTIONS} />
        </Form.Item>
        {user?.role === 'admin' && (
          <Form.Item name="department_id" label="所属部门">
            <Select allowClear placeholder="留空使用上传者所在部门"
              options={(departments.data || []).map(d => ({ value: d.id, label: d.name }))} />
          </Form.Item>
        )}
        <Form.Item name="keywords" label="关键词（逗号分隔）"><Input /></Form.Item>
        <Form.Item name="tags" label="标签（逗号分隔）"><Input /></Form.Item>
        <Form.Item name="source_url" label="来源URL"><Input /></Form.Item>
        {user?.role === 'admin' && (
          <Form.Item name="auto_publish" label="自动发布" valuePropName="checked">
            <Select options={[{ value: false, label: '否（保存为草稿）' }, { value: true, label: '是（管理员直发）' }]} />
          </Form.Item>
        )}
        <Form.Item>
          <Button type="primary" icon={<UploadOutlined />} loading={upload.isPending} onClick={() => upload.mutate()}>
            上传并解析
          </Button>
        </Form.Item>
      </Form>
    </Card>
  )
}

// ========== Raw Content Tab ==========

function RawContentTab() {
  const { message } = App.useApp()
  const [form] = Form.useForm()
  const qc = useQueryClient()
  const create = useMutation({
    mutationFn: (values: Record<string, unknown>) => createKbDocument(values as any),
    onSuccess: () => {
      message.success('文档已创建并自动解析索引')
      void qc.invalidateQueries({ queryKey: ['kb', 'documents'] })
      form.resetFields()
    },
    onError: e => message.error(e instanceof ApiError ? e.message : '创建失败'),
  })
  return (
    <Card className="surface">
      <div className="kb-tab-hint" role="note">
        <InfoCircleOutlined aria-hidden />
        <span><strong>直接录入政策文本</strong>适用于无源文件的短政策、常见问题与内部制度，提交后自动分片索引。</span>
      </div>
      <Form form={form} layout="vertical" style={{ maxWidth: 720 }}
        initialValues={{ kb_type: 'policy', visibility: 'PUBLIC' }}>
        <Form.Item name="title" label="标题" rules={[{ required: true, min: 2, max: 500 }]}>
          <Input placeholder="例如：城市居民最低生活保障申请指南" />
        </Form.Item>
        <Form.Item name="raw_content" label="正文内容" rules={[{ required: true, min: 10 }]}>
          <TextArea rows={8} placeholder="粘贴政策原文、办事指南或常见问题..." />
        </Form.Item>
        <Row gutter={12}>
          <Col span={8}>
            <Form.Item name="doc_number" label="文号"><Input /></Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item name="kb_type" label="类型"><Select options={KB_TYPE_OPTIONS} /></Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item name="visibility" label="公开范围"><Select options={VISIBILITY_OPTIONS} /></Form.Item>
          </Col>
        </Row>
        <Row gutter={12}>
          <Col span={8}>
            <Form.Item name="domain" label="领域"><Input /></Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item name="region" label="地区"><Input /></Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item name="audience" label="适用人群"><Input /></Form.Item>
          </Col>
        </Row>
        <Form.Item name="keywords" label="关键词"><Input /></Form.Item>
        <Form.Item>
          <Button type="primary" loading={create.isPending} onClick={() => form.validateFields().then(values => create.mutate(values))}>
            创建文档
          </Button>
        </Form.Item>
      </Form>
    </Card>
  )
}

// ========== Feedback Tab ==========

function FeedbackTab() {
  const [page, setPage] = useState(1)
  const [feedbackType, setFeedbackType] = useState<KbFeedbackType | undefined>()
  const list = useQuery({
    queryKey: ['kb', 'feedback', page, feedbackType],
    queryFn: () => listKbFeedback(page, 20, feedbackType),
  })

  return (
    <Card className="surface">
      <Space style={{ marginBottom: 16 }}>
        <Select
          allowClear
          placeholder="全部反馈类型"
          style={{ width: 180 }}
          value={feedbackType}
          onChange={(v) => { setFeedbackType(v); setPage(1) }}
          options={[
            { value: 'helpful', label: '有帮助' },
            { value: 'inaccurate', label: '不准确' },
            { value: 'outdated', label: '政策过时' },
            { value: 'no_answer', label: '未解答' },
          ]}
        />
      </Space>
      {list.isError ? (
        <ErrorState error={list.error} retry={() => list.refetch()} />
      ) : (
        <WorkspaceTableRegion label="政策反馈列表">
          <Table
            rowKey="id"
            size="small"
            scroll={{ x: 760 }}
            loading={list.isLoading}
            dataSource={list.data?.items}
            pagination={{
              current: page, pageSize: 20, total: list.data?.total || 0,
              onChange: setPage,
            }}
            columns={[
              { title: '时间', dataIndex: 'created_at', width: 150,
                render: (v: string) => v?.replace('T', ' ').slice(0, 19) },
              { title: '反馈类型', dataIndex: 'feedback_type', width: 100,
                render: (t: KbFeedbackType) => {
                  const map = { helpful: { c: 'green', l: '有帮助' }, inaccurate: { c: 'red', l: '不准确' }, outdated: { c: 'orange', l: '过时' }, no_answer: { c: 'default', l: '未解答' } }
                  return <Tag color={map[t].c}>{map[t].l}</Tag>
                } },
              { title: '来源路由', dataIndex: 'route', width: 120 },
              { title: '问题', dataIndex: 'query_text', ellipsis: true },
              { title: '引用文档', dataIndex: 'document_ids', width: 140,
                render: (ids: string[]) => ids.join(', ') || '—' },
              { title: '评论', dataIndex: 'comment', ellipsis: true },
            ]}
          />
        </WorkspaceTableRegion>
      )}
    </Card>
  )
}

// ========== Utils ==========

function kbTypeLabel(t: string) {
  const map: Record<string, string> = {
    policy: '公开政策', guide: '办事指南', faq: '常见问题',
    internal: '内部制度', procedure: '办理流程', case: '历史案例',
  }
  return map[t] || t
}
