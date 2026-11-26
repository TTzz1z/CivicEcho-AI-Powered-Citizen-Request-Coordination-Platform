import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderApp } from '../test/render'
import { InitiativesPage } from './InitiativesPage'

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
}))
describe('InitiativesPage', () => {
  beforeEach(() => {
    auth.user = { id: 8, role: 'admin', display_name: '管理员' }
  })
  it('shows administrator actions and observation figures', async () => {
    renderApp(<InitiativesPage />)
    await userEvent.click(await screen.findByRole('button', { name: '积水治理' }))
    expect(await screen.findByText('独立事件')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '纳入事件' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '登记措施' })).toBeInTheDocument()
  })
  it('does not offer implementation to another department member', async () => {
    auth.user = { id: 8, role: 'department_staff', display_name: '部门人员' }
    renderApp(<InitiativesPage />)
    await userEvent.click(await screen.findByRole('button', { name: '积水治理' }))
    expect(await screen.findByText('独立事件')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '登记措施' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '纳入事件' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新建立项' })).not.toBeInTheDocument()
  })
})
