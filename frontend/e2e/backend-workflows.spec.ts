import { randomUUID } from 'node:crypto'
import type { APIRequestContext, Page } from '@playwright/test'
import { expect, test } from './browser-check'
import { e2ePassword as password } from './env'

interface Ticket {
  ticket_id: string
  version: number
  status: string
}
interface Operator {
  id: number
  department_id: number
}
interface Department {
  id: number
  name: string
  is_active: boolean
}
interface Category {
  id: number
  parent_id?: number | null
  is_active: boolean
  code: string
}

const auth = (token: string) => ({ Authorization: 'Bearer ' + token })

async function call<T>(request: APIRequestContext, path: string, token?: string, data?: object): Promise<T> {
  const response = await request.fetch('/api/v1' + path, {
    method: data ? 'POST' : 'GET',
    headers: token ? auth(token) : undefined,
    data,
  })
  expect(response.ok(), path + ' returned HTTP ' + response.status()).toBeTruthy()
  return (await response.json()).data
}

async function loginToken(request: APIRequestContext, username: string) {
  return (await call<{ access_token: string }>(request, '/auth/login', undefined, { username, password })).access_token
}

async function login(page: Page, username: string, path: string) {
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill(username)
  await page.getByLabel('密码', { exact: true }).fill(password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page).toHaveURL(/\/(?:admin\/dashboard|agent\/tickets|department\/tickets|citizen\/chat)$/)
  await page.goto(path)
}

async function createAcceptedTicket(request: APIRequestContext, citizen: string, agent: string, category: number, title: string, location: string) {
  const { ticket } = await call<{ ticket: Ticket }>(request, '/tickets', citizen, {
    idempotency_key: randomUUID(), request_type: '求助', description: title, location, timezone: 'Asia/Shanghai', source: 'e2e',
  })
  return call<Ticket>(request, '/tickets/' + ticket.ticket_id + '/accept', agent, {
    version: ticket.version, category_id: category, remark: '坐席核对诉求并正式受理',
  })
}

async function selectOption(page: Page, dialogName: string, fieldName: string, optionName: string) {
  const control = page.getByRole('dialog', { name: dialogName }).getByLabel(fieldName, { exact: true })
  await control.click()
  const menu = await control.getAttribute('aria-controls')
  expect(menu).toBeTruthy()
  await page.locator('[id="' + menu + '"]').getByRole('option', { name: optionName, exact: true }).click()
}

