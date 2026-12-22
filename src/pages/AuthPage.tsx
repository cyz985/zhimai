import { useState } from 'react'
import type { FormEvent } from 'react'
import { closeAuthDialog, loginAccount, registerAccount } from '../lib/auth'

type AuthMode = 'login' | 'register'

/** 登录 / 注册弹层：关闭后以游客身份浏览，原页面和输入内容保持不动 */
export default function AuthPage() {
  const [mode, setMode] = useState<AuthMode>('login')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const switchMode = (next: AuthMode) => {
    setMode(next)
    setPassword('')
    setError('')
    setNotice('')
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const account = username.trim()
    if (!account || !password) {
      setError('请填写用户名和密码')
      return
    }

    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (mode === 'login') {
        await loginAccount(account, password)
      } else {
        const user = await registerAccount(account, password)
        setMode('login')
        setUsername(user.username)
        setPassword('')
        setNotice('注册成功，请登录')
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : mode === 'login' ? '登录失败，请重试' : '注册失败，请重试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-ink/25 px-5 py-8 backdrop-blur-[2px]">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-title"
        className="card-surface relative w-full max-w-[420px] p-7 shadow-2xl"
      >
        <button
          type="button"
          aria-label="关闭登录窗口，以游客身份浏览"
          title="游客浏览"
          onClick={closeAuthDialog}
          disabled={busy}
          className="absolute right-4 top-4 grid h-9 w-9 place-items-center rounded-full text-xl leading-none text-muted transition-colors hover:bg-canvas hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
        >
          ×
        </button>

        <div className="pr-10">
          <p className="text-hint tracking-[0.18em] text-primary">知脉 · 个人知识森林</p>
          <h1 id="auth-title" className="mt-2 text-page font-semibold tracking-tight text-ink">
            {mode === 'login' ? '欢迎回来' : '创建你的账号'}
          </h1>
          <p className="mt-2 text-body text-muted">
            {mode === 'login' ? '登录后，继续照看属于你的知识点。' : '注册后再登录，知识点与错题只归属于你。'}
          </p>
        </div>

        <div className="mt-6 grid grid-cols-2 rounded-lg border border-line bg-canvas/60 p-1" aria-label="登录或注册">
          {(['login', 'register'] as const).map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => switchMode(item)}
              disabled={busy}
              aria-pressed={mode === item}
              className={`rounded-md px-3 py-2 text-body font-medium transition-colors disabled:cursor-not-allowed ${
                mode === item ? 'bg-paper text-primary-dark shadow-sm' : 'text-muted hover:text-ink'
              }`}
            >
              {item === 'login' ? '登录' : '注册'}
            </button>
          ))}
        </div>

        <form className="mt-5 flex flex-col gap-4" onSubmit={(event) => void handleSubmit(event)}>
          <div>
            <label htmlFor="auth-username" className="field-label">用户名</label>
            <input
              id="auth-username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="username"
              autoFocus
              disabled={busy}
              className="mt-2 w-full rounded-lg border border-line bg-canvas/60 px-3.5 py-2.5 text-body text-ink placeholder:text-muted/70 disabled:cursor-not-allowed disabled:text-muted"
              placeholder="请输入用户名"
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="field-label">密码</label>
            <input
              id="auth-password"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              disabled={busy}
              className="mt-2 w-full rounded-lg border border-line bg-canvas/60 px-3.5 py-2.5 text-body text-ink placeholder:text-muted/70 disabled:cursor-not-allowed disabled:text-muted"
              placeholder="请输入密码"
            />
          </div>

          {error ? <p role="alert" className="text-body text-mastery-red">{error}</p> : null}
          {notice ? <p role="status" className="text-body text-primary-dark">{notice}</p> : null}

          <button type="submit" className="btn-primary mt-1 justify-center" disabled={busy}>
            {busy ? '请稍候…' : mode === 'login' ? '登录' : '注册'}
          </button>
        </form>

        <div className="mt-5 border-t border-line pt-4 text-center">
          <button type="button" className="text-body text-muted transition-colors hover:text-primary" onClick={closeAuthDialog} disabled={busy}>
            游客浏览
          </button>
          <p className="mt-2 text-hint text-muted">游客可以逛逛界面，登录后才能查看和使用自己的数据。</p>
        </div>
      </section>
    </div>
  )
}
