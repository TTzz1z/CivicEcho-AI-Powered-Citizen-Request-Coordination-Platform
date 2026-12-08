import { randomUUID } from 'node:crypto'
import { expect, test } from './browser-check'
import { e2ePassword } from './env'

test('未来政策发布后在生效时交接，原文权限与咨询结果一致', async ({ page, request }) => {
  test.setTimeout(120_000)
  const login = async (username: string) => {
    const response = await request.post('/api/v1/auth/login', { data: { username, password: e2ePassword } })
    expect(response.ok()).toBeTruthy()
    return (await response.json()).data.access_token as string
  }
  const admin = await login('admin_local')
  const citizen = await login('citizen_local')
  const headers = (token: string) => ({ Authorization: `Bearer ${token}` })
  const name = `交接验收${randomUUID().slice(0, 8)}`
  let oldId = 0
  let newId = 0
  const upload = async (docId?: number) => {
    const response = await request.post('/api/v1/kb/documents/upload', {
      headers: headers(admin), multipart: {
        title: name, visibility: 'PUBLIC', issuing_authority: '验收部门',
        ...(docId ? { doc_id: String(docId) } : {}),
        file: { name: 'policy.txt', mimeType: 'text/plain', buffer: Buffer.from(docId ? `${name}政策申请材料：新版蓝色核验表及居住证明。请提交新版蓝色核验表。` : `${name}政策申请材料：旧版绿色申请表及身份证明。请提交旧版绿色申请表。`) },
      },
    })
    expect(response.ok(), await response.text()).toBeTruthy()
    return (await response.json()).data.id as number
  }
  const publish = async (id: number) => {
    const response = await request.post(`/api/v1/kb/documents/${id}/publish`, { headers: headers(admin), data: { comment: '交接验收' } })
    expect(response.ok(), await response.text()).toBeTruthy()
  }
  const citations = async () => {
    const response = await request.post('/api/v1/kb/query', { headers: headers(citizen), data: { query: `${name}政策申请需要什么材料？` } })
    expect(response.ok(), await response.text()).toBeTruthy()
    return (await response.json()).data.citations as { doc_id: number; version: number; excerpt?: string }[]
  }
  try {
    oldId = await upload()
    await publish(oldId)
    newId = await upload(oldId)
    await page.goto('/login')
    await page.getByLabel('用户名').fill('citizen_local')
    await page.getByLabel('密码').fill(e2ePassword)
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await expect(page).toHaveURL(/\/citizen\/chat$/)
    await page.goto('/citizen/policy')
    const effective = new Date(Date.now() + 20_000).toISOString()
    const update = await request.patch(`/api/v1/kb/documents/${newId}`, { headers: headers(admin), data: { effective_at: effective, issuing_authority: '验收部门' } })
    expect(update.ok(), await update.text()).toBeTruthy()
    await publish(newId)
    const getDoc = (id: number) => request.get(`/api/v1/kb/documents/${id}`, { headers: headers(citizen) })
    expect((await getDoc(oldId)).status()).toBe(200)
    expect((await getDoc(newId)).status()).toBe(403)
    const oldVersion = (await (await getDoc(oldId)).json()).data.version
    const before = await citations()
    expect(before.some(item => item.doc_id === oldId && item.version === oldVersion && item.excerpt?.includes('旧版绿色申请表'))).toBeTruthy()
    expect(before.some(item => item.doc_id === newId)).toBeFalsy()
    await expect.poll(async () => (await getDoc(newId)).status(), { timeout: 40_000 }).toBe(200)
    expect((await getDoc(oldId)).status()).toBe(403)
    const newVersion = (await (await getDoc(newId)).json()).data.version
    const after = await citations()
    expect(after.some(item => item.doc_id === newId && item.version === newVersion && item.excerpt?.includes('新版蓝色核验表'))).toBeTruthy()
    expect(after.some(item => item.doc_id === oldId)).toBeFalsy()
    expect((await request.get(`/api/v1/kb/documents/${newId}/download`, { headers: headers(citizen) })).status()).toBe(200)
    expect((await request.get(`/api/v1/kb/documents/${oldId}/download`, { headers: headers(citizen) })).status()).toBe(403)
    await page.getByLabel('政策咨询问题').fill(`${name}政策申请需要什么材料？`)
    await page.getByRole('button', { name: '查询政策' }).click()
    await expect(page.getByTestId('policy-citations').getByText(name, { exact: true })).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('details.ce-policy-quick')).not.toHaveAttribute('open', '')
  } finally {
    for (const id of [newId, oldId]) if (id) {
      const detail = await request.get(`/api/v1/kb/documents/${id}`, { headers: headers(admin) })
      expect(detail.ok()).toBeTruthy()
      if ((await detail.json()).data.status === 'PUBLISHED') {
        const withdrawn = await request.post(`/api/v1/kb/documents/${id}/withdraw`, { headers: headers(admin), data: { reason: '交接验收完成' } })
        expect(withdrawn.ok(), await withdrawn.text()).toBeTruthy()
        expect((await (await request.get(`/api/v1/kb/documents/${id}`, { headers: headers(admin) })).json()).data.status).toBe('WITHDRAWN')
      }
    }
  }
})
