import { expect, test } from './browser-check'
import { e2ePassword as password } from './env'

async function login(page: import('@playwright/test').Page, username: string, path: string) {
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill(username)
  await page.getByLabel('密码', { exact: true }).fill(password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page).toHaveURL(/\/(?:admin\/dashboard|department\/tickets|citizen\/chat)$/)
  await page.goto(path)
}

test('柳溪巷两轮快照与结项后核查按角色展示', async ({ page, request }) => {
  const caseLookups: string[] = []
  page.on('request', req => { if (new URL(req.url()).pathname.startsWith('/api/v1/initiatives')) caseLookups.push(req.url()) })
  await login(page, 'admin_local', '/admin/dashboard')
  const panel = page.getByRole('region', { name: '专项治理' })
  await expect(panel.getByRole('link', { name: '查看专项台账' })).toBeVisible()
  await expect(panel.getByText(/柳溪巷/)).toHaveCount(0)
  expect(caseLookups).toEqual([])
  await panel.getByRole('link', { name: /^已结项/ }).click()
  await expect(page).toHaveURL(/\/admin\/initiatives\?stage=closed/)
  await expect(page.getByRole('combobox', { name: '治理进度' })).toHaveValue('closed')
  await page.getByRole('button', { name: '柳溪巷雨后积水治理', exact: true }).click()
  await expect(page.getByText('历轮复查对照')).toBeVisible()
  await expect(page.getByText(/人工复查结论：观察期内坡道再次积水一次/)).toBeVisible()
  await expect(page.getByText(/人工复查结论：三天观察期内没有新增积水事件/)).toBeVisible()
  await page.getByRole('button', { name: '查看第 1 轮观察事件' }).click()
  await expect(page.getByRole('link', { name: '暴雨后坡道再次积水' })).toBeVisible()
  await page.getByRole('button', { name: '核查结项后事件' }).click()
  await expect(page.getByText('结项后查询窗口')).toBeVisible()
  await expect(page.getByText(/不会自动重启专项/)).toBeVisible()
  await page.getByRole('link', { name: '暴雨后坡道再次积水' }).click()
  await expect(page).toHaveURL(/\/admin\/incidents\//)

  const departmentPage = await page.context().newPage()
  await login(departmentPage, 'department_local', '/department/initiatives')
  await departmentPage.getByRole('button', { name: '柳溪巷雨后积水治理', exact: true }).click()
  await expect(departmentPage.getByText('历轮复查对照')).toBeVisible()
  await departmentPage.getByRole('button', { name: '查看第 1 轮观察事件' }).click()
  await departmentPage.getByRole('link', { name: '暴雨后坡道再次积水' }).click()
  await expect(departmentPage).toHaveURL(/\/department\/incidents\//)
  const loginResponse = await request.post('/api/v1/auth/login', { data: { username: 'citizen_local', password } })
  expect(loginResponse.ok()).toBeTruthy()
  const token = (await loginResponse.json()).data.access_token
  const denied = await request.get('/api/v1/initiatives/showcase', { headers: { Authorization: 'Bearer ' + token } })
  expect(denied.status()).toBe(403)
})