test('共同处置由坐席派发、部门提交和坐席签认，两位居民各看独立答复与申诉', async ({ page, request }) => {
  test.setTimeout(120_000)
  const [citizen, agent, department, admin] = await Promise.all([
    loginToken(request, 'citizen_local'), loginToken(request, 'agent_local'), loginToken(request, 'department_local'), loginToken(request, 'admin_local'),
  ])
  const owner = await call<Operator>(request, '/auth/me', department)
  const departments = await call<Department[]>(request, '/departments', agent)
  const primary = departments.find(item => item.id === owner.department_id)!
  const support = departments.find(item => item.is_active && item.id !== primary.id)!
  const category = (await call<Category[]>(request, '/categories', agent)).find(item => item.code === 'CSGL-GGSS-LD')!
  const label = randomUUID().slice(0, 8)
  const otherName = 'incident_' + label
  await call(request, '/users', admin, { username: otherName, password, display_name: '验收居民乙', role: 'citizen', is_active: true })
  const secondCitizen = await loginToken(request, otherName)
  const location = '验收社区积水点 ' + label
  const title = '两单共同处置 ' + label
  const a = await createAcceptedTicket(request, citizen, agent, category.id, '居民甲报告小区道路积水', location)
  const b = await createAcceptedTicket(request, secondCitizen, agent, category.id, '居民乙报告小区道路积水', location)
  const incident = await call<{ id: string }>(request, '/incidents', agent, {
    idempotency_key: randomUUID(), title, location, category_id: category.id, occurred_at: new Date().toISOString(),
  })

  await login(page, 'agent_local', '/agent/tickets/' + a.ticket_id)
  await expect(page.getByText(title, { exact: true })).toBeVisible()
  for (const ticket of [a, b]) {
    await page.goto('/agent/tickets/' + ticket.ticket_id)
    await page.getByRole('button', { name: '关联工单', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '关联工单' })
    await dialog.getByLabel('关联理由').fill('现场核对位置与时间一致，纳入同一处置')
    await dialog.getByRole('button', { name: '关联工单', exact: true }).click()
    await expect(dialog).toBeHidden()
  }
  await page.getByRole('link', { name: title }).click()
  await expect(page).toHaveURL('/agent/incidents/' + incident.id)
  await page.getByRole('button', { name: '派发事件' }).click()
  await selectOption(page, '派发事件', '主办部门', primary.name)
  await selectOption(page, '派发事件', '协办部门', support.name)
  const dispatch = page.getByRole('dialog', { name: '派发事件' })
  await dispatch.getByLabel('办理要求').fill('核查现场排水并记录可公开事实')
  await dispatch.getByRole('button', { name: '派发事件' }).click()
  await expect(dispatch).toBeHidden()

  const facts = '现场排水口已清理，积水已排除。'
  async function submitTask(summary: string, publicFacts: string) {
    await page.getByRole('button', { name: '提交共同处置', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '提交共同处置' })
    await dialog.getByLabel('结果摘要').fill(summary)
    await dialog.getByLabel('处理措施').fill('现场清理排水口并复查')
    await dialog.getByLabel('可公开共同事实').fill(publicFacts)
    await dialog.getByLabel('操作备注').fill('由实际办理人员提交现场结果')
    await dialog.getByRole('button', { name: '提交共同处置', exact: true }).click()
    await expect(dialog).toBeHidden()
  }

  await login(page, 'department_local', '/department/incidents/' + incident.id)
  await expect(page.getByRole('heading', { name: title })).toBeVisible()
  await page.setViewportSize({ width: 320, height: 780 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(page.getByRole('link', { name: a.ticket_id })).toHaveCount(0)
  await expect(page.getByRole('link', { name: b.ticket_id })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '提交共同处置' })).toHaveCount(1)
  await submitTask('主办现场确认', facts)

  const supportName = 'incident_dep_' + label
  await call(request, '/users', admin, {
    username: supportName, password, display_name: '验收协办部门', role: 'department_staff', department_id: support.id, is_active: true,
  })
  await login(page, supportName, '/department/incidents/' + incident.id)
  await expect(page.getByRole('button', { name: '提交共同处置' })).toHaveCount(1)
  await submitTask('协办核查完成', '协办完成现场复查。')

  await login(page, 'agent_local', '/agent/incidents/' + incident.id)
  await page.getByRole('button', { name: '签认共同结果' }).click()
  const confirm = page.getByRole('dialog', { name: '签认共同结果' })
  await expect(confirm.getByLabel('签认共同事实')).toHaveValue(facts)
  await confirm.getByLabel('操作备注').fill('人工核对主办签认和协办结果')
  await confirm.getByRole('button', { name: '签认共同结果' }).click()
  await expect(page.getByText('已签认共同事实 · 版本 1')).toBeVisible()

  await page.goto('/agent/tickets/' + b.ticket_id)
  await page.getByRole('button', { name: '发起个体差异核实' }).click()
  await selectOption(page, '发起个体差异核实', '核实部门', primary.name)
  const verify = page.getByRole('dialog', { name: '发起个体差异核实' })
  await verify.getByLabel('个体差异及核实要求').fill('仅核实居民乙楼栋的道路通行情况')
  await verify.getByRole('button', { name: '发起个体差异核实' }).click()
  await expect(verify).toBeHidden()
  await expect(page.getByRole('button', { name: /审核办结$/ })).toHaveCount(0)

  await login(page, 'department_local', '/department/tickets/' + b.ticket_id)
  await page.getByRole('button', { name: '提交结果' }).click()
  const proof = page.getByRole('dialog', { name: /提交/ })
  await proof.getByLabel('结果摘要').fill('已核实居民乙楼栋道路恢复通行')
  await proof.getByLabel('处理措施').fill('现场检查楼栋入口及坡道')
  await proof.getByLabel('本部门公开答复').fill('楼栋入口及坡道均可通行')
  await proof.getByLabel('操作说明').fill('提交居民乙单独核实证据')
  await proof.getByRole('button', { name: '确认提交' }).click()
  await expect(proof).toBeHidden()

  await login(page, 'agent_local', '/agent/tickets/' + b.ticket_id)
  const replyA = facts + ' 已电话向居民甲告知复查安排。'
  const replyB = facts + ' 已核实楼栋入口及坡道均可通行。'
  for (const [ticket, reply] of [[a, replyA], [b, replyB]] as const) {
    await page.goto('/agent/tickets/' + ticket.ticket_id)
    await page.getByRole('button', { name: '准备逐单答复' }).click()
    const prepare = page.getByRole('dialog', { name: '准备逐单答复' })
    await prepare.getByRole('button', { name: '准备逐单答复' }).click()
    await expect(prepare).toBeHidden()
    await page.getByTestId('ticket-focus-bar').getByRole('button', { name: '审核办结', exact: true }).click()
    const review = page.getByRole('dialog', { name: '坐席审核办结' })
    await expect(review.getByLabel('对市民最终答复')).toHaveValue(new RegExp(facts))
    await review.getByLabel('对市民最终答复').fill(reply)
    await review.getByLabel('操作说明').fill('核对共同事实并保存居民个体答复')
    await review.getByRole('button', { name: '确认提交' }).click()
    await expect(review).toBeHidden()
    await expect.poll(async () => (await call<Ticket>(request, '/tickets/' + ticket.ticket_id, agent)).status).toBe('resolved')
  }

  await login(page, 'citizen_local', '/citizen/tickets/' + a.ticket_id)
  await expect(page.getByText(replyA, { exact: true }).first()).toBeVisible()
  await expect(page.getByText(replyB, { exact: true })).toHaveCount(0)
  await expect(page.getByRole('menuitem', { name: '公共事件' })).toHaveCount(0)
  await page.goto('/citizen/aftercare')
  await page.getByRole('button', { name: '提交申诉' }).click()
  const appeal = page.getByRole('dialog', { name: '提交市民申诉' })
  await appeal.getByLabel('工单编号').fill(a.ticket_id)
  await appeal.getByLabel('申诉理由').fill('希望再核对夜间排水及路面通行情况')
  await appeal.getByLabel('期望处理方式').fill('安排夜间复查并反馈')
  await appeal.getByRole('button', { name: '确认提交' }).click()
  await expect(page.getByRole('option', { name: new RegExp(a.ticket_id + '-SS-1') })).toBeVisible()

  await login(page, 'admin_local', '/admin/aftercare')
  await page.getByRole('option', { name: new RegExp(a.ticket_id + '-SS-1') }).click()
  await page.getByRole('button', { name: '审核申诉' }).click()
  const reviewAppeal = page.getByRole('dialog', { name: '申诉审核' })
  await reviewAppeal.getByLabel('审核意见').fill('同意仅对本单夜间情况重新核实')
  await reviewAppeal.getByLabel('重新办理要求').fill('复查本单所在楼栋的夜间排水情况')
  await reviewAppeal.getByRole('button', { name: '提交审核' }).click()
  await expect(page.getByRole('option', { name: new RegExp(a.ticket_id + '-SS-1') })).toContainText('重新办理中')
  await expect.poll(async () => (await call<Ticket>(request, '/tickets/' + a.ticket_id, agent)).status).toBe('processing')

  await login(page, otherName, '/citizen/tickets/' + b.ticket_id)
  await expect(page.getByText(replyB, { exact: true }).first()).toBeVisible()
  await page.goto('/citizen/aftercare')
  await expect(page.getByRole('button', { name: /^全部申诉\s*0$/ })).toBeVisible()
  expect((await request.get('/api/v1/incidents/' + incident.id, { headers: auth(citizen) })).status()).toBe(403)
  expect((await request.get('/api/v1/tickets/' + b.ticket_id, { headers: auth(citizen) })).status()).toBe(403)
  await page.goto('/admin/incidents/' + incident.id)
  await expect(page.getByText('无权访问', { exact: true })).toBeVisible()
})

