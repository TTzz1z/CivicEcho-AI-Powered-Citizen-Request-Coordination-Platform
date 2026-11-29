import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import * as kbApi from '../api/kb'
import { renderApp } from '../test/render'
import type { KbCitation } from '../types'
import { filterDisplayCitations, isCompleteCitation, PolicyCitations } from './PolicyCitations'

const complete: KbCitation = {
  index: 1,
  doc_id: 9,
  title: '路灯维修办法',
  doc_number: '市政发〔2024〕1号',
  issuing_authority: '市政管理处',
  excerpt: '市民可通过12345报修路灯故障。',
  is_expired: false,
}

vi.mock('./AttachmentPdfPreview', () => ({ default: ({ startPage }: { startPage: number }) => <div>PDF 第 {startPage} 页</div> }))

describe('PolicyCitations helpers', () => {
  it('requires title + (doc_number or authority) + excerpt', () => {
    expect(isCompleteCitation(complete)).toBe(true)
    expect(isCompleteCitation({ ...complete, excerpt: '' })).toBe(false)
    expect(isCompleteCitation({ ...complete, doc_number: undefined, issuing_authority: undefined, department: undefined })).toBe(false)
  })

  it('returns empty list when no_evidence', () => {
    expect(filterDisplayCitations([complete], true)).toEqual([])
    expect(filterDisplayCitations([complete], false)).toHaveLength(1)
  })

  it('omits expired evidence', () => {
    expect(filterDisplayCitations([{ ...complete, is_expired: true }], false)).toEqual([])
    expect(filterDisplayCitations([{ ...complete, expires_at: '2001-01-01T00:00:00Z' }], false)).toEqual([])
    expect(filterDisplayCitations([{ ...complete, status: 'WITHDRAWN' }], false)).toEqual([])
  })

  it('accepts only the same-origin exact document and version endpoint', () => {
    const c = { ...complete, document_version: 3, preview_url: '/api/v1/kb/documents/9/download?version=3' }
    expect(kbApi.policyPreviewPath(c)).toBe('/kb/documents/9/download?version=3')
    for (const preview_url of ['https://evil.example/api/v1/kb/documents/9/download?version=3', '//evil.example/api/v1/kb/documents/9/download?version=3', '/api/v1/kb/documents/8/download?version=3', '/api/v1/kb/documents/9/download?version=2', '/api/v1/kb/documents/9/download?version=3&version=3']) {
      expect(kbApi.policyPreviewPath({ ...c, preview_url })).toBeNull()
    }
  })
})

describe('PolicyCitations UI', () => {
  it('groups excerpts from one document while keeping both source markers and pages', async () => {
    renderApp(<PolicyCitations citations={[
      { ...complete, page_start: 1 },
      { ...complete, index: 2, page_start: 3, excerpt: '第二段政策原文' },
    ]} />)
    expect(screen.getAllByText('路灯维修办法')).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: /路灯维修办法/ }))
    expect(screen.getByText('第二段政策原文')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '查看详情：路灯维修办法 来源2' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '查看详情：路灯维修办法 来源2' }))
    expect(within(screen.getByRole('dialog', { name: '路灯维修办法' })).getByText('第二段政策原文')).toBeInTheDocument()
  })
  it('renders nothing for no_evidence even with fake citations', () => {
    const { container } = render(
      <MemoryRouter>
        <PolicyCitations citations={[complete]} noEvidence />
      </MemoryRouter>,
    )
    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByTestId('policy-citations')).not.toBeInTheDocument()
  })

  it('opens the cited evidence in place for a visitor', async () => {
    render(
      <MemoryRouter>
        <PolicyCitations citations={[complete]} />
      </MemoryRouter>,
    )
    expect(screen.getByTestId('policy-citations')).toBeInTheDocument()
    expect(screen.getByText('路灯维修办法')).toBeInTheDocument()
    expect(screen.getByText('市政发〔2024〕1号')).toBeInTheDocument()
    expect(screen.getByText('市政管理处')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /路灯维修办法/ }))
    await userEvent.click(screen.getByRole('button', { name: '查看详情：路灯维修办法' }))
    const details = await screen.findByRole('dialog', { name: '路灯维修办法' })
    expect(within(details).getByText(complete.excerpt!)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '查看详情' })).not.toBeInTheDocument()
  })

  it('shows page and version and opens the authenticated PDF at its cited page', async () => {
    vi.spyOn(kbApi, 'getKbDocument').mockRejectedValue(new Error('unavailable'))
    const load = vi.spyOn(kbApi, 'loadPolicySource').mockResolvedValue({ blob: new Blob(['pdf'], { type: 'application/pdf' }), filename: 'source.pdf' })
    const citation = { ...complete, document_version: 3, page_start: 4, page_end: 5, preview_url: '/api/v1/kb/documents/9/download?version=3' }
    renderApp(<PolicyCitations citations={[citation]} canReadDocument />)
    expect(screen.getByText('第 4–5 页')).toBeInTheDocument()
    expect(screen.getByText('版本：v3')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /路灯维修办法/ }))
    await userEvent.click(screen.getByRole('button', { name: '查看详情：路灯维修办法' }))
    await userEvent.click(screen.getByRole('button', { name: '预览政策原文' }))
    expect(await screen.findByText('PDF 第 4 页')).toBeInTheDocument()
    expect(load).toHaveBeenCalledWith(citation, expect.any(AbortSignal))
    await userEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(load.mock.calls[0][1]?.aborted).toBe(true)
    vi.restoreAllMocks()
  })

  it('offers download for unsupported files and preserves the excerpt', async () => {
    vi.spyOn(kbApi, 'getKbDocument').mockRejectedValue(new Error('unavailable'))
    vi.spyOn(kbApi, 'loadPolicySource').mockResolvedValue({ blob: new Blob(['word'], { type: 'application/msword' }), filename: 'source.doc' })
    renderApp(<PolicyCitations citations={[{ ...complete, document_version: 2, preview_url: '/api/v1/kb/documents/9/download?version=2' }]} canReadDocument />)
    await userEvent.click(screen.getByRole('button', { name: /路灯维修办法/ }))
    await userEvent.click(screen.getByRole('button', { name: '查看详情：路灯维修办法' }))
    await userEvent.click(screen.getByRole('button', { name: '预览政策原文' }))
    expect(await screen.findByText(/此文件类型暂不支持预览/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '下载原文' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getAllByText(complete.excerpt!).length).toBeGreaterThan(0))
    vi.restoreAllMocks()
  })

  it('keeps the excerpt and allows retry when the source request fails', async () => {
    vi.spyOn(kbApi, 'getKbDocument').mockRejectedValue(new Error('unavailable'))
    vi.spyOn(kbApi, 'loadPolicySource').mockRejectedValue(new Error('原文暂不可用'))
    renderApp(<PolicyCitations citations={[{ ...complete, document_version: 2, preview_url: '/api/v1/kb/documents/9/download?version=2' }]} canReadDocument />)
    await userEvent.click(screen.getByRole('button', { name: /路灯维修办法/ }))
    await userEvent.click(screen.getByRole('button', { name: '查看详情：路灯维修办法' }))
    await userEvent.click(screen.getByRole('button', { name: '预览政策原文' }))
    expect(await screen.findByText('原文暂不可用')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument()
    expect(screen.getAllByText(complete.excerpt!).length).toBeGreaterThan(0)
    vi.restoreAllMocks()
  })
})
