import { Alert, Button, Collapse, Drawer, Skeleton, Space, Spin, Tag, Typography } from 'antd'
import { useQuery } from '@tanstack/react-query'
import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { getKbDocument, loadPolicySource, policyPreviewPath } from '../api/kb'
import { triggerBlobDownload } from '../api/client'
import { useOptionalAuth } from '../auth/AuthContext'
import type { KbCitation } from '../types'

const PdfPreview = lazy(() => import('./AttachmentPdfPreview'))

class PreviewBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    return this.state.failed ? <Alert type="warning" showIcon title="PDF 查看器加载失败，请下载原文查看。" /> : this.props.children
  }
}

function citationPages(citation: KbCitation) {
  const start = citation.page_start
  const end = citation.page_end
  if (!Number.isSafeInteger(start) || !start || start < 1) return null
  return Number.isSafeInteger(end) && end && end > start ? `第 ${start}–${end} 页` : `第 ${start} 页`
}

function citationLocator(citation: KbCitation) {
  const pages = citationPages(citation)
  if (pages) return pages
  if (Number.isSafeInteger(citation.chunk_index) && (citation.chunk_index ?? -1) >= 0) {
    return `无页码 · 第 ${(citation.chunk_index ?? 0) + 1} 节`
  }
  return '无页码'
}

function PolicySourcePreview({ citation }: { citation: KbCitation }) {
  const [file, setFile] = useState<{ blob: Blob; filename: string } | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const request = new AbortController()
    void loadPolicySource(citation, request.signal).then(result => {
      if (!request.signal.aborted) setFile(result)
    }).catch(cause => {
      if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : '原文加载失败')
    })
    return () => request.abort()
  }, [citation, attempt])
  if (error) return <Alert type="warning" showIcon title={error} description="仍可阅读引用摘录。"
    action={<Button aria-label="重试" onClick={() => { setError(''); setAttempt(value => value + 1) }}>重试</Button>} />
  if (!file) return <Spin aria-label="正在加载政策原文" />
  const isPdf = file.blob.type.split(';')[0].trim().toLowerCase() === 'application/pdf'
  return <div data-testid="policy-source-preview">
    <Button onClick={() => triggerBlobDownload(file.blob, file.filename)} style={{ marginBottom: 12 }}>下载原文</Button>
    {isPdf ? <PreviewBoundary><Suspense fallback={<Spin aria-label="正在加载 PDF 查看器" />}>
      <PdfPreview file={file.blob} filename={file.filename} startPage={citation.page_start ?? 1} />
    </Suspense></PreviewBoundary> : <Alert type="info" showIcon title="此文件类型暂不支持预览，可下载原文查看。" />}
  </div>
}

/** True when a citation has the four required evidence fields (or usable fallbacks). */
export function isCompleteCitation(c: KbCitation): boolean {
  const authority = c.issuing_authority || c.department
  return Boolean(c.title && (c.doc_number || authority) && c.excerpt)
}

/** Drop incomplete / placeholder citations; never invent sources. */
export function filterDisplayCitations(citations: KbCitation[] | undefined | null, noEvidence: boolean): KbCitation[] {
  if (noEvidence || !citations?.length) return []
  const now = Date.now()
  return citations.filter(citation => {
    const expired = citation.expires_at && Date.parse(citation.expires_at) <= now
    return !citation.is_expired && !expired && (!citation.status || citation.status === 'PUBLISHED')
      && isCompleteCitation(citation)
  })
}

function officialLink(value?: string | null) {
  if (!value) return undefined
  try {
    const url = new URL(value)
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href
  } catch {
    return undefined
  }
}

function CitationDetail({ citation }: { citation: KbCitation }) {
  const authority = citation.issuing_authority || citation.department
  return (
    <div data-testid={`citation-detail-${citation.index}`}>
      {citation.excerpt && (
        <Typography.Paragraph
          style={{
            background: 'var(--ce-soft)',
            border: '1px solid var(--ce-line)',
            padding: 12,
            borderRadius: 8,
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
            marginBottom: 12,
          }}
        >
          {citation.excerpt}
        </Typography.Paragraph>
      )}
      <Space wrap>
        {authority && <Tag>发布单位：{authority}</Tag>}
        {citation.doc_number && <Tag>文号：{citation.doc_number}</Tag>}
        {citation.published_at && <Tag>发布：{citation.published_at.slice(0, 10)}</Tag>}
        {citation.effective_at && <Tag>生效：{citation.effective_at.slice(0, 10)}</Tag>}
        {citation.expires_at && <Tag>有效至：{citation.expires_at.slice(0, 10)}</Tag>}
        {citation.kb_type && <Tag>{kbTypeLabel(citation.kb_type)}</Tag>}
        {(citation.document_version ?? citation.version) != null && <Tag>版本：v{citation.document_version ?? citation.version}</Tag>}
        <Tag>{citationLocator(citation)}</Tag>
      </Space>
    </div>
  )
}

