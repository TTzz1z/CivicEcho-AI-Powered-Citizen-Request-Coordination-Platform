import { randomUUID } from 'node:crypto'
import { expect, test } from './browser-check'
import { e2ePassword as password } from './env'
import type { APIRequestContext, Page } from '@playwright/test'

async function login(request: APIRequestContext, username: string) {
  const response = await request.post('/api/v1/auth/login', { data: { username, password } })
  expect(response.ok()).toBeTruthy()
  return (await response.json()).data.access_token as string
}
async function api(request: APIRequestContext, token: string, path: string, data?: object) {
  const response = await request.fetch(`/api/v1${path}`, { method: data ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}` }, data })
  expect(response.ok(), path).toBeTruthy()
  return (await response.json()).data
}
async function open(page: Page, token: string, path: string) {
  await page.addInitScript(value => sessionStorage.setItem('tingting_access_token', value), token)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(path)
}

test('主办任务重新指定责任人同步主单并显示在我的工单', async ({ page, request }) => {
  const admin = await login(request, 'admin_local')
  const citizen = await login(request, 'citizen_local')
  const departments = await api(request, admin, '/departments') as { id: number; is_active: boolean }[]
  const department = departments.find(d => d.is_active)!
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12)
  const usernameA = `routing_a_${suffix}`
  const usernameB = `routing_b_${suffix}`
  const staffA = await api(request, admin, '/users', { username: usernameA, password, display_name: `原办理人${suffix}`, role: 'department_staff', department_id: department.id, is_active: true })
  const staff = await api(request, admin, '/users', { username: usernameB, password, display_name: `新办理人${suffix}`, role: 'department_staff', department_id: department.id, is_active: true })
  const ticket = (await api(request, citizen, '/tickets', { idempotency_key: randomUUID(), request_type: '求助', description: '主办责任人调整验收工单', location: '演示社区', source: 'e2e' })).ticket
  await api(request, admin, `/tickets/${ticket.ticket_id}/accept`, { version: ticket.version, remark: '验收受理' })
  const order = await api(request, admin, `/tickets/${ticket.ticket_id}/work-orders`, { version: ticket.version + 1, task_type: 'primary', department_id: department.id, assignee_user_id: staffA.id, instructions: '请处理验收工单' })
  await open(page, admin, `/admin/tickets/${ticket.ticket_id}`)
  await page.getByRole('button', { name: /责任人$/ }).first().click()
  const dialog = page.getByRole('dialog', { name: '指定任务责任人' })
  const assignee = dialog.getByLabel('责任人', { exact: true })
  await assignee.fill(usernameB)
  await page.getByText(`新办理人${suffix}（${usernameB}）`, { exact: true }).last().click()
  await expect(dialog).toContainText(`新办理人${suffix}`)
  await dialog.getByLabel('操作说明').fill('指定新的办理人员')
  await dialog.getByRole('button', { name: '确认提交' }).click()
  await expect(dialog).toBeHidden()
  const detail = await api(request, admin, `/tickets/${ticket.ticket_id}`)
  expect(detail.assigned_user_id).toBe(staff.id)
  expect(detail.version).toBe(ticket.version + 3)
  expect(detail.work_orders.find((item: {id:string}) => item.id === order.id).assignee_user_id).toBe(staff.id)
  const staffToken = await login(request, usernameB)
  const oldToken = await login(request, usernameA)
  expect((await api(request, oldToken, `/tickets?mine=true&keyword=${ticket.ticket_id}`)).total).toBe(0)
  expect((await api(request, staffToken, `/tickets?mine=true&keyword=${ticket.ticket_id}`)).total).toBe(1)
  const denied = await request.post(`/api/v1/tickets/${ticket.ticket_id}/work-orders/${order.id}/start`, { headers: { Authorization: `Bearer ${oldToken}` }, data: { version: order.version + 1, remark: '无权办理验证' } })
  expect(denied.status()).toBe(403)
  const oldPage = await page.context().newPage()
  await open(oldPage, oldToken, `/department/tickets?mine=true&keyword=${ticket.ticket_id}`)
  await expect(oldPage.getByText('当前条件下暂无工单')).toBeVisible()
  const newPage = await page.context().newPage()
  await open(newPage, staffToken, `/department/tickets?mine=true&keyword=${ticket.ticket_id}`)
  await newPage.getByRole('link', { name: ticket.ticket_id }).click()
  await newPage.getByRole('button', { name: '开始办理', exact: true }).first().click()
  const startDialog = newPage.getByRole('dialog', { name: '开始办理任务' })
  await startDialog.getByLabel('操作说明').fill('开始办理验收工单')
  await startDialog.getByRole('button', { name: '确认提交' }).click()
  await expect(startDialog).toBeHidden()
  expect((await api(request, staffToken, `/tickets/${ticket.ticket_id}`)).status).toBe('processing')
})

test('部门 SLA 行下钻显示相同统计范围', async ({ page, request }) => {
  const admin = await login(request, 'admin_local')
  const dashboard = await api(request, admin, '/admin/dashboard')
  const row = dashboard.department_sla.find((item: {total:number}) => item.total > 0)
  expect(row).toBeTruthy()
  await open(page, admin, '/admin/dashboard')
  await page.getByRole('link', { name: row.department_name, exact: true }).first().click()
  await expect(page).toHaveURL(new RegExp(`department_id=${row.department_id}&sla_population=true`))
  const query = await api(request, admin, `/tickets?department_id=${row.department_id}&sla_population=true`)
  expect(query.total).toBe(row.total)
  await expect(page.getByRole('heading', { name: '全部工单' })).toBeVisible()
  await expect(page.getByText(`${row.department_name}的时限统计明细。`, { exact: false })).toBeVisible()
  await expect(page.getByRole('link', { name: '返回运营总览' })).toHaveAttribute('href', '/admin/dashboard')
  await expect(page.getByText(`共 ${row.total} 条`, { exact: true })).toBeVisible()
  const citizen = await login(request, 'citizen_local')
  const forbidden = await request.get('/api/v1/admin/dashboard', { headers: { Authorization: `Bearer ${citizen}` } })
  expect(forbidden.status()).toBe(403)
  const citizenList = await api(request, citizen, `/tickets?department_id=${row.department_id}&sla_population=true`)
  expect(citizenList.total).toBeLessThanOrEqual(row.total)
})