test('治理专项由管理员启动、责任部门实施并在观察期后保存复查快照', async ({ page, request }) => {
  const [admin, staff, citizen, agent] = await Promise.all([
    loginToken(request, 'admin_local'), loginToken(request, 'department_local'), loginToken(request, 'citizen_local'), loginToken(request, 'agent_local'),
  ])
  const owner = await call<Operator>(request, '/auth/me', staff)
  const category = (await call<Category[]>(request, '/categories', agent)).find(item => item.code === 'CSGL-GGSS-LD')!
  const label = randomUUID().slice(0, 8)
  const title = '夜间路灯照明治理 ' + label
  const eventTitle = '基线事件 ' + label
  const location = '治理观察点 ' + label
  const past = Date.now() - 60_000
  const stamp = (time: number) => new Date(time).toISOString()
  const event = await call<{ id: string }>(request, '/incidents', agent, {
    idempotency_key: randomUUID(), title: eventTitle, location, category_id: category.id, occurred_at: stamp(past - 2_000),
  })
  const initiative = await call<{ id: string }>(request, '/initiatives', admin, {
    title, location, category_id: category.id, department_id: owner.department_id, owner_user_id: owner.id,
    baseline_start: stamp(past - 4_000), baseline_end: stamp(past), review_due_at: stamp(past + 1_000),
  })
  const initiativePath = '/initiatives/' + initiative.id

  await login(page, 'admin_local', '/admin/dashboard')
  const overview = page.getByRole('region', { name: '专项治理' })
  await overview.getByRole('link', { name: /^待启动 [1-9]\d* 项$/ }).click()
  await expect(page.getByRole('combobox', { name: '治理进度' })).toHaveValue('draft')
  await page.getByRole('button', { name: title, exact: true }).click()
  await expect(page.getByText(eventTitle, { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '纳入事件' }).click()
  const link = page.getByRole('dialog', { name: '纳入事件' })
  await link.getByLabel('事件编号').fill(event.id)
  await link.getByLabel('操作说明').fill('记录本次治理的起因和现场事实')
  await link.getByRole('button', { name: /^确\s*定$/ }).click()
  await expect(link).toBeHidden()
  await page.getByRole('button', { name: '开始专项' }).click()
  const begin = page.getByRole('dialog', { name: '开始专项' })
  await begin.getByLabel('操作说明').fill('管理员确认责任部门及治理范围')
  await begin.getByRole('button', { name: /^确\s*定$/ }).click()
  await expect(begin).toBeHidden()

  await login(page, 'department_local', '/department/initiatives')
  await expect(page.getByRole('button', { name: '新建立项' })).toHaveCount(0)
  await page.getByRole('button', { name: title, exact: true }).click()
  await page.getByRole('button', { name: '登记措施' }).click()
  const implement = page.getByRole('dialog', { name: '登记措施' })
  await implement.getByLabel('治理措施').fill('更换故障灯具并检查供电')
  await implement.getByLabel('操作说明').fill('责任人登记现场实施结果')
  await implement.getByRole('button', { name: /^确\s*定$/ }).click()
  await expect(implement).toBeHidden()
  await expect(page.getByText(/完整观察窗口结束后可复查/)).toBeVisible()

  await expect.poll(async () => {
    const due = await call<{ items: { id: string }[] }>(request, '/initiatives?stage=review_due', admin)
    return due.items.some(item => item.id === initiative.id)
  }, { timeout: 15_000 }).toBe(true)
  await login(page, 'admin_local', '/admin/dashboard')
  await overview.getByRole('link', { name: /^到期复查 [1-9]\d* 项$/ }).click()
  await expect(page.getByRole('combobox', { name: '治理进度' })).toHaveValue('review_due')
  await page.getByRole('button', { name: title, exact: true }).click()
  const review = page.getByRole('button', { name: '保存复查', exact: true })
  await expect(review).toBeEnabled({ timeout: 15_000 })
  await review.click()
  const finish = page.getByRole('dialog', { name: '保存复查' })
  await finish.getByLabel('复查结论').fill('复查窗口内无新增独立事件，保持定期巡查')
  await finish.getByLabel('操作说明').fill('管理员核对基线、复查及事件明细')
  await finish.getByLabel('继续治理（返回进行中）').check()
  await finish.getByRole('button', { name: /^确\s*定$/ }).click()
  await expect(finish).toBeHidden()
  await page.getByRole('button', { name: '登记措施' }).click()
  const secondMeasure = page.getByRole('dialog', { name: '登记措施' })
  await secondMeasure.getByLabel('治理措施').fill('第二轮增加夜间照明巡查')
  await secondMeasure.getByLabel('操作说明').fill('继续落实治理措施')
  await secondMeasure.getByRole('button', { name: /^确\s*定$/ }).click()
  await expect(secondMeasure).toBeHidden()
  await expect(review).toBeEnabled({ timeout: 15_000 })
  await review.click()
  await finish.getByLabel('复查结论').fill('第二轮复查继续保持巡查')
  await finish.getByLabel('操作说明').fill('核对第二轮治理结果')
  await finish.getByRole('button', { name: /^确\s*定$/ }).click()
  await expect(finish).toBeHidden()
  await expect(page.getByText(/复查快照/).first()).toBeVisible()
  await page.getByLabel('选择治理轮次').click()
  await page.getByRole('option', { name: /第 1 轮/ }).click()
  await expect(page.getByText('措施：更换故障灯具并检查供电').last()).toBeVisible()
  await expect(page.getByText('结论：复查窗口内无新增独立事件，保持定期巡查', { exact: true })).toBeVisible()
  await expect(page.getByText(eventTitle, { exact: true })).toBeVisible()
  await page.getByLabel('选择治理轮次').click()
  await page.getByRole('option', { name: /第 2 轮/ }).click()
  await expect(page.getByText('措施：第二轮增加夜间照明巡查').last()).toBeVisible()
  await expect(page.getByText('结论：第二轮复查继续保持巡查', { exact: true })).toBeVisible()
  await expect(page.getByText(eventTitle, { exact: true })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 780 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  const result = await call<{ status: string; review_snapshot: { baseline: { incidents: number }; follow_up: { incidents: number } } }>(
    request, initiativePath, admin,
  )
  expect(result).toMatchObject({ status: 'closed', review_snapshot: { baseline: { incidents: 1 }, follow_up: { incidents: 0 } } })
  expect((await request.get('/api/v1' + initiativePath, { headers: auth(citizen) })).status()).toBe(403)
  expect((await request.get('/api/v1' + initiativePath, { headers: auth(agent) })).status()).toBe(403)
})

async function twoPagePolicyPdf(page: Page, lines: string[]) {
  // Draw the exact reviewed text as raster pixels, below the area heuristic.
  const pixels = await page.evaluate((textLines) => {
    const canvas = document.createElement('canvas')
    canvas.width = 1080; canvas.height = 200
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = 'white'; ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = 'black'; ctx.font = '32px sans-serif'
    textLines.forEach((line, i) => ctx.fillText(line, 12, 40 + i * 45))
    const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    const gray = new Uint8Array(canvas.width * canvas.height)
    for (let i = 0; i < gray.length; i++) gray[i] = rgba[i * 4]
    return Array.from(gray)
  }, lines)
  const { deflateSync } = await import('node:zlib')
  const image = deflateSync(Buffer.from(pixels)).toString('hex') + '>'
  const stream = 'BT /F1 12 Tf 36 755 Td (Searchable header with more than forty characters here) Tj ET\nq 540 0 0 100 36 600 cm /Im1 Do Q\n'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 6 0 R >> /XObject << /Im1 7 0 R >> >> /Contents 5 0 R >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /XObject /Subtype /Image /Width 1080 /Height 200 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter [/ASCIIHexDecode /FlateDecode] /Length ' + image.length + ' >>\nstream\n' + image + '\nendstream',
  ]
  const offsets: number[] = []
  let pdf = '%PDF-1.4\n'
  objects.forEach((object, position) => {
    offsets.push(pdf.length)
    pdf += (position + 1) + ' 0 obj\n' + object + '\nendobj\n'
  })
  const xref = pdf.length
  pdf += 'xref\n0 8\n0000000000 65535 f \n' + offsets.map(offset =>
    String(offset).padStart(10, '0') + ' 00000 n \n',
  ).join('')
  pdf += 'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n'
  return Buffer.from(pdf, 'ascii')
}

test('政策咨询保留授权引用并在当前工作台定位原文页', async ({ page, request }) => {
  test.setTimeout(120_000)
  const [admin, citizen] = await Promise.all([loginToken(request, 'admin_local'), loginToken(request, 'citizen_local')])
  const marker = randomUUID().slice(0, 8)
  const title = '验收专用蓝鹭排水巡查政策 ' + marker
  const lines = [`蓝鹭排水巡查政策 ${marker}。`, `蓝鹭排水巡查申请 ${marker} 需要填写登记表，提供现场照片和设施具体位置。`, `蓝鹭排水巡查办理材料 ${marker} 以本页为准。`, `申请人可在线提交蓝鹭排水巡查 ${marker} 登记表。`]
  const content = 'Searchable header with more than forty characters here\n' + lines.join('')
  const sourcePdf = await twoPagePolicyPdf(page, lines)
  const upload = await request.post('/api/v1/kb/documents/upload', {
    headers: auth(admin),
    multipart: {
      title, doc_number: '测验蓝鹭〔2026〕001号', issuing_authority: '验收政策服务中心', visibility: 'PUBLIC',
      file: { name: '蓝鹭排水巡查政策.pdf', mimeType: 'application/pdf', buffer: sourcePdf },
    },
  })
  expect(upload.ok(), 'upload source PDF').toBeTruthy()
  const source = (await upload.json()).data as { id: number; version: number }
  const path = '/kb/documents/' + source.id
  try {
  const initial = await call<{ meta: { ocr_required_pages: number[] } }>(request, path, admin)
  expect(initial.meta.ocr_required_pages).toEqual([1])
  await login(page, 'admin_local', '/admin/dashboard')
  await page.getByRole('menuitem', { name: '部门文档维护' }).click()
  await expect(page).toHaveURL(/\/department\/kb$/)
  await page.getByLabel('关键词', { exact: true }).fill(title)
  await page.getByRole('button', { name: title, exact: true }).click()
  const detail = page.getByRole('dialog', { name: title })
  await detail.getByRole('button', { name: '核对 PDF 页面' }).click()
  const ocr = page.getByRole('dialog', { name: '核对 PDF 页面' })
  await expect(ocr).toContainText('待核对页：1；共')
  const original = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/v1' + path + '/download' &&
    new URL(response.url()).searchParams.get('version') === String(source.version),
  )
  await ocr.getByRole('button', { name: '下载源文件' }).click()
  const originalResponse = await original
  expect(originalResponse.ok()).toBeTruthy()
  expect(originalResponse.request().headers().authorization).toMatch(/^Bearer /)
  expect(await originalResponse.body()).toEqual(sourcePdf)
  await ocr.getByLabel('页码').fill('2')
  await ocr.getByRole('button', { name: '标记为待核对' }).click()
  await expect(ocr).toContainText('待核对页：1、2；共')
  const blocked = await request.post('/api/v1' + path + '/publish', { headers: auth(admin), data: { comment: '核对门禁' } })
  expect(blocked.status()).toBe(409)
  await ocr.getByLabel('该页完整正文').fill('仅用于第 2 页的草稿')
  await ocr.getByLabel('页码').fill('1')
  await expect(ocr.getByLabel('该页完整正文')).toHaveValue('')
  await ocr.getByRole('checkbox', { name: '确认此页为空白页' }).check()
  await ocr.getByLabel('页码').fill('2')
  await expect(ocr.getByRole('checkbox', { name: '确认此页为空白页' })).not.toBeChecked()
  await ocr.getByLabel('该页完整正文').fill(content)
  await ocr.getByRole('button', { name: '保存核对结果' }).click()
  await expect(ocr).toContainText('待核对页：1；共')
  await ocr.getByLabel('页码').fill('1')
  await ocr.getByRole('checkbox', { name: '确认此页为空白页' }).check()
  await ocr.getByRole('button', { name: '保存核对结果' }).click()
  await expect(ocr).toContainText('待核对页：无；共')
  await ocr.getByRole('button', { name: /^关\s*闭$/ }).click()
  await expect(ocr).toBeHidden()
  await detail.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(detail).toBeHidden()
  const documentRow = page.getByRole('row').filter({ hasText: title })
  await documentRow.getByRole('button', { name: '提交审核' }).click()
  await expect(documentRow).toContainText('待审核')
  await page.getByRole('menuitem', { name: '知识库治理审核' }).click()
  const reviewRow = page.getByRole('row').filter({ hasText: title })
  await reviewRow.getByRole('button', { name: /^审\s*核$/ }).click()
  await page.getByRole('dialog', { name: '审核文档 #' + source.id }).getByRole('button', { name: '通过并发布' }).click()
  await expect(reviewRow).toHaveCount(0, { timeout: 30_000 })
  const published = await call<{ status: string; meta: { source_sha256: string; ocr_required_pages: number[] } }>(request, path, admin)
  expect(published.status).toBe('PUBLISHED')
  expect(published.meta.ocr_required_pages).toEqual([])
  expect(published.meta.source_sha256).toBeTruthy()
  const downloadPath = '/api/v1' + path + '/download'
  expect((await request.get(downloadPath + '?version=' + source.version, { headers: auth(citizen) })).status()).toBe(200)
  expect((await request.get(downloadPath + '?version=' + source.version)).status()).toBe(401)

  await login(page, 'citizen_local', '/citizen/policy')
  await page.getByLabel('政策咨询问题').fill(`蓝鹭排水巡查 ${marker} 申请需要提交什么办理材料？`)
  await page.getByRole('button', { name: '查询政策' }).click()
  await expect(page.getByRole('button', { name: '重新生成' })).toBeVisible({ timeout: 30_000 })
  const citation = page.getByTestId('policy-citations').getByText(title, { exact: true })
  await citation.click()
  await page.getByRole('button', { name: '查看详情：' + title }).click()
  const sourceDrawer = page.getByRole('dialog', { name: title })
  await expect(sourceDrawer).toContainText('v' + source.version)
  await expect(sourceDrawer).toContainText('第 2 页')
  const download = page.waitForResponse(response =>
    new URL(response.url()).pathname === downloadPath && new URL(response.url()).searchParams.get('version') === String(source.version),
  )
  await sourceDrawer.getByRole('button', { name: /预览政策原文/ }).click()
  expect((await download).ok()).toBeTruthy()
  await expect(page.getByTestId('policy-source-preview').getByRole('img', { name: /第 2 页/ })).toBeVisible()
  await expect(page.getByTestId('policy-source-preview').getByRole('status')).toHaveText('第 2 页，共 2 页')
  await page.setViewportSize({ width: 320, height: 780 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  } finally {
    const detail = await request.get('/api/v1' + path, { headers: auth(admin) })
    expect(detail.ok()).toBeTruthy()
    if ((await detail.json()).data.status === 'PUBLISHED') {
      const withdrawn = await request.post('/api/v1' + path + '/withdraw', { headers: auth(admin), data: { reason: '验收完成' } })
      expect(withdrawn.ok(), await withdrawn.text()).toBeTruthy()
      const verified = await request.get('/api/v1' + path, { headers: auth(admin) })
      expect((await verified.json()).data.status).toBe('WITHDRAWN')
    }
  }
})
