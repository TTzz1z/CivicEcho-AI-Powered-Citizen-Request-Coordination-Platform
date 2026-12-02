import { screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderApp } from '../test/render'
import { InitiativesPage } from './InitiativesPage'
import { getInitiative, getInitiativeIncidents, listInitiatives } from '../api/initiatives'

const auth = { user: { id: 8, role: 'admin', display_name: '管理员' } }
vi.mock('../auth/AuthContext', () => ({ useAuth: () => auth }))
vi.mock('../api/admin', () => ({
  listCategories: vi.fn().mockResolvedValue([]),
  listDepartments: vi.fn().mockResolvedValue([]),
  listDepartmentStaff: vi.fn().mockResolvedValue([]),
}))
const stats = {
  start: '2026-01-01T00:00:00Z',
  end: '2026-01-02T00:00:00Z',
  incidents: 2,
  recurrences: 1,
  reports: 3,
}
const row = {
  id: 'i1',
  title: '积水治理',
  category_id: 1,
  place_key: '人民路',
  department_id: 1,
  owner_user_id: 7,
  status: 'active',
  version: 1,
  baseline_start: stats.start,
  baseline_end: stats.end,
  implemented_at: null,
  review_due_at: stats.end,
  measures: null,
  conclusion: null,
  review_snapshot: null,
  metric_version: 'incident-occurrence-v1',
  baseline: stats,
  follow_up: null,
}
vi.mock('../api/initiatives', () => ({
  listInitiatives: vi.fn(async () => ({ items: [row], page: 1, page_size: 20, total: 1 })),
  getInitiative: vi.fn(async () => row),
  getInitiativeIncidents: vi.fn(async () => ({ items: [], page: 1, page_size: 10, total: 0 })),
  createInitiative: vi.fn(),
  initiativeAction: vi.fn(),
  getGovernanceShowcase: vi.fn(async () => ({ id: 'i1', title: '积水治理' })),
  getPostClosureCheck: vi.fn(async () => ({ stats, items: [], page: 1, page_size: 10, total: 0, checked_at: stats.end })),
}))
describe('InitiativesPage', () => {
  beforeEach(() => {
    auth.user = { id: 8, role: 'admin', display_name: '管理员' }
    vi.mocked(listInitiatives).mockReset().mockResolvedValue({ items: [row as never], page: 1, page_size: 20, total: 1 })
    vi.mocked(getInitiative).mockReset().mockResolvedValue(row as never)
    vi.mocked(getInitiativeIncidents).mockReset().mockResolvedValue({ items: [], page: 1, page_size: 10, total: 0 })
  })
  it('shows administrator actions and observation figures', async () => {
    renderApp(<MemoryRouter><InitiativesPage /></MemoryRouter>)
    await userEvent.click(await screen.findByRole('button', { name: '积水治理' }))
    expect(await screen.findByText('独立事件')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '纳入事件' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '登记措施' })).toBeInTheDocument()
  })
  it('does not request unavailable legacy snapshots and labels current manual links', async () => {
    vi.mocked(getInitiative).mockResolvedValue({ ...row, status: 'closed', legacy_history: true, rounds: [] } as never)
    renderApp(<MemoryRouter><InitiativesPage /></MemoryRouter>)
    await userEvent.click(await screen.findByRole('button', { name: '积水治理' }))
    expect(await screen.findByText('历史明细不可还原')).toBeInTheDocument()
    expect(getInitiativeIncidents).not.toHaveBeenCalled()
    await userEvent.click(screen.getByLabelText('事件明细范围'))
    await userEvent.click(await screen.findByText('当前人工纳入'))
    await vi.waitFor(() => expect(getInitiativeIncidents).toHaveBeenCalledWith('i1', 'linked', 1, undefined))
  })
  it('resets the selected round when closing and opening another initiative', async () => {
    const second = { ...row, id: 'i2', title: '另一专项' }
    const first = { ...row, rounds: [{ number: 1, implemented_at: stats.start, measures: '措施', conclusion: '结论', reviewed_at: stats.end, snapshot_available: true }] }
    vi.mocked(listInitiatives).mockResolvedValue({ items: [first, second] as never, page: 1, page_size: 20, total: 2 })
    vi.mocked(getInitiative).mockImplementation(async (id) => (id === 'i1' ? first : second) as never)
    renderApp(<MemoryRouter><InitiativesPage /></MemoryRouter>)
    await userEvent.click(await screen.findByRole('button', { name: '积水治理' }))
    await userEvent.click(await screen.findByLabelText('选择治理轮次'))
    await userEvent.click(await screen.findByText(/第 1 轮/))
    await vi.waitFor(() => expect(getInitiativeIncidents).toHaveBeenCalledWith('i1', 'baseline', 1, 1))
    await userEvent.click(screen.getByRole('button', { name: 'Close' }))
    await userEvent.click(await screen.findByRole('button', { name: '另一专项' }))
    await vi.waitFor(() => expect(getInitiativeIncidents).toHaveBeenCalledWith('i2', 'baseline', 1, undefined))
  })
  it('compares frozen rounds and runs an explicit read-only check', async () => {
    const rounds = [1, 2].map(number => ({ number, implemented_at: stats.start, measures: `措施 ${number}`, conclusion: `结论 ${number}`, reviewed_at: stats.end, snapshot_available: true, baseline: stats, follow_up: { ...stats, recurrences: 2 - number } }))
    vi.mocked(getInitiative).mockResolvedValue({ ...row, status: 'closed', rounds } as never)
    renderApp(<MemoryRouter><InitiativesPage /></MemoryRouter>)
    await userEvent.click(await screen.findByRole('button', { name: '积水治理' }))
    expect(await screen.findByText('历轮复查对照')).toBeInTheDocument()
    expect(screen.getByText('人工复查结论：结论 1')).toBeInTheDocument()
    expect(screen.getByText('人工复查结论：结论 2')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '查看第 1 轮观察事件' }))
    await vi.waitFor(() => expect(getInitiativeIncidents).toHaveBeenCalledWith('i1', 'follow_up', 1, 1))
    await userEvent.click(screen.getByRole('button', { name: '核查结项后事件' }))
    expect(await screen.findByText('结项后查询窗口')).toBeInTheDocument()
    expect(screen.getByText(/不会自动重启专项/)).toBeInTheDocument()
  })
  it('does not offer implementation to another department member', async () => {
    auth.user = { id: 8, role: 'department_staff', display_name: '部门人员' }
    renderApp(<MemoryRouter><InitiativesPage /></MemoryRouter>)
    await userEvent.click(await screen.findByRole('button', { name: '积水治理' }))
    expect(await screen.findByText('独立事件')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '登记措施' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '纳入事件' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新建立项' })).not.toBeInTheDocument()
  })
  it('reads the queue from the URL and resets pagination on a filter change', async () => {
    vi.mocked(listInitiatives).mockResolvedValue({ items: [], page: 2, page_size: 20, total: 25 })
    renderApp(<MemoryRouter initialEntries={['/admin/initiatives?stage=review_due&page=2']}><InitiativesPage /></MemoryRouter>)
    await vi.waitFor(() => expect(listInitiatives).toHaveBeenCalledWith(2, 'review_due'))
    const filter = screen.getByRole('combobox', { name: '治理进度' })
    expect(filter).toHaveValue('review_due')
    await userEvent.selectOptions(filter, 'observing')
    await vi.waitFor(() => expect(listInitiatives).toHaveBeenCalledWith(1, 'observing'))
    expect(await screen.findByText('暂无「观察中」专项')).toBeInTheDocument()
    await userEvent.selectOptions(filter, '')
    await vi.waitFor(() => expect(listInitiatives).toHaveBeenCalledWith(1, undefined))
  })
})
