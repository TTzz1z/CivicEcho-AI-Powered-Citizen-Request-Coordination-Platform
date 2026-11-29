import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { renderApp } from '../test/render'
import { DepartmentKbPage } from './DepartmentKbPage'
import { restoreKbDocument } from '../api/kb'

vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: { role: 'admin' } }) }))
vi.mock('../api/admin', () => ({ listDepartments: vi.fn().mockResolvedValue([]) }))
vi.mock('../api/kb', async importOriginal => ({
  ...(await importOriginal<typeof import('../api/kb')>()),
  listKbDocuments: vi.fn().mockResolvedValue({ items: [
    { id: 1, title: '现行政策', status: 'PUBLISHED', publication_state: 'current', version: 1, visibility: 'PUBLIC' },
    { id: 2, title: '计划政策', status: 'PUBLISHED', publication_state: 'scheduled', version: 2, visibility: 'PUBLIC' },
    { id: 3, title: '旧政策', status: 'PUBLISHED', publication_state: 'superseded', version: 1, visibility: 'PUBLIC' },
    { id: 4, title: '下线政策', status: 'WITHDRAWN', version: 1, visibility: 'PUBLIC' },
  ], total: 4, page: 1, page_size: 20 }),
  restoreKbDocument: vi.fn().mockResolvedValue(undefined),
}))

describe('政策版本管理', () => {
  it('区分生效状态，并要求填写理由后确认恢复', async () => {
    renderApp(<MemoryRouter><DepartmentKbPage /></MemoryRouter>)
    expect(await screen.findByText('当前生效')).toBeInTheDocument()
    expect(screen.getByText('已发布，待生效')).toBeInTheDocument()
    expect(screen.getByText('已被后续版本替代')).toBeInTheDocument()
    const row = screen.getByRole('row', { name: /下线政策/ })
    const expand = within(row).queryByRole('button', { name: '展开文档操作' })
    if (expand) await userEvent.click(expand)
    await userEvent.click(screen.getByRole('button', { name: '更多操作 下线政策' }))
    await userEvent.click(screen.getByText('恢复发布'))
    const dialog = screen.getByRole('dialog', { name: '确认恢复发布？' })
    const confirm = within(dialog).getByRole('button', { name: '确认恢复' })
    expect(confirm).toBeDisabled()
    await userEvent.type(within(dialog).getByLabelText('核实依据及恢复理由'), '负责人已核实')
    await userEvent.click(confirm)
    await waitFor(() => expect(restoreKbDocument).toHaveBeenCalledWith(4, '负责人已核实'))
  })
})
