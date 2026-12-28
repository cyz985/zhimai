import { useCallback, useEffect, useState } from 'react'
import Toast from '../components/feedback/Toast'
import type { ToastTone } from '../components/feedback/Toast'
import PageShell from '../components/layout/PageShell'
import AccountStatus from '../components/layout/AccountStatus'
import { fetchApiKeyStatus, saveApiKeys, testDeepSeekKey } from '../lib/settings'
import {
  SYNC_DONE_KEY,
  applySnapshot,
  buildLocalSnapshot,
  clearSyncCode,
  discoverHost,
  getSyncRole,
  negotiateLocal,
  pushRemote,
  saveSyncBase,
  saveSyncCode,
  storedSyncCode,
  syncBaseHash,
} from '../lib/sync'
import type { SyncReply, SyncRole } from '../lib/sync'
import type { ApiKeyStatus, AsyncState, KeySource } from '../lib/types'

const SOURCE_STYLE = {
  configured: 'border-primary/30 bg-primary-soft text-primary-dark',
  missing: 'border-mastery-red/25 bg-mastery-red/10 text-mastery-red',
}

/** 打码展示：固定长度圆点，不暴露真实 Key 长度 */
const MASK_DOT = '•'
const MASKED_LENGTH = 12
const MASKED_VISIBLE_TAIL = 10

/**
 * 打码串只做展示：把用户这一次真正敲进来的内容从新值里解出来，
 * 避免出现「在圆点后面追加字符」或把圆点写进草稿。
 */
function resolveTypedValue(next: string, maskedText: string): string {
  if (next === maskedText) return ''
  // 聚焦时已全选，浏览器会把整段打码串替换掉，next 本身就是新输入
  if (next.length <= maskedText.length) return ''
  if (next.includes(maskedText)) return next.replace(maskedText, '')
  // 在打码串中间插入时剔除圆点，保证草稿里没有打码字符
  return next.split(MASK_DOT).join('')
}

interface KeyFieldProps {
  id: string
  label: string
  badge: string
  value: string
  /** 后端只回传打码值（如 sk-1****cdef），用于显示「前 2 位 + 圆点」 */
  masked: string
  source: KeySource
  visible: boolean
  disabled: boolean
  onChange: (value: string) => void
  onToggleVisible: () => void
}

/** 单个 Key 输入框：已配置且未输入新 Key 时一直显示打码串，不显示任何占位文字 */
function KeyField({
  id,
  label,
  badge,
  value,
  masked,
  source,
  visible,
  disabled,
  onChange,
  onToggleVisible,
}: KeyFieldProps) {
  const configured = source !== 'missing'
  const maskedText = configured
    ? visible
      ? `${masked.slice(0, 2)}${MASK_DOT.repeat(MASKED_VISIBLE_TAIL)}`
      : MASK_DOT.repeat(MASKED_LENGTH)
    : ''
  // 草稿为空且已接入时显示打码态；一旦开始输入新 Key 就恢复正常编辑
  const showingMasked = configured && value.length === 0

  const handleChange = (next: string) => {
    onChange(showingMasked ? resolveTypedValue(next, maskedText) : next)
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="field-label">
          {label}
        </label>
        <span className="rounded-full border border-line bg-canvas px-2 py-0.5 text-hint text-muted">{badge}</span>
        <span className={`rounded-full border px-2 py-0.5 text-hint ${SOURCE_STYLE[configured ? 'configured' : 'missing']}`}>
          {configured ? '已接入' : '未接入'}
        </span>
      </div>

      <div className="mt-2 flex items-stretch gap-2">
        <input
          id={id}
          type={showingMasked || visible ? 'text' : 'password'}
          value={showingMasked ? maskedText : value}
          onChange={(event) => handleChange(event.target.value)}
          // 打码态聚焦即全选，用户按键直接整体替换成新 Key
          onFocus={(event) => {
            if (showingMasked) event.currentTarget.select()
          }}
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          className="min-w-0 flex-1 rounded-lg border border-line bg-canvas/60 px-3.5 py-2.5 font-mono text-body text-ink placeholder:font-sans placeholder:text-muted/70 disabled:cursor-not-allowed disabled:text-muted"
        />
        <button
          type="button"
          onClick={onToggleVisible}
          aria-pressed={visible}
          aria-label={visible ? `隐藏${label}` : `显示${label}`}
          className="btn-ghost shrink-0 px-3 py-2"
        >
          {visible ? '隐藏' : '显示'}
        </button>
      </div>
    </div>
  )
}

