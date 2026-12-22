import { useState } from 'react'
import { logoutAccount, openAuthDialog, useAuthState } from '../../lib/auth'

/** 图谱页与内页共用的账号入口 */
export default function AccountStatus() {
  const { user, ready } = useAuthState()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  if (!ready) return <span className="text-hint text-muted">正在读取账号…</span>

  if (!user) {
    return (
      <button type="button" className="btn-ghost px-3 py-2" onClick={() => openAuthDialog()}>
        登录/注册
      </button>
    )
  }

  const handleLogout = async () => {
    setBusy(true)
    setError('')
    try {
      await logoutAccount()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '退出失败，请重试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="inline-flex items-center gap-2 text-body text-ink" title="当前登录账号">
        <i className="h-2 w-2 rounded-full bg-mastery-green" aria-hidden="true" />
        {user.username}
      </span>
      <button type="button" className="btn-ghost px-3 py-2" onClick={() => void handleLogout()} disabled={busy}>
        {busy ? '退出中…' : '退出'}
      </button>
      {error ? <span role="alert" className="text-hint text-mastery-red" title={error}>退出失败</span> : null}
    </div>
  )
}