function CitationDocument({ citation, scope }: { citation: KbCitation; scope: string }) {
  const document = useQuery({
    queryKey: ['citation-document', scope, citation.doc_id],
    queryFn: ({ signal }) => getKbDocument(citation.doc_id, signal),
    retry: false,
  })
  if (document.isPending) return <Skeleton active paragraph={{ rows: 2 }} />
  if (document.isError) return <Alert type="warning" showIcon title="暂时无法查看文档详情，仍可阅读本次回答的引用摘录。" />
  if (document.data.status !== 'PUBLISHED' || (document.data.expires_at && Date.parse(document.data.expires_at) <= Date.now())) {
    return <Alert type="warning" showIcon title="该引用的发布状态已变化，请重新查询政策。" />
  }
  const source = officialLink(document.data.source_url)
  return <Space wrap>
    {document.data.region && <Tag>地区：{document.data.region}</Tag>}
    {document.data.domain && <Tag>领域：{document.data.domain}</Tag>}
    {source && <a href={source} target="_blank" rel="noopener noreferrer">查看发布来源（新窗口）</a>}
  </Space>
}

function kbTypeLabel(t: string) {
  const map: Record<string, string> = {
    policy: '公开政策', guide: '办事指南', faq: '常见问题',
    internal: '内部制度', procedure: '办理流程', case: '历史案例',
  }
  return map[t] || t
}

/**
 * RAG citation list for policy / service-guide answers.
 * When no_evidence is true, renders nothing (no fake sources).
 */
export function PolicyCitations({
  citations,
  noEvidence = false,
  compact = false,
  canReadDocument = false,
}: {
  citations?: KbCitation[] | null
  noEvidence?: boolean
  compact?: boolean
  canReadDocument?: boolean
}) {
  const auth = useOptionalAuth()
  const scope = auth ? `${auth.user?.id ?? 'guest'}:${auth.user?.role ?? 'guest'}` : 'standalone'
  return <PolicyCitationsContent key={scope} citations={citations} noEvidence={noEvidence} compact={compact} canReadDocument={canReadDocument && (!auth || Boolean(auth.user))} scope={scope} />
}

function PolicyCitationsContent({ citations, noEvidence, compact, canReadDocument, scope }: {
  citations?: KbCitation[] | null; noEvidence: boolean; compact: boolean; canReadDocument: boolean; scope: string
}) {
  const [selected, setSelected] = useState<KbCitation | null>(null)
  const [preview, setPreview] = useState(false)
  const items = filterDisplayCitations(citations, noEvidence)
  if (!items.length) return null
  const groups = new Map<string, KbCitation[]>()
  items.forEach(c => {
    const key = c.doc_id > 0 ? String(c.doc_id) : `source-${c.index}`
    groups.set(key, [...(groups.get(key) ?? []), c])
  })

  return (
    <div data-testid="policy-citations" style={{ marginTop: compact ? 8 : 12 }}>
      {!compact && (
        <Typography.Text strong style={{ display: 'block', marginBottom: 8 }}>
          引用来源
        </Typography.Text>
      )}
      <Collapse
        size="small"
        items={Array.from(groups.entries()).map(([key, sources]) => {
          const c = sources[0]
          const authority = c.issuing_authority || c.department
          return {
            key,
            label: (
              <Space wrap>
                {sources.map(source => <Tag color="blue" key={source.index}>来源{source.index}</Tag>)}
                <Typography.Text strong>{c.title}</Typography.Text>
                {c.doc_number && <Typography.Text type="secondary">{c.doc_number}</Typography.Text>}
                {authority && <Tag>{authority}</Tag>}
                {(c.document_version ?? c.version) != null && <Tag>版本：v{c.document_version ?? c.version}</Tag>}
                <Tag>{citationLocator(c)}</Tag>
                <Tag color="green">有效</Tag>
              </Space>
            ),
            children: <>
              {sources.map(source => <div key={source.index}>
                <Typography.Text strong>来源{source.index} · {citationLocator(source)}</Typography.Text>
                <CitationDetail citation={source} />
                <Button type="link" onClick={() => setSelected(source)} aria-label={`查看详情：${source.title}${sources.length > 1 ? ` 来源${source.index}` : ''}`} style={{ paddingInline: 0 }}>查看详情</Button>
              </div>)}
            </>,
          }
        })}
      />
      <Drawer title={selected?.title ?? '引用详情'} open={Boolean(selected)} size={preview ? 'min(800px, 100vw)' : 'min(480px, 100vw)'} onClose={() => { setPreview(false); setSelected(null) }}>
        {selected && <>
          <CitationDetail citation={selected} />
          {canReadDocument && selected.doc_id > 0 && <CitationDocument scope={scope} citation={selected} />}
          {canReadDocument && policyPreviewPath(selected) && <div style={{ marginTop: 16 }}>
            {!preview ? <Button type="primary" onClick={() => setPreview(true)}>预览政策原文</Button> : <PolicySourcePreview citation={selected} />}
          </div>}
        </>}
      </Drawer>
    </div>
  )
}
