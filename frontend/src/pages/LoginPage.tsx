import { Alert, Button, Divider, Form, Input } from 'antd'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { login, register } from '../api/auth'
import { ApiError } from '../api/client'
import { getOidcConfig, type OidcConfig } from '../api/intelligence'
import { useAuth } from '../auth/AuthContext'
import { BrandMark } from '../components/BrandMark'
import { demoMode } from '../demoMode'
import { loginTargetForRole } from '../routes/guards'
import type { CitizenRegisterPayload } from '../types'
import '../styles/login.css'

type DemoRoleKey = 'citizen' | 'agent' | 'department' | 'admin'
type AuthMode = 'login' | 'register'
type RegisterFormValues = CitizenRegisterPayload & { confirm_password: string }

function extractApiErrorMessage(err: unknown, fallback: string): string {
  if (!(err instanceof ApiError)) return fallback
  if (err.status === 429) {
    const details = err.details
    if (details && !Array.isArray(details) && typeof details.retry_after === 'number') {
      return `请求过于频繁，请在 ${details.retry_after} 秒后重试`
    }
    return err.message || '请求过于频繁，请稍后重试'
  }
  if ((err.status === 400 || err.status === 422) && Array.isArray(err.details) && err.details.length > 0) {
    const detailMsgs = err.details.map((item) => item?.msg).filter((msg): msg is string => Boolean(msg))
    if (detailMsgs.length > 0) return detailMsgs.join('；')
  }
  return err.message || fallback
}

const DEMO_ACCOUNTS: Record<DemoRoleKey, { label: string; username: string }> = {
  citizen: { label: '市民', username: 'citizen_local' },
  agent: { label: '坐席', username: 'agent_local' },
  department: { label: '部门', username: 'department_local' },
  admin: { label: '管理员', username: 'admin_local' },
}