export default function SettingsPage({
  reducedMotion,
  onToggleMotion,
}: {
  reducedMotion: boolean
  onToggleMotion: () => void
}) {
  const [status, setStatus] = useState<AsyncState<ApiKeyStatus>>({ status: 'loading' })
  const [deepseekKey, setDeepseekKey] = useState('')
  const [siliconflowKey, setSiliconflowKey] = useState('')
  const [deepseekVisible, setDeepseekVisible] = useState(false)
  const [siliconflowVisible, setSiliconflowVisible] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [toast, setToast] = useState<{ tone: ToastTone; message: string } | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [role, setRole] = useState<SyncRole | null>(null)
  const [codeInput, setCodeInput] = useState('')
  const [askingCode, setAskingCode] = useState(false)

  const closeToast = useCallback(() => setToast(null), [])

  const reload = useCallback(async () => {
    try {
      const next = await fetchApiKeyStatus()
      setStatus({ status: 'success', data: next })
    } catch (error) {
      setStatus({
        status: 'error',
        message: error instanceof Error ? error.message : '读取本地配置失败',
      })
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  // 同步角色与「同步完成」提示：读取失败就当作浏览器预览，不显示同步码
  useEffect(() => {
    let active = true
    getSyncRole()
      .then((next) => {
        if (active) setRole(next)
      })
      .catch(() => {})
    try {
      if (window.sessionStorage.getItem(SYNC_DONE_KEY) === '1') {
        window.sessionStorage.removeItem(SYNC_DONE_KEY)
        setToast({ tone: 'success', message: '已同步，请重新登录' })
      }
    } catch {
      // 隐私模式下读不到 sessionStorage：不提示
    }
    return () => {
      active = false
    }
  }, [])

  const current = status.status === 'success' ? status.data : null
  const dirty = deepseekKey.trim().length > 0 || siliconflowKey.trim().length > 0
  const canTest = deepseekKey.trim().length > 0 || current?.deepseekConfigured === true
  const busy = saving || testing

  /** 保存：留空的字段保持原值，保存后立即生效，不需要重启应用 */
  const handleSave = async () => {
    if (!dirty || busy) return
    setSaving(true)
    try {
      const next = await saveApiKeys({
        deepseekApiKey: deepseekKey.trim(),
        siliconflowApiKey: siliconflowKey.trim(),
      })
      setStatus({ status: 'success', data: next })
      setDeepseekKey('')
      setSiliconflowKey('')
      setDeepseekVisible(false)
      setSiliconflowVisible(false)
      setToast({ tone: 'success', message: `已保存到 ${next.configPath}，立即生效，无需重启` })
    } catch (error) {
      // 保存失败不动输入框，用户改完可以再点一次
      setToast({
        tone: 'error',
        message: error instanceof Error ? error.message : '保存失败，请稍后重试',
      })
    } finally {
      setSaving(false)
    }
  }

  /** 测试连接：优先用输入框里还没保存的 Key，没填就用当前生效的那一份 */
  const handleTest = async () => {
    if (busy) return
    setTesting(true)
    try {
      const result = await testDeepSeekKey(deepseekKey.trim() || undefined)
      setToast({ tone: result.ok ? 'success' : 'error', message: result.message })
    } catch (error) {
      setToast({
        tone: 'error',
        message: error instanceof Error ? error.message : '测试连接失败，请稍后重试',
      })
    } finally {
      setTesting(false)
    }
  }

  /** 同步结果落地：被覆盖就重载页面，其余只记基线并提示 */
  const finishSync = async (reply: SyncReply, localHash: string) => {
    if (reply.action === 'downloaded') {
      await applySnapshot(reply.snapshot ?? '')
      saveSyncBase(reply.serverHash)
      try {
        window.sessionStorage.setItem(SYNC_DONE_KEY, '1')
      } catch {
        // 记不住标记只会少一次提示
      }
      window.location.reload()
      return
    }
    saveSyncBase(reply.serverHash || localHash)
    setToast({ tone: 'success', message: '已同步' })
  }

  const handleSync = async (deviceCode?: string) => {
    if (syncing) return
    if (role?.role === 'client' && !deviceCode && !storedSyncCode()) {
      setAskingCode(true)
      return
    }
    setSyncing(true)
    try {
      if (role?.role === 'client') {
        const host = await discoverHost()
        const snap = await buildLocalSnapshot()
        const reply = await pushRemote({
          host,
          code: deviceCode ?? storedSyncCode() ?? '',
          contentHash: snap.hash,
          baseHash: syncBaseHash(),
          isEmpty: snap.isEmpty,
          snapshot: snap.text,
        })
        await finishSync(reply, snap.hash)
      } else {
        const snap = await buildLocalSnapshot()
        const reply = await negotiateLocal({
          contentHash: snap.hash,
          baseHash: syncBaseHash(),
          isEmpty: snap.isEmpty,
          snapshot: snap.text,
        })
        await finishSync(reply, snap.hash)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '同步失败'
      setToast({ tone: 'error', message })
      // 同步码不对就清掉本地那份，让用户重新输入
      if (message.includes('同步码')) {
        clearSyncCode()
        setAskingCode(true)
      }
    } finally {
      setSyncing(false)
    }
  }

  const confirmCode = () => {
    const next = codeInput.trim()
    if (!/^\d{6}$/.test(next)) {
      setToast({ tone: 'error', message: '请输入 6 位数字' })
      return
    }
    saveSyncCode(next)
    setCodeInput('')
    setAskingCode(false)
    void handleSync(next)
  }

  return (
    <PageShell
      title="设置"
      backTo={{ to: '/', label: '返回知识森林' }}
      actions={
        <span className="text-hint text-muted">
          {status.status === 'loading' ? '正在读取本地配置…' : null}
        </span>
      }
    >
      <div className="mx-auto flex w-full max-w-[760px] flex-col gap-5">
        {current && !current.deepseekConfigured ? (
          <div className="rounded-card border border-accent/30 bg-accent/5 p-4">
            <p className="text-body font-semibold text-accent">进入 API Key，解锁功能</p>
          </div>
        ) : null}

        {status.status === 'error' ? (
          <div className="card-surface flex flex-wrap items-center justify-between gap-3 p-4">
            <p className="text-body text-mastery-red">读取本地配置失败：{status.message}</p>
            <button type="button" className="btn-ghost" onClick={() => void reload()}>
              重试
            </button>
          </div>
        ) : null}

        <section className="card-surface flex flex-col gap-6 p-6">
          <div>
            <h2 className="text-subtitle font-semibold">API Key</h2>
          </div>

          <KeyField
            id="deepseek-api-key"
            label="DeepSeek API Key"
            badge="必填 · 文字生成"
            value={deepseekKey}
            masked={current?.deepseekMasked ?? ''}
            source={current?.deepseekSource ?? 'missing'}
            visible={deepseekVisible}
            disabled={saving}
            onChange={setDeepseekKey}
            onToggleVisible={() => setDeepseekVisible((previous) => !previous)}
          />

          <KeyField
            id="siliconflow-api-key"
            label="硅基流动 API Key"
            badge="可选 · 拍照识别"
            value={siliconflowKey}
            masked={current?.siliconflowMasked ?? ''}
            source={current?.siliconflowSource ?? 'missing'}
            visible={siliconflowVisible}
            disabled={saving}
            onChange={setSiliconflowKey}
            onToggleVisible={() => setSiliconflowVisible((previous) => !previous)}
          />

          <div className="flex flex-wrap items-center gap-3 border-t border-line pt-5">
            <button
              type="button"
              className="btn-primary"
              onClick={() => void handleSave()}
              disabled={!dirty || busy}
            >
              {saving ? '正在保存…' : '保存'}
            </button>
            <button
              type="button"
              className="btn-ghost"
              onClick={() => void handleTest()}
              disabled={busy || !canTest}
            >
              {testing ? '正在测试…' : '测试连接'}
            </button>
            <span className="text-hint text-muted">输入新 key，重新保存</span>
          </div>

          {!canTest ? (
            <p className="-mt-3 text-hint text-muted">先填写 Key 或完成一次保存，才能测试连接。</p>
          ) : null}
        </section>

        <section className="card-surface p-6">
          <h2 className="text-subtitle font-semibold">账号与动效</h2>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <span className="text-body text-ink">账号</span>
            <AccountStatus />
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-line/60 pt-3">
            <span className="text-body text-ink">减少动效</span>
            <button type="button" className="btn-ghost" aria-pressed={reducedMotion} onClick={onToggleMotion}>
              {reducedMotion ? '已减少动效' : '减少动效'}
            </button>
          </div>
        </section>

        <section className="card-surface p-6">
          <h2 className="text-subtitle font-semibold">数据同步</h2>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <span className="text-body text-ink">点击同步桌面端/移动端数据</span>
            <button type="button" className="btn-primary" onClick={() => void handleSync()} disabled={syncing}>
              {syncing ? '同步中…' : '同步'}
            </button>
          </div>
          {askingCode ? (
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <input
                inputMode="numeric"
                maxLength={6}
                value={codeInput}
                placeholder="输入电脑上的 6 位同步码"
                onChange={(event) => setCodeInput(event.target.value.replace(/\D/g, '').slice(0, 6))}
                autoComplete="off"
                className="min-w-0 flex-1 rounded-lg border border-line bg-canvas/60 px-3.5 py-2.5 font-mono text-body text-ink placeholder:font-sans placeholder:text-muted/70"
              />
              <button type="button" className="btn-ghost shrink-0" onClick={confirmCode}>
                确定
              </button>
            </div>
          ) : null}
          {role?.role === 'host' && role.code ? (
            <div className="mt-3 flex items-center justify-between gap-3 border-t border-line/60 pt-3">
              <span className="text-body text-ink">同步码</span>
              <span className="font-mono text-title font-semibold tracking-[0.3em] text-primary-dark">
                {role.code}
              </span>
            </div>
          ) : null}
        </section>
      </div>

      {toast ? <Toast tone={toast.tone} message={toast.message} onClose={closeToast} /> : null}
    </PageShell>
  )
}