export function LoginPage() {
  const [form] = Form.useForm<{ username: string; password: string }>()
  const [registerForm] = Form.useForm<RegisterFormValues>()
  const [mode, setMode] = useState<AuthMode>('login')
  const [registerDisabled, setRegisterDisabled] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [oidc, setOidc] = useState<OidcConfig | null>(null)
  const modeTabRefs = useRef<Record<AuthMode, HTMLButtonElement | null>>({ login: null, register: null })
  const [searchParams] = useSearchParams()
  const demoParam = demoMode ? searchParams.get('demo') : null
  const linkedAccount = demoMode && demoParam && Object.hasOwn(DEMO_ACCOUNTS, demoParam)
    ? DEMO_ACCOUNTS[demoParam as DemoRoleKey] : null
  const username = Form.useWatch('username', form)
  const { refresh } = useAuth()
  const nav = useNavigate()
  const location = useLocation()

  useEffect(() => {
    void getOidcConfig().then(setOidc).catch(() => undefined)
  }, [])

  useEffect(() => {
    if (linkedAccount) form.setFieldValue('username', linkedAccount.username)
  }, [linkedAccount, form])

  const switchMode = (nextMode: AuthMode) => {
    if (mode === nextMode) return
    setMode(nextMode)
    setError('')
  }

  const handleModeTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, current: AuthMode) => {
    let next: AuthMode | null = null
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      next = current === 'login' ? 'register' : 'login'
    } else if (event.key === 'Home') {
      next = 'login'
    } else if (event.key === 'End') {
      next = 'register'
    }
    if (!next) return
    event.preventDefault()
    switchMode(next)
    modeTabRefs.current[next]?.focus()
  }

  const submit = async (v: { username: string; password: string }) => {
    setBusy(true)
    setError('')
    try {
      await login(v.username, v.password)
      const user = await refresh()
      const requestedPath = (location.state as { from?: { pathname?: string } })?.from?.pathname
      nav(user ? loginTargetForRole(user.role, requestedPath) : '/', { replace: true, state: null })
    } catch (e) {
      setError(extractApiErrorMessage(e, '登录失败，请重试'))
    } finally {
      setBusy(false)
    }
  }

  const submitRegister = async (v: RegisterFormValues) => {
    setBusy(true)
    setError('')
    try {
      await register({
        username: v.username,
        password: v.password,
        display_name: v.display_name,
        phone: v.phone,
      })
      const user = await refresh()
      const requestedPath = (location.state as { from?: { pathname?: string } })?.from?.pathname
      nav(user ? loginTargetForRole(user.role, requestedPath) : '/citizen/chat', { replace: true, state: null })
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) {
        setRegisterDisabled(true)
        setError(e.message || '当前系统已关闭市民自助注册，请联系管理员开通账号')
      } else if (e instanceof ApiError && e.status === 409) {
        setError(e.message || '该用户名已被注册，请更换其他用户名')
      } else {
        setError(extractApiErrorMessage(e, '注册失败，请检查输入信息后重试'))
      }
    } finally {
      setBusy(false)
    }
  }

  const startOidc = () => {
    if (!oidc?.authorization_endpoint || !oidc.client_id || !oidc.redirect_uri) return
    const state = crypto.randomUUID()
    sessionStorage.setItem('tingting_oidc_state', state)
    const query = new URLSearchParams({
      client_id: oidc.client_id,
      redirect_uri: oidc.redirect_uri,
      response_type: 'code',
      scope: oidc.scopes,
      state,
    })
    window.location.assign(`${oidc.authorization_endpoint}?${query}`)
  }

  return (
    <main className="login-shell">
      <div className="login-left">
        <header className="login-masthead">
          <Link to="/welcome" className="login-brand-link">
            <BrandMark size={26} />
            <span>CivicEcho 倾听助手</span>
          </Link>
          <Link className="login-home-link" to="/welcome"><span aria-hidden="true">←</span> 返回服务首页</Link>
        </header>

        <section className="login-form-wrap" aria-labelledby="login-heading">
          <h1 id="login-heading">{mode === 'login' ? '登录倾听助手' : '注册市民账号'}</h1>
          <p className="login-instruction">{mode === 'login'
            ? '使用市民或工作人员账号登录。'
            : '注册后可提交诉求、查询办理进度，并对答复作出评价。'}</p>
          <div className="login-mode-tabs" role="tablist" aria-label="账号入口切换">
            <button
              id="auth-tab-login"
              ref={(el) => { modeTabRefs.current.login = el }}
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              aria-controls="auth-panel-login"
              tabIndex={mode === 'login' ? 0 : -1}
              onClick={() => switchMode('login')}
              onKeyDown={(event) => handleModeTabKeyDown(event, 'login')}
            >
              账号登录
            </button>
            <button
              id="auth-tab-register"
              ref={(el) => { modeTabRefs.current.register = el }}
              type="button"
              role="tab"
              aria-selected={mode === 'register'}
              aria-controls="auth-panel-register"
              tabIndex={mode === 'register' ? 0 : -1}
              onClick={() => switchMode('register')}
              onKeyDown={(event) => handleModeTabKeyDown(event, 'register')}
            >
              市民注册
            </button>
          </div>

          {mode === 'login' ? (
            <div id="auth-panel-login" role="tabpanel" aria-labelledby="auth-tab-login">
              {error && <Alert className="login-error" role="alert" showIcon type="error" title={error} />}
              <Form form={form} layout="vertical" size="large" onFinish={submit} requiredMark={false}>
                <Form.Item label="用户名" name="username" rules={[{ required: true, message: '请输入用户名' }]}>
                  <Input autoComplete="username" autoCapitalize="none" spellCheck={false} placeholder="请输入用户名" />
                </Form.Item>
                <Form.Item label="密码" name="password" rules={[{ required: true, message: '请输入密码' }]}>
                  <Input.Password autoComplete="current-password" placeholder="请输入密码" />
                </Form.Item>
                <Button className="login-submit" type="primary" htmlType="submit" aria-label="安全登录" loading={busy} block>
                  登录
                </Button>
              </Form>

              {oidc?.enabled && (
                <>
                  <Divider plain>或</Divider>
                  <Button block onClick={startOidc}>统一身份认证登录</Button>
                </>
              )}

              {demoMode && <details className="login-demo-strip">
                <summary>填入演示账号</summary>
                <div className="login-demo-buttons" role="group" aria-label="选择演示角色">
                  {Object.values(DEMO_ACCOUNTS).map(account => (
                    <button
                      key={account.username}
                      type="button"
                      className="login-role-btn"
                      aria-pressed={username === account.username}
                      onClick={() => form.setFieldValue('username', account.username)}
                    >
                      {account.label}
                    </button>
                  ))}
                </div>
              </details>}
            </div>
          ) : (
            <div id="auth-panel-register" role="tabpanel" aria-labelledby="auth-tab-register">
              {error && <Alert className="login-error" role="alert" showIcon type={registerDisabled ? 'warning' : 'error'} title={error} />}
              {!error && registerDisabled && (
                <Alert
                  className="login-error"
                  role="alert"
                  showIcon
                  type="warning"
                  title="当前系统已关闭市民自助注册，请联系管理员开通账号"
                />
              )}
              <Form form={registerForm} layout="vertical" size="large" onFinish={submitRegister} requiredMark={false}>
                <Form.Item
                  label="用户名"
                  name="username"
                  rules={[
                    { required: true, message: '请输入用户名' },
                    { min: 3, message: '用户名至少 3 个字符' },
                    { max: 64, message: '用户名不能超过 64 个字符' },
                    { pattern: /^[A-Za-z0-9_.-]+$/, message: '用户名仅支持字母、数字、下划线、点或连字符' },
                  ]}
                >
                  <Input autoComplete="username" autoCapitalize="none" spellCheck={false} placeholder="3-64 位字母、数字或 _ . -" />
                </Form.Item>
                <Form.Item
                  label="姓名/昵称（可选）"
                  name="display_name"
                  rules={[{ max: 100, message: '姓名或昵称不能超过 100 个字符' }]}
                >
                  <Input autoComplete="name" placeholder="用于工单联系与评价展示" />
                </Form.Item>
                <Form.Item
                  label="联系电话（可选）"
                  name="phone"
                  extra="填写后，提交工单草稿时将自动预填联系方式"
                  rules={[
                    {
                      validator: (_, value?: string) => {
                        const trimmed = value?.trim()
                        if (!trimmed || /^1\d{10}$/.test(trimmed)) return Promise.resolve()
                        return Promise.reject(new Error('请输入 11 位有效手机号'))
                      },
                    },
                  ]}
                >
                  <Input autoComplete="tel" placeholder="11 位手机号（可选）" />
                </Form.Item>
                <Form.Item
                  label="密码"
                  name="password"
                  extra="至少 8 位，且须同时包含字母和数字"
                  rules={[
                    { required: true, message: '请输入密码' },
                    {
                      validator: (_, value?: string) => {
                        if (!value) return Promise.resolve()
                        if (value.length >= 8 && /[A-Za-z]/.test(value) && /\d/.test(value)) {
                          return Promise.resolve()
                        }
                        return Promise.reject(new Error('密码须至少 8 位，且同时包含字母和数字'))
                      },
                    },
                  ]}
                >
                  <Input.Password autoComplete="new-password" placeholder="至少 8 位，包含字母和数字" />
                </Form.Item>
                <Form.Item
                  label="确认密码"
                  name="confirm_password"
                  dependencies={['password']}
                  rules={[
                    { required: true, message: '请再次输入密码' },
                    {
                      validator: (_, value?: string) => {
                        if (!value || registerForm.getFieldValue('password') === value) {
                          return Promise.resolve()
                        }
                        return Promise.reject(new Error('两次输入的密码不一致'))
                      },
                    },
                  ]}
                >
                  <Input.Password autoComplete="new-password" placeholder="请再次输入密码" />
                </Form.Item>
                <Button
                  className="login-submit"
                  type="primary"
                  htmlType="submit"
                  aria-label="注册并登录"
                  disabled={registerDisabled}
                  loading={busy}
                  block
                >
                  注册并登录
                </Button>
              </Form>
            </div>
          )}
        </section>

        <footer className="login-foot">
          <Link className="login-home-link" to="/chat">访客智能对话 <span aria-hidden="true">→</span></Link>
        </footer>
      </div>

      <aside className="login-service" aria-labelledby="login-service-title">
        <div className="login-service-copy">
          <h2 id="login-service-title">市民诉求服务平台</h2>
          <p>反映路灯故障、道路积水等身边问题，也可查阅办事政策原文。</p>
          <ol className="login-service-steps" aria-label="诉求办理流程">
            <li><strong>提交诉求</strong><span>说明地点与现场情况</span></li>
            <li><strong>受理办理</strong><span>坐席受理，责任部门跟进</span></li>
            <li><strong>答复评价</strong><span>查看办理结果，评价或申诉</span></li>
          </ol>
        </div>
      </aside>
    </main>
  )
}
